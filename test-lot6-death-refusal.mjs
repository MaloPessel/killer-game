// Lot A du « refus de mort » : vérifie en live les règles players/$uid/
// deathRefusalUsed (monotone, owner-only, uniquement avec un claim en cours)
// et la course refus/confirmation sur un même claim, dans les deux ordres.
//
// Comme test-lot5-starting-status.mjs, n'importe pas roomsRepository.firebase.js
// (dépend de import.meta.env) : réplique ses chemins/écritures via le SDK.
// Écrit au lot A, avant que refuseDeath n'existe. Sa réplique ci-dessous est
// alignée sur roomsRepository.firebase.js#refuseDeath : un seul update() de
// 4 chemins (claim supprimé, deathRefusalUsed, refusedByUid et nouvelle
// mission du tueur, tirée par le même missions.js#pickReplacementMissionId),
// sans transaction. À garder alignée si refuseDeath évolue.
//
// Lectures de vérification : jamais un get() sur un client qui vient
// d'écrire ou qui a un listener actif sur le chemin (cache local, voir
// NOTES.md « Second SDK gotcha »). L'état final est relu par `observer`,
// un client indépendant qui n'ouvre aucun listener.
//
// Lancer avec : node --env-file=.env.local test-lot6-death-refusal.mjs
// Non branché à un runner, lancé à la main.

import { initializeApp, deleteApp } from 'firebase/app'
import { getAuth, signInAnonymously, updateCurrentUser } from 'firebase/auth'
import { getDatabase, ref, runTransaction, get, set, update, onValue } from 'firebase/database'
import { MISSIONS, pickReplacementMissionId, resolveRoomMissionPool } from './src/game/missions.js'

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

