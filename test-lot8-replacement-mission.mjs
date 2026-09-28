// Vérification pure (sans Firebase) du tirage de mission de remplacement
// après un refus de mort : missions.js#pickReplacementMissionId,
// resolveRoomMissionPool, et claims.js#applyDeathRefusal.
// Lancer : node test-lot8-replacement-mission.mjs

import { MISSIONS, pickReplacementMissionId, resolveRoomMissionPool, poolExcludingAuthors } from './src/game/missions.js'
import { buildInitialAssignments } from './src/game/assignment.js'
import { applyDeathRefusal } from './src/game/claims.js'

let failures = 0
function check(label, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`)
  if (!ok) failures++
}

const RUNS = 2000
function drawMany(pool, options) {
  const seen = new Set()
  for (let i = 0; i < RUNS; i++) seen.add(pickReplacementMissionId(pool, options))
  return seen
}

const custom = (id, authorUid) => ({ id, text: `mission ${id}`, authorUid, createdAt: 1 })

console.log('=== pickReplacementMissionId ===')
{
  const seen = drawMany(MISSIONS, { currentMissionId: 'selfie', excludedAuthorUids: ['k', 'v'] })
  check('catalogue fixe : jamais l\'ancienne mission', !seen.has('selfie'))
  check('catalogue fixe : les 5 autres sont toutes atteignables', seen.size === 5)
}
{
  const pool = [...MISSIONS, custom('c-k', 'k'), custom('c-v', 'v'), custom('c-x', 'x')]
  const seen = drawMany(pool, { currentMissionId: 'c-x', excludedAuthorUids: ['k', 'v'] })
  check('auteurs exclus : jamais c-k ni c-v', !seen.has('c-k') && !seen.has('c-v'))
  check('auteurs exclus : jamais l\'ancienne c-x', !seen.has('c-x'))
  check('auteurs exclus : les 6 fixes atteignables', seen.size === 6)
}
{
  // Étape 2 : seules des missions des auteurs exclus restent en dehors de l'ancienne.
  const pool = [custom('c-old', 'x'), custom('c-k', 'k'), custom('c-v', 'v')]
  const seen = drawMany(pool, { currentMissionId: 'c-old', excludedAuthorUids: ['k', 'v'] })
  check('dégradation étape 2 : auteurs réadmis, ancienne toujours exclue',
    !seen.has('c-old') && seen.has('c-k') && seen.has('c-v'))
}
{
  const pool = [custom('c-only', 'x')]
  const seen = drawMany(pool, { currentMissionId: 'c-only', excludedAuthorUids: ['k', 'v'] })
  check('dégradation étape 3 : pool de 1 → ancienne mission conservée', seen.size === 1 && seen.has('c-only'))
}
{
  check('pool vide → ancienne mission conservée',
    pickReplacementMissionId([], { currentMissionId: 'm-old', excludedAuthorUids: [] }) === 'm-old')
}
{
  // Ancienne mission absente du pool : pas atteignable aujourd'hui (le pool
  // ne change pas en cours de partie), mais le tirage doit rester sain.
  const pool = [custom('c-a', 'x'), custom('c-b', 'y')]
  const seen = drawMany(pool, { currentMissionId: 'selfie' })
  check('ancienne hors pool : tirage normal dans le pool', seen.size === 2)
}

console.log('\n=== resolveRoomMissionPool ===')
{
  const customMissions = { a: custom('a', 'x') }
  check('missionMode fixed', resolveRoomMissionPool({ missionMode: 'fixed', customMissions }) === MISSIONS)
  check('missionMode custom', JSON.stringify(resolveRoomMissionPool({ missionMode: 'custom', customMissions })) === JSON.stringify([customMissions.a]))
  check('missionMode both', resolveRoomMissionPool({ missionMode: 'both', customMissions }).length === MISSIONS.length + 1)
  check('sans missionMode, avec missions perso → both',
    resolveRoomMissionPool({ customMissions }).length === MISSIONS.length + 1)
  check('sans missionMode ni missions perso → fixed', resolveRoomMissionPool({}) === MISSIONS)
  check('sans missionMode, indice = mission fixe → pool fixe (même avec missions perso)',
    resolveRoomMissionPool({ customMissions }, 'selfie') === MISSIONS)
  check('sans missionMode, indice = mission perso → pool perso',
    JSON.stringify(resolveRoomMissionPool({ customMissions }, 'a')) === JSON.stringify([customMissions.a]))
  check('sans missionMode, indice inconnu → repli actuel (both)',
    resolveRoomMissionPool({ customMissions }, 'inconnue').length === MISSIONS.length + 1)
  check('sans missionMode, indice absent → repli actuel (both)',
    resolveRoomMissionPool({ customMissions }, undefined).length === MISSIONS.length + 1)
  check('missionMode persisté : l\'indice est ignoré',
    resolveRoomMissionPool({ missionMode: 'both', customMissions }, 'selfie').length === MISSIONS.length + 1 &&
    resolveRoomMissionPool({ missionMode: 'custom', customMissions }, 'selfie').length === 1)
  let code = null
  try { resolveRoomMissionPool({ missionMode: 'nope' }) } catch (err) { code = err.code }
  check('missionMode inconnu → UNKNOWN_MISSION_MODE', code === 'UNKNOWN_MISSION_MODE')
}

console.log('\n=== poolExcludingAuthors / buildInitialAssignments (non-régression du déplacement) ===')
{
  const pool = [custom('c-a', 'a'), custom('c-b', 'b')]
  check('filtre les auteurs', JSON.stringify(poolExcludingAuthors(pool, ['a']).map((m) => m.id)) === '["c-b"]')
  check('pool vidé → pool complet', poolExcludingAuthors(pool, ['a', 'b']) === pool)
  const players = { a: {}, b: {}, c: {} }
  const assignments = buildInitialAssignments(players, [...MISSIONS, ...pool])
  check('assignation initiale : 3 joueurs assignés, aucun ne se cible',
    Object.keys(assignments).length === 3 && Object.entries(assignments).every(([uid, a]) => a.targetUid !== uid))
}

console.log('\n=== applyDeathRefusal (pur) ===')
{
  const room = {
    status: 'playing',
    players: {
      v: { pseudo: 'V', alive: true, targetUid: 'y', missionId: 'm-v' },
      k: { pseudo: 'K', alive: true, targetUid: 'v', missionId: 'm-k' },
      y: { pseudo: 'Y', alive: true, targetUid: 'k', missionId: 'm-y' },
    },
    claims: {
      v: { killerUid: 'k', missionId: 'm-k', status: 'pending', declaredAt: 1 },
      k: { killerUid: 'y', missionId: 'm-y', status: 'pending', declaredAt: 2 },
    },
    kills: {},
  }
  const snapshot = JSON.stringify(room)
  const next = applyDeathRefusal(room, 'v', 'm-new')
  check('claim sur la victime supprimé, autre claim conservé', !('v' in next.claims) && next.claims.k?.killerUid === 'y')
  check('victime : deathRefusalUsed, vivante, cible/mission intactes',
    next.players.v.deathRefusalUsed === true && next.players.v.alive === true &&
    next.players.v.targetUid === 'y' && next.players.v.missionId === 'm-v')
  const { refusedByUid, missionId, ...killerRest } = next.players.k
  const { missionId: _oldMission, ...killerBefore } = room.players.k
  check('tueur : nouvelle mission, refusedByUid, même cible, rien d\'autre',
    missionId === 'm-new' && refusedByUid === 'v' && JSON.stringify(killerRest) === JSON.stringify(killerBefore))
  check('troisième joueur inchangé', JSON.stringify(next.players.y) === JSON.stringify(room.players.y))
  check('room d\'entrée non mutée', JSON.stringify(room) === snapshot)

  let threw = false
  try { applyDeathRefusal(room, 'v') } catch { threw = true }
  check('sans nouvelle mission : échec bruyant (pas de repli silencieux)', threw)
}

console.log(failures === 0 ? '\nTOUT PASSE' : `\n${failures} ÉCHEC(S)`)
process.exit(failures === 0 ? 0 : 1)
