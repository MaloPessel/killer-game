// Règles du lobby partagées par les deux implémentations de data/ (et
// miroir applicatif de database.rules.json) : format du code, plafonds,
// clé des missions personnalisées. Fonctions pures, sans I/O.

// Sans 0/O/1/I, pour un code lisible et facile à dicter. La règle
// rooms/$code impose le même alphabet (`^[A-HJ-NP-Z2-9]{6}$`).
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const ROOM_CODE_LENGTH = 6
export const MAX_PLAYERS = 30
export const MAX_CUSTOM_MISSIONS_PER_PLAYER = 5
export const ROOM_CREATION_COOLDOWN_MS = 30_000

const ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`)

export function isValidRoomCode(code) {
  return typeof code === 'string' && ROOM_CODE_PATTERN.test(code)
}

// Codes à 4 caractères des rooms créées avant la sortie publique : plus
// aucune inscription possible (joinRoom exige isValidRoomCode), mais leurs
// membres peuvent toujours les rouvrir par leur lien.
const LEGACY_ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{4}$`)

/** Code acceptable dans une URL de room : actuel, ou ancien format. */
export function isRoutableRoomCode(code) {
  return isValidRoomCode(code) || (typeof code === 'string' && LEGACY_ROOM_CODE_PATTERN.test(code))
}

// 32⁶ ≈ 1,07 milliard de codes, tirés avec crypto plutôt que Math.random :
// un code est le seul secret qui sépare un inconnu d'une room. 32 divise 256,
// donc `octet % 32` reste uniforme, sans biais de modulo.
export function generateRoomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH))
  let code = ''
  for (const byte of bytes) code += ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length]
  return code
}

// Une mission personnalisée a pour clé `{uid}_{index}`, index de 0 à 4 : la
// règle customMissions/$missionId n'accepte que ces cinq clés pour son
// auteur, ce qui plafonne le nombre de missions par joueur sans compteur.
export function customMissionId(uid, index) {
  return `${uid}_${index}`
}

/**
 * Premier index libre pour ce joueur à partir de `fromIndex`, ou null s'il
 * n'en reste aucun (plafond atteint).
 */
export function nextFreeCustomMissionIndex(customMissions, uid, fromIndex = 0) {
  for (let index = fromIndex; index < MAX_CUSTOM_MISSIONS_PER_PLAYER; index++) {
    if (!customMissions?.[customMissionId(uid, index)]) return index
  }
  return null
}

/** Les missions écrites par ce joueur (pour les effacer quand il part). */
export function customMissionIdsByAuthor(customMissions, uid) {
  return Object.values(customMissions ?? {})
    .filter((mission) => mission.authorUid === uid)
    .map((mission) => mission.id)
}

// Erreur à code, même convention que la couche de données (failure()).
function codedError(code, message) {
  return Object.assign(new Error(message), { code })
}

export const MAX_MISSION_TEXT_LENGTH = 200

/**
 * Texte d'une mission, nettoyé et validé : même règle à l'ajout et à la
 * modification, miroir de customMissions/$missionId/text dans
 * database.rules.json. Partagé par les deux implémentations de data/.
 */
export function normalizeMissionText(text) {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) throw codedError('MISSION_TEXT_REQUIRED', 'Le texte de la mission ne peut pas être vide.')
  if (trimmed.length > MAX_MISSION_TEXT_LENGTH) {
    throw codedError('MISSION_TEXT_TOO_LONG', `Le texte de la mission ne peut pas dépasser ${MAX_MISSION_TEXT_LENGTH} caractères.`)
  }
  return trimmed
}

/**
 * Vérifie qu'un joueur peut modifier ou supprimer cette mission : la room
 * est en lobby, la mission existe, et il en est l'auteur (seul l'auteur
 * agit sur ses missions ; l'hôte ne les modère pas). Rend la mission.
 */
export function assertOwnLobbyMission(room, { uid, code, missionId }) {
  if (!room) throw codedError('ROOM_NOT_FOUND', `Aucune room avec le code ${code}`)
  if (room.status !== 'lobby') throw codedError('ROOM_NOT_IN_LOBBY', 'La partie n’est plus en lobby.')
  if (!room.players?.[uid]) throw codedError('PLAYER_NOT_FOUND', 'Tu ne fais plus partie de cette partie.')
  const mission = room.customMissions?.[missionId]
  if (!mission) throw codedError('MISSION_NOT_FOUND', 'Cette mission n’existe plus.')
  if (mission.authorUid !== uid) {
    throw codedError('NOT_AUTHOR', 'Seul l’auteur d’une mission peut la modifier ou la supprimer.')
  }
  return mission
}

