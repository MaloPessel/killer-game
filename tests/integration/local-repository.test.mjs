// roomsRepository.local.js exécuté pour de vrai (localStorage et window
// simulés, identity.js remplacé par un stub), et applyDeathRefusal en pur.
// Portage des sections « local » de test-lot6b-refuse-death.mjs et
// test-lot7b-cancel-kill.mjs. N'utilise pas l'émulateur.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { applyDeathRefusal } from '../../src/game/claims.js'
import { MISSIONS } from '../../src/game/missions.js'

const ROOT = new URL('../../', import.meta.url).pathname
const store = new Map()
let vite, local

before(async () => {
  // Ce que le navigateur fournirait.
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  }
  globalThis.window = new EventTarget()
  // L'uid « courant », comparé par assertActingAsCurrentPlayer, piloté ici.
  globalThis.__currentUid = null
  vite = await createServer({
    root: ROOT,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
    plugins: [{
      name: 'stub-identity',
      enforce: 'pre',
      resolveId(id) { return id.endsWith('identity/identity.js') ? '\0stub-identity' : null },
      load(id) { return id === '\0stub-identity' ? 'export async function getPlayerUid() { return globalThis.__currentUid }' : null },
    }],
  })
  local = await vite.ssrLoadModule('/src/data/roomsRepository.local.js')
})
after(() => vite?.close())

const as = (uid) => { globalThis.__currentUid = uid }
const readLocal = (code) => JSON.parse(store.get(`killer:rooms:${code}`))
const codeOf = async (promise) => {
  try { await promise; return 'ok' } catch (err) { return err.code ?? err.message }
}

// Chaque test a ses propres uids : createRoom impose 30 s entre deux
// créations d'un même joueur, en local aussi.
async function startedRoom(prefix) {
  const [a, b, c] = [`${prefix}1`, `${prefix}2`, `${prefix}3`]
  const { code } = await local.createRoom({ uid: a, pseudo: 'A' })
  await local.joinRoom({ uid: b, pseudo: 'B', code })
  await local.joinRoom({ uid: c, pseudo: 'C', code })
  await local.startGame({ uid: a, code })
  return { code, uids: [a, b, c] }
}

test('applyDeathRefusal (pur)', () => {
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
  assert.ok(!('v' in next.claims))
  assert.equal(next.claims.k?.killerUid, 'y')
  assert.equal(next.players.v.deathRefusalUsed, true)
  assert.deepEqual([next.players.v.alive, next.players.v.targetUid, next.players.v.missionId], [true, 'y', 'm-v'])
  const { refusedByUid, missionId, ...killerRest } = next.players.k
  const { missionId: _old, ...killerBefore } = room.players.k
  assert.deepEqual([refusedByUid, missionId, killerRest], ['v', 'm-new', killerBefore])
  assert.deepEqual(next.players.y, room.players.y)
  assert.equal(next.kills, room.kills)
  assert.equal(JSON.stringify(room), snapshot, 'room d’entrée non mutée')
})

test('local : refuseDeath', async () => {
  const { code, uids } = await startedRoom('r')
  const players = readLocal(code).players
  const victim = uids[0]
  const killer = Object.keys(players).find((uid) => players[uid].targetUid === victim)
  const third = uids.find((uid) => uid !== killer && uid !== victim)

  as(victim)
  assert.equal(await codeOf(local.refuseDeath({ code, victimUid: victim })), 'NO_PENDING_CLAIM')
  as(killer)
  await local.declareKill({ code, killerUid: killer })
  as(third)
  assert.equal(await codeOf(local.refuseDeath({ code, victimUid: victim })), 'IDENTITY_MISMATCH')
  as(victim)
  const before = readLocal(code)
  assert.equal(await codeOf(local.refuseDeath({ code, victimUid: victim })), 'ok')
  const room = readLocal(code)
  assert.notEqual(room.players[killer].missionId, before.claims[victim].missionId)
  assert.ok(MISSIONS.some((m) => m.id === room.players[killer].missionId))
  assert.equal(room.players[killer].targetUid, victim)
  assert.equal(room.players[victim].missionId, before.players[victim].missionId)
  assert.equal(room.players[victim].alive, true)
  assert.equal(room.players[victim].deathRefusalUsed, true)
  assert.ok(!room.claims[victim] && !room.kills[victim])
  assert.equal(room.players[killer].refusedByUid, victim)

  as(killer)
  await local.declareKill({ code, killerUid: killer })
  as(victim)
  assert.equal(await codeOf(local.refuseDeath({ code, victimUid: victim })), 'DEATH_REFUSAL_ALREADY_USED')
  assert.equal(await codeOf(local.confirmKill({ code, victimUid: victim })), 'ok')
  assert.equal(readLocal(code).players[victim].alive, false)
  assert.equal(readLocal(code).kills[victim]?.killerUid, killer)
})

