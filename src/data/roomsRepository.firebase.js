import { ref, runTransaction, get, onValue, set, update, serverTimestamp } from 'firebase/database'
import { db } from '../firebase/app.js'
import { getPlayerUid } from '../identity/identity.js'
import { buildInitialAssignments } from '../game/assignment.js'
import { resolveMissionPool, resolveRoomMissionPool, pickReplacementMissionId } from '../game/missions.js'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // sans 0/O/1/I
export const MIN_PLAYERS_TO_START = 3
export const MAX_MISSION_TEXT_LENGTH = 200
export const MAX_PSEUDO_LENGTH = 40

function failure(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

// Miroir applicatif de players/$uid/pseudo.validate (database.rules.json) :
// sans ce garde-fou, un pseudo trop long n'était rejeté que par la règle au
// moment de l'écriture, laissant fuiter une erreur Firebase brute jusqu'à
// l'UI plutôt que ce message applicatif.
function assertValidPseudo(pseudo) {
  if (!pseudo) throw failure('PSEUDO_REQUIRED', 'Le pseudo ne peut pas être vide.')
  if (pseudo.length > MAX_PSEUDO_LENGTH) {
    throw failure('PSEUDO_TOO_LONG', `Le pseudo ne peut pas dépasser ${MAX_PSEUDO_LENGTH} caractères.`)
  }
}

function generateRoomCode() {
  let code = ''
  for (let i = 0; i < 4; i++) {
    code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
  }
  return code
}

function generateMissionId() {
  return `custom-${crypto.randomUUID()}`
}

function roomRef(code) {
  return ref(db, `rooms/${code}`)
}

function privateRef(code, uid) {
  return ref(db, `private/${code}/${uid}`)
}

export async function createRoom({ uid, pseudo }) {
  assertValidPseudo(pseudo)
  const now = Date.now()

  // Contrairement à la version locale (lit tous les codes existants pour
  // éviter une collision, puis écrit sans garantie), on tente une création
  // atomique par runTransaction sur le code candidat : si le nœud existe déjà
  // (currentData non nul), on abandonne cette tentative (return undefined)
  // et on retire un nouveau code, plutôt que de risquer d'écraser une room
  // existante entre la lecture et l'écriture.
  for (;;) {
    const code = generateRoomCode()
    const result = await runTransaction(roomRef(code), (current) => {
      if (current !== null) return undefined
      return {
        code,
        hostUid: uid,
        status: 'lobby',
        winnerUid: null,
        createdAt: now,
        startedAt: null,
        players: {
          [uid]: { pseudo, alive: true, joinedAt: now },
        },
      }
    })
    if (result.committed) return { code }
  }
}

export async function joinRoom({ uid, pseudo, code }) {
  assertValidPseudo(pseudo)
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)

  const alreadyJoined = Boolean(room.players?.[uid])
  if (!alreadyJoined && room.status !== 'lobby') {
    throw failure('ROOM_ALREADY_STARTED', 'La partie a déjà commencé.')
  }

  // Transaction bornée à la propre entrée du joueur appelant : toujours
  // lisible/écrivable par lui (voir database.rules.json), jamais besoin de
  // toucher aux autres joueurs. currentData non nul = déjà membre, no-op
  // idempotent comme en local (le pseudo n'est pas mis à jour sur un rejoin).
  try {
    await runTransaction(ref(db, `rooms/${code}/players/${uid}`), (current) => {
      if (current !== null) return undefined
      return { pseudo, alive: true, joinedAt: Date.now() }
    })
  } catch (err) {
    // Le check `room.status !== 'lobby'` ci-dessus lit un instantané qui
    // peut être dépassé au moment où cette transaction commit réellement :
    // si le statut quitte 'lobby' entre les deux (l'hôte démarre la partie
    // pendant que ce join est en vol), la règle players/$uid le refuse
    // elle-même — et un refus de règle fait *rejeter* runTransaction plutôt
    // que résoudre `{committed:false}` (réservé à l'abandon local de
    // l'update function ci-dessus). Sur ce chemin précis, `auth.uid === $uid`
    // est garanti par construction (uid vient de l'appelant lui-même), donc
    // un PERMISSION_DENIED ne peut venir que de la condition de statut :
    // on le remappe vers le même code applicatif que le check statique,
    // plutôt que de laisser fuiter l'erreur Firebase brute jusqu'à l'UI.
    if (err.code === 'PERMISSION_DENIED') {
      throw failure('ROOM_ALREADY_STARTED', 'La partie a déjà commencé.')
    }
    throw err
  }

  return { code }
}

