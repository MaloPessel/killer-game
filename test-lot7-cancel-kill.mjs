// Lot A de « annuler un kill déclaré » : vérifie en live que les règles
// actuelles (sans modification) laissent le tueur supprimer SON claim en
// attente, et personne d'autre, puis que l'annulation concurrente d'un refus
// ou d'une confirmation de la victime n'a qu'un seul gagnant, dans les deux
// ordres d'arrivée au serveur.
//
// Comme test-lot6-death-refusal.mjs, n'importe pas roomsRepository.firebase.js
// (dépend de import.meta.env) : réplique ses chemins/écritures via le SDK.
// La réplique de cancelKill suit le mécanisme acté au plan (pré-check sur
// room.claims, puis update() { claims/{victim}: null } sans transaction) — à
// garder alignée sur roomsRepository.firebase.js#cancelKill si celui-ci évolue.
//
// Lectures de vérification : jamais un get() sur un client qui vient
// d'écrire ou qui a un listener actif sur le chemin (cache local, voir
// NOTES.md « Second SDK gotcha »). L'état final est relu par `observer`,
// un client indépendant qui n'ouvre aucun listener.
//
// Lancer avec : node --env-file=.env.local test-lot7-cancel-kill.mjs
// Non branché à un runner, lancé à la main.

import { initializeApp, deleteApp } from 'firebase/app'
import { getAuth, signInAnonymously } from 'firebase/auth'
import { getDatabase, ref, runTransaction, get, set, update, onValue } from 'firebase/database'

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

function failure(code, stage) {
  return Object.assign(new Error(code), { code, stage })
}
function isDenied(err) {
  return err?.code === 'PERMISSION_DENIED' || /permission/i.test(err?.message ?? '')
}