test('local : cancelKill', async () => {
  const { code, uids } = await startedRoom('c')
  const players = readLocal(code).players
  const killer = uids[0]
  const victim = players[killer].targetUid
  const hunter = Object.keys(players).find((uid) => players[uid].targetUid === killer)

  as(killer)
  assert.equal(await codeOf(local.cancelKill({ code, killerUid: killer })), 'NO_PENDING_CLAIM')
  as(hunter)
  await local.declareKill({ code, killerUid: hunter })
  as(killer)
  assert.equal(await codeOf(local.cancelKill({ code, killerUid: killer })), 'NO_PENDING_CLAIM', 'seul un claim CONTRE le tueur')
  await local.declareKill({ code, killerUid: killer })
  as(victim)
  assert.equal(await codeOf(local.cancelKill({ code, killerUid: killer })), 'IDENTITY_MISMATCH')
  as(killer)
  const before = readLocal(code)
  assert.equal(await codeOf(local.cancelKill({ code, killerUid: killer })), 'ok')
  const room = readLocal(code)
  assert.ok(!room.claims[victim])
  assert.equal(room.claims[killer]?.killerUid, hunter)
  assert.deepEqual(room.players, before.players)
  assert.deepEqual(room.kills, before.kills)

  assert.equal(await codeOf(local.declareKill({ code, killerUid: killer })), 'ok')
  as(victim)
  await local.refuseDeath({ code, victimUid: victim })
  as(killer)
  assert.equal(await codeOf(local.cancelKill({ code, killerUid: killer })), 'NO_PENDING_CLAIM')
  await local.declareKill({ code, killerUid: killer })
  assert.equal(await codeOf(local.cancelKill({ code, killerUid: killer })), 'ok')
  assert.equal(readLocal(code).players[killer].refusedByUid, victim, 'refusedByUid conservé')
})

test('local : lobby (départ, expulsion et bannissement, plafond de missions)', async () => {
  const { code } = await local.createRoom({ uid: 'l1', pseudo: 'Hôte' })
  await local.joinRoom({ uid: 'l2', pseudo: 'Deux', code })
  await local.joinRoom({ uid: 'l3', pseudo: 'Trois', code })
  for (let i = 0; i < 5; i++) await local.addCustomMission({ uid: 'l2', code, text: `Mission ${i}` })
  assert.equal(await codeOf(local.addCustomMission({ uid: 'l2', code, text: 'Sixième' })), 'TOO_MANY_MISSIONS')
  await local.leaveRoom({ uid: 'l3', code })
  assert.equal(readLocal(code).playerCount, 2)
  assert.equal(await codeOf(local.joinRoom({ uid: 'l3', pseudo: 'Trois', code })), 'ok', 'un joueur parti revient')
  await local.kickPlayer({ uid: 'l1', code, playerUid: 'l2' })
  const room = readLocal(code)
  assert.equal(room.players.l2, undefined)
  assert.equal(Object.keys(room.customMissions).length, 0, 'missions de l’expulsé supprimées')
  assert.equal(await codeOf(local.joinRoom({ uid: 'l2', pseudo: 'Deux', code })), 'KICKED')
  assert.equal(await codeOf(local.leaveRoom({ uid: 'l1', code })), 'HOST_CANNOT_LEAVE')
  assert.equal(await codeOf(local.createRoom({ uid: 'l1', pseudo: 'Hôte' })), 'ROOM_CREATION_TOO_SOON')
})