// RTDB ne persiste jamais un objet vide ({} n'est écrit pour aucune clé) —
// contrairement à la version locale, qui garantit toujours room.claims/
// room.customMissions comme de vrais objets (même vides) dès la création.
// deriveViewState.js/gameView.js lisent room.claims[uid] sans garde (à
// raison : c'est le contrat que la version locale a toujours tenu), donc
// c'est ici, à la frontière data/, qu'on restaure cette garantie plutôt que
// de semer des `?? {}` dans la logique de jeu ou l'UI.
function normalizeRoom(room) {
  if (!room) return room
  return {
    ...room,
    claims: room.claims ?? {},
    customMissions: room.customMissions ?? {},
    kills: room.kills ?? {},
  }
}

export async function getRoom(code) {
  const snapshot = await get(roomRef(code))
  return snapshot.exists() ? normalizeRoom(snapshot.val()) : null
}

// `targetUid`/`missionId` vivent maintenant sous `private/{code}/{uid}` (voir
// database.rules.json — la lecture d'un nœud sans .read propre est refusée
// même quand des enfants en ont un, donc `private/` ne peut pas rester
// imbriqué sous `rooms/{code}` sans casser la lecture de la room entière).
// subscribeToRoom recompose donc `room.private[monUid]` à partir d'un second
// listener sur ce chemin séparé, et republie l'objet fusionné à chaque
// changement de l'un ou l'autre — la room publique reste la seule source
// pour tout le reste, `private` n'y apparaît que pour l'uid courant.
export function subscribeToRoom(code, callback) {
  let cancelled = false
  let latestRoom = null
  let latestPrivate = null
  let myUid = null
  let unsubscribePrivate = null

  function emit() {
    if (latestRoom === null) {
      callback(null)
      return
    }
    callback({
      ...latestRoom,
      ...(myUid ? { private: { [myUid]: latestPrivate ?? { targetUid: null, missionId: null } } } : {}),
    })
  }

  const unsubscribeRoom = onValue(roomRef(code), (snapshot) => {
    latestRoom = snapshot.exists() ? normalizeRoom(snapshot.val()) : null
    emit()
  })

  getPlayerUid()
    .then((uid) => {
      if (cancelled) return
      myUid = uid
      unsubscribePrivate = onValue(privateRef(code, uid), (snapshot) => {
        latestPrivate = snapshot.exists() ? snapshot.val() : null
        emit()
      })
    })
    .catch((err) => {
      // En pratique quasi jamais atteint : le seul appelant (roomScreen.js)
      // n'invoque subscribeToRoom qu'après avoir lui-même déjà résolu
      // getPlayerUid() avec succès, donc ce second appel ne fait que
      // ré-attendre la même promesse déjà résolue (voir identity.js). On
      // journalise quand même plutôt que de laisser un rejet de promesse
      // non catché : sans private/{code}/{uid} souscrit, la room continue
      // de s'afficher (room-listener toujours actif) mais sans cible ni
      // mission tant que ça n'est pas résolu — pas un échec silencieux total.
      console.error('subscribeToRoom: échec de getPlayerUid() pour le listener privé :', err)
    })

  return () => {
    cancelled = true
    unsubscribeRoom()
    if (unsubscribePrivate) unsubscribePrivate()
  }
}

