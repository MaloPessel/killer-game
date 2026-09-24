/**
 * Transformation pure appliquée quand une victime confirme le kill déclaré
 * contre elle : le tueur hérite de la cible et de la mission de sa victime,
 * la victime est marquée morte, le claim est consommé.
 *
 * Cas limite : si la nouvelle cible du tueur devient lui-même (il ne reste
 * plus que lui en vie), la partie se termine au lieu de créer une auto-cible.
 *
 * Fonction pure, sans I/O — mais appelée uniquement par
 * roomsRepository.local.js. roomsRepository.firebase.js ne l'appelle
 * jamais : sa version de confirmKill réimplémente la même règle de jeu à la
 * main contre les chemins RTDB (transactions bornées, private/{code}/{uid}
 * séparé), y compris la construction de l'entrée du journal des kills
 * ci-dessous. Un changement ici (ex. un champ ajouté/renommé) ne se propage
 * donc pas automatiquement côté Firebase — les deux doivent être mis à jour
 * en parallèle. Pas d'abstraction partagée pour autant : c'est la même
 * duplication assumée que pour le reste de confirmKill (marquage
 * alive/transfert cible-mission/purge des claims), pas un oubli propre à
 * cette seule entrée.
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

  // Journal des kills : une entrée permanente par victime, jamais réécrite
  // ni supprimée (contrairement à `claims`, consommé ci-dessus). Un joueur
  // n'est victime qu'une seule fois dans toute la partie (une fois mort, son
  // uid ne redevient jamais la cible de personne), donc pas de risque
  // d'écraser une entrée existante ici. `claim.missionId` est la mission que
  // le tueur avait au moment de déclarer CE kill précis — pas celle qu'il
  // vient d'hériter de la victime, qui ne s'appliquera qu'au kill suivant.
  const nextKills = {
    ...room.kills,
    [victimUid]: { killerUid, victimUid, missionId: claim.missionId, confirmedAt: Date.now() },
  }

  return {
    ...room,
    players: gameOver
      ? {
          ...nextPlayers,
          [killerUid]: { ...nextPlayers[killerUid], targetUid: null, missionId: null },
        }
      : nextPlayers,
    claims: nextClaims,
    kills: nextKills,
    status: gameOver ? 'finished' : room.status,
    winnerUid: gameOver ? killerUid : room.winnerUid,
  }
}
