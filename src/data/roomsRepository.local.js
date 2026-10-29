import { readJSON, writeJSON, subscribe } from './localTransport.js'
import { buildInitialAssignments } from '../game/assignment.js'
import { applyKillConfirmation, applyDeathRefusal, findPendingClaimByKiller } from '../game/claims.js'
import { resolveMissionPool, resolveRoomMissionPool, pickReplacementMissionId } from '../game/missions.js'
import { getPlayerUid } from '../identity/identity.js'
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

function roomKey(code) {
  return `killer:rooms:${code}`
}

function failure(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function lastRoomKey(uid) {
  return `killer:users:${uid}:lastRoomAt`
}

// Mêmes codes d'erreur et mêmes messages que la version Firebase, dont les
// règles imposent ces limites côté serveur ; ici, de simples vérifications.
function roomUnavailable() {
  return failure('ROOM_UNAVAILABLE', 'Code invalide, partie déjà lancée ou expirée.')
}

export async function isKickedFrom({ code, uid }) {
  return readRoom(code)?.kicked?.[uid] === true
}

function assertValidPseudo(pseudo) {
  if (!pseudo) throw failure('PSEUDO_REQUIRED', 'Le pseudo ne peut pas être vide.')
  if (pseudo.length > MAX_PSEUDO_LENGTH) {
    throw failure('PSEUDO_TOO_LONG', `Le pseudo ne peut pas dépasser ${MAX_PSEUDO_LENGTH} caractères.`)
  }
}

function readRoom(code) {
  return readJSON(roomKey(code))
}

function writeRoom(room) {
  writeJSON(roomKey(room.code), room)
}

// Garde-fou local uniquement : vérifie que l'uid fourni est bien celui de
// l'onglet courant. Ce n'est pas une vraie garantie de sécurité (pas d'auth
// encore, ce sera le rôle des règles Firebase) — juste une protection contre
// un usage accidentel via killerDebug (ex: confirmer un kill à la place d'un
// autre joueur en console).
async function assertActingAsCurrentPlayer(claimedUid) {
  const currentUid = await getPlayerUid()
  if (currentUid !== claimedUid) {
    throw failure(
      'IDENTITY_MISMATCH',
      "L’identifiant fourni ne correspond pas au joueur de cet onglet (pas une vraie garantie de sécurité, juste un garde-fou local contre un usage accidentel)."
    )
  }
}

export async function createRoom({ uid, pseudo }) {
  assertValidPseudo(pseudo)
  const lastRoomAt = readJSON(lastRoomKey(uid))
  const remainingMs = (lastRoomAt ?? -Infinity) + ROOM_CREATION_COOLDOWN_MS - Date.now()
  if (remainingMs > 0) {
    throw failure(
      'ROOM_CREATION_TOO_SOON',
      `Tu viens de créer une partie. Attends encore ${Math.ceil(remainingMs / 1000)}\u00a0s avant d’en créer une autre.`,
    )
  }

  let code = generateRoomCode()
  while (readRoom(code)) {
    code = generateRoomCode()
  }

  const room = {
    code,
    hostUid: uid,
    status: 'lobby',
    winnerUid: null,
    createdAt: Date.now(),
    startedAt: null,
    playerCount: 1,
    players: {
      [uid]: { pseudo, alive: true, targetUid: null, missionId: null, joinedAt: Date.now() },
    },
    claims: {},
    customMissions: {},
    kills: {},
  }

  writeRoom(room)
  writeJSON(lastRoomKey(uid), Date.now())
  return { code }
}

export async function joinRoom({ uid, pseudo, code }) {
  assertValidPseudo(pseudo)
  if (!isValidRoomCode(code)) throw roomUnavailable()
  const room = readRoom(code)
  if (room?.players[uid]) return { code }
  if (room?.kicked?.[uid]) throw failure('KICKED', 'L’hôte t’a retiré de cette partie.')
  // Room gelée (plus de 30 jours) : même message unique que la version
  // Firebase, dont les règles refusent l'inscription.
  if (!room || room.status !== 'lobby' || isRoomExpired(room, Date.now())) throw roomUnavailable()
  if (Object.keys(room.players).length >= MAX_PLAYERS) {
    throw failure('ROOM_FULL', `La partie est complète (${MAX_PLAYERS}\u00a0joueurs maximum).`)
  }

  room.players[uid] = { pseudo, alive: true, targetUid: null, missionId: null, joinedAt: Date.now() }
  room.playerCount = Object.keys(room.players).length
  writeRoom(room)
  return { code }
}

function removePlayerFromLobby(room, playerUid) {
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', 'La partie n’est plus en lobby.')
  if (!room.players[playerUid]) return
  for (const missionId of customMissionIdsByAuthor(room.customMissions, playerUid)) {
    delete room.customMissions[missionId]
  }
  delete room.players[playerUid]
  room.playerCount = Object.keys(room.players).length
  writeRoom(room)
}

// Pas d'état 'starting' en local (startGame y est une seule écriture) :
// seul le lobby déjà ouvert est un succès.
export async function reopenLobby({ uid, code }) {
  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.hostUid !== uid) throw failure('NOT_HOST', 'Seul l’hôte peut rouvrir le lobby.')
  if (room.status !== 'lobby') throw failure('ROOM_ALREADY_STARTED', 'La partie a déjà commencé.')
}