export async function addCustomMission({ uid, code, text }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n'est plus en lobby.")
  if (!room.players?.[uid]) throw failure('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette room.')

  const trimmed = text.trim()
  if (!trimmed) throw failure('MISSION_TEXT_REQUIRED', 'Le texte de la mission ne peut pas être vide.')
  if (trimmed.length > MAX_MISSION_TEXT_LENGTH) {
    throw failure('MISSION_TEXT_TOO_LONG', `Le texte de la mission ne peut pas dépasser ${MAX_MISSION_TEXT_LENGTH} caractères.`)
  }

  // Pas de transaction nécessaire, contrairement aux autres mutateurs :
  // missionId est un uuid neuf à chaque appel, donc deux soumissions
  // concurrentes écrivent sur deux clés distinctes — rien à lire avant
  // d'écrire. C'est exactement le point que la version locale ratait
  // (NOTES.md Limitation #1) : elle relit toute la room, mute en mémoire
  // JS, puis réécrit la room entière, donc une soumission simultanée sur un
  // autre onglet peut être silencieusement écrasée par ce read-modify-write.
  // Ici, l'écriture est bornée à sa propre feuille neuve, aucune collision
  // possible.
  const missionId = generateMissionId()
  try {
    await set(ref(db, `rooms/${code}/customMissions/${missionId}`), {
      id: missionId,
      text: trimmed,
      authorUid: uid,
      createdAt: Date.now(),
    })
  } catch (err) {
    // Même schéma de course que joinRoom ci-dessus : `room.status !== 'lobby'`
    // a été vérifié sur un instantané qui peut être dépassé au moment du
    // commit — si l'hôte démarre la partie pendant que cet envoi est en vol,
    // la règle customMissions/$missionId (qui exige status === 'lobby' au
    // moment de l'écriture) le refuse elle-même. `missionId` étant un uuid
    // neuf et `uid` déjà vérifié membre juste au-dessus, le seul refus
    // plausible sur ce chemin est bien cette condition de statut.
    if (err.code === 'PERMISSION_DENIED') {
      throw failure('ROOM_NOT_IN_LOBBY', "La partie n'est plus en lobby.")
    }
    throw err
  }
}

export async function startGame({ uid, code, missionMode = 'fixed' }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n'est plus en lobby.")
  if (room.hostUid !== uid) throw failure('NOT_HOST', "Seul l'hôte peut démarrer la partie.")

  const playerCount = Object.keys(room.players ?? {}).length
  if (playerCount < MIN_PLAYERS_TO_START) {
    throw failure('NOT_ENOUGH_PLAYERS', `Il faut au moins ${MIN_PLAYERS_TO_START} joueurs.`)
  }

  // Vérifié avant la transition ci-dessous, jamais après : si on le vérifiait
  // une fois `status` déjà passé à 'starting', un échec ici laisserait la room
  // coincée en 'starting' pour de bon (aucun chemin de retour à 'lobby'). Basé
  // sur l'instantané déjà lu — une mission soumise dans la toute petite fenêtre
  // avant la transition n'est simplement pas vue par resolveMissionPool, sans
  // conséquence pire qu'un pool légèrement en retard (cf. addCustomMission,
  // dont la règle de write bloque de toute façon toute nouvelle soumission dès
  // que `status` quitte 'lobby').
  const missionPool = resolveMissionPool(missionMode, Object.values(room.customMissions ?? {}))
  if (missionPool.length === 0) {
    throw failure('NO_MISSIONS_AVAILABLE', 'Aucune mission disponible pour ce mode.')
  }

  // Démarrage en deux temps pour fermer la fenêtre où un joueur pouvait
  // rejoindre après le calcul des assignations mais avant que `status` ne
  // quitte 'lobby', et rester "zombie" (jamais assigné, coincé en 'playing'
  // pour toujours) : voir la review de code, finding #1.
  //
  // Temps 1 — on revendique le droit exclusif de démarrer via une transaction
  // bornée à la seule feuille `status`, qui la fait passer 'lobby' -> 'starting'.
  // Dès que cette transaction est validée, la règle d'écriture de
  // `players/$uid` (qui n'autorise un nouveau membre que si `status ===
  // 'lobby'`, voir database.rules.json) bloque elle-même toute nouvelle
  // arrivée — aucune logique applicative à dupliquer ici, la liste des
  // joueurs est gelée par construction dès ce commit.
  const claimResult = await runTransaction(ref(db, `rooms/${code}/status`), (current) => {
    if (current !== 'lobby') return undefined
    return 'starting'
  })
  if (!claimResult.committed) {
    throw failure('ROOM_NOT_IN_LOBBY', "La partie n'est plus en lobby.")
  }

  // Temps 2 — on relit `players` maintenant que plus personne ne peut y
  // ajouter d'entrée (garanti par la règle ci-dessus) : c'est cette lecture,
  // et non celle du tout début de fonction, qui sert de base aux assignations.
  const frozenRoom = await getRoom(code)
  const assignments = buildInitialAssignments(frozenRoom.players, missionPool)

  // Écriture multi-chemin atomique unique : `startedAt`, `status: 'playing'`
  // et le `private/{code}/{uid}` de chaque joueur partent ensemble. Un
  // client ne peut donc jamais observer `status === 'playing'` sans que les
  // assignations privées existent déjà — ce qui évite aussi, en prime, tout
  // affichage transitoire de mission "undefined" au lancement de la partie.
  //
  // `missionMode` part dans ce même update() : refuseDeath en a besoin pour
  // retrouver le pool de la partie (missions.js#resolveRoomMissionPool). Sa
  // règle exige `status === 'starting'` via root.child(), c'est-à-dire l'état
  // d'avant cette écriture — exactement celui de la phase 2. Une room lancée
  // avant l'existence de ce champ n'en a pas, et c'est accepté : le pool
  // retombe alors sur un repli dérivé des missions personnalisées.
  const updates = {
    [`rooms/${code}/startedAt`]: Date.now(),
    [`rooms/${code}/status`]: 'playing',
    [`rooms/${code}/missionMode`]: missionMode,
  }
  for (const [playerUid, assignment] of Object.entries(assignments)) {
    updates[`private/${code}/${playerUid}/targetUid`] = assignment.targetUid
    updates[`private/${code}/${playerUid}/missionId`] = assignment.missionId
  }
  await update(ref(db), updates)
}

