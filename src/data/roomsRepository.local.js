import { readJSON, writeJSON, subscribe } from './localTransport.js'
import { buildInitialAssignments } from '../game/assignment.js'
import { applyKillConfirmation, applyDeathRefusal } from '../game/claims.js'
import { resolveMissionPool, resolveRoomMissionPool, pickReplacementMissionId } from '../game/missions.js'
import { getPlayerUid } from '../identity/identity.js'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // sans 0/O/1/I
export const MIN_PLAYERS_TO_START = 3
export const MAX_MISSION_TEXT_LENGTH = 200
export const MAX_PSEUDO_LENGTH = 40

function roomKey(code) {
  return `killer:rooms:${code}`
}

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
      "L'identifiant fourni ne correspond pas au joueur de cet onglet (pas une vraie garantie de sécurité, juste un garde-fou local contre un usage accidentel)."
    )
  }
}

export async function createRoom({ uid, pseudo }) {
  assertValidPseudo(pseudo)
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
    players: {
      [uid]: { pseudo, alive: true, targetUid: null, missionId: null, joinedAt: Date.now() },
    },
    claims: {},
    customMissions: {},
    kills: {},
  }

  writeRoom(room)
  return { code }
}

export async function joinRoom({ uid, pseudo, code }) {
  assertValidPseudo(pseudo)
  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)

  const alreadyJoined = Boolean(room.players[uid])
  if (!alreadyJoined && room.status !== 'lobby') {
    throw failure('ROOM_ALREADY_STARTED', 'La partie a déjà commencé.')
  }

  if (!alreadyJoined) {
    room.players[uid] = { pseudo, alive: true, targetUid: null, missionId: null, joinedAt: Date.now() }
    writeRoom(room)
  }

  return { code }
}

export async function getRoom(code) {
  return readRoom(code)
}

export function subscribeToRoom(code, callback) {
  return subscribe(roomKey(code), callback)
}

export async function addCustomMission({ uid, code, text }) {
  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n'est plus en lobby.")
  if (!room.players[uid]) throw failure('PLAYER_NOT_FOUND', 'Joueur introuvable dans cette room.')

  const trimmed = text.trim()
  if (!trimmed) throw failure('MISSION_TEXT_REQUIRED', 'Le texte de la mission ne peut pas être vide.')
  if (trimmed.length > MAX_MISSION_TEXT_LENGTH) {
    throw failure('MISSION_TEXT_TOO_LONG', `Le texte de la mission ne peut pas dépasser ${MAX_MISSION_TEXT_LENGTH} caractères.`)
  }

  const missionId = generateMissionId()
  room.customMissions = room.customMissions ?? {}
  room.customMissions[missionId] = { id: missionId, text: trimmed, authorUid: uid, createdAt: Date.now() }

  writeRoom(room)
}

export async function startGame({ uid, code, missionMode = 'fixed' }) {
  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'lobby') throw failure('ROOM_NOT_IN_LOBBY', "La partie n'est plus en lobby.")
  if (room.hostUid !== uid) throw failure('NOT_HOST', "Seul l'hôte peut démarrer la partie.")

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
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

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
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

  const claim = room.claims[victimUid]
  if (!claim || claim.status !== 'pending') {
    throw failure('NO_PENDING_CLAIM', 'Aucun kill en attente de confirmation pour ce joueur.')
  }

  const nextRoom = applyKillConfirmation(room, victimUid)
  writeRoom(nextRoom)
}

export async function refuseDeath({ code, victimUid }) {
  await assertActingAsCurrentPlayer(victimUid)

  const room = readRoom(code)
  if (!room) throw failure('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

  const claim = room.claims[victimUid]
  if (!claim || claim.status !== 'pending') {
    throw failure('NO_PENDING_CLAIM', 'Aucun kill en attente de confirmation pour ce joueur.')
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
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', "La partie n'est pas en cours.")

  const pending = Object.entries(room.claims).find(
    ([, claim]) => claim.killerUid === killerUid && claim.status === 'pending'
  )
  if (!pending) {
    throw failure('NO_PENDING_CLAIM', 'Aucune accusation en attente : ta cible a peut-être déjà répondu.')
  }

  // Une seule clé supprimée, rien d'autre ne bouge (voir la version Firebase) :
  // pas de transformation pure dans game/claims.js pour si peu.
  delete room.claims[pending[0]]
  writeRoom(room)
}