// Toujours connecté : pas de serveur en local.
export function subscribeToConnection(callback) {
  queueMicrotask(() => callback(true))
  return () => {}
}

// Pas d'App Check sans Firebase.
export function isAppCheckActive() {
  return false
}

// Pas de serveur : l'horloge locale est l'heure de référence.
export function subscribeToServerTimeOffset(callback) {
  queueMicrotask(() => callback(0))
  return () => {}
}

// Miroir du gel des rooms de plus de 30 jours (voir game/retention.js).
function assertRoomNotExpired(room) {
  if (room && isRoomExpired(room, Date.now())) throw roomExpiredError()
}

export async function leaveRoom({ uid, code }) {
  const room = readRoom(code)
  if (!room) return
  assertRoomNotExpired(room)
  if (room.hostUid === uid) {
    throw failure('HOST_CANNOT_LEAVE', 'L’hôte ne peut pas quitter sa propre partie.')
  }
  removePlayerFromLobby(room, uid)
}

export async function kickPlayer({ uid, code, playerUid }) {
  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.hostUid !== uid) throw failure('NOT_HOST', 'Seul l’hôte peut retirer un joueur.')
  if (playerUid === uid) throw failure('HOST_CANNOT_LEAVE', 'L’hôte ne peut pas quitter sa propre partie.')
  if (room.status === 'lobby' && room.players[playerUid]) room.kicked = { ...room.kicked, [playerUid]: true }
  removePlayerFromLobby(room, playerUid)
}

export async function getRoom(code) {
  return readRoom(code)
}

// Le troisième argument de la version Firebase (`onError`, refus de
// lecture) est ignoré : pas de règles de lecture en local.
export function subscribeToRoom(code, callback) {
  return subscribe(roomKey(code), callback)
}

export async function addCustomMission({ uid, code, text }) {
  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n’est plus en lobby.")
  if (!room.players[uid]) throw failure('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette room.')

  const trimmed = normalizeMissionText(text)

  room.customMissions = room.customMissions ?? {}
  const index = nextFreeCustomMissionIndex(room.customMissions, uid)
  if (index === null) {
    throw failure('TOO_MANY_MISSIONS', `Tu as déjà proposé ${MAX_CUSTOM_MISSIONS_PER_PLAYER}\u00a0missions, le maximum.`)
  }
  const missionId = customMissionId(uid, index)
  room.customMissions[missionId] = { id: missionId, text: trimmed, authorUid: uid, createdAt: Date.now() }

  writeRoom(room)
}

export async function updateCustomMission({ uid, code, missionId, text }) {
  const trimmed = normalizeMissionText(text)
  const room = readRoom(code)
  assertRoomNotExpired(room)
  assertOwnLobbyMission(room, { uid, code, missionId }).text = trimmed
  writeRoom(room)
}

export async function deleteCustomMission({ uid, code, missionId }) {
  const room = readRoom(code)
  if (room?.status === 'lobby' && !room.customMissions?.[missionId]) return
  assertRoomNotExpired(room)
  assertOwnLobbyMission(room, { uid, code, missionId })
  delete room.customMissions[missionId]
  writeRoom(room)
}