export async function declareKill({ code, killerUid }) {
  // Pas d'équivalent à assertActingAsCurrentPlayer ici : c'était un
  // garde-fou local uniquement (NOTES.md), jamais une vraie garantie. Les
  // rules le remplacent entièrement — la validate de claims/$victimUid
  // vérifie déjà que auth.uid est bien vivant et que private/{code}/
  // {auth.uid}/targetUid correspond exactement à la victime déclarée.
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

  const killer = room.players?.[killerUid]
  if (!killer) throw failure('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette room.')
  if (!killer.alive) throw failure('KILLER_NOT_ALIVE', 'Un joueur éliminé ne peut pas déclarer de kill.')

  // targetUid/missionId du killer vivent sous private/{code}/{killerUid} —
  // lisible ici car killerUid est censé être l'appelant lui-même (imposé par
  // les rules, pas vérifié applicativement, voir plus haut).
  const privateSnapshot = await get(privateRef(code, killerUid))
  const killerPrivate = privateSnapshot.exists() ? privateSnapshot.val() : null
  const victimUid = killerPrivate?.targetUid
  if (!victimUid) throw failure('PLAYER_NOT_FOUND', 'Cible introuvable pour ce joueur.')

  // Deux courses possibles ici, avec deux issues différentes :
  // - deux déclarations sur la même cible : abandon local de l'update
  //   function ci-dessus (`current !== null`), `result.committed === false`,
  //   déjà géré plus bas par CLAIM_ALREADY_PENDING.
  // - la cible du killer change entre-temps (ex. le claim que CE killer avait
  //   lui-même déclaré plus tôt vient d'être confirmé, lui donnant une
  //   nouvelle cible) : la règle claims/$victimUid revérifie en direct, au
  //   moment du commit, que private/{code}/{auth.uid}/targetUid === $victimUid
  //   — si ça ne tient plus, elle refuse l'écriture, ce qui fait *rejeter*
  //   runTransaction plutôt que résoudre committed:false. `victimUid` déclaré
  //   ici n'est alors plus réellement la cible du killer, exactement le cas
  //   que `PLAYER_NOT_FOUND` modélise déjà juste au-dessus (cible introuvable
  //   pour ce joueur) — on y remappe plutôt que de laisser fuiter l'erreur
  //   Firebase brute.
  let result
  try {
    result = await runTransaction(ref(db, `rooms/${code}/claims/${victimUid}`), (current) => {
      if (current !== null) return undefined
      return {
        killerUid,
        missionId: killerPrivate.missionId,
        status: 'pending',
        declaredAt: Date.now(),
      }
    })
  } catch (err) {
    if (err.code === 'PERMISSION_DENIED') {
      throw failure('PLAYER_NOT_FOUND', 'Cible introuvable pour ce joueur.')
    }
    throw err
  }
  if (!result.committed) {
    throw failure('CLAIM_ALREADY_PENDING', 'Un kill est déjà en attente de confirmation sur cette cible.')
  }
}

