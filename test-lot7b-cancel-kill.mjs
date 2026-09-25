// Lot B de « annuler un kill déclaré » : appelle le VRAI cancelKill de
// roomsRepository.firebase.js (et declareKill/createRoom/startGame pour le
// tueur), chargé via l'API SSR de Vite comme test-lot6b-refuse-death.mjs,
// puis le cancelKill de roomsRepository.local.js, réellement exécuté
// (localStorage/window simulés, identity.js remplacé par un stub).
//
// Limite : src/firebase/app.js initialise UNE app par défaut, donc une seule
// identité par chargement du module. Ici c'est le tueur qui passe par le
// vrai module ; la victime, le troisième joueur et l'observateur sont des
// clients SDK du script.
//
// Lectures de vérification : via `observer`, client indépendant sans
// listener (voir NOTES.md, « Second SDK gotcha »).
//
// Lancer avec : node --env-file=.env.local test-lot7b-cancel-kill.mjs
// Non branché à un runner, lancé à la main.

import { createServer } from 'vite'
import { initializeApp, deleteApp } from 'firebase/app'
import { getAuth, signInAnonymously } from 'firebase/auth'
import { getDatabase, ref, runTransaction, get, set, update, onValue, goOffline, goOnline } from 'firebase/database'

const results = []
function check(label, cond, detail = '') {
  results.push(Boolean(cond))
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}
async function expectCode(label, expected, fn) {
  let got
  try {
    await fn()
    got = 'ok'
  } catch (err) {
    got = err.code ?? err.message
  }
  check(label, got === expected, `(attendu=${expected}, obtenu=${got})`)
}

// ---------------------------------------------------------------------------
console.log('=== cancelKill réel (roomsRepository.firebase.js via Vite SSR) ===')
const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' })
const repo = await vite.ssrLoadModule('/src/data/roomsRepository.firebase.js')
const fbApp = await vite.ssrLoadModule('/src/firebase/app.js')
const { user: killerUser } = await signInAnonymously(fbApp.auth)
const K = { name: 'K', uid: killerUser.uid, db: fbApp.db }

const firebaseConfig = {
  apiKey: process.env.VITE_FIREBASE_API_KEY,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: process.env.VITE_FIREBASE_DATABASE_URL,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.VITE_FIREBASE_APP_ID,
}
async function makeClient(name) {
  const app = initializeApp(firebaseConfig, name)
  const { user } = await signInAnonymously(getAuth(app))
  return { name, app, db: getDatabase(app), uid: user.uid }
}
const A = await makeClient('A')
const B = await makeClient('B')
const observer = await makeClient('observer')

function waitForRoom(client, code, predicate, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let unsubscribe = null
    let done = false
    const timer = setTimeout(() => {
      done = true
      if (unsubscribe) unsubscribe()
      reject(new Error(`waitForRoom timeout (${client.name})`))
    }, timeoutMs)
    unsubscribe = onValue(ref(client.db, `rooms/${code}`), (snap) => {
      if (done || !predicate(snap.val())) return
      done = true
      clearTimeout(timer)
      queueMicrotask(() => unsubscribe())
      resolve()
    })
  })
}
const serverRoom = async (code) => (await get(ref(observer.db, `rooms/${code}`))).val()

// Room : le tueur la crée et la démarre avec les vraies fonctions du module
// (avec un listener actif, comme roomScreen.js), A et B rejoignent via le SDK.
const { code } = await repo.createRoom({ uid: K.uid, pseudo: 'K' })
for (const p of [A, B]) await set(ref(p.db, `rooms/${code}/players/${p.uid}`), { pseudo: p.name, alive: true, joinedAt: Date.now() })
const unsubs = [K, A, B].map((c) => onValue(ref(c.db, `rooms/${code}`), () => {}))
await waitForRoom(K, code, (room) => Object.keys(room?.players ?? {}).length === 3)
await repo.startGame({ uid: K.uid, code })
await waitForRoom(observer, code, (room) => room?.status === 'playing')

// Assignation aléatoire (vrai startGame) : chaîne K→V→O→K à 3 joueurs.
// Aucun client n'écoute private/ dans ce script : ces get() partent au serveur.
const privateOf = async (c) => (await get(ref(c.db, `private/${code}/${c.uid}`))).val()
const kPrivateAtStart = await privateOf(K)
const V = kPrivateAtStart.targetUid === A.uid ? A : B
const O = V === A ? B : A
check(`room ${code} démarrée, cible de K identifiée (${V.name}), ${O.name} cible K`, (await privateOf(O)).targetUid === K.uid)

const claimOn = (victim) => (room) => room?.claims?.[victim.uid]?.status === 'pending'
const noClaimOn = (victim) => (room) => !room?.claims?.[victim.uid]

