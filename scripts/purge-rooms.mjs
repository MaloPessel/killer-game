#!/usr/bin/env node
// Purge des rooms de plus de 30 jours (lot 6), à lancer à la main, une fois
// par mois (voir NOTES.md, `npm run purge:rooms`, et PLAN-PUBLIC.md, lot 6).
//
//   node scripts/purge-rooms.mjs --project staging            simulation
//   node scripts/purge-rooms.mjs --project staging --apply    suppression
//   node scripts/purge-rooms.mjs --project prod --apply       + confirmation tapée
//
// Supprime, en une écriture administrateur par lot de chemins :
// - rooms/{code} dont createdAt a 30 jours ou plus (le seuil exact des
//   règles, game/retention.js : ces rooms sont déjà gelées, plus personne ne
//   peut y écrire), ou qui n'en ont pas ;
// - private/{code} de ces rooms, et ceux dont la room n'existe plus ;
// - users/{uid} dont lastRoomAt a 30 jours ou plus (le délai de création ne
//   compte que les 30 dernières secondes, ce nœud ne sert plus à rien).
//
// Passe par la CLI firebase déjà connectée (aucune clé de compte de service).
// Les requêtes triées s'appuient sur les .indexOn des règles (createdAt,
// lastRoomAt) : la base visée doit avoir les règles du lot 6.
//
// Sous `firebase emulators:exec` (FIREBASE_DATABASE_EMULATOR_HOST défini),
// les mêmes requêtes partent directement vers l'API REST de l'émulateur :
// la CLI 15.34 n'y arrive pas pour un projet demo-* (elle interroge d'abord
// les vraies API Google, puis construit une URL sans schéma). C'est ce que
// fait tests/integration/purge.test.mjs.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline/promises'
import { ROOM_RETENTION_DAYS, ROOM_RETENTION_MS, isRoomExpired } from '../src/game/retention.js'
import { withRetry } from './retry.mjs'

const ROOT = new URL('../', import.meta.url).pathname
const FIREBASE_BIN = join(ROOT, 'node_modules/firebase-tools/lib/bin/firebase.js')
const EMULATOR_HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST
// Chemins supprimés par écriture : une écriture multi-chemins reste petite.
const PATHS_PER_UPDATE = 300

const USAGE = `Usage : node scripts/purge-rooms.mjs --project <prod|staging|id> [--apply]
  --project  obligatoire : alias de .firebaserc ou identifiant de projet
  --apply    supprime réellement (sans lui : simulation, rien n'est écrit)`

function fail(message) {
  console.error(message)
  process.exit(1)
}

const tmp = mkdtempSync(join(tmpdir(), 'purge-rooms-'))
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }))

// Node 22 essaie chaque adresse d'un hôte (IPv6 puis IPv4, « happy
// eyeballs ») en ne laissant que 250 ms à chacune. Sous WSL, l'IPv6 de la
// base est injoignable et l'IPv4 met parfois 800 ms à répondre : une requête
// sur quatre environ échouait en AggregateError [ETIMEDOUT] (mesuré sur
// staging), et la CLI ne réessaie pas ce cas. 2,5 s par adresse suffisent
// (20 sur 20 mesurés).
const CHILD_NODE_OPTIONS = [process.env.NODE_OPTIONS, '--network-family-autoselection-attempt-timeout=2500'].filter(Boolean).join(' ')

const onRetry = (label) => (message, n) =>
  console.error(`  ${label} : erreur réseau passagère, tentative ${n}… (${message.split('\n').find((l) => /Error|error/.test(l))?.trim() ?? message.trim()})`)

async function firebase(command) {
  const result = await withRetry(() => {
    const run = spawnSync(process.execPath, [FIREBASE_BIN, ...command, '--project', projectId, '--non-interactive'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, NODE_NO_WARNINGS: '1', NODE_OPTIONS: CHILD_NODE_OPTIONS },
    })
    return run.status === 0 ? { ok: true } : { ok: false, message: [run.stdout, run.stderr].join('\n').trim() }
  }, { onRetry: onRetry(`firebase ${command[0]} ${command[1]}`) })
  if (!result.ok) fail(`firebase ${command[0]} a échoué :\n${result.message}`)
}

