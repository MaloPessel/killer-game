// Tirage de la mission de remplacement après un refus de mort, sans
// Firebase : missions.js#pickReplacementMissionId (repli en 3 étapes),
// resolveRoomMissionPool (missionMode persisté, ou deviné pour une room
// ancienne), poolExcludingAuthors / buildInitialAssignments, et
// claims.js#applyDeathRefusal. Porté de l'ancien script
// test-lot8-replacement-mission.mjs (racine du repo, supprimé).
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { MISSIONS, pickReplacementMissionId, resolveRoomMissionPool, poolExcludingAuthors } from '../../src/game/missions.js'
import { buildInitialAssignments } from '../../src/game/assignment.js'
import { applyDeathRefusal } from '../../src/game/claims.js'

const RUNS = 2000
function drawMany(pool, options) {
  const seen = new Set()
  for (let i = 0; i < RUNS; i++) seen.add(pickReplacementMissionId(pool, options))
  return seen
}
const custom = (id, authorUid) => ({ id, text: `mission ${id}`, authorUid, createdAt: 1 })

describe('pickReplacementMissionId', () => {
  test('catalogue fixe : jamais l’ancienne mission, les 5 autres atteignables', () => {
    const seen = drawMany(MISSIONS, { currentMissionId: 'selfie', excludedAuthorUids: ['k', 'v'] })
    assert.ok(!seen.has('selfie'))
    assert.equal(seen.size, MISSIONS.length - 1)
  })

  test('étape 1 : ni les missions du tueur ou de la victime, ni l’ancienne', () => {
    const pool = [...MISSIONS, custom('c-k', 'k'), custom('c-v', 'v'), custom('c-x', 'x')]
    const seen = drawMany(pool, { currentMissionId: 'c-x', excludedAuthorUids: ['k', 'v'] })
    assert.ok(!seen.has('c-k') && !seen.has('c-v') && !seen.has('c-x'))
    assert.equal(seen.size, MISSIONS.length)
  })

  test('étape 2 : auteurs réadmis quand il ne reste qu’eux, ancienne toujours exclue', () => {
    const pool = [custom('c-old', 'x'), custom('c-k', 'k'), custom('c-v', 'v')]
    const seen = drawMany(pool, { currentMissionId: 'c-old', excludedAuthorUids: ['k', 'v'] })
    assert.ok(!seen.has('c-old') && seen.has('c-k') && seen.has('c-v'))
  })

  test('étape 3 : pool d’une seule mission, l’ancienne est gardée', () => {
    const seen = drawMany([custom('c-only', 'x')], { currentMissionId: 'c-only', excludedAuthorUids: ['k', 'v'] })
    assert.deepEqual([...seen], ['c-only'])
  })

  test('pool vide : l’ancienne mission est gardée', () => {
    assert.equal(pickReplacementMissionId([], { currentMissionId: 'm-old', excludedAuthorUids: [] }), 'm-old')
  })

  test('ancienne mission hors du pool : tirage normal', () => {
    const seen = drawMany([custom('c-a', 'x'), custom('c-b', 'y')], { currentMissionId: 'selfie' })
    assert.equal(seen.size, 2)
  })
})

describe('resolveRoomMissionPool', () => {
  const customMissions = { a: custom('a', 'x') }

  test('missionMode persisté', () => {
    assert.equal(resolveRoomMissionPool({ missionMode: 'fixed', customMissions }), MISSIONS)
    assert.deepEqual(resolveRoomMissionPool({ missionMode: 'custom', customMissions }), [customMissions.a])
    assert.equal(resolveRoomMissionPool({ missionMode: 'both', customMissions }).length, MISSIONS.length + 1)
  })

  test('missionMode persisté : l’indice est ignoré', () => {
    assert.equal(resolveRoomMissionPool({ missionMode: 'both', customMissions }, 'selfie').length, MISSIONS.length + 1)
    assert.equal(resolveRoomMissionPool({ missionMode: 'custom', customMissions }, 'selfie').length, 1)
  })

  test('room ancienne : mode deviné d’après la mission du claim refusé', () => {
    assert.equal(resolveRoomMissionPool({ customMissions }, 'selfie'), MISSIONS, 'mission fixe : pool fixe')
    assert.deepEqual(resolveRoomMissionPool({ customMissions }, 'a'), [customMissions.a], 'mission perso : pool perso')
    assert.equal(resolveRoomMissionPool({ customMissions }, 'inconnue').length, MISSIONS.length + 1, 'indice inconnu : both')
    assert.equal(resolveRoomMissionPool({ customMissions }, undefined).length, MISSIONS.length + 1, 'sans indice : both')
    assert.equal(resolveRoomMissionPool({}), MISSIONS, 'sans missions perso : fixe')
  })

  test('missionMode inconnu : UNKNOWN_MISSION_MODE', () => {
    assert.throws(() => resolveRoomMissionPool({ missionMode: 'nope' }), (err) => err.code === 'UNKNOWN_MISSION_MODE')
  })
})

describe('poolExcludingAuthors et buildInitialAssignments', () => {
  test('filtre les auteurs, et rend le pool entier s’il serait vide', () => {
    const pool = [custom('c-a', 'a'), custom('c-b', 'b')]
    assert.deepEqual(poolExcludingAuthors(pool, ['a']).map((m) => m.id), ['c-b'])
    assert.equal(poolExcludingAuthors(pool, ['a', 'b']), pool)
  })

  test('assignation initiale : chacun a une cible, jamais lui-même', () => {
    const assignments = buildInitialAssignments({ a: {}, b: {}, c: {} }, [...MISSIONS, custom('c-a', 'a'), custom('c-b', 'b')])
    assert.equal(Object.keys(assignments).length, 3)
    for (const [uid, assignment] of Object.entries(assignments)) assert.notEqual(assignment.targetUid, uid)
  })
})

describe('applyDeathRefusal (version locale, pure)', () => {
  const makeRoom = () => ({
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
  })

  test('supprime le claim sur la victime, consomme son refus, change la mission du tueur et rien d’autre', () => {
    const room = makeRoom()
    const snapshot = structuredClone(room)
    const next = applyDeathRefusal(room, 'v', 'm-new')

    assert.ok(!('v' in next.claims))
    assert.equal(next.claims.k.killerUid, 'y', 'l’autre claim reste')
    assert.deepEqual(next.players.v, { ...room.players.v, deathRefusalUsed: true }, 'victime vivante, cible et mission intactes')
    assert.deepEqual(next.players.k, { ...room.players.k, missionId: 'm-new', refusedByUid: 'v' }, 'tueur : même cible')
    assert.deepEqual(next.players.y, room.players.y)
    assert.deepEqual(room, snapshot, 'room d’entrée non modifiée')
  })

  test('sans nouvelle mission : échec bruyant, pas de repli silencieux', () => {
    assert.throws(() => applyDeathRefusal(makeRoom(), 'v'))
  })
})
