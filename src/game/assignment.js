import { MISSIONS, pickRandomMissionId, poolExcludingAuthors } from './missions.js'

function shuffle(array) {
  const result = array.slice()
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

/**
 * Construit l'assignation initiale cible/mission pour un ensemble de joueurs :
 * un cycle unique (chaque joueur cible le suivant dans un ordre mélangé, le
 * dernier cible le premier) — garantit qu'aucun joueur ne se cible lui-même
 * et qu'il n'existe pas de sous-cycle isolé, pour peu qu'il y ait >= 2 joueurs.
 *
 * Fonction pure, sans I/O : testable isolément et réutilisable telle quelle
 * par une future implémentation Firebase.
 */
export function buildInitialAssignments(players, missionPool = MISSIONS) {
  const uids = shuffle(Object.keys(players))
  const assignments = {}

  uids.forEach((uid, index) => {
    const targetUid = uids[(index + 1) % uids.length]
    const eligiblePool = poolExcludingAuthors(missionPool, [uid, targetUid])
    assignments[uid] = {
      targetUid,
      missionId: pickRandomMissionId(eligiblePool),
    }
  })

  return assignments
}
