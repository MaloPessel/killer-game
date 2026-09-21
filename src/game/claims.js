/**
 * Transformation pure appliquée quand une victime confirme le kill déclaré
 * contre elle : le tueur hérite de la cible et de la mission de sa victime,
 * la victime est marquée morte, le claim est consommé.
 *
 * Cas limite : si la nouvelle cible du tueur devient lui-même (il ne reste
 * plus que lui en vie), la partie se termine au lieu de créer une auto-cible.
 *
 * Fonction pure, sans I/O : appelée aussi bien par l'implémentation locale
 * que par une future implémentation Firebase, qui ne changent que le "où on
 * persiste", jamais cette règle de jeu.
 */
export function applyKillConfirmation(room, victimUid) {
  const claim = room.claims[victimUid]
  const { killerUid } = claim
  const victim = room.players[victimUid]
  const killer = room.players[killerUid]

  const nextPlayers = {
    ...room.players,
    [victimUid]: {
      ...victim,
      alive: false,
      targetUid: null,
      missionId: null,
    },
    [killerUid]: {
      ...killer,
      targetUid: victim.targetUid,
      missionId: victim.missionId,
    },
  }

  // Le claim consommé par cette confirmation disparaît, mais aussi tout
  // claim que la victime avait elle-même déclaré comme tueur avant de
  // mourir : sinon il reste "pending" et pourrait être confirmé plus tard,
  // tuant à tort quelqu'un déjà réassigné à un autre tueur dans la chaîne.
  const nextClaims = Object.fromEntries(
    Object.entries(room.claims).filter(
      ([claimVictimUid, claimEntry]) => claimVictimUid !== victimUid && claimEntry.killerUid !== victimUid
    )
  )

  const gameOver = victim.targetUid === killerUid

  return {
    ...room,
    players: gameOver
      ? {
          ...nextPlayers,
          [killerUid]: { ...nextPlayers[killerUid], targetUid: null, missionId: null },
        }
      : nextPlayers,
    claims: nextClaims,
    status: gameOver ? 'finished' : room.status,
    winnerUid: gameOver ? killerUid : room.winnerUid,
  }
}
