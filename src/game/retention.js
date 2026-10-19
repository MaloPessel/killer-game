// Rétention des rooms (lot 6) : une room est gelée 30 jours après sa
// création (createdAt, heure du serveur), puis supprimée par
// scripts/purge-rooms.mjs. Gelée : plus aucune écriture (inscription,
// missions, lancement, déclaration, confirmation, refus, annulation), mais
// toujours lisible par ses membres, pour que l'écran de fin reste
// consultable jusqu'à la purge.
//
// Les règles (database.rules.json) portent la même limite en dur, en
// millisecondes (2592000000), dans chaque .write : un test unitaire
// (tests/unit/retention-limit.test.mjs) vérifie que les deux valeurs restent
// égales.

export const ROOM_RETENTION_DAYS = 30
export const ROOM_RETENTION_MS = ROOM_RETENTION_DAYS * 24 * 60 * 60 * 1000

// Une room sans createdAt numérique est traitée comme gelée, comme le font
// les règles (aucune room créée par l'app n'en manque).
export function roomExpiresAt(room) {
  return typeof room?.createdAt === 'number' ? room.createdAt + ROOM_RETENTION_MS : 0
}

/** `nowMs` : l'heure du serveur de préférence (voir serverNow, côté data/). */
export function isRoomExpired(room, nowMs) {
  return nowMs >= roomExpiresAt(room)
}

export function roomExpiredError() {
  const error = new Error(
    `Cette partie a plus de ${ROOM_RETENTION_DAYS} jours : elle est archivée, plus aucune action n’est possible.`,
  )
  error.code = 'ROOM_EXPIRED'
  return error
}