await expectCode('ROOM_NOT_FOUND sur un code inexistant', 'ROOM_NOT_FOUND', () =>
  repo.cancelKill({ code: 'ZZZZ', killerUid: K.uid }))
await expectCode('NO_PENDING_CLAIM sans aucun claim (pré-check)', 'NO_PENDING_CLAIM', () =>
  repo.cancelKill({ code, killerUid: K.uid }))

// Un claim où K est la VICTIME ne doit jamais être pris pour le sien.
await runTransaction(ref(O.db, `rooms/${code}/claims/${K.uid}`), (cur) =>
  cur !== null ? undefined : { killerUid: O.uid, missionId: 'm-o', status: 'pending', declaredAt: Date.now() })
await waitForRoom(K, code, claimOn(K))
await expectCode('NO_PENDING_CLAIM quand seul un claim CONTRE K existe', 'NO_PENDING_CLAIM', () =>
  repo.cancelKill({ code, killerUid: K.uid }))
check('… claim O→K intact', (await serverRoom(code)).claims?.[K.uid]?.killerUid === O.uid)

// Annulation réelle, avec le claim O→K toujours en place à côté.
await repo.declareKill({ code, killerUid: K.uid })
await waitForRoom(V, code, claimOn(V))
await expectCode('annulation réelle', 'ok', () => repo.cancelKill({ code, killerUid: K.uid }))
{
  const room = await serverRoom(code)
  const kPriv = await privateOf(K)
  check('… claim K→V supprimé', !room.claims?.[V.uid])
  check('… claim O→K intact', room.claims?.[K.uid]?.killerUid === O.uid)
  check('… V vivant, deathRefusalUsed absent', room.players[V.uid].alive === true && room.players[V.uid].deathRefusalUsed === undefined)
  check('… aucune entrée kills', !room.kills)
  check('… cible/mission de K inchangées',
    kPriv.targetUid === kPrivateAtStart.targetUid && kPriv.missionId === kPrivateAtStart.missionId)
  check('… refusedByUid de K absent', kPriv.refusedByUid === undefined)
}
await expectCode('seconde annulation → NO_PENDING_CLAIM', 'NO_PENDING_CLAIM', () =>
  repo.cancelKill({ code, killerUid: K.uid }))
await set(ref(O.db, `rooms/${code}/claims/${K.uid}`), null) // O retire son claim, plus utile ici

await waitForRoom(K, code, noClaimOn(V))
await expectCode('redéclaration juste après l\'annulation', 'ok', () => repo.declareKill({ code, killerUid: K.uid }))

// Remappage PERMISSION_DENIED → NO_PENDING_CLAIM, rendu déterministe : K
// passe hors ligne avec son claim en cache, la victime le refuse côté serveur,
// K lance cancelKill (pré-checks passés sur le cache), puis revient en ligne
// — le serveur rejette alors l'update.
await waitForRoom(V, code, claimOn(V))
await waitForRoom(K, code, claimOn(V))
goOffline(K.db)
await update(ref(V.db), {
  [`rooms/${code}/claims/${V.uid}`]: null,
  [`rooms/${code}/players/${V.uid}/deathRefusalUsed`]: true,
  [`private/${code}/${K.uid}/refusedByUid`]: V.uid,
})
check('… V a refusé côté serveur pendant que K est hors ligne', (await serverRoom(code)).players[V.uid].deathRefusalUsed === true)
const stalePromise = repo.cancelKill({ code, killerUid: K.uid })
let staleSettled = false
stalePromise.then(() => { staleSettled = true }, () => { staleSettled = true })
await new Promise((r) => setTimeout(r, 300))
// Toujours en attente hors ligne = pré-checks passés, update() en file : le
// NO_PENDING_CLAIM attendu ci-dessous vient donc bien du serveur
// (PERMISSION_DENIED remappé), pas du pré-check, qui donne le même code.
check('… pré-checks passés sur le cache, update() en attente hors ligne', !staleSettled)
goOnline(K.db)
await expectCode('annulation d\'un claim déjà refusé côté serveur → NO_PENDING_CLAIM (remappé)', 'NO_PENDING_CLAIM', () => stalePromise)
{
  const room = await serverRoom(code)
  check('… refus de V conservé, V vivant, aucun claim', room.players[V.uid].deathRefusalUsed === true && room.players[V.uid].alive === true && !room.claims?.[V.uid])
  check('… refusedByUid = V chez K', (await privateOf(K)).refusedByUid === V.uid)
}

// refusedByUid volontairement conservé par l'annulation (décision du plan).
await waitForRoom(K, code, noClaimOn(V))
await repo.declareKill({ code, killerUid: K.uid })
await waitForRoom(K, code, claimOn(V))
await expectCode('annulation après un refus de la cible', 'ok', () => repo.cancelKill({ code, killerUid: K.uid }))
check('… refusedByUid = V toujours présent chez K', (await privateOf(K)).refusedByUid === V.uid)