export async function confirmKill({ code, victimUid }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

  const claim = room.claims?.[victimUid]
  if (!claim || claim.status !== 'pending') {
    throw failure('NO_PENDING_CLAIM', 'Aucun kill en attente de confirmation pour ce joueur.')
  }
  const { killerUid } = claim

  // Seule course possible : deux confirmations concurrentes du même claim.
  // Transaction bornée à claims/{victimUid} : si toujours 'pending', on la
  // "consomme" en la supprimant atomiquement — ça réclame exclusivement le
  // droit de traiter cette confirmation avant que le multi-chemin ci-dessous
  // ne s'exécute. Pas de trou TOCTOU : personne d'autre ne peut plus
  // consommer ce même claim une fois cette transaction validée.
  const result = await runTransaction(ref(db, `rooms/${code}/claims/${victimUid}`), (current) => {
    if (!current || current.status !== 'pending') return undefined
    return null
  })
  if (!result.committed) {
    throw failure('NO_PENDING_CLAIM', 'Aucun kill en attente de confirmation pour ce joueur.')
  }

  // targetUid/missionId de la victime vivent sous private/{code}/{victimUid}
  // — lisibles ici car victimUid est censé être l'appelant lui-même (imposé
  // par les rules : seul auth.uid === $uid peut lire son propre private/).
  const victimPrivateSnapshot = await get(privateRef(code, victimUid))
  const victimPrivate = victimPrivateSnapshot.exists()
    ? victimPrivateSnapshot.val()
    : { targetUid: null, missionId: null }

  // Même logique que applyKillConfirmation (game/claims.js), portée sur les
  // nouveaux chemins : le killer hérite littéralement et sans condition de
  // la cible/mission pré-mort de la victime ; game over si cette cible
  // pré-mort était le killer lui-même.
  const gameOver = victimPrivate.targetUid === killerUid

  const updates = {
    [`rooms/${code}/players/${victimUid}/alive`]: false,
    [`private/${code}/${victimUid}/targetUid`]: null,
    [`private/${code}/${victimUid}/missionId`]: null,
    [`private/${code}/${killerUid}/targetUid`]: gameOver ? null : victimPrivate.targetUid,
    [`private/${code}/${killerUid}/missionId`]: gameOver ? null : victimPrivate.missionId,
  }

  // Purge des claims orphelins : tout claim où la victime maintenant morte
  // était elle-même killerUid (un kill qu'elle avait déclaré avant de mourir,
  // maintenant invalide). Basé sur l'instantané lu en tête de fonction — une
  // fenêtre de course étroite et déjà assumée existe ici, comme documenté au
  // plan pour ce lot.
  for (const [otherVictimUid, otherClaim] of Object.entries(room.claims ?? {})) {
    if (otherVictimUid === victimUid) continue // déjà consommé par la transaction ci-dessus
    if (otherClaim.killerUid === victimUid) {
      updates[`rooms/${code}/claims/${otherVictimUid}`] = null
    }
  }

  // `winnerUid`.validate ne dépend plus de `status` précisément pour cette
  // raison : au sein d'un même update() multi-chemin, un root.child(autre
  // chemin du même batch) ne voit pas la nouvelle valeur de ce chemin frère
  // en cours d'écriture (contrairement à newData.child(x) sur un seul
  // set()/runTransaction()). Écrire status puis winnerUid en deux appels
  // séparés évitait l'erreur de validation mais laissait une fenêtre où
  // tous les joueurs voyaient brièvement "?  a gagné la partie" (status
  // déjà 'finished', winnerUid pas encore arrivé) — un vrai défaut visible
  // à chaque fin de partie, pas juste une fenêtre de déconnexion rare.
  // deriveViewState.js ne bascule vers l'écran de fin que sur status ===
  // 'finished' (jamais sur winnerUid seul), donc relâcher cette contrainte
  // ne permet pas d'afficher un faux gagnant en cours de partie.
  if (gameOver) {
    updates[`rooms/${code}/status`] = 'finished'
    updates[`rooms/${code}/winnerUid`] = killerUid
  }

  await update(ref(db), updates)

  // Journal des kills : écriture séparée, best-effort, volontairement APRÈS
  // le update() critique ci-dessus, jamais fusionnée dedans. Au sein d'un
  // même update() multi-chemin, un root.child(autre chemin du même batch) ne
  // voit pas la nouvelle valeur de ce chemin frère en cours d'écriture (même
  // quirk que documenté juste au-dessus pour winnerUid/status) — donc le
  // check `.../alive === false` de la règle kills/$victimUid verrait encore
  // `true` si cette écriture était bundlée avec celle qui vient justement de
  // passer alive à false, et ferait échouer TOUT le update() à chaque
  // confirmation, pas seulement sous attaque. En la séparant, un échec ici
  // (règle violée, réseau) dégrade seulement le résumé de fin de partie —
  // jamais la confirmation du kill elle-même, déjà actée ci-dessus.
  // `confirmedAt` utilise serverTimestamp() (pas Date.now()) car c'est le
  // seul horodatage du projet comparé, pour un tri affiché, entre des valeurs
  // écrites par les appareils de joueurs différents (chaque victime écrit sa
  // propre entrée) — voir NOTES.md pour le détail de cette exception.
  try {
    await set(ref(db, `rooms/${code}/kills/${victimUid}`), {
      killerUid,
      victimUid,
      missionId: claim.missionId,
      confirmedAt: serverTimestamp(),
    })
  } catch (err) {
    console.error("confirmKill : échec de l'écriture du journal des kills (non bloquant) :", err)
  }
}

