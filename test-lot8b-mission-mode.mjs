// Lot 2 de « nouvelle mission après un refus » : persistance de
// rooms/{code}/missionMode par startGame, et sa règle (database.rules.json).
//
// - Le vrai startGame (roomsRepository.firebase.js via Vite SSR, même patron
//   que test-lot6b) écrit bien le champ.
// - Cas de règle, via des clients SDK qui rejouent le démarrage à la main :
//   écriture par l'hôte en phase 2 acceptée, par un non-hôte rejetée, valeur
//   invalide rejetée, réécriture et suppression rejetées, écriture hors
//   phase 2 rejetée.
// - Room « ancienne » (démarrée sans le champ) : acceptée par les règles,
//   repli de resolveRoomMissionPool, et refus complet via le vrai refuseDeath.
//
// Lectures de vérification via `observer`, client neuf sans listener (voir
// NOTES.md, « Second SDK gotcha »).
//
// Lancer avec : node --env-file=.env.local test-lot8b-mission-mode.mjs

import { createServer } from 'vite'
import { initializeApp } from 'firebase/app'
import { getAuth, signInAnonymously } from 'firebase/auth'
import { getDatabase, ref, runTransaction, get, set, update, onValue } from 'firebase/database'
import { MISSIONS, resolveRoomMissionPool } from './src/game/missions.js'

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
const DENIED = 'PERMISSION_DENIED'

const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' })
const repo = await vite.ssrLoadModule('/src/data/roomsRepository.firebase.js')
const fbApp = await vite.ssrLoadModule('/src/firebase/app.js')
const { user: moduleUser } = await signInAnonymously(fbApp.auth)
const M = { name: 'M', uid: moduleUser.uid, db: fbApp.db }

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
const join = (p, code) => set(ref(p.db, `rooms/${code}/players/${p.uid}`), { pseudo: p.name, alive: true, joinedAt: Date.now() })
const randomCode = () => Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('')

// Room créée à la main par un client SDK hôte (A), avec B et M comme membres.
async function createManualRoom() {
  const code = randomCode()
  await set(ref(A.db, `rooms/${code}`), {
    code, hostUid: A.uid, status: 'lobby', createdAt: Date.now(),
    players: { [A.uid]: { pseudo: 'A', alive: true, joinedAt: Date.now() } },
  })
  await join(B, code)
  await join(M, code)
  return code
}
// Phase 2 rejouée à la main, cycle fixe A → M → B → A.
function phase2Updates(code, extra = {}) {
  const cycle = { [A.uid]: M.uid, [M.uid]: B.uid, [B.uid]: A.uid }
  const updates = { [`rooms/${code}/startedAt`]: Date.now(), [`rooms/${code}/status`]: 'playing', ...extra }
  for (const [uid, targetUid] of Object.entries(cycle)) {
    updates[`private/${code}/${uid}/targetUid`] = targetUid
    updates[`private/${code}/${uid}/missionId`] = 'selfie'
  }
  return updates
}

// ---------------------------------------------------------------------------
console.log('=== startGame réel écrit missionMode ===')
{
  const { code } = await repo.createRoom({ uid: M.uid, pseudo: 'M' })
  await join(A, code)
  await join(B, code)
  const unsub = onValue(ref(M.db, `rooms/${code}`), () => {})
  await waitForRoom(M, code, (room) => Object.keys(room?.players ?? {}).length === 3)
  await repo.addCustomMission({ uid: M.uid, code, text: 'Mission perso de test' })
  await waitForRoom(M, code, (room) => Object.keys(room?.customMissions ?? {}).length === 1)
  await expectCode(`startGame réel (room ${code}, mode both)`, 'ok', () => repo.startGame({ uid: M.uid, code, missionMode: 'both' }))
  const room = await serverRoom(code)
  check('… missionMode === "both" côté serveur', room.missionMode === 'both')
  check('… status playing', room.status === 'playing')
  check('… resolveRoomMissionPool = fixes + perso', resolveRoomMissionPool(room).length === MISSIONS.length + 1)
  unsub()
}

