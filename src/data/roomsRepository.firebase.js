import { ref, runTransaction, get, onValue, set, update, serverTimestamp } from 'firebase/database'
import { db, appCheck } from '../firebase/app.js'
import { getPlayerUid } from '../identity/identity.js'
import { buildInitialAssignments } from '../game/assignment.js'
import { resolveMissionPool, resolveRoomMissionPool, pickReplacementMissionId } from '../game/missions.js'
import { findPendingClaimByKiller } from '../game/claims.js'
import { isRoomExpired, roomExpiredError } from '../game/retention.js'
import {
  generateRoomCode,
  isValidRoomCode,
  customMissionId,
  nextFreeCustomMissionIndex,
  customMissionIdsByAuthor,
  MAX_PLAYERS,
  MAX_CUSTOM_MISSIONS_PER_PLAYER,
  ROOM_CREATION_COOLDOWN_MS,
  MAX_MISSION_TEXT_LENGTH,
  normalizeMissionText,
  assertOwnLobbyMission,
} from '../game/lobby.js'

export const MIN_PLAYERS_TO_START = 3
export const MAX_PSEUDO_LENGTH = 40
export { MAX_PLAYERS, MAX_CUSTOM_MISSIONS_PER_PLAYER, MAX_MISSION_TEXT_LENGTH }

// Nouvelles tentatives après un rejet des règles qui peut venir d'une course
// (code déjà pris, compteur lu périmé) plutôt que d'un vrai refus.
const MAX_CREATE_ATTEMPTS = 5
const MAX_COUNTER_ATTEMPTS = 3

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

// Un non-membre ne distingue pas une room inexistante, une partie lancée,
// une room gelée (plus de 30 jours) et une room qui ne le concerne pas : les
// règles lui refusent tout, sauf playerCount pendant le lobby. Un seul
// message pour tous ces cas.
function roomUnavailable() {
  return failure('ROOM_UNAVAILABLE', 'Code invalide, partie déjà lancée ou expirée.')
}

function kickedFromRoom() {
  return failure('KICKED', 'L’hôte t’a retiré de cette partie.')
}

// Un refus des règles, sous ses deux formes : rejet d'écriture (code
// PERMISSION_DENIED) et rejet de lecture par get() (message seul).
function isPermissionDenied(err) {
  return err?.code === 'PERMISSION_DENIED' || /permission[_ ]denied/i.test(String(err?.message ?? ''))
}

// Heure du serveur, via le décalage que le SDK mesure à la connexion : le
// délai entre deux créations est vérifié par les règles avec `now`, donc
// l'horloge du téléphone (parfois décalée) ne doit pas servir à l'annoncer.
//
// Le callback peut tomber de façon synchrone, pendant l'appel à onValue,
// quand la valeur est déjà en cache : on ne se désabonne donc qu'après.
function serverNow() {
  return new Promise((resolve) => {
    let unsubscribe = null
    let settled = false
    unsubscribe = onValue(ref(db, '.info/serverTimeOffset'), (snapshot) => {
      if (settled) return
      settled = true
      resolve(Date.now() + (snapshot.val() ?? 0))
      if (unsubscribe) unsubscribe()
    })
    if (settled) unsubscribe()
  })
}

// Room gelée (plus de 30 jours, voir game/retention.js) : les règles
// rejetteraient l'écriture, mais avec un PERMISSION_DENIED que chaque
// fonction traduit à sa façon (« accusation disparue »…). Vérifié avant,
// sur l'heure du serveur, pour un message qui dit la vraie raison.
async function assertRoomNotExpired(room) {
  if (room && isRoomExpired(room, await serverNow())) throw roomExpiredError()
}

/**
 * Décalage entre l'horloge locale et celle du serveur (`.info/serverTimeOffset`,
 * mesuré par le SDK à la connexion) : `callback(ms)` dès l'abonnement puis à
 * chaque changement. Sert aux écrans pour savoir, sur l'heure du serveur,
 * quand une room passe ses 30 jours. Rend la fonction de désabonnement.
 */
export function subscribeToServerTimeOffset(callback) {
  return onValue(ref(db, '.info/serverTimeOffset'), (snapshot) => callback(snapshot.val() ?? 0))
}