export async function refuseDeath({ code, victimUid }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

  const claim = room.claims?.[victimUid]
  if (!claim || claim.status !== 'pending') {
    throw failure('NO_PENDING_CLAIM', 'Aucun kill en attente de confirmation pour ce joueur.')
  }
  if (room.players?.[victimUid]?.deathRefusalUsed === true) {
    throw failure('DEATH_REFUSAL_ALREADY_USED', 'Tu as déjà utilisé ton unique refus.')
  }

  // Le tueur garde sa cible mais reçoit une mission fraîche : le refus
  // signifie souvent que la mission a été mal exécutée. Même tirage que la
  // version locale (missions.js#pickReplacementMissionId), jamais dupliqué.
  // Pas besoin de lire le private/ du tueur (illisible pour la victime de
  // toute façon) : sa cible est forcément victimUid (la règle claims l'exige
  // à la déclaration) et sa mission actuelle est claim.missionId, copiée de
  // son private/ par declareKill au moment de déclarer. Ce n'est pas un
  // invariant de construction : sa mission peut changer sans que sa cible
  // change (un refus précédent, justement). Ça tient parce que declareKill
  // lit le private/ du tueur au moment même de déclarer, donc après tout
  // retirage antérieur. Vérifié en live sur une redéclaration synchrone dès
  // la disparition du claim : le client du tueur reçoit la suppression du
  // claim (rooms/) environ 0,2 ms avant la nouvelle mission (private/), mais
  // le get() asynchrone de declareKill ne résout qu'après, et le claim porte
  // toujours la nouvelle mission (10/10). Peut valoir l'ancienne mission si
  // le pool est épuisé : le refus n'échoue jamais faute de missions.
  const newKillerMissionId = pickReplacementMissionId(resolveRoomMissionPool(room, claim.missionId), {
    currentMissionId: claim.missionId,
    excludedAuthorUids: [claim.killerUid, victimUid],
  })

  // Même logique qu'applyDeathRefusal (game/claims.js), portée sur les
  // chemins RTDB. Pas de transaction, contrairement à confirmKill : un seul
  // update() multi-chemin suffit à rendre le refus exclusif, parce que la
  // branche « suppression » de la règle claims/$victimUid exige
  // data.exists(). Si le claim a déjà disparu côté serveur (confirmé depuis
  // un autre onglet, purgé parce que le tueur est mort entre-temps), la
  // suppression est refusée et TOUT l'update avec elle — jamais de refus
  // consommé pour rien, ni de claim supprimé sans consommer le refus.
  // Vérifié en live, course refus/confirmation comprise, par
  // test-lot6-death-refusal.mjs. Pas de runTransaction() non plus, donc pas
  // d'exposition au piège du cache froid du SDK (voir NOTES.md).
  //
  // Le même update() dépose aussi le signal « ta cible a refusé » dans le
  // private/ du tueur de CE claim (lisible par lui seul) : c'est lui, et
  // uniquement lui, qui doit apprendre le refus, et seulement après sa
  // propre tentative (gameView.js en dérive l'affichage). Cette écriture ne
  // peut PAS être séparée, pour la raison inverse du journal des kills de
  // confirmKill : la règle refusedByUid lit le claim via root.child(), qui
  // voit l'état d'avant l'écriture — le claim existe encore dans ce même
  // update(), mais aurait déjà disparu pour une écriture faite après coup.
  // La règle exige aussi, via newData remonté jusqu'à la racine, que
  // deathRefusalUsed passe à true dans cette même écriture : le signal ne
  // peut pas être forgé seul sans dépenser le vrai refus. En prime, si le
  // claim a changé de tueur entre la lecture ci-dessus et ce commit, le
  // killerUid écrit ici ne correspond plus et tout l'update est rejeté.
  //
  // La nouvelle mission du tueur part dans ce même update(). Aucune règle ne
  // lit private/*/missionId, donc rien n'impose l'ordre, mais le regroupement
  // donne l'atomicité : un refus rejeté (claim disparu, tueur changé) ne
  // touche jamais la mission, et un refus accepté la change toujours. La
  // règle private/$uid (écriture ouverte aux membres de la room) l'autorise
  // déjà. Contrepartie assumée, voir NOTES.md : c'est le client de la
  // victime qui tire la mission que le tueur utilisera contre elle.
  try {
    await update(ref(db), {
      [`rooms/${code}/claims/${victimUid}`]: null,
      [`rooms/${code}/players/${victimUid}/deathRefusalUsed`]: true,
      [`private/${code}/${claim.killerUid}/refusedByUid`]: victimUid,
      [`private/${code}/${claim.killerUid}/missionId`]: newKillerMissionId,
    })
  } catch (err) {
    // Les pré-checks ci-dessus lisent un instantané qui peut être dépassé au
    // moment du commit. Le refus plausible sur ce chemin est le claim déjà
    // disparu (voir plus haut) ; le refus déjà consommé ne peut pas en être
    // la cause, la règle acceptant de réécrire `true` sur `true`. Même
    // remappage que joinRoom/declareKill plutôt que de laisser fuiter
    // l'erreur Firebase brute jusqu'à l'UI.
    if (err.code === 'PERMISSION_DENIED') {
      throw failure('NO_PENDING_CLAIM', 'Aucun kill en attente de confirmation pour ce joueur.')
    }
    throw err
  }
}