const results = []
function check(label, cond, detail = '') {
  results.push(Boolean(cond))
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  ${detail}` : ''}`)
}
async function expectWrite(label, expected, fn) {
  let outcome
  try {
    await fn()
    outcome = 'ok'
  } catch (err) {
    outcome = isDenied(err) ? 'denied' : `error:${err.code ?? err.message}`
  }
  check(label, outcome === expected, `(attendu=${expected}, obtenu=${outcome})`)
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Room neuve en 'playing' avec une chaîne déterministe (chain[i] cible chain[i+1]).
// Chaque client joueur garde un onValue actif sur la room, comme roomScreen.js
// dans la vraie app (voir NOTES.md, cold cache).
async function newPlayingRoom(chain) {
  const [host] = chain
  let code
  for (;;) {
    const c = Array.from({ length: 4 }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('')
    const now = Date.now()
    const r = await runTransaction(ref(host.db, `rooms/${c}`), (cur) =>
      cur !== null
        ? undefined
        : { code: c, hostUid: host.uid, status: 'lobby', createdAt: now, players: { [host.uid]: { pseudo: host.name, alive: true, joinedAt: now } } }
    )
    if (r.committed) {
      code = c
      break
    }
  }
  for (const p of chain.slice(1)) {
    await set(ref(p.db, `rooms/${code}/players/${p.uid}`), { pseudo: p.name, alive: true, joinedAt: Date.now() })
  }
  const unsubs = await Promise.all(
    chain.map((p) => new Promise((resolve) => { const u = onValue(ref(p.db, `rooms/${code}`), () => resolve(u)) }))
  )
  await runTransaction(ref(host.db, `rooms/${code}/status`), (cur) => (cur === 'lobby' ? 'starting' : undefined))
  const start = { [`rooms/${code}/startedAt`]: Date.now(), [`rooms/${code}/status`]: 'playing' }
  chain.forEach((p, i) => {
    start[`private/${code}/${p.uid}/targetUid`] = chain[(i + 1) % chain.length].uid
    start[`private/${code}/${p.uid}/missionId`] = `mission-${p.name}`
  })
  await update(ref(host.db), start)
  return { code, unsubscribe: () => unsubs.forEach((u) => u()) }
}

// Réplique de roomsRepository.firebase.js#declareKill (chemin nominal).
async function declareKill(killer, code, victim) {
  const r = await runTransaction(ref(killer.db, `rooms/${code}/claims/${victim.uid}`), (cur) =>
    cur !== null ? undefined : { killerUid: killer.uid, missionId: `mission-${killer.name}`, status: 'pending', declaredAt: Date.now() }
  )
  if (!r.committed) throw failure('CLAIM_ALREADY_PENDING', 'transaction')
}

// Réplique de roomsRepository.firebase.js#confirmKill (hors gameOver, inutile ici).
async function confirmKill(victim, code, beforeWrite = async () => {}) {
  const room = (await get(ref(victim.db, `rooms/${code}`))).val()
  const claim = room.claims?.[victim.uid]
  if (!claim || claim.status !== 'pending') throw failure('NO_PENDING_CLAIM', 'precheck')
  await beforeWrite()
  const r = await runTransaction(ref(victim.db, `rooms/${code}/claims/${victim.uid}`), (cur) =>
    !cur || cur.status !== 'pending' ? undefined : null
  )
  if (!r.committed) throw failure('NO_PENDING_CLAIM', 'transaction')
  const vp = (await get(ref(victim.db, `private/${code}/${victim.uid}`))).val() ?? { targetUid: null, missionId: null }
  const updates = {
    [`rooms/${code}/players/${victim.uid}/alive`]: false,
    [`private/${code}/${victim.uid}/targetUid`]: null,
    [`private/${code}/${victim.uid}/missionId`]: null,
    [`private/${code}/${claim.killerUid}/targetUid`]: vp.targetUid,
    [`private/${code}/${claim.killerUid}/missionId`]: vp.missionId,
  }
  for (const [otherVictimUid, otherClaim] of Object.entries(room.claims ?? {})) {
    if (otherVictimUid !== victim.uid && otherClaim.killerUid === victim.uid) updates[`rooms/${code}/claims/${otherVictimUid}`] = null
  }
  await update(ref(victim.db), updates)
  await set(ref(victim.db, `rooms/${code}/kills/${victim.uid}`), {
    killerUid: claim.killerUid, victimUid: victim.uid, missionId: claim.missionId, confirmedAt: Date.now(),
  })
}

// Réplique de roomsRepository.firebase.js#refuseDeath, signal refusedByUid compris.
async function refuseDeath(victim, code, beforeWrite = async () => {}) {
  const room = (await get(ref(victim.db, `rooms/${code}`))).val()
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', 'precheck')
  const claim = room.claims?.[victim.uid]
  if (!claim || claim.status !== 'pending') throw failure('NO_PENDING_CLAIM', 'precheck')
  if (room.players[victim.uid].deathRefusalUsed === true) throw failure('DEATH_REFUSAL_ALREADY_USED', 'precheck')
  await beforeWrite()
  try {
    await update(ref(victim.db), {
      [`rooms/${code}/claims/${victim.uid}`]: null,
      [`rooms/${code}/players/${victim.uid}/deathRefusalUsed`]: true,
      [`private/${code}/${claim.killerUid}/refusedByUid`]: victim.uid,
    })
  } catch (err) {
    if (isDenied(err)) throw failure('NO_PENDING_CLAIM', 'server')
    throw err
  }
}

// Mécanisme acté au plan pour cancelKill (lot B) : on retrouve le claim en
// attente de CE tueur dans room.claims, puis un seul update() qui le
// supprime. La branche delete de la règle claims exige data.exists() et
// relit le killerUid stocké : si la victime a déjà confirmé ou refusé, ou si
// le claim appartient désormais à un autre tueur, l'écriture est rejetée.
async function cancelKill(killer, code, beforeWrite = async () => {}) {
  const room = (await get(ref(killer.db, `rooms/${code}`))).val()
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', 'precheck')
  const entry = Object.entries(room.claims ?? {}).find(
    ([, claim]) => claim.killerUid === killer.uid && claim.status === 'pending'
  )
  if (!entry) throw failure('NO_PENDING_CLAIM', 'precheck')
  const [victimUid] = entry
  await beforeWrite()
  try {
    await update(ref(killer.db), { [`rooms/${code}/claims/${victimUid}`]: null })
  } catch (err) {
    if (isDenied(err)) throw failure('NO_PENDING_CLAIM', 'server')
    throw err
  }
}

// Attend que le listener de `client` livre un état de room satisfaisant
// `predicate` — l'équivalent script de « le bouton n'apparaît dans l'UI que
// quand l'état qu'il suppose est arrivé dans le listener ».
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
const claimVisible = (victim) => (room) => room?.claims?.[victim.uid]?.status === 'pending'
const claimGone = (victim) => (room) => !room?.claims?.[victim.uid]

// Lecture serveur fiable : `observer` n'a jamais de listener.
async function serverRoom(code) {
  return (await get(ref(observer.db, `rooms/${code}`))).val()
}
// private/ n'est lisible que par son propriétaire, et aucun client n'écoute
// private/ dans ce script : ce get() part donc bien au serveur.
async function serverPrivate(owner, code) {
  return (await get(ref(owner.db, `private/${code}/${owner.uid}`))).val()
}

// Deux actions concurrentes, pré-checks passés des deux côtés avant toute
// écriture (barrière), puis un petit décalage alterné pour obtenir les deux
// ordres d'arrivée au serveur. Même schéma que test-lot6-death-refusal.mjs.
async function race(first, second, secondHeadStart) {
  let arrived = 0
  let release
  const barrier = new Promise((r) => { release = r })
  const reachBarrier = async () => {
    if (++arrived === 2) release()
    await barrier
  }
  return Promise.allSettled([
    first(async () => { await reachBarrier(); if (secondHeadStart) await sleep(40) }),
    second(async () => { await reachBarrier(); if (!secondHeadStart) await sleep(40) }),
  ])
}

const K = await makeClient('K')
const V = await makeClient('V')
const Y = await makeClient('Y')
const X = await makeClient('X')
const observer = await makeClient('observer')

// ---------------------------------------------------------------------------
console.log('\n=== 1. Qui peut supprimer un claim en attente ===')
{
  const { code, unsubscribe } = await newPlayingRoom([K, V, Y, X])
  console.log(`room ${code}, chaîne K→V→Y→X→K`)

  await declareKill(K, code, V)
  await waitForRoom(Y, code, claimVisible(V))
  await expectWrite('Y (tiers vivant) supprime le claim K→V', 'denied', () =>
    update(ref(Y.db), { [`rooms/${code}/claims/${V.uid}`]: null }))
  await expectWrite('X (tiers vivant) supprime le claim K→V', 'denied', () =>
    set(ref(X.db, `rooms/${code}/claims/${V.uid}`), null))
  check('… claim K→V toujours présent', (await serverRoom(code)).claims?.[V.uid]?.killerUid === K.uid)

  await expectWrite('K supprime un claim inexistant (claims/Y)', 'denied', () =>
    update(ref(K.db), { [`rooms/${code}/claims/${Y.uid}`]: null }))

  await declareKill(Y, code, X)
  await waitForRoom(K, code, claimVisible(X))
  await expectWrite('K supprime le claim d\'un autre tueur (Y→X)', 'denied', () =>
    update(ref(K.db), { [`rooms/${code}/claims/${X.uid}`]: null }))
  check('… claim Y→X toujours présent', (await serverRoom(code)).claims?.[X.uid]?.killerUid === Y.uid)

  await waitForRoom(K, code, claimVisible(V))
  await expectWrite('K annule son propre claim K→V (réplique cancelKill)', 'ok', () => cancelKill(K, code))
  {
    const room = await serverRoom(code)
    const kPriv = await serverPrivate(K, code)
    check('… claim sur V supprimé', !room.claims?.[V.uid])
    check('… V toujours vivant', room.players[V.uid].alive === true)
    check('… deathRefusalUsed de V absent', room.players[V.uid].deathRefusalUsed === undefined)
    check('… aucune entrée kills', !room.kills)
    check('… cible/mission de K inchangées', kPriv?.targetUid === V.uid && kPriv?.missionId === 'mission-K')
    check('… refusedByUid de K absent', kPriv?.refusedByUid === undefined)
    check('… claim Y→X intact', room.claims?.[X.uid]?.killerUid === Y.uid)
  }

  {
    let err = null
    try { await cancelKill(K, code) } catch (e) { err = e }
    check('seconde annulation de K : pré-check NO_PENDING_CLAIM', err?.code === 'NO_PENDING_CLAIM', `(obtenu=${err?.code ?? 'aucune erreur'})`)
  }

  await waitForRoom(K, code, claimGone(V))
  await expectWrite('K redéclare sur V juste après l\'annulation', 'ok', () => declareKill(K, code, V))
  await waitForRoom(K, code, claimVisible(V))
  await expectWrite('K annule à nouveau (cycle déclarer/annuler)', 'ok', () => cancelKill(K, code))
  unsubscribe()
}

// ---------------------------------------------------------------------------
console.log('\n=== 2. Annulation tardive d\'un tueur mort, claim repris par son héritier ===')
{
  const { code, unsubscribe } = await newPlayingRoom([K, V, Y, X])
  console.log(`room ${code}, chaîne K→V→Y→X→K`)

  await declareKill(K, code, V)
  await declareKill(X, code, K)
  await waitForRoom(K, code, claimVisible(K))
  await confirmKill(K, code) // K meurt : purge de K→V, X hérite de V
  await waitForRoom(X, code, claimGone(V))
  await expectWrite('X (héritier) déclare sur V', 'ok', () => declareKill(X, code, V))
  await waitForRoom(K, code, claimVisible(V))
  await expectWrite('K (mort) supprime le claim X→V repris par X', 'denied', () =>
    update(ref(K.db), { [`rooms/${code}/claims/${V.uid}`]: null }))
  check('… claim X→V toujours présent', (await serverRoom(code)).claims?.[V.uid]?.killerUid === X.uid)
  unsubscribe()
}

// ---------------------------------------------------------------------------
const ROUNDS = 8

console.log('\n=== 3. Course annulation (K) / refus (V) ===')
{
  const orders = { cancelFirst: 0, refuseFirst: 0 }
  for (let i = 1; i <= ROUNDS; i++) {
    const { code, unsubscribe } = await newPlayingRoom([K, V, Y])
    await declareKill(K, code, V)
    await Promise.all([waitForRoom(V, code, claimVisible(V)), waitForRoom(K, code, claimVisible(V))])

    const refuseFirst = i % 2 === 0
    const [cancelRes, refuseRes] = await race(
      (before) => cancelKill(K, code, before),
      (before) => refuseDeath(V, code, before),
      refuseFirst
    )

    const room = await serverRoom(code)
    const kPriv = await serverPrivate(K, code)
    const cancelWon = cancelRes.status === 'fulfilled'
    const refuseWon = refuseRes.status === 'fulfilled'
    const loser = cancelWon ? refuseRes : cancelRes
    const loserInfo = loser.status === 'rejected' ? `${loser.reason.code}@${loser.reason.stage ?? '?'}` : 'aucun'

    let ok = cancelWon !== refuseWon
    if (cancelWon && !refuseWon) {
      orders.cancelFirst++
      ok &&= room.players[V.uid].alive === true
        && room.players[V.uid].deathRefusalUsed === undefined
        && kPriv?.refusedByUid === undefined
        && !room.claims?.[V.uid]
        && !room.kills
        && kPriv?.targetUid === V.uid
        && loser.reason.code === 'NO_PENDING_CLAIM'
    } else if (refuseWon && !cancelWon) {
      orders.refuseFirst++
      ok &&= room.players[V.uid].alive === true
        && room.players[V.uid].deathRefusalUsed === true
        && kPriv?.refusedByUid === V.uid
        && !room.claims?.[V.uid]
        && !room.kills
        && kPriv?.targetUid === V.uid
        && loser.reason.code === 'NO_PENDING_CLAIM'
    }
    check(
      `#${String(i).padStart(2, '0')} ${code} gagnant=${cancelWon && !refuseWon ? 'annulation' : refuseWon && !cancelWon ? 'refus' : 'AUCUN/LES DEUX'} perdant=${loserInfo}`,
      ok
    )
    if (!ok) {
      console.error('   room:', JSON.stringify(room))
      console.error('   K private:', JSON.stringify(kPriv))
    }
    unsubscribe()
  }
  check(`ordre « annulation d'abord » observé (${orders.cancelFirst}×)`, orders.cancelFirst > 0)
  check(`ordre « refus d'abord » observé (${orders.refuseFirst}×)`, orders.refuseFirst > 0)
}

// ---------------------------------------------------------------------------
console.log('\n=== 4. Course annulation (K) / confirmation (V) ===')
{
  const orders = { cancelFirst: 0, confirmFirst: 0 }
  for (let i = 1; i <= ROUNDS; i++) {
    const { code, unsubscribe } = await newPlayingRoom([K, V, Y])
    await declareKill(K, code, V)
    await Promise.all([waitForRoom(V, code, claimVisible(V)), waitForRoom(K, code, claimVisible(V))])

    const confirmFirst = i % 2 === 0
    const [cancelRes, confirmRes] = await race(
      (before) => cancelKill(K, code, before),
      (before) => confirmKill(V, code, before),
      confirmFirst
    )

    const room = await serverRoom(code)
    const kPriv = await serverPrivate(K, code)
    const cancelWon = cancelRes.status === 'fulfilled'
    const confirmWon = confirmRes.status === 'fulfilled'
    const loser = cancelWon ? confirmRes : cancelRes
    const loserInfo = loser.status === 'rejected' ? `${loser.reason.code}@${loser.reason.stage ?? '?'}` : 'aucun'

    let ok = cancelWon !== confirmWon
    if (cancelWon && !confirmWon) {
      orders.cancelFirst++
      ok &&= room.players[V.uid].alive === true
        && !room.claims?.[V.uid]
        && !room.kills
        && kPriv?.targetUid === V.uid
        && loser.reason.code === 'NO_PENDING_CLAIM'
    } else if (confirmWon && !cancelWon) {
      orders.confirmFirst++
      ok &&= room.players[V.uid].alive === false
        && !room.claims?.[V.uid]
        && room.kills?.[V.uid]?.killerUid === K.uid
        && kPriv?.targetUid === Y.uid
        && loser.reason.code === 'NO_PENDING_CLAIM'
    }
    check(
      `#${String(i).padStart(2, '0')} ${code} gagnant=${cancelWon && !confirmWon ? 'annulation' : confirmWon && !cancelWon ? 'confirmation' : 'AUCUN/LES DEUX'} perdant=${loserInfo}`,
      ok
    )
    if (!ok) {
      console.error('   room:', JSON.stringify(room))
      console.error('   K private:', JSON.stringify(kPriv))
      console.error('   cancel:', cancelRes.status, cancelRes.reason?.code ?? cancelRes.reason ?? '')
      console.error('   confirm:', confirmRes.status, confirmRes.reason?.code ?? confirmRes.reason ?? '')
    }
    unsubscribe()
  }
  check(`ordre « annulation d'abord » observé (${orders.cancelFirst}×)`, orders.cancelFirst > 0)
  check(`ordre « confirmation d'abord » observé (${orders.confirmFirst}×)`, orders.confirmFirst > 0)
}

await Promise.all([K, V, Y, X, observer].map((c) => deleteApp(c.app)))
const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} vérifications OK.`)
process.exit(failed ? 1 : 0)