async function assertRoomCreationAllowed(uid) {
  const snapshot = await get(ref(db, `users/${uid}/lastRoomAt`))
  if (!snapshot.exists()) return
  const remainingMs = snapshot.val() + ROOM_CREATION_COOLDOWN_MS - (await serverNow())
  if (remainingMs > 0) {
    const seconds = Math.ceil(remainingMs / 1000)
    throw failure(
      'ROOM_CREATION_TOO_SOON',
      `Tu viens de créer une partie. Attends encore ${seconds}\u00a0s avant d’en créer une autre.`,
    )
  }
}

function roomRef(code) {
  return ref(db, `rooms/${code}`)
}

function privateRef(code, uid) {
  return ref(db, `private/${code}/${uid}`)
}

export async function createRoom({ uid, pseudo }) {
  assertValidPseudo(pseudo)
  await assertRoomCreationAllowed(uid)

  // Plus de runTransaction() sur rooms/{code} : une transaction doit lire le
  // nœud, et la lecture d'une room est réservée à ses membres, donc refusée
  // pour un code encore libre. Un seul update() pose la room et lastRoomAt
  // ensemble, ce que la règle de création exige (délai de 30 s par joueur).
  // L'exclusivité vient de la règle (`!data.exists()`) : si le code est déjà
  // pris, tout l'update() est rejeté, et on en tire un autre. Un rejet peut
  // aussi venir du délai (une création depuis un autre onglet entre-temps) :
  // assertRoomCreationAllowed le distingue après coup.
  for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt++) {
    const code = generateRoomCode()
    try {
      await update(ref(db), {
        [`rooms/${code}`]: {
          code,
          hostUid: uid,
          status: 'lobby',
          createdAt: serverTimestamp(),
          playerCount: 1,
          players: {
            [uid]: { pseudo, alive: true, joinedAt: serverTimestamp() },
          },
        },
        [`users/${uid}/lastRoomAt`]: serverTimestamp(),
      })
      return { code }
    } catch (err) {
      if (!isPermissionDenied(err)) throw err
      await assertRoomCreationAllowed(uid)
    }
  }
  throw failure('ROOM_CREATION_FAILED', 'Impossible de créer la partie pour l’instant. Réessaie dans un instant.')
}

// Lit le compteur d'un lobby, seul champ qu'un non-membre a le droit de lire
// (et seulement pendant le lobby) : refusé ou absent, c'est que le code est
// faux ou que la partie a commencé.
async function readLobbyPlayerCount(code) {
  let snapshot
  try {
    snapshot = await get(ref(db, `rooms/${code}/playerCount`))
  } catch (err) {
    if (isPermissionDenied(err)) throw roomUnavailable()
    throw err
  }
  if (typeof snapshot.val() !== 'number') throw roomUnavailable()
  return snapshot.val()
}

export async function joinRoom({ uid, pseudo, code }) {
  assertValidPseudo(pseudo)
  if (!isValidRoomCode(code)) throw roomUnavailable()

  // Seule lecture possible avant d'être membre : sa propre entrée, lisible
  // par soi seul (null si on n'est pas membre, que la room existe ou non).
  // Déjà membre : rien à écrire, le pseudo n'est pas mis à jour sur un
  // rejoin (même comportement qu'avant).
  const own = await get(ref(db, `rooms/${code}/players/${uid}`))
  if (own.exists()) return { code }

  // Le compteur lu peut être périmé au moment d'écrire (une autre
  // inscription entre-temps) : la règle exige exactement l'ancienne valeur
  // + 1, donc l'écriture est rejetée, et on relit. Après quelques essais, ou
  // si la partie a démarré entre-temps, on abandonne avec le message unique.
  for (let attempt = 0; attempt < MAX_COUNTER_ATTEMPTS; attempt++) {
    const count = await readLobbyPlayerCount(code)
    if (count >= MAX_PLAYERS) {
      throw failure('ROOM_FULL', `La partie est complète (${MAX_PLAYERS}\u00a0joueurs maximum).`)
    }
    try {
      await update(ref(db), {
        [`rooms/${code}/players/${uid}`]: { pseudo, alive: true, joinedAt: serverTimestamp() },
        [`rooms/${code}/playerCount`]: count + 1,
      })
      return { code }
    } catch (err) {
      if (!isPermissionDenied(err)) throw err
      // Un joueur expulsé est refusé par les règles comme un compteur
      // périmé. Son bannissement est lisible par lui seul : le lire donne la
      // vraie raison, sans un aller-retour de plus pour les autres joueurs.
      if (await isKickedFrom({ code, uid })) throw kickedFromRoom()
    }
  }
  throw roomUnavailable()
}

