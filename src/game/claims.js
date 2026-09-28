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

/**
 * Transformation pure appliquée quand une victime refuse le kill déclaré
 * contre elle, avec son unique refus de la partie : le claim disparaît
 * (la victime reste vivante, le tueur doit re-déclarer s'il retente) et le
 * refus est marqué comme consommé. Le tueur garde sa cible mais reçoit
 * `newKillerMissionId` : un refus signifie souvent que la mission a été mal
 * exécutée, on lui en donne une fraîche plutôt que de garder la « loupée ».
 * Le tirage n'est PAS fait ici mais par l'appelant, via
 * missions.js#pickReplacementMissionId — le même que celui de
 * roomsRepository.firebase.js#refuseDeath, pour que seule la forme soit
 * dupliquée, jamais le tirage. Il peut valoir l'ancienne mission quand le
 * pool est épuisé. Rien d'autre ne bouge — ni `alive`, ni la mission de la
 * victime, ni `kills` : un refus n'est pas une élimination.
 *
 * Suppression plutôt qu'un statut 'refused' laissé en place : `claims` est
 * une collection transitoire (applyKillConfirmation la consomme de la même
 * façon), et un claim resté présent bloquerait toute nouvelle déclaration
 * sur cette cible (declareKill refuse tant que claims[victimUid] existe).
 *
 * Le tueur de CE claim reçoit `refusedByUid` : un signal dirigé vers lui
 * seul, dont gameView.js dérive la mention « ta cible a refusé » (côté
 * Firebase, il vit sous private/{code}/{killerUid} ; ici, comme
 * targetUid/missionId, directement sur players/{uid}).
 *
 * Même duplication assumée qu'applyKillConfirmation : appelée uniquement
 * par roomsRepository.local.js, roomsRepository.firebase.js#refuseDeath
 * réimplémente la même règle à la main contre les chemins RTDB — un
 * changement ici doit être reporté là-bas en parallèle.
 */
export function applyDeathRefusal(room, victimUid, newKillerMissionId) {
  const { [victimUid]: refusedClaim, ...nextClaims } = room.claims
  const { killerUid } = refusedClaim
  // Aucun repli : un appelant qui oublie la nouvelle mission doit échouer
  // bruyamment, pas laisser silencieusement le tueur avec l'ancienne (ni
  // l'effacer avec un undefined).
  if (newKillerMissionId === undefined) {
    throw new Error('applyDeathRefusal : newKillerMissionId manquant')
  }
  const killer = room.players[killerUid]
  return {
    ...room,
    players: {
      ...room.players,
      [victimUid]: { ...room.players[victimUid], deathRefusalUsed: true },
      [killerUid]: { ...killer, refusedByUid: victimUid, missionId: newKillerMissionId },
    },
    claims: nextClaims,
  }
}

/**
 * Le claim en attente déclaré par `killerUid`, avec l'uid de sa victime
 * (clé de room.claims), ou null s'il n'y en a pas. Un tueur n'en a jamais
 * plus d'un : sa cible ne change qu'en consommant justement ce claim.
 *
 * Contrairement aux deux transformations ci-dessus, partagée pour de vrai
 * par gameView.js et les deux cancelKill (Firebase et local) : c'est une
 * lecture, sans chemin RTDB à réimplémenter. Le jour où un claim gagne un
 * autre statut que 'pending' (ex. 'confirming', limitation connue #5), c'est
 * le seul endroit à relire.
 */
export function findPendingClaimByKiller(room, killerUid) {
  const entry = Object.entries(room.claims ?? {}).find(
    ([, claim]) => claim.killerUid === killerUid && claim.status === 'pending'
  )
  return entry ? { victimUid: entry[0], claim: entry[1] } : null
}
