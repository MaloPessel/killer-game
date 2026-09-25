// Lots B/C du « refus de mort » : appelle le VRAI roomsRepository.firebase.js
// (refuseDeath, et confirmKill/joinRoom pour la victime) plutôt qu'une
// réplique. Contrairement à test-lot5/test-lot6, le module est chargé via
// l'API SSR de Vite (ssrLoadModule), qui résout import.meta.env depuis
// .env.local : plus besoin de répliquer la logique à tester.
//
// Limite : src/firebase/app.js initialise UNE app par défaut, donc une seule
// identité par chargement du module. La victime passe par le vrai module ;
// le tueur, le troisième joueur et l'observateur sont des clients SDK du
// script. Couvre aussi applyDeathRefusal (game/claims.js) en pur, et le
// refuseDeath de roomsRepository.local.js, réellement exécuté (localStorage/
// window simulés, identity.js remplacé par un stub via un plugin Vite).
//
// Lectures de vérification : via `observer`, client indépendant sans
// listener (voir NOTES.md, « Second SDK gotcha »).
//
// Lancer avec : node --env-file=.env.local test-lot6b-refuse-death.mjs
// Non branché à un runner, lancé à la main.

import { createServer } from 'vite'
import { initializeApp, deleteApp } from 'firebase/app'
import { getAuth, signInAnonymously } from 'firebase/auth'
import { getDatabase, ref, runTransaction, get, set, onValue, goOffline, goOnline } from 'firebase/database'
import { applyDeathRefusal } from './src/game/claims.js'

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
console.log('=== applyDeathRefusal (pur) ===')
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
  const next = applyDeathRefusal(room, 'v')
  check('claim sur la victime supprimé', !('v' in next.claims))
  check('autre claim conservé', next.claims.k?.killerUid === 'y')
  check('deathRefusalUsed === true', next.players.v.deathRefusalUsed === true)
  check('victime toujours vivante, cible/mission intactes',
    next.players.v.alive === true && next.players.v.targetUid === 'y' && next.players.v.missionId === 'm-v')
  const { refusedByUid, ...killerRest } = next.players.k
  check('tueur : refusedByUid = victime, rien d\'autre ne change',
    refusedByUid === 'v' && JSON.stringify(killerRest) === JSON.stringify(room.players.k))
  check('troisième joueur inchangé', JSON.stringify(next.players.y) === JSON.stringify(room.players.y))
  check('kills et status inchangés', next.kills === room.kills && next.status === 'playing')
  check('room d\'entrée non mutée', JSON.stringify(room) === snapshot)
}

// ---------------------------------------------------------------------------
console.log('\n=== refuseDeath réel (roomsRepository.firebase.js via Vite SSR) ===')
const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' })
const repo = await vite.ssrLoadModule('/src/data/roomsRepository.firebase.js')
const fbApp = await vite.ssrLoadModule('/src/firebase/app.js')
const { user: victimUser } = await signInAnonymously(fbApp.auth)
const V = { name: 'V', uid: victimUser.uid, db: fbApp.db }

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
const claimOnV = (room) => room?.claims?.[V.uid]?.status === 'pending'
const noClaimOnV = (room) => !room?.claims?.[V.uid]

// Room : la victime la crée et la démarre avec les vraies fonctions du module
// (avec un listener actif, comme roomScreen.js), A et B rejoignent via le SDK.
const { code } = await repo.createRoom({ uid: V.uid, pseudo: 'V' })
for (const p of [A, B]) await set(ref(p.db, `rooms/${code}/players/${p.uid}`), { pseudo: p.name, alive: true, joinedAt: Date.now() })
const unsubV = onValue(ref(V.db, `rooms/${code}`), () => {})
const unsubA = onValue(ref(A.db, `rooms/${code}`), () => {})
const unsubB = onValue(ref(B.db, `rooms/${code}`), () => {})
await waitForRoom(V, code, (room) => Object.keys(room?.players ?? {}).length === 3)
await repo.startGame({ uid: V.uid, code })
await waitForRoom(observer, code, (room) => room?.status === 'playing')

// Assignation aléatoire (vrai startGame) : on cherche qui a V pour cible.
const targetOf = async (c) => (await get(ref(c.db, `private/${code}/${c.uid}/targetUid`))).val()
const K = (await targetOf(A)) === V.uid ? A : B
check(`room ${code} démarrée, tueur de V identifié (${K.name})`, (await targetOf(K)) === V.uid)

const declare = async () => {
  const r = await runTransaction(ref(K.db, `rooms/${code}/claims/${V.uid}`), (cur) =>
    cur !== null ? undefined : { killerUid: K.uid, missionId: 'm', status: 'pending', declaredAt: Date.now() }
  )
  if (!r.committed) throw new Error('declare not committed')
  await waitForRoom(V, code, claimOnV)
}

await expectCode('ROOM_NOT_FOUND sur un code inexistant', 'ROOM_NOT_FOUND', () =>
  repo.refuseDeath({ code: 'ZZZZ', victimUid: V.uid }))
await expectCode('NO_PENDING_CLAIM sans claim (pré-check)', 'NO_PENDING_CLAIM', () =>
  repo.refuseDeath({ code, victimUid: V.uid }))