// Après une confirmation, plus rien à annuler.
await waitForRoom(K, code, noClaimOn(V))
await repo.declareKill({ code, killerUid: K.uid })
await waitForRoom(V, code, claimOn(V))
{
  const r = await runTransaction(ref(V.db, `rooms/${code}/claims/${V.uid}`), (cur) => (!cur || cur.status !== 'pending' ? undefined : null))
  check('… V consomme le claim (transaction de confirmKill)', r.committed)
  await update(ref(V.db), { [`rooms/${code}/players/${V.uid}/alive`]: false })
}
await waitForRoom(K, code, noClaimOn(V))
await expectCode('annulation après confirmation → NO_PENDING_CLAIM', 'NO_PENDING_CLAIM', () =>
  repo.cancelKill({ code, killerUid: K.uid }))
check('… V mort', (await serverRoom(code)).players[V.uid].alive === false)

unsubs.forEach((u) => u())
await Promise.all([A, B, observer].map((c) => deleteApp(c.app)))
await deleteApp(fbApp.app)
await vite.close()

// ---------------------------------------------------------------------------
console.log('\n=== cancelKill local (roomsRepository.local.js, exécuté pour de vrai) ===')
{
  // Ce que le navigateur fournirait : localStorage + window (EventTarget).
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  }
  globalThis.window = new EventTarget()
  // identity.js remplacé par un stub : l'uid « courant » (celui que
  // assertActingAsCurrentPlayer compare) est piloté par le script.
  globalThis.__currentUid = null
  const localVite = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
    plugins: [{
      name: 'stub-identity',
      enforce: 'pre',
      resolveId(id) { return id.endsWith('identity/identity.js') ? '\0stub-identity' : null },
      load(id) { return id === '\0stub-identity' ? 'export async function getPlayerUid() { return globalThis.__currentUid }' : null },
    }],
  })
  const local = await localVite.ssrLoadModule('/src/data/roomsRepository.local.js')
  const as = (uid) => { globalThis.__currentUid = uid }
  const readLocal = (code) => JSON.parse(store.get(`killer:rooms:${code}`))

  const { code } = await local.createRoom({ uid: 'u1', pseudo: 'U1' })
  await local.joinRoom({ uid: 'u2', pseudo: 'U2', code })
  await local.joinRoom({ uid: 'u3', pseudo: 'U3', code })
  await local.startGame({ uid: 'u1', code })
  const players = readLocal(code).players
  const killer = 'u1'
  const victim = players[killer].targetUid
  const hunter = Object.keys(players).find((uid) => players[uid].targetUid === killer)

  as(killer)
  await expectCode('local : NO_PENDING_CLAIM sans claim', 'NO_PENDING_CLAIM', () => local.cancelKill({ code, killerUid: killer }))
  as(hunter)
  await local.declareKill({ code, killerUid: hunter })
  as(killer)
  await expectCode('local : NO_PENDING_CLAIM quand seul un claim CONTRE le tueur existe', 'NO_PENDING_CLAIM', () =>
    local.cancelKill({ code, killerUid: killer }))
  await local.declareKill({ code, killerUid: killer })
  as(victim)
  await expectCode('local : IDENTITY_MISMATCH si un autre joueur annule à la place du tueur', 'IDENTITY_MISMATCH', () =>
    local.cancelKill({ code, killerUid: killer }))
  as(killer)
  const before = readLocal(code)
  await expectCode('local : annulation réelle', 'ok', () => local.cancelKill({ code, killerUid: killer }))
  {
    const room = readLocal(code)
    check('local : … claim du tueur supprimé, claim contre le tueur intact',
      !room.claims[victim] && room.claims[killer]?.killerUid === hunter)
    check('local : … joueurs et kills strictement inchangés',
      JSON.stringify(room.players) === JSON.stringify(before.players) && JSON.stringify(room.kills) === JSON.stringify(before.kills))
  }
  await expectCode('local : redéclaration après annulation', 'ok', () => local.declareKill({ code, killerUid: killer }))
  as(victim)
  await local.refuseDeath({ code, victimUid: victim })
  as(killer)
  await expectCode('local : annulation après refus de la cible → NO_PENDING_CLAIM', 'NO_PENDING_CLAIM', () =>
    local.cancelKill({ code, killerUid: killer }))
  await local.declareKill({ code, killerUid: killer })
  await expectCode('local : annulation après un refus', 'ok', () => local.cancelKill({ code, killerUid: killer }))
  check('local : … refusedByUid conservé sur le tueur', readLocal(code).players[killer].refusedByUid === victim)
  await localVite.close()
}
const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} vérifications OK.`)
process.exit(failed ? 1 : 0)
