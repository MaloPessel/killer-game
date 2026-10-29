// Purge des rooms (lot 6) : le vrai scripts/purge-rooms.mjs, lancé comme à
// la main, contre l'émulateur (firebase emulators:exec fournit
// FIREBASE_DATABASE_EMULATOR_HOST : le script passe alors par l'API REST de
// l'émulateur au lieu de la CLI, avec les mêmes requêtes). Les rooms des
// autres tests de la suite sont récentes : elles servent aussi de témoins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { admin } from './harness.mjs'
import { generateRoomCode } from '../../src/game/lobby.js'
import { ROOM_RETENTION_MS } from '../../src/game/retention.js'

const SCRIPT = new URL('../../scripts/purge-rooms.mjs', import.meta.url).pathname

function purge(args, options = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', ...options })
}

const room = (code, createdAt, status = 'finished') => ({
  code,
  hostUid: 'u-host',
  status,
  createdAt,
  playerCount: 1,
  players: { 'u-host': { pseudo: 'Hôte', alive: true, joinedAt: createdAt } },
})

async function seedRetentionFixture() {
  const now = Date.now()
  // Au-delà de la marge d'horloge du script (1 h) d'un côté, en deçà du
  // gel de l'autre.
  const old = now - ROOM_RETENTION_MS - 2 * 60 * 60_000
  const recent = now - ROOM_RETENTION_MS + 60 * 60_000
  const codes = { old: generateRoomCode(), oldLobby: generateRoomCode(), recent: generateRoomCode(), orphan: generateRoomCode() }
  await admin('PATCH', '', {
    [`rooms/${codes.old}`]: room(codes.old, old),
    [`rooms/${codes.oldLobby}`]: room(codes.oldLobby, old - 5 * 24 * 3600_000, 'lobby'),
    [`rooms/${codes.recent}`]: room(codes.recent, recent, 'playing'),
    [`private/${codes.old}/u-host`]: { refusedByUid: 'u-x' },
    [`private/${codes.recent}/u-host`]: { targetUid: 'u-host', missionId: 'compliment' },
    [`private/${codes.orphan}/u-host`]: { refusedByUid: 'u-x' },
    'users/u-purge-old': { lastRoomAt: old },
    'users/u-purge-recent': { lastRoomAt: recent },
  })
  return codes
}

const exists = async (path) => (await admin('GET', path)) !== null

test('--project est obligatoire, et rien n’est lu sans lui', () => {
  const result = purge(['--apply'])
  assert.equal(result.status, 1)
  assert.match(result.stderr, /--project est obligatoire/)
})

test('la prod exige un terminal pour la confirmation tapée', () => {
  const result = purge(['--project', 'prod', '--apply'], { input: 'killer-game-16c78\n' })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /terminal interactif/)
})

test('simulation par défaut, puis --apply ne supprime que ce qui a 30 jours', async () => {
  const codes = await seedRetentionFixture()
  const target = ['--project', 'demo-killer']

  const dry = purge(target)
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /Simulation : rien n'a été supprimé/)
  assert.match(dry.stdout, new RegExp(codes.old))
  assert.match(dry.stdout, new RegExp(codes.oldLobby))
  assert.doesNotMatch(dry.stdout, new RegExp(codes.recent))
  assert.ok(await exists(`rooms/${codes.old}`), 'la simulation n’a rien supprimé')
  assert.ok(await exists('users/u-purge-old'))

  const applied = purge([...target, '--apply'])
  assert.equal(applied.status, 0, applied.stderr)
  assert.match(applied.stdout, /Purge terminée/)

  for (const path of [`rooms/${codes.old}`, `rooms/${codes.oldLobby}`, `private/${codes.old}`, `private/${codes.orphan}`, 'users/u-purge-old']) {
    assert.equal(await exists(path), false, `${path} supprimé`)
  }
  for (const path of [`rooms/${codes.recent}`, `private/${codes.recent}`, 'users/u-purge-recent']) {
    assert.equal(await exists(path), true, `${path} conservé`)
  }

  // Un second passage n'a plus rien de vieux à supprimer.
  const again = purge(target)
  assert.equal(again.status, 0, again.stderr)
  assert.doesNotMatch(again.stdout, new RegExp(`${codes.old}|${codes.oldLobby}|${codes.orphan}|u-purge-old`))
})