// Remappage PERMISSION_DENIED → NO_PENDING_CLAIM, rendu déterministe : V
// passe hors ligne avec le claim en cache, le tueur le retire côté serveur,
// V lance refuseDeath (pré-checks passés sur le cache), puis revient en ligne
// — le serveur rejette alors l'update entier.
await declare()
goOffline(V.db)
await set(ref(K.db, `rooms/${code}/claims/${V.uid}`), null)
check('… claim retiré côté serveur pendant que V est hors ligne', !(await serverRoom(code)).claims?.[V.uid])
const stalePromise = repo.refuseDeath({ code, victimUid: V.uid })
let staleSettled = false
stalePromise.then(() => { staleSettled = true }, () => { staleSettled = true })
await new Promise((r) => setTimeout(r, 300))
// Toujours en attente hors ligne = pré-checks passés, update() en file :
// le NO_PENDING_CLAIM attendu ci-dessous vient donc bien du serveur
// (PERMISSION_DENIED remappé), pas du pré-check, qui donne le même code.
check('… pré-checks passés sur le cache, update() en attente hors ligne', !staleSettled)
goOnline(V.db)
await expectCode('refus sur claim déjà disparu côté serveur → NO_PENDING_CLAIM (remappé)', 'NO_PENDING_CLAIM', () => stalePromise)
check('… refus NON consommé (update rejeté en entier)', (await serverRoom(code)).players[V.uid].deathRefusalUsed === undefined)

await waitForRoom(K, code, noClaimOnV)
await declare()
await expectCode('refus réel', 'ok', () => repo.refuseDeath({ code, victimUid: V.uid }))
{
  const room = await serverRoom(code)
  check('… V vivant', room.players[V.uid].alive === true)
  check('… deathRefusalUsed === true', room.players[V.uid].deathRefusalUsed === true)
  check('… claim supprimé', !room.claims?.[V.uid])
  check('… aucune entrée kills/V', !room.kills?.[V.uid])
  // K n'écoute que rooms/{code}, pas son private/ : ce get() part au serveur.
  check('… signal refusedByUid = V déposé dans private/ du tueur',
    (await get(ref(K.db, `private/${code}/${K.uid}/refusedByUid`))).val() === V.uid)
  const other = K === A ? B : A
  let readDenied = false
  try { await get(ref(other.db, `private/${code}/${K.uid}`)) } catch { readDenied = true }
  check('… le troisième joueur ne peut pas lire le private/ du tueur', readDenied)
}

await waitForRoom(K, code, noClaimOnV)
await waitForRoom(V, code, (room) => room?.players?.[V.uid]?.deathRefusalUsed === true)
await declare()
await expectCode('second refus → DEATH_REFUSAL_ALREADY_USED', 'DEATH_REFUSAL_ALREADY_USED', () =>
  repo.refuseDeath({ code, victimUid: V.uid }))
check('… claim toujours pending', (await serverRoom(code)).claims?.[V.uid]?.status === 'pending')

// Non-régression : le vrai confirmKill passe toujours avec les nouvelles règles.
await expectCode('confirmKill réel après un refus', 'ok', () => repo.confirmKill({ code, victimUid: V.uid }))
{
  const room = await serverRoom(code)
  check('… V mort, kills/V écrit par le bon tueur', room.players[V.uid].alive === false && room.kills?.[V.uid]?.killerUid === K.uid)
}
await expectCode('refuseDeath après la mort → NO_PENDING_CLAIM', 'NO_PENDING_CLAIM', () =>
  repo.refuseDeath({ code, victimUid: V.uid }))

unsubV()
unsubA()
unsubB()
await Promise.all([A, B, observer].map((c) => deleteApp(c.app)))
await deleteApp(fbApp.app)
await vite.close()

// ---------------------------------------------------------------------------
console.log('\n=== refuseDeath local (roomsRepository.local.js, exécuté pour de vrai) ===')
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
  const victim = 'u1'
  const killer = Object.keys(players).find((uid) => players[uid].targetUid === victim)
  const third = ['u2', 'u3'].find((uid) => uid !== killer)

  as(victim)
  await expectCode('local : NO_PENDING_CLAIM sans claim', 'NO_PENDING_CLAIM', () => local.refuseDeath({ code, victimUid: victim }))
  as(killer)
  await local.declareKill({ code, killerUid: killer })
  as(third)
  await expectCode('local : IDENTITY_MISMATCH si un autre joueur refuse à la place de la victime', 'IDENTITY_MISMATCH', () =>
    local.refuseDeath({ code, victimUid: victim }))
  as(victim)
  await expectCode('local : refus réel', 'ok', () => local.refuseDeath({ code, victimUid: victim }))
  {
    const room = readLocal(code)
    check('local : … victime vivante, refus consommé, claim supprimé, pas de kill',
      room.players[victim].alive === true && room.players[victim].deathRefusalUsed === true && !room.claims[victim] && !room.kills[victim])
    check('local : … refusedByUid = victime sur le tueur', room.players[killer].refusedByUid === victim)
  }
  as(killer)
  await local.declareKill({ code, killerUid: killer })
  as(victim)
  await expectCode('local : second refus → DEATH_REFUSAL_ALREADY_USED', 'DEATH_REFUSAL_ALREADY_USED', () =>
    local.refuseDeath({ code, victimUid: victim }))
  await expectCode('local : confirmKill après un refus', 'ok', () => local.confirmKill({ code, victimUid: victim }))
  check('local : … victime morte, kill enregistré', readLocal(code).players[victim].alive === false && readLocal(code).kills[victim]?.killerUid === killer)
  await localVite.close()
}
const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} vérifications OK.`)
process.exit(failed ? 1 : 0)