// Retire un joueur du lobby : lui-même (leaveRoom) ou par l'hôte
// (kickPlayer). Même écriture dans les deux cas : son entrée, ses missions
// personnalisées, et le compteur à -1, qui doit valoir exactement l'ancienne
// valeur - 1 (sinon rejet, relecture, nouvel essai, comme joinRoom).
//
// `room` : la room déjà lue par l'appelant, utilisée pour le premier essai ;
// les essais suivants relisent.
async function removePlayerFromLobby({ code, room: initialRoom, actorUid, playerUid }) {
  for (let attempt = 0; attempt < MAX_COUNTER_ATTEMPTS; attempt++) {
    const room = attempt === 0 ? initialRoom : await getRoom(code)
    // Room devenue illisible : le joueur qui part n'en fait déjà plus partie.
    if (!room) {
      if (actorUid === playerUid) return
      throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
    }
    if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', 'La partie n’est plus en lobby.')
    if (!room.players?.[playerUid]) return

    const updates = {
      [`rooms/${code}/players/${playerUid}`]: null,
      [`rooms/${code}/playerCount`]: room.playerCount - 1,
    }
    // Pour un retrait par l'hôte, la règle de playerCount exige que
    // lastKickedUid nomme, dans la même écriture, le joueur qui disparaît :
    // sans ça, rien ne relierait le décrément de l'hôte à un vrai départ.
    // Le même retrait le bannit (kicked/{uid}) : la règle d'inscription
    // refuse ensuite cet uid, et celle de players/ exige ce bannissement pour
    // tout retrait fait par l'hôte. Un joueur parti de lui-même, lui, peut
    // revenir.
    if (actorUid !== playerUid) {
      updates[`rooms/${code}/lastKickedUid`] = playerUid
      updates[`rooms/${code}/kicked/${playerUid}`] = true
    }
    for (const missionId of customMissionIdsByAuthor(room.customMissions, playerUid)) {
      updates[`rooms/${code}/customMissions/${missionId}`] = null
    }
    try {
      await update(ref(db), updates)
      return
    } catch (err) {
      if (!isPermissionDenied(err)) throw err
    }
  }
  throw failure('PLAYER_REMOVAL_FAILED', 'Le changement n’a pas pu être enregistré. Réessaie dans un instant.')
}

/**
 * Vrai si l'hôte a retiré ce joueur de la room (rooms/{code}/kicked/{uid},
 * lisible par le joueur concerné seulement). Faux pour une room inexistante.
 */
export async function isKickedFrom({ code, uid }) {
  try {
    return (await get(ref(db, `rooms/${code}/kicked/${uid}`))).val() === true
  } catch (err) {
    if (isPermissionDenied(err)) return false
    throw err
  }
}

/**
 * Rouvre le lobby après un lancement interrompu : l'hôte a perdu le réseau
 * ou fermé son onglet entre la phase 1 de startGame ('lobby' → 'starting')
 * et la phase 2 (attributions + 'playing'). Rien n'a été attribué, la phase 2
 * étant une seule écriture tout ou rien, donc le retour en 'lobby' est sans
 * perte. La règle de status ne l'accepte que de l'hôte et que depuis
 * 'starting' : si la phase 2 a fini par arriver entre-temps, l'écriture est
 * rejetée et la partie est bel et bien lancée.
 */
export async function reopenLobby({ uid, code }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  await assertRoomNotExpired(room)
  if (room.hostUid !== uid) throw failure('NOT_HOST', 'Seul l’hôte peut rouvrir le lobby.')
  if (room.status === 'lobby') return
  if (room.status !== 'starting') throw failure('ROOM_ALREADY_STARTED', 'La partie a déjà commencé.')
  try {
    await set(ref(db, `rooms/${code}/status`), 'lobby')
  } catch (err) {
    if (!isPermissionDenied(err)) throw err
    throw failure('ROOM_ALREADY_STARTED', 'La partie a déjà commencé.')
  }
}

