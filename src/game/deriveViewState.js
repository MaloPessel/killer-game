/**
 * Décide quel écran afficher à partir de l'état de la room et de l'uid du
 * joueur local. Fonction pure : découple "que faut-il afficher" de "comment
 * on récupère la donnée" (subscribeToRoom).
 */
export function deriveViewState(room, uid) {
  if (!room) return 'not-found'
  if (room.status === 'lobby') return 'lobby'
  if (room.status === 'finished') return 'finished'

  const player = room.players[uid]
  if (!player) return 'not-found'
  if (!player.alive) return 'dead'
  if (room.claims[uid]?.status === 'pending') return 'awaiting-confirmation'
  return 'playing'
}