async function emulator(method, path, { query = {}, body } = {}) {
  const url = new URL(`http://${EMULATOR_HOST}/${path}.json`)
  url.searchParams.set('ns', `${projectId}-default-rtdb`)
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  const result = await withRetry(async () => {
    try {
      const res = await fetch(url, {
        method,
        headers: { Authorization: 'Bearer owner' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (!res.ok) return { ok: false, message: `${res.status} ${await res.text()}` }
      return { ok: true, value: await res.json() }
    } catch (err) {
      return { ok: false, message: `${err.message} ${err.cause?.code ?? ''}` }
    }
  }, { onRetry: onRetry(`émulateur ${method} /${path}`) })
  if (!result.ok) fail(`émulateur ${method} /${path} : ${result.message}`)
  return result.value
}

/**
 * Lecture administrateur. `shallow` : les clés seulement. `orderBy` +
 * `endAt` : les enfants dont ce champ vaut au plus `endAt` (ou qui ne l'ont
 * pas, triés en premier). Rend toujours un objet.
 */
async function get(path, { shallow = false, orderBy, endAt } = {}) {
  if (EMULATOR_HOST) {
    const query = {}
    if (shallow) query.shallow = 'true'
    if (orderBy) Object.assign(query, { orderBy: JSON.stringify(orderBy), endAt: JSON.stringify(endAt) })
    return (await emulator('GET', path.slice(1), { query })) ?? {}
  }
  // La sortie passe par un fichier : la CLI écrit parfois des avis sur
  // stdout, qui casseraient le JSON.
  const file = join(tmp, 'get.json')
  const flags = [...(shallow ? ['--shallow'] : []), ...(orderBy ? ['--order-by', orderBy, '--end-at', String(endAt)] : [])]
  await firebase(['database:get', path, '-o', file, ...flags])
  // Nœud absent : la base répond null. Fichier vide : rien non plus.
  const text = readFileSync(file, 'utf8').trim()
  return (text ? JSON.parse(text) : null) ?? {}
}

async function removePaths(paths) {
  for (let i = 0; i < paths.length; i += PATHS_PER_UPDATE) {
    const updates = Object.fromEntries(paths.slice(i, i + PATHS_PER_UPDATE).map((p) => [p, null]))
    if (EMULATOR_HOST) {
      await emulator('PATCH', '', { body: updates })
    } else {
      const file = join(tmp, 'update.json')
      writeFileSync(file, JSON.stringify(updates))
      await firebase(['database:update', '/', file, '--force'])
    }
    console.log(`  ${Math.min(i + PATHS_PER_UPDATE, paths.length)}/${paths.length} chemins supprimés`)
  }
}

const formatDate = (ms) => (typeof ms === 'number' ? new Date(ms).toISOString().slice(0, 10) : 'sans date')

// --- Arguments ---------------------------------------------------------------

let args
try {
  ;({ values: args } = parseArgs({
    options: { project: { type: 'string' }, apply: { type: 'boolean', default: false }, help: { type: 'boolean' } },
  }))
} catch (err) {
  fail(`${err.message}\n\n${USAGE}`)
}
if (args.help) {
  console.log(USAGE)
  process.exit(0)
}
if (!args.project) fail(`--project est obligatoire : aucune base n'est visée par défaut.\n\n${USAGE}`)

const aliases = JSON.parse(readFileSync(join(ROOT, '.firebaserc'), 'utf8')).projects ?? {}
const projectId = aliases[args.project] ?? args.project
const isProd = projectId === aliases.prod

// Vérifié avant toute lecture : sans terminal, la confirmation tapée plus
// bas ne pourrait pas être demandée.
if (args.apply && isProd && !process.stdin.isTTY) {
  fail('La purge de la prod demande une confirmation tapée : lance le script dans un terminal interactif.')
}

// --- Inventaire --------------------------------------------------------------

// Heure de la machine, moins une marge : les règles gèlent sur l'heure du
// serveur, et une horloge locale en avance supprimerait sinon des rooms
// encore actives. Une room gelée depuis moins d'une heure attend le passage
// suivant.
const CLOCK_MARGIN_MS = 60 * 60 * 1000
const now = Date.now() - CLOCK_MARGIN_MS
const threshold = now - ROOM_RETENTION_MS

console.log(`Projet ${projectId}${isProd ? ' (PROD)' : ''}${EMULATOR_HOST ? ` (émulateur ${EMULATOR_HOST})` : ''} : rooms créées avant le ${new Date(threshold).toISOString()} (${ROOM_RETENTION_DAYS} jours).`)

// private/ d'abord, rooms/ ensuite : un private/{code} lu avant que sa room
// soit créée serait pris pour un orphelin. Dans cet ordre, sa room existe
// déjà quand on liste rooms/ (private/ n'est écrit qu'au lancement).
const privateCodes = Object.keys(await get('/private', { shallow: true }))
const roomCodes = new Set(Object.keys(await get('/rooms', { shallow: true })))

// Le tri côté serveur réduit ce qui est téléchargé ; le filtre ici refait la
// même comparaison, pour qu'une option mal transmise ne puisse jamais
// élargir la purge à des rooms récentes. Une room sans createdAt est triée
// en premier par le serveur et traitée comme gelée, comme le font les règles.
const expiredRooms = Object.entries(await get('/rooms', { orderBy: 'createdAt', endAt: threshold }))
  .filter(([, room]) => isRoomExpired(room, now))
  .sort(([, a], [, b]) => (a?.createdAt ?? 0) - (b?.createdAt ?? 0))
const expiredCodes = new Set(expiredRooms.map(([code]) => code))
const orphanPrivates = privateCodes.filter((code) => !roomCodes.has(code) && !expiredCodes.has(code))

const staleUsers = Object.entries(await get('/users', { orderBy: 'lastRoomAt', endAt: threshold }))
  .filter(([, user]) => !(typeof user?.lastRoomAt === 'number' && user.lastRoomAt > threshold))
  .map(([uid]) => uid)

console.log(`\nRooms à supprimer : ${expiredRooms.length}`)
for (const [code, room] of expiredRooms) {
  const players = Object.keys(room?.players ?? {}).length
  console.log(`  ${code}  créée le ${formatDate(room?.createdAt)}  ${room?.status ?? '?'}  ${players} joueur${players > 1 ? 's' : ''}`)
}
console.log(`private/ orphelins : ${orphanPrivates.length}${orphanPrivates.length ? ` (${orphanPrivates.join(', ')})` : ''}`)
console.log(`users/ sans room depuis ${ROOM_RETENTION_DAYS} jours : ${staleUsers.length}`)

const paths = [
  ...[...expiredCodes].flatMap((code) => [`rooms/${code}`, `private/${code}`]),
  ...orphanPrivates.map((code) => `private/${code}`),
  ...staleUsers.map((uid) => `users/${uid}`),
]

if (paths.length === 0) {
  console.log('\nRien à purger.')
  process.exit(0)
}
if (!args.apply) {
  console.log(`\nSimulation : rien n'a été supprimé. Relance avec --apply pour supprimer ces ${paths.length} chemins.`)
  process.exit(0)
}

// --- Suppression -------------------------------------------------------------

if (isProd) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(`\nSuppression définitive sur la PROD. Tape « ${projectId} » pour confirmer : `)
  rl.close()
  if (answer.trim() !== projectId) fail('Confirmation incorrecte : rien n’a été supprimé.')
}

console.log(`\nSuppression de ${paths.length} chemins…`)
await removePaths(paths)
console.log('Purge terminée.')
process.exit(0)