/**
 * État de la connexion au serveur, tel que le SDK le voit
 * (`.info/connected`). `callback(true | false)` à chaque changement, la
 * première fois dès l'abonnement. Faux au départ, tant que la première
 * connexion n'est pas établie. Rend la fonction de désabonnement.
 */
export function subscribeToConnection(callback) {
  return onValue(ref(db, '.info/connected'), (snapshot) => callback(snapshot.val() === true))
}

/**
 * App Check est-il actif dans ce build (clé reCAPTCHA présente, voir
 * firebase/appCheck.js) ? Les écrans affichent alors la mention reCAPTCHA
 * que Google exige quand son badge est masqué (screens/recaptchaNotice.js).
 */
export function isAppCheckActive() {
  return appCheck !== null
}

export async function leaveRoom({ uid, code }) {
  const room = await getRoom(code)
  if (!room) return
  await assertRoomNotExpired(room)
  if (room.hostUid === uid) {
    throw failure('HOST_CANNOT_LEAVE', 'L’hôte ne peut pas quitter sa propre partie.')
  }
  await removePlayerFromLobby({ code, room, actorUid: uid, playerUid: uid })
}

export async function kickPlayer({ uid, code, playerUid }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  await assertRoomNotExpired(room)
  if (room.hostUid !== uid) throw failure('NOT_HOST', 'Seul l’hôte peut retirer un joueur.')
  if (playerUid === uid) throw failure('HOST_CANNOT_LEAVE', 'L’hôte ne peut pas quitter sa propre partie.')
  await removePlayerFromLobby({ code, room, actorUid: uid, playerUid })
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

// null aussi quand la lecture est refusée : pour un non-membre (jamais
// inscrit, parti, retiré par l'hôte), une room illisible et une room
// inexistante, c'est la même chose.
export async function getRoom(code) {
  let snapshot
  try {
    snapshot = await get(roomRef(code))
  } catch (err) {
    if (isPermissionDenied(err)) return null
    throw err
  }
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
//
// `onError` reçoit le refus de lecture, que le SDK signale en annulant le
// listener : le joueur n'est pas (ou plus) membre de la room. Après une
// annulation, le listener ne livre plus rien.
export function subscribeToRoom(code, callback, onError = () => {}) {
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

  const unsubscribeRoom = onValue(
    roomRef(code),
    (snapshot) => {
      latestRoom = snapshot.exists() ? normalizeRoom(snapshot.val()) : null
      emit()
    },
    (err) => {
      if (!cancelled) onError(err)
    },
  )

  getPlayerUid()
    .then((uid) => {
      if (cancelled) return
      myUid = uid
      unsubscribePrivate = onValue(
        privateRef(code, uid),
        (snapshot) => {
          latestPrivate = snapshot.exists() ? snapshot.val() : null
          emit()
        },
        // Lisible par son propriétaire en toutes circonstances : un refus ici
        // serait une incohérence, journalisée sans couper la room.
        (err) => console.error('subscribeToRoom : lecture de private/ refusée :', err),
      )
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
      console.error('subscribeToRoom: échec de getPlayerUid() pour le listener privé :', err)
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
  await assertRoomNotExpired(room)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n’est plus en lobby.")
  if (!room.players?.[uid]) throw failure('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette room.')

  const trimmed = normalizeMissionText(text)

  // Clé `{uid}_{index}` (index 0 à 4) : la règle n'accepte que ces cinq
  // clés pour leur auteur, ce qui plafonne les missions par joueur. Deux
  // envois simultanés du même joueur (deux onglets) visent le même index :
  // le second est rejeté par `!data.exists()` et passe à l'index suivant.
  // Pas de relecture pour choisir cet index : avec le listener de la room
  // ouvert, getRoom() répond depuis le cache, qui peut ne pas encore
  // contenir la mission de l'autre onglet (voir NOTES.md, second piège du
  // SDK). La relecture ne sert qu'à expliquer un refus.
  let index = nextFreeCustomMissionIndex(room.customMissions, uid)
  while (index !== null) {
    const missionId = customMissionId(uid, index)
    try {
      await set(ref(db, `rooms/${code}/customMissions/${missionId}`), {
        id: missionId,
        text: trimmed,
        authorUid: uid,
        createdAt: Date.now(),
      })
      return
    } catch (err) {
      if (!isPermissionDenied(err)) throw err
      // Refus plausibles : la partie a démarré entre-temps (la règle exige
      // status === 'lobby'), le joueur a été retiré du lobby, ou l'index
      // vient d'être pris depuis un autre onglet.
      const current = await getRoom(code)
      if (!current) throw failure('PLAYER_NOT_FOUND', 'Tu ne fais plus partie de cette partie.')
      if (current.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', 'La partie n’est plus en lobby.')
      index = nextFreeCustomMissionIndex(current.customMissions, uid, index + 1)
    }
  }
  throw failure(
    'TOO_MANY_MISSIONS',
    `Tu as déjà proposé ${MAX_CUSTOM_MISSIONS_PER_PLAYER}\u00a0missions, le maximum.`,
  )
}

// Missions personnalisées : seul leur auteur les voit à l'écran, les
// modifie et les supprime, pendant le lobby (assertOwnLobbyMission). « À
// l'écran » seulement : les règles laissent tout membre lire customMissions
// en entier (limitation n°3 de NOTES.md), c'est lobbyView.js qui n'affiche
// aux autres que le nombre. L'hôte ne supprime les missions d'un joueur
// qu'en l'expulsant (removePlayerFromLobby).
export async function updateCustomMission({ uid, code, missionId, text }) {
  const trimmed = normalizeMissionText(text)
  const room = await getRoom(code)
  await assertRoomNotExpired(room)
  assertOwnLobbyMission(room, { uid, code, missionId })
  try {
    // Le texte seul : id, auteur et date de création ne bougent pas.
    await set(ref(db, `rooms/${code}/customMissions/${missionId}/text`), trimmed)
  } catch (err) {
    if (!isPermissionDenied(err)) throw err
    // Refus du serveur : on relit pour en donner la vraie raison (partie
    // lancée, mission supprimée depuis un autre onglet, joueur retiré),
    // plutôt qu'un « plus en lobby » systématique.
    assertOwnLobbyMission(await getRoom(code), { uid, code, missionId })
    throw err
  }
}

export async function deleteCustomMission({ uid, code, missionId }) {
  const room = await getRoom(code)
  // Déjà supprimée (autre onglet) : rien à faire.
  if (room?.status === 'lobby' && !room.customMissions?.[missionId]) return
  await assertRoomNotExpired(room)
  assertOwnLobbyMission(room, { uid, code, missionId })
  try {
    await set(ref(db, `rooms/${code}/customMissions/${missionId}`), null)
  } catch (err) {
    if (!isPermissionDenied(err)) throw err
    const latest = await getRoom(code)
    if (latest?.status === 'lobby' && !latest.customMissions?.[missionId]) return
    assertOwnLobbyMission(latest, { uid, code, missionId })
    throw err
  }
}

export async function startGame({ uid, code, missionMode = 'fixed' }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  await assertRoomNotExpired(room)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n’est plus en lobby.")
  if (room.hostUid !== uid) throw failure('NOT_HOST', "Seul l’hôte peut démarrer la partie.")

  const playerCount = Object.keys(room.players ?? {}).length
  if (playerCount < MIN_PLAYERS_TO_START) {
    throw failure('NOT_ENOUGH_PLAYERS', `Il faut au moins ${MIN_PLAYERS_TO_START} joueurs.`)
  }

  // Vérifié avant la transition ci-dessous : un échec ici laisse la room en
  // 'lobby', sans rien à défaire (depuis le lot 4, un 'starting' abandonné
  // peut être rouvert par l'hôte, voir reopenLobby, mais autant ne pas y
  // entrer pour rien). Basé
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
    throw failure('ROOM_NOT_IN_LOBBY', "La partie n’est plus en lobby.")
  }

  // Temps 2 — on relit `players` maintenant que plus personne ne peut y
  // ajouter d'entrée (garanti par la règle ci-dessus) : c'est cette lecture,
  // et non celle du tout début de fonction, qui sert de base aux assignations.
  const frozenRoom = await getRoom(code)
  // Le pool aussi est relu ici, et plus seulement celui d'avant la phase 1 :
  // la règle private/$uid/missionId exige désormais une mission existante,
  // et une mission supprimée juste avant le gel (son auteur quitte le lobby,
  // l'hôte la retire) ferait rejeter toute la phase 2, après que status est
  // déjà passé à 'starting', sans retour possible. Une fois 'starting'
  // atteint, plus aucune suppression n'est possible (règle de
  // customMissions : lobby uniquement), donc ce pool-ci est stable. S'il est
  // vide (mode 'custom' dont toutes les missions viennent de disparaître),
  // on retombe sur le catalogue plutôt que de laisser la room bloquée, et
  // missionMode enregistre ce mode réellement joué.
  let playedMode = missionMode
  let frozenPool = resolveMissionPool(playedMode, Object.values(frozenRoom.customMissions ?? {}))
  if (frozenPool.length === 0) {
    playedMode = 'fixed'
    frozenPool = resolveMissionPool(playedMode, [])
  }
  const assignments = buildInitialAssignments(frozenRoom.players, frozenPool)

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
  //
  // assignedCount : le nombre de joueurs réellement attribués. La règle de
  // status exige qu'il égale playerCount (figé depuis la phase 1) dans cette
  // même écriture. Elle rejette ainsi une phase 2 périmée, calculée avant une
  // réouverture du lobby et une nouvelle inscription, qui laisserait le
  // nouveau joueur sans cible (course ABA, revue de code du lot 4).
  const updates = {
    [`rooms/${code}/startedAt`]: Date.now(),
    [`rooms/${code}/assignedCount`]: Object.keys(assignments).length,
    [`rooms/${code}/status`]: 'playing',
    [`rooms/${code}/missionMode`]: playedMode,
  }
  for (const [playerUid, assignment] of Object.entries(assignments)) {
    updates[`private/${code}/${playerUid}/targetUid`] = assignment.targetUid
    updates[`private/${code}/${playerUid}/missionId`] = assignment.missionId
  }
  try {
    await update(ref(db), updates)
  } catch (err) {
    // Phase 2 rejetée (incohérence, ou lobby rouvert entre-temps depuis un
    // autre onglet) : on rend la room au lobby plutôt que de la laisser en
    // 'starting', où cet onglet, qui croit avoir lancé, n'afficherait jamais
    // la carte « Lancement interrompu ». Si elle n'est plus en 'starting',
    // la règle refuse et il n'y a rien à faire.
    await set(ref(db, `rooms/${code}/status`), 'lobby').catch(() => {})
    if (isPermissionDenied(err)) {
      throw failure('START_FAILED', 'Le lancement n’a pas abouti, la partie est revenue au lobby. Relance-la.')
    }
    throw err
  }
}

export async function declareKill({ code, killerUid }) {
  // Pas d'équivalent à assertActingAsCurrentPlayer ici : c'était un
  // garde-fou local uniquement (NOTES.md), jamais une vraie garantie. Les
  // rules le remplacent entièrement — la validate de claims/$victimUid
  // vérifie déjà que auth.uid est bien vivant et que private/{code}/
  // {auth.uid}/targetUid correspond exactement à la victime déclarée.
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  await assertRoomNotExpired(room)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")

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

// Une seule écriture, toute la confirmation ou rien (limitation n°5 de
// NOTES.md, spec appliquée au lot 3 de la sortie publique). Plus de
// transaction : l'exclusivité vient de la règle claims/$victimUid, dont la
// branche de suppression exige que le claim existe encore (`data.exists()`)
// et que la victime meure dans cette même écriture. Deux confirmations
// simultanées, une confirmation contre un refus ou contre une annulation :
// la seconde écriture trouve le claim déjà parti et est rejetée en entier.
//
// Le journal des kills part dans la même écriture : sa règle lit le claim
// d'avant l'écriture (root) pour vérifier le tueur et la mission, et
// l'état d'après (newData) pour vérifier la mort. Plus de fenêtre où la
// victime est morte sans ligne de journal, ni de journal falsifiable.
// Délais avant chaque nouvelle tentative : le temps que le listener livre
// l'état serveur qui a fait rejeter la précédente (claim à purger disparu).
// Croissants, pour une connexion mobile lente.
const CONFIRM_RETRY_DELAYS_MS = [300, 1000]
const CONFIRM_ATTEMPTS = CONFIRM_RETRY_DELAYS_MS.length + 1

export async function confirmKill({ code, victimUid }) {
  for (let attempt = 0; attempt < CONFIRM_ATTEMPTS; attempt++) {
    // Deux lectures indépendantes, servies par le cache des listeners.
    const [room, victimPrivateSnapshot] = await Promise.all([getRoom(code), get(privateRef(code, victimUid))])
    const claim = room?.claims?.[victimUid]
    // Au nouvel essai, le claim disparu prime sur tout le reste : si l'autre
    // onglet vient de confirmer le dernier kill, la partie est terminée, mais
    // la vraie raison du rejet est que ce claim n'existe plus.
    if (attempt > 0 && claim?.status !== 'pending') {
      throw failure('NO_PENDING_CLAIM', 'Cette accusation n’existe plus\u00a0: elle a été annulée, ou tu y as déjà répondu.')
    }
    if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
    await assertRoomNotExpired(room)
    if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")
    if (!claim || claim.status !== 'pending') {
      throw failure('NO_PENDING_CLAIM', 'Cette accusation n’existe plus\u00a0: elle a été annulée, ou tu y as déjà répondu.')
    }
    const { killerUid } = claim

    // targetUid/missionId de la victime : lisibles par elle seule, et
    // vérifiés par la règle (le tueur doit recevoir exactement ceux-là).
    const victimPrivate = victimPrivateSnapshot.exists()
      ? victimPrivateSnapshot.val()
      : { targetUid: null, missionId: null }

    // Même logique que applyKillConfirmation (game/claims.js) : le tueur
    // hérite littéralement de la cible et de la mission de la victime ; fin
    // de partie si cette cible était le tueur lui-même.
    const gameOver = victimPrivate.targetUid === killerUid

    const updates = {
      [`rooms/${code}/claims/${victimUid}`]: null,
      [`rooms/${code}/players/${victimUid}/alive`]: false,
      [`private/${code}/${victimUid}/targetUid`]: null,
      [`private/${code}/${victimUid}/missionId`]: null,
      [`private/${code}/${victimUid}/refusedByUid`]: null,
      [`private/${code}/${killerUid}/targetUid`]: gameOver ? null : victimPrivate.targetUid,
      [`private/${code}/${killerUid}/missionId`]: gameOver ? null : victimPrivate.missionId,
      [`rooms/${code}/kills/${victimUid}`]: {
        killerUid,
        victimUid,
        missionId: claim.missionId ?? null,
        // serverTimestamp() : seul horodatage comparé entre appareils (tri
        // du résumé de fin), et la règle exige l'heure du serveur.
        confirmedAt: serverTimestamp(),
      },
    }

    // Purge des claims que la victime avait elle-même déclarés, devenus sans
    // objet. Seulement ceux encore présents dans l'état lu : purger un claim
    // qui a déjà disparu fait rejeter toute l'écriture (mesuré, voir
    // tests/rules/game-flow.test.mjs), d'où la seconde tentative plus bas si
    // l'un d'eux disparaît entre cette lecture et l'écriture.
    for (const [otherVictimUid, otherClaim] of Object.entries(room.claims ?? {})) {
      if (otherVictimUid !== victimUid && otherClaim.killerUid === victimUid) {
        updates[`rooms/${code}/claims/${otherVictimUid}`] = null
      }
    }

    // Fin de partie dans la même écriture : la règle de status n'accepte
    // 'finished' que de la victime de ce claim, quand sa cible était son
    // tueur, et winnerUid seulement égal à ce tueur. Le signal de refus du
    // gagnant n'a plus d'objet.
    if (gameOver) {
      updates[`rooms/${code}/status`] = 'finished'
      updates[`rooms/${code}/winnerUid`] = killerUid
      updates[`private/${code}/${killerUid}/refusedByUid`] = null
    }

    try {
      await update(ref(db), updates)
      return
    } catch (err) {
      if (!isPermissionDenied(err)) throw err
      // Rejet : le claim a disparu (confirmé depuis un autre onglet, refusé,
      // annulé, purgé), ou un claim à purger a disparu entre-temps. On laisse
      // au listener le temps de livrer l'état serveur, puis on relit : sans
      // claim en attente, c'est NO_PENDING_CLAIM ; sinon, nouvel essai avec
      // une purge recalculée.
      if (attempt === CONFIRM_ATTEMPTS - 1) {
        // Dernier essai rejeté : on ne conclut à un claim disparu que si
        // c'est bien le cas. Sinon (claim toujours en attente, rejet pour
        // une autre raison), le dire, plutôt que d'annoncer à la victime un
        // kill « annulé » alors que l'accusation est toujours là.
        await new Promise((resolve) => setTimeout(resolve, CONFIRM_RETRY_DELAYS_MS.at(-1)))
        const latest = await getRoom(code)
        if (latest?.claims?.[victimUid]?.status === 'pending') {
          throw failure('CONFIRMATION_FAILED', 'Ta confirmation n’a pas pu être enregistrée. Réessaie dans un instant.')
        }
        throw failure('NO_PENDING_CLAIM', 'Cette accusation n’existe plus\u00a0: elle a été annulée, ou tu y as déjà répondu.')
      }
      await new Promise((resolve) => setTimeout(resolve, CONFIRM_RETRY_DELAYS_MS[attempt]))
    }
  }
}

export async function refuseDeath({ code, victimUid }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  await assertRoomNotExpired(room)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")

  const claim = room.claims?.[victimUid]
  if (!claim || claim.status !== 'pending') {
    throw failure('NO_PENDING_CLAIM', 'Cette accusation n’existe plus\u00a0: elle a été annulée, ou tu y as déjà répondu.')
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
  // règle private/$uid/missionId l'accepte précisément dans cette écriture
  // (victime d'un claim de ce tueur, refus dépensé en même temps), et exige
  // une mission existante. Contrepartie assumée, voir NOTES.md (limitation
  // n°8) : c'est le client de la victime qui tire la mission que le tueur
  // utilisera contre elle.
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
    // l'erreur Firebase brute jusqu'à l'UI. Une écriture partie hors ligne
    // juste avant le gel et livrée après est refusée pour cette raison-là :
    // on la dit plutôt qu'une accusation « disparue ».
    if (err.code === 'PERMISSION_DENIED') {
      await assertRoomNotExpired(room)
      throw failure('NO_PENDING_CLAIM', 'Cette accusation n’existe plus\u00a0: elle a été annulée, ou tu y as déjà répondu.')
    }
    throw err
  }
}

export async function cancelKill({ code, killerUid }) {
  const room = await getRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  await assertRoomNotExpired(room)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")

  // Recherche par killerUid dans room.claims plutôt que via private/{code}/
  // {killerUid}/targetUid : c'est le claim lui-même qu'on retire, pas la
  // cible courante. Un tueur n'a jamais plus d'un claim en attente, puisque
  // sa cible ne change qu'en consommant justement ce claim (confirmKill).
  const pending = findPendingClaimByKiller(room, killerUid)
  if (!pending) {
    throw failure('NO_PENDING_CLAIM', 'Aucune accusation en attente : ta cible a peut-être déjà répondu.')
  }
  const { victimUid } = pending

  // Rien d'autre à écrire : pas de kills (jamais écrit avant confirmKill),
  // pas de deathRefusalUsed (la victime n'a rien fait), et refusedByUid est
  // volontairement conservé — si la cible avait déjà refusé ce tueur, la
  // mention de gameView.js réapparaît après l'annulation, et elle reste vraie.
  //
  // Pas de transaction, même raisonnement que refuseDeath : la branche
  // « suppression » de la règle claims/$victimUid exige data.exists() et
  // relit le killerUid STOCKÉ. Si la victime a confirmé ou refusé entre-temps,
  // ou si le claim appartient désormais à un autre tueur (celui-ci est mort,
  // son héritier a redéclaré), l'écriture est rejetée. Face à confirmKill
  // (une seule écriture, sans transaction), même arbitrage : la seconde
  // écriture trouve le claim parti et est rejetée en entier. Vérifié dans les
  // deux ordres par tests/integration/races.test.mjs.
  try {
    await update(ref(db), { [`rooms/${code}/claims/${victimUid}`]: null })
  } catch (err) {
    if (err.code === 'PERMISSION_DENIED') {
      // Rejet dû au gel (écriture livrée après les 30 jours) : la vraie raison.
      await assertRoomNotExpired(room)
      throw failure('NO_PENDING_CLAIM', 'Aucune accusation en attente : ta cible a peut-être déjà répondu.')
    }
    throw err
  }
}