// Seconde instance Firebase (connexion séparée) pour la MÊME uid : simule
// deux onglets du même navigateur (browserLocalPersistence, voir identity.js).
async function cloneClient(source, name) {
  const app = initializeApp(firebaseConfig, name)
  const auth = getAuth(app)
  await updateCurrentUser(auth, getAuth(source.app).currentUser)
  return { name, app, db: getDatabase(app), uid: auth.currentUser.uid }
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

// Room neuve en 'playing' avec une chaîne déterministe (chain[i] cible chain[i+1]).
// Chaque client joueur (et `extraListeners`) garde un onValue actif sur la
// room, comme roomScreen.js dans la vraie app (voir NOTES.md, cold cache).
async function newPlayingRoom(chain, extraListeners = []) {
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
    [...chain, ...extraListeners].map(
      (p) => new Promise((resolve) => { const u = onValue(ref(p.db, `rooms/${code}`), () => resolve(u)) })
    )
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

// Mécanisme acté au plan pour refuseDeath (lot B) : pré-checks, puis un seul
// update() atomique. La branche delete de la règle claims exige
// data.exists() : si le claim a déjà disparu, tout l'update est rejeté.
async function refuseDeath(victim, code, beforeWrite = async () => {}) {
  const room = (await get(ref(victim.db, `rooms/${code}`))).val()
  if (room.status !== 'playing') throw failure('ROOM_NOT_PLAYING', 'precheck')
  const claim = room.claims?.[victim.uid]
  if (!claim || claim.status !== 'pending') throw failure('NO_PENDING_CLAIM', 'precheck')
  if (room.players[victim.uid].deathRefusalUsed === true) throw failure('DEATH_REFUSAL_ALREADY_USED', 'precheck')
  const newKillerMissionId = pickReplacementMissionId(resolveRoomMissionPool(room), {
    currentMissionId: claim.missionId,
    excludedAuthorUids: [claim.killerUid, victim.uid],
  })
  await beforeWrite()
  try {
    await update(ref(victim.db), {
      [`rooms/${code}/claims/${victim.uid}`]: null,
      [`rooms/${code}/players/${victim.uid}/deathRefusalUsed`]: true,
      [`private/${code}/${claim.killerUid}/refusedByUid`]: victim.uid,
      [`private/${code}/${claim.killerUid}/missionId`]: newKillerMissionId,
    })
  } catch (err) {
    if (isDenied(err)) throw failure('NO_PENDING_CLAIM', 'server')
    throw err
  }
}

// Attend que le listener de `client` livre un état de room satisfaisant
// `predicate` — l'équivalent script de « le bouton n'apparaît dans l'UI que
// quand le claim est arrivé dans le listener de la victime ».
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

// Lecture serveur fiable : `observer` n'a jamais de listener.
async function serverRoom(code) {
  return (await get(ref(observer.db, `rooms/${code}`))).val()
}
// private/ n'est lisible que par son propriétaire, et aucun client n'écoute
// private/ dans ce script : ce get() part donc bien au serveur.
async function serverPrivate(owner, code) {
  return (await get(ref(owner.db, `private/${code}/${owner.uid}`))).val()
}

const K = await makeClient('K')
const V = await makeClient('V')
const Y = await makeClient('Y')
const X = await makeClient('X')
const observer = await makeClient('observer')
const V2 = await cloneClient(V, 'V-onglet2')
check('V2 partage bien l\'uid de V (deux onglets)', V2.uid === V.uid)

// ---------------------------------------------------------------------------
console.log('\n=== 1. Règles deathRefusalUsed et refus atomique ===')
{
  const { code, unsubscribe } = await newPlayingRoom([K, V, Y, X])
  console.log(`room ${code}, chaîne K→V→Y→X→K`)

  await expectWrite('Y écrit deathRefusalUsed sans claim en cours', 'denied', () =>
    set(ref(Y.db, `rooms/${code}/players/${Y.uid}/deathRefusalUsed`), true))
  await expectWrite('refus atomique de Y sans claim (claims/Y: null + flag)', 'denied', () =>
    update(ref(Y.db), { [`rooms/${code}/claims/${Y.uid}`]: null, [`rooms/${code}/players/${Y.uid}/deathRefusalUsed`]: true }))
  check('… flag de Y resté absent (rejet tout-ou-rien)', (await serverRoom(code)).players[Y.uid].deathRefusalUsed === undefined)

  await declareKill(K, code, V)
  await waitForRoom(V, code, claimVisible(V))
  await expectWrite('X écrit le flag de V (autre joueur)', 'denied', () =>
    set(ref(X.db, `rooms/${code}/players/${V.uid}/deathRefusalUsed`), true))
  await expectWrite('K (le tueur) écrit le flag de V', 'denied', () =>
    set(ref(K.db, `rooms/${code}/players/${V.uid}/deathRefusalUsed`), true))
  await expectWrite('V écrit deathRefusalUsed: false', 'denied', () =>
    set(ref(V.db, `rooms/${code}/players/${V.uid}/deathRefusalUsed`), false))

  await expectWrite('V refuse (update atomique 4 chemins)', 'ok', () => refuseDeath(V, code))
  {
    const kPriv = await serverPrivate(K, code)
    check('… K : nouvelle mission (≠ mission-K, pool fixe par repli), même cible, signal reçu',
      kPriv?.missionId !== 'mission-K' && MISSIONS.some((m) => m.id === kPriv?.missionId) &&
      kPriv?.targetUid === V.uid && kPriv?.refusedByUid === V.uid, `(mission=${kPriv?.missionId})`)
    const room = await serverRoom(code)
    check('… V toujours vivant', room.players[V.uid].alive === true)
    check('… deathRefusalUsed de V === true', room.players[V.uid].deathRefusalUsed === true)
    check('… claim sur V supprimé', !room.claims?.[V.uid])
    check('… aucune entrée kills/V', !room.kills?.[V.uid])
  }

  await expectWrite('V remet deathRefusalUsed à false', 'denied', () =>
    set(ref(V.db, `rooms/${code}/players/${V.uid}/deathRefusalUsed`), false))
  await expectWrite('V supprime deathRefusalUsed', 'denied', () =>
    set(ref(V.db, `rooms/${code}/players/${V.uid}/deathRefusalUsed`), null))
  await expectWrite('V réécrit tout son nœud player sans le flag', 'denied', () =>
    set(ref(V.db, `rooms/${code}/players/${V.uid}`), { pseudo: 'V', alive: true, joinedAt: Date.now() }))
  await expectWrite('V réécrit deathRefusalUsed: true (idempotent, sans claim)', 'ok', () =>
    set(ref(V.db, `rooms/${code}/players/${V.uid}/deathRefusalUsed`), true))

  await waitForRoom(K, code, (room) => !room?.claims?.[V.uid])
  await expectWrite('K re-déclare sur V après le refus', 'ok', () => declareKill(K, code, V))
  await waitForRoom(V, code, claimVisible(V))
  {
    let err = null
    try { await refuseDeath(V, code) } catch (e) { err = e }
    check('second refus de V : pré-check DEATH_REFUSAL_ALREADY_USED', err?.code === 'DEATH_REFUSAL_ALREADY_USED', `(obtenu=${err?.code ?? 'aucune erreur'})`)
  }
  await expectWrite('second refus de V forcé sans pré-check (update brut)', 'ok', () =>
    // Pas de refus gratuit possible via le flag : réécrire true est
    // idempotent. La suppression du claim, elle, passe par la branche delete
    // existante de la règle claims — c'est le trou déjà assumé (Known
    // limitation n°5 à venir, plan lot D), pas une régression de ce lot.
    update(ref(V.db), { [`rooms/${code}/claims/${V.uid}`]: null, [`rooms/${code}/players/${V.uid}/deathRefusalUsed`]: true }))
  await waitForRoom(K, code, (room) => !room?.claims?.[V.uid])
  await expectWrite('K re-déclare encore sur V', 'ok', () => declareKill(K, code, V))
  await waitForRoom(V, code, claimVisible(V))
  await expectWrite('V confirme sa mort', 'ok', () => confirmKill(V, code))
  {
    const room = await serverRoom(code)
    check('… V mort', room.players[V.uid].alive === false)
    check('… kills/V écrit, killerUid = K', room.kills?.[V.uid]?.killerUid === K.uid)
    check('… deathRefusalUsed de V conservé après la mort', room.players[V.uid].deathRefusalUsed === true)
    check('… K a hérité de Y', (await serverPrivate(K, code))?.targetUid === Y.uid)
  }
  unsubscribe()
}

// ---------------------------------------------------------------------------
console.log('\n=== 2. Course refus / confirmation simultanée (deux onglets de V) ===')
const ROUNDS = 12
const orders = { confirmFirst: 0, refuseFirst: 0 }
for (let i = 1; i <= ROUNDS; i++) {
  const { code, unsubscribe } = await newPlayingRoom([K, V, Y], [V2])
  await declareKill(K, code, V)
  await Promise.all([waitForRoom(V, code, claimVisible(V)), waitForRoom(V2, code, claimVisible(V2))])

  // Barrière : les deux onglets passent leurs pré-checks (claim pending vu
  // dans leur cache), puis attendent que l'autre en soit au même point avant
  // d'écrire. C'est la fenêtre réellement dangereuse (deux décisions prises
  // sur le même état), et elle force l'arbitrage côté serveur plutôt qu'un
  // simple rejet au pré-check. Un petit décalage APRÈS la barrière, alterné,
  // donne les deux ordres d'arrivée au serveur.
  let arrived = 0
  let release
  const barrier = new Promise((r) => { release = r })
  const reachBarrier = async () => {
    if (++arrived === 2) release()
    await barrier
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const refuseFirstHeadStart = i % 2 === 0
  const [confirmRes, refuseRes] = await Promise.allSettled([
    confirmKill(V, code, async () => { await reachBarrier(); if (refuseFirstHeadStart) await sleep(40) }),
    refuseDeath(V2, code, async () => { await reachBarrier(); if (!refuseFirstHeadStart) await sleep(40) }),
  ])

  const room = await serverRoom(code)
  const kPriv = await serverPrivate(K, code)
  const confirmWon = confirmRes.status === 'fulfilled'
  const refuseWon = refuseRes.status === 'fulfilled'
  const loser = confirmWon ? refuseRes : confirmRes
  const loserInfo = loser.status === 'rejected' ? `${loser.reason.code}@${loser.reason.stage ?? '?'}` : 'aucun'

  let ok = confirmWon !== refuseWon // exactement un gagnant
  if (confirmWon && !refuseWon) {
    orders.confirmFirst++
    ok &&= room.players[V.uid].alive === false
      && room.players[V.uid].deathRefusalUsed === undefined
      && room.kills?.[V.uid]?.killerUid === K.uid
      && !room.claims?.[V.uid]
      && kPriv?.targetUid === Y.uid
      && kPriv?.missionId === 'mission-V' // héritée de V, jamais remplacée par le refus perdant
      && kPriv?.refusedByUid === undefined
      && loser.reason.code === 'NO_PENDING_CLAIM'
  } else if (refuseWon && !confirmWon) {
    orders.refuseFirst++
    ok &&= room.players[V.uid].alive === true
      && room.players[V.uid].deathRefusalUsed === true
      && !room.kills?.[V.uid]
      && !room.claims?.[V.uid]
      && kPriv?.targetUid === V.uid
      && kPriv?.missionId !== 'mission-K' && MISSIONS.some((m) => m.id === kPriv?.missionId)
      && kPriv?.refusedByUid === V.uid
      && loser.reason.code === 'NO_PENDING_CLAIM'
  }
  check(
    `#${String(i).padStart(2, '0')} ${code} gagnant=${confirmWon && !refuseWon ? 'confirmation' : refuseWon && !confirmWon ? 'refus' : 'AUCUN/LES DEUX'} perdant=${loserInfo}`,
    ok
  )
  if (!ok) {
    console.error('   room:', JSON.stringify(room))
    console.error('   K private:', JSON.stringify(kPriv))
    console.error('   confirm:', confirmRes.status, confirmRes.reason?.code ?? confirmRes.reason ?? '')
    console.error('   refuse:', refuseRes.status, refuseRes.reason?.code ?? refuseRes.reason ?? '')
  }
  unsubscribe()
}
check(`ordre « confirmation d'abord » observé (${orders.confirmFirst}×)`, orders.confirmFirst > 0)
check(`ordre « refus d'abord » observé (${orders.refuseFirst}×)`, orders.refuseFirst > 0)

await Promise.all([K, V, Y, X, observer, V2].map((c) => deleteApp(c.app)))
const failed = results.filter((r) => !r).length
console.log(`\n${results.length - failed}/${results.length} vérifications OK.`)
process.exit(failed ? 1 : 0)
