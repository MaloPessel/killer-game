/**
 * Décide quel écran afficher à partir de l'état de la room et de l'uid du
 * joueur local. Fonction pure : découple "que faut-il afficher" de "comment
 * on récupère la donnée" (subscribeToRoom).
 */
export function deriveViewState(room, uid) {
  if (!room) return 'not-found'
  // 'starting' est un état transitoire interne à startGame (voir
  // roomsRepository.firebase.js) : le temps qu'il gèle la liste des joueurs
  // avant de calculer les assignations, aucune donnée privée n'existe encore
  // pour personne. On le traite comme 'lobby' côté UI pour qu'aucun joueur ne
  // voie jamais l'écran de jeu avant que sa cible/mission ne soit écrite.
  if (room.status === 'lobby' || room.status === 'starting') return 'lobby'
  if (room.status === 'finished') return 'finished'

  const player = room.players[uid]
  if (!player) return 'not-found'
  if (!player.alive) return 'dead'
  if (room.claims[uid]?.status === 'pending') return 'awaiting-confirmation'
  return 'playing'
}
