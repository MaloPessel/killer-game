import { ref, runTransaction, get, onValue, set, update } from 'firebase/database'
import { db } from '../firebase/app.js'
import { getPlayerUid } from '../identity/identity.js'
import { buildInitialAssignments } from '../game/assignment.js'
import { resolveMissionPool } from '../game/missions.js'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // sans 0/O/1/I
export const MIN_PLAYERS_TO_START = 3
export const MAX_MISSION_TEXT_LENGTH = 200

function failure(code, message) {
  const error = new Error(message)
  error.code = code
  return error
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

// Lot 2 : createRoom/joinRoom/getRoom/subscribeToRoom uniquement. Le reste
// est stubé le temps des lots suivants — voir le plan Firebase pour le
// découpage exact.
function notImplemented(name) {
  return async () => {
    throw failure('NOT_IMPLEMENTED', `${name} n'est pas encore implémenté côté Firebase (lot à venir).`)
  }
}

export async function createRoom({ uid, pseudo }) {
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
  await runTransaction(ref(db, `rooms/${code}/players/${uid}`), (current) => {
    if (current !== null) return undefined
    return { pseudo, alive: true, joinedAt: Date.now() }
  })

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

  getPlayerUid().then((uid) => {
    if (cancelled) return
    myUid = uid
    unsubscribePrivate = onValue(privateRef(code, uid), (snapshot) => {
      latestPrivate = snapshot.exists() ? snapshot.val() : null
      emit()
    })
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
  await set(ref(db, `rooms/${code}/customMissions/${missionId}`), {
    id: missionId,
    text: trimmed,
    authorUid: uid,
    createdAt: Date.now(),
  })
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

  const missionPool = resolveMissionPool(missionMode, Object.values(room.customMissions ?? {}))
  if (missionPool.length === 0) {
    throw failure('NO_MISSIONS_AVAILABLE', 'Aucune mission disponible pour ce mode.')
  }

  // buildInitialAssignments est pure/sans I/O (game/assignment.js), réutilisée
  // telle quelle. Calculée sur l'instantané déjà lu ; une jointure qui se
  // glisserait dans la toute petite fenêtre avant la transaction ci-dessous
  // resterait sans cible assignée — même classe de risque que documentée au
  // plan pour ce lot (pas de couche de réconciliation serveur), pas traitée.
  const assignments = buildInitialAssignments(room.players, missionPool)

  // Seule partie sensible à la concurrence : un double-démarrage (double-clic
  // hôte, ou deux appels qui se chevauchent). Bornée à la seule feuille
  // `status`, toujours publique — les écritures privées qui suivent n'ont pas
  // besoin d'être dans la même transaction (voir plan Firebase §3 : c'est un
  // écrasement inconditionnel, private/{code}/{uid} n'existe encore pour
  // personne à ce stade de la vie de la room).
  const result = await runTransaction(ref(db, `rooms/${code}/status`), (current) => {
    if (current !== 'lobby') return undefined
    return 'playing'
  })
  if (!result.committed) {
    throw failure('ROOM_NOT_IN_LOBBY', "La partie n'est plus en lobby.")
  }

  const updates = { [`rooms/${code}/startedAt`]: Date.now() }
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

  // Seule course possible : deux déclarations sur la même cible. Bornée à
  // cette feuille claims/{victimUid} uniquement.
  const result = await runTransaction(ref(db, `rooms/${code}/claims/${victimUid}`), (current) => {
    if (current !== null) return undefined
    return {
      killerUid,
      missionId: killerPrivate.missionId,
      status: 'pending',
      declaredAt: Date.now(),
    }
  })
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
}