// ---------------------------------------------------------------------------
console.log('\n=== Règle missionMode ===')
{
  const code = await createManualRoom()
  await expectCode('hôte en lobby (hors phase 2) → rejeté', DENIED, () =>
    set(ref(A.db, `rooms/${code}/missionMode`), 'fixed'))
  await set(ref(A.db, `rooms/${code}/status`), 'starting')
  await expectCode('non-hôte pendant starting → rejeté', DENIED, () =>
    set(ref(B.db, `rooms/${code}/missionMode`), 'fixed'))
  await expectCode('hôte, valeur invalide "xyz" → rejeté', DENIED, () =>
    update(ref(A.db), phase2Updates(code, { [`rooms/${code}/missionMode`]: 'xyz' })))
  await expectCode('hôte, valeur non-chaîne (42) → rejeté', DENIED, () =>
    update(ref(A.db), phase2Updates(code, { [`rooms/${code}/missionMode`]: 42 })))
  check('… rien n\'a été écrit (toujours starting, pas de champ)', await serverRoom(code).then((r) => r.status === 'starting' && r.missionMode === undefined))
  await expectCode('hôte, phase 2 avec missionMode "custom" → accepté', 'ok', () =>
    update(ref(A.db), phase2Updates(code, { [`rooms/${code}/missionMode`]: 'custom' })))
  check('… missionMode === "custom" côté serveur', (await serverRoom(code)).missionMode === 'custom')
  await expectCode('hôte, réécriture d\'une valeur posée → rejeté', DENIED, () =>
    set(ref(A.db, `rooms/${code}/missionMode`), 'fixed'))
  await expectCode('hôte, suppression → rejeté', DENIED, () =>
    set(ref(A.db, `rooms/${code}/missionMode`), null))
  await expectCode('non-hôte, réécriture → rejeté', DENIED, () =>
    set(ref(B.db, `rooms/${code}/missionMode`), 'both'))
  check('… valeur toujours "custom"', (await serverRoom(code)).missionMode === 'custom')
}
{
  const code = randomCode()
  await expectCode('création de room avec missionMode déjà posé → rejeté', DENIED, () =>
    set(ref(A.db, `rooms/${code}`), {
      code, hostUid: A.uid, status: 'lobby', createdAt: Date.now(), missionMode: 'fixed',
      players: { [A.uid]: { pseudo: 'A', alive: true, joinedAt: Date.now() } },
    }))
}

// ---------------------------------------------------------------------------
console.log('\n=== Room « ancienne », sans missionMode ===')
{
  const code = await createManualRoom()
  await set(ref(A.db, `rooms/${code}/customMissions/old-custom`), { id: 'old-custom', text: 'Ancienne mission perso', authorUid: A.uid, createdAt: Date.now() })
  await set(ref(A.db, `rooms/${code}/status`), 'starting')
  await expectCode('phase 2 SANS missionMode (forme d\'avant) → acceptée', 'ok', () => update(ref(A.db), phase2Updates(code)))
  const unsubM = onValue(ref(M.db, `rooms/${code}`), () => {})
  const unsubA = onValue(ref(A.db, `rooms/${code}`), () => {})
  await waitForRoom(M, code, (room) => room?.status === 'playing')

  const room = await repo.getRoom(code)
  check('… getRoom réel : pas de missionMode', room.missionMode === undefined)
  check('… repli de resolveRoomMissionPool : both (fixes + perso)', resolveRoomMissionPool(room).length === MISSIONS.length + 1)

  // A cible M : A déclare, M refuse avec le vrai refuseDeath.
  const declared = await runTransaction(ref(A.db, `rooms/${code}/claims/${M.uid}`), (cur) =>
    cur !== null ? undefined : { killerUid: A.uid, missionId: 'selfie', status: 'pending', declaredAt: Date.now() })
  check('… déclaration de A sur M', declared.committed)
  await waitForRoom(M, code, (r) => r?.claims?.[M.uid]?.status === 'pending')
  await expectCode('… refus complet via le vrai refuseDeath', 'ok', () => repo.refuseDeath({ code, victimUid: M.uid }))
  const after = await serverRoom(code)
  check('… M vivant, refus consommé, claim supprimé',
    after.players[M.uid].alive === true && after.players[M.uid].deathRefusalUsed === true && !after.claims?.[M.uid])
  check('… refusedByUid = M dans private/ de A',
    (await get(ref(A.db, `private/${code}/${A.uid}/refusedByUid`))).val() === M.uid)
  check('… toujours sans missionMode', after.missionMode === undefined)
  unsubM()
  unsubA()
}

const passed = results.filter(Boolean).length
console.log(`\n${passed}/${results.length} vérifications OK.`)
await vite.close()
process.exit(passed === results.length ? 0 : 1)