export async function startGame({ uid, code, missionMode = 'fixed' }) {
  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n’est plus en lobby.")
  if (room.hostUid !== uid) throw failure('NOT_HOST', "Seul l’hôte peut démarrer la partie.")

  const playerCount = Object.keys(room.players).length
  if (playerCount < MIN_PLAYERS_TO_START) {
    throw failure('NOT_ENOUGH_PLAYERS', `Il faut au moins ${MIN_PLAYERS_TO_START} joueurs.`)
  }

  const missionPool = resolveMissionPool(missionMode, Object.values(room.customMissions ?? {}))
  if (missionPool.length === 0) {
    throw failure('NO_MISSIONS_AVAILABLE', 'Aucune mission disponible pour ce mode.')
  }

  const assignments = buildInitialAssignments(room.players, missionPool)
  for (const [playerUid, assignment] of Object.entries(assignments)) {
    room.players[playerUid] = { ...room.players[playerUid], ...assignment }
  }

  room.status = 'playing'
  room.startedAt = Date.now()
  // Persisté pour que refuseDeath retrouve le pool de la partie
  // (missions.js#resolveRoomMissionPool), comme côté Firebase.
  room.missionMode = missionMode

  writeRoom(room)
}

export async function declareKill({ code, killerUid }) {
  await assertActingAsCurrentPlayer(killerUid)

  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")

  const killer = room.players[killerUid]
  if (!killer) throw failure('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette room.')
  if (!killer.alive) throw failure('KILLER_NOT_ALIVE', 'Un joueur éliminé ne peut pas déclarer de kill.')

  const victimUid = killer.targetUid
  if (room.claims[victimUid]?.status === 'pending') {
    throw failure('CLAIM_ALREADY_PENDING', 'Un kill est déjà en attente de confirmation sur cette cible.')
  }

  room.claims[victimUid] = {
    killerUid,
    missionId: killer.missionId,
    status: 'pending',
    declaredAt: Date.now(),
  }

  writeRoom(room)
}

export async function confirmKill({ code, victimUid }) {
  await assertActingAsCurrentPlayer(victimUid)

  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")

  const claim = room.claims[victimUid]
  if (!claim || claim.status !== 'pending') {
    throw failure('NO_PENDING_CLAIM', 'Cette accusation n’existe plus\u00a0: elle a été annulée, ou tu y as déjà répondu.')
  }

  const nextRoom = applyKillConfirmation(room, victimUid)
  writeRoom(nextRoom)
}

export async function refuseDeath({ code, victimUid }) {
  await assertActingAsCurrentPlayer(victimUid)

  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")

  const claim = room.claims[victimUid]
  if (!claim || claim.status !== 'pending') {
    throw failure('NO_PENDING_CLAIM', 'Cette accusation n’existe plus\u00a0: elle a été annulée, ou tu y as déjà répondu.')
  }
  if (room.players[victimUid].deathRefusalUsed === true) {
    throw failure('DEATH_REFUSAL_ALREADY_USED', 'Tu as déjà utilisé ton unique refus.')
  }

  // Même tirage que roomsRepository.firebase.js#refuseDeath : le tueur garde
  // sa cible (victimUid) et reçoit une mission différente de claim.missionId
  // quand le pool le permet.
  const newKillerMissionId = pickReplacementMissionId(resolveRoomMissionPool(room, claim.missionId), {
    currentMissionId: claim.missionId,
    excludedAuthorUids: [claim.killerUid, victimUid],
  })

  writeRoom(applyDeathRefusal(room, victimUid, newKillerMissionId))
}

export async function cancelKill({ code, killerUid }) {
  await assertActingAsCurrentPlayer(killerUid)

  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  assertRoomNotExpired(room)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n’est pas en cours.")

  const pending = findPendingClaimByKiller(room, killerUid)
  if (!pending) {
    throw failure('NO_PENDING_CLAIM', 'Aucune accusation en attente : ta cible a peut-être déjà répondu.')
  }

  // Une seule clé supprimée, rien d'autre ne bouge (voir la version Firebase) :
  // pas de transformation pure dans game/claims.js pour si peu.
  delete room.claims[pending.victimUid]
  writeRoom(room)
}