export async function cancelKill({ code, killerUid }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

  // Recherche par killerUid dans room.claims plutôt que via private/{code}/
  // {killerUid}/targetUid : c'est le claim lui-même qu'on retire, pas la
  // cible courante. Un tueur n'a jamais plus d'un claim en attente, puisque
  // sa cible ne change qu'en consommant justement ce claim (confirmKill).
  const pending = Object.entries(room.claims ?? {}).find(
    ([, claim]) => claim.killerUid === killerUid && claim.status === 'pending'
  )
  if (!pending) {
    throw failure('NO_PENDING_CLAIM', 'Aucune accusation en attente : ta cible a peut-être déjà répondu.')
  }
  const [victimUid] = pending

  // Rien d'autre à écrire : pas de kills (jamais écrit avant confirmKill),
  // pas de deathRefusalUsed (la victime n'a rien fait), et refusedByUid est
  // volontairement conservé — si la cible avait déjà refusé ce tueur, la
  // mention de gameView.js réapparaît après l'annulation, et elle reste vraie.
  //
  // Pas de transaction, même raisonnement que refuseDeath : la branche
  // « suppression » de la règle claims/$victimUid exige data.exists() et
  // relit le killerUid STOCKÉ. Si la victime a confirmé ou refusé entre-temps,
  // ou si le claim appartient désormais à un autre tueur (celui-ci est mort,
  // son héritier a redéclaré), l'écriture est rejetée. Face à la transaction
  // de confirmKill, un seul gagnant aussi : si l'annulation passe d'abord, la
  // transaction est réexécutée sur null et abandonne d'elle-même. Vérifié en
  // live, dans les deux ordres, par test-lot7-cancel-kill.mjs.
  try {
    await update(ref(db), { [`rooms/${code}/claims/${victimUid}`]: null })
  } catch (err) {
    if (err.code === 'PERMISSION_DENIED') {
      throw failure('NO_PENDING_CLAIM', 'Aucune accusation en attente : ta cible a peut-être déjà répondu.')
    }
    throw err
  }
}
