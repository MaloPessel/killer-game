// Purge des rooms (lot 6) : le vrai scripts/purge-rooms.mjs, lancé comme à
// la main, contre l'émulateur (firebase emulators:exec fournit
// FIREBASE_DATABASE_EMULATOR_HOST : le script passe alors par l'API REST de
// l'émulateur au lieu de la CLI, avec les mêmes requêtes). Les rooms des
// autres tests de la suite sont récentes : elles servent aussi de témoins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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

// Base vide ou partielle (bug vu sur la prod après la bascule, dont rooms et
// private avaient été vidés à la main) : chaque cas dans son propre espace
// de noms de l'émulateur, donc sans les rooms des autres tests. Un nœud
// absent est lu comme null : 0 room, aucune erreur.
async function nsAdmin(project, method, path, body) {
  const res = await fetch(`http://127.0.0.1:9000/${path}.json?ns=${project}-default-rtdb`, {
    method,
    headers: { Authorization: 'Bearer owner' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  assert.ok(res.ok, `${method} ${path} : ${res.status}`)
  return res.json()
}

// Les règles du projet (et donc leurs .indexOn, dont la purge a besoin),
// comme sur la prod : l'émulateur ne les applique d'office qu'à l'espace de
// noms principal.
async function loadProjectRules(project) {
  const res = await fetch(`http://127.0.0.1:9000/.settings/rules.json?ns=${project}-default-rtdb`, {
    method: 'PUT',
    headers: { Authorization: 'Bearer owner' },
    body: readFileSync(new URL('../../database.rules.json', import.meta.url), 'utf8'),
  })
  assert.ok(res.ok, `règles de ${project} : ${res.status} ${await res.text()}`)
}

test('base vide (ni rooms, ni private, ni users) : 0 room, rien à purger, aucune erreur', async () => {
  await loadProjectRules('demo-purge-empty')
  for (const args of [['--project', 'demo-purge-empty'], ['--project', 'demo-purge-empty', '--apply']]) {
    const result = purge(args)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stderr, '', 'aucune erreur ni nouvelle tentative')
    assert.match(result.stdout, /Rooms à supprimer : 0/)
    assert.match(result.stdout, /private\/ orphelins : 0/)
    assert.match(result.stdout, /users\/ sans room depuis 30 jours : 0/)
    assert.match(result.stdout, /Rien à purger\./)
  }
})

test('rooms et private absents, users seul : l’horodatage périmé est purgé quand même', async () => {
  const project = 'demo-purge-users-only'
  await loadProjectRules(project)
  const old = Date.now() - ROOM_RETENTION_MS - 2 * 60 * 60_000
  await nsAdmin(project, 'PUT', 'users', { 'u-old': { lastRoomAt: old }, 'u-new': { lastRoomAt: Date.now() } })

  const dry = purge(['--project', project])
  assert.equal(dry.status, 0, dry.stderr)
  assert.match(dry.stdout, /Rooms à supprimer : 0/)
  assert.match(dry.stdout, /users\/ sans room depuis 30 jours : 1/)

  const applied = purge(['--project', project, '--apply'])
  assert.equal(applied.status, 0, applied.stderr)
  assert.deepEqual(Object.keys(await nsAdmin(project, 'GET', 'users')), ['u-new'], 'seul l’horodatage récent reste')
})
