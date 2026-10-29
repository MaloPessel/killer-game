// Lancement réel (startGame) face à une mission supprimée au dernier moment
// (revue de code du lot 3) : la règle private/$uid/missionId exige une
// mission existante, donc phase 2 doit tirer dans le pool relu après le gel,
// jamais dans celui lu avant, sous peine de bloquer la room en 'starting'.
//
// Et la course lancement / inscription d'un retardataire (porté de l'ancien
// script test-lot5-starting-status.mjs, qui la jouait contre la prod) :
// quelle que soit l'issue, aucun joueur de la room ne reste sans cible.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createPlayer, closeAll, seedLobbyRoom, serverRoom, serverPrivate, admin, sleep, outcome, race, orderedRace, CATALOG_IDS } from './harness.mjs'

let H, P2, P3, L
before(async () => {
  H = await createPlayer('H')
  P2 = await createPlayer('P2')
  P3 = await createPlayer('P3')
  L = await createPlayer('L')
})
after(closeAll)

test('mode custom dont l’unique mission disparaît avant la phase 2 : partie lancée sur le catalogue, jamais bloquée', async () => {
  const missionId = `${P2.uid}_0`
  const code = await seedLobbyRoom([H, P2, P3], {
    customMissions: { [missionId]: { id: missionId, text: 'Seule mission', authorUid: P2.uid, createdAt: 1 } },
  })
  await H.waitFor(code, (r) => Boolean(r.customMissions?.[missionId]))
  // L'hôte décide sur un état où la mission existe encore (son cache), mais
  // elle a disparu côté serveur quand son lancement y arrive.
  H.offline()
  let start
  try {
    await admin('DELETE', `rooms/${code}/customMissions/${missionId}`)
    start = H.repo.startGame({ uid: H.uid, code, missionMode: 'custom' })
    await sleep(300)
  } finally {
    H.online()
  }
  await start
  const room = await serverRoom(code)
  assert.equal(room.status, 'playing', 'la room n’est pas restée en starting')
  assert.equal(room.missionMode, 'fixed', 'missionMode enregistre le mode réellement joué')
  for (const p of [H, P2, P3]) {
    assert.ok(CATALOG_IDS.includes((await serverPrivate(code, p.uid)).missionId))
  }
})

test('lancement normal en mode both : les missions perso existantes sont tirables', async () => {
  const missionId = `${P3.uid}_0`
  const code = await seedLobbyRoom([H, P2, P3], {
    customMissions: { [missionId]: { id: missionId, text: 'Mission perso', authorUid: P3.uid, createdAt: 1 } },
  })
  await H.waitFor(code, (r) => Boolean(r.customMissions?.[missionId]))
  await H.repo.startGame({ uid: H.uid, code, missionMode: 'both' })
  const room = await serverRoom(code)
  assert.equal(room.status, 'playing')
  assert.equal(room.missionMode, 'both')
})

// Invariant de la course : une partie lancée attribue une cible et une
// mission à chaque joueur de la room (pas de « zombie » inscrit après le
// tirage) ; un lancement rejeté laisse la room au lobby. Rend la room.
async function assertEveryPlayerAssigned(code) {
  const room = await serverRoom(code)
  if (room.status === 'lobby') return room
  assert.equal(room.status, 'playing')
  const uids = Object.keys(room.players)
  assert.equal(room.assignedCount, uids.length, 'assignedCount = joueurs de la room')
  for (const uid of uids) {
    const assignment = await serverPrivate(code, uid)
    assert.ok(assignment?.targetUid && assignment?.missionId, `${room.players[uid].pseudo} a une cible et une mission`)
  }
  return room
}

const startOf = (code) => () => H.repo.startGame({ uid: H.uid, code })
const lateJoinOf = (code) => () => L.repo.joinRoom({ uid: L.uid, pseudo: 'L', code })
const codeOf = (result) => (result.status === 'fulfilled' ? 'ok' : result.reason?.code ?? result.reason?.message)

test('course lancement / inscription, dans les deux ordres : aucun joueur sans cible', async (t) => {
  const seen = []
  for (let round = 0; round < 6; round++) {
    const code = await seedLobbyRoom([H, P2, P3])
    // Une manche sur deux, le retardataire part 40 ms avant l'hôte.
    const [start, join] = await race(startOf(code), lateJoinOf(code), { secondFirst: round % 2 === 0, gapMs: 40 })
    const room = await assertEveryPlayerAssigned(code)
    const [startCode, joinCode] = [codeOf(start), codeOf(join)]
    assert.ok(['ok', 'START_FAILED'].includes(startCode), `lancement : ${startCode}`)
    assert.ok(['ok', 'ROOM_UNAVAILABLE'].includes(joinCode), `inscription : ${joinCode}`)
    assert.equal(Boolean(room.players[L.uid]), joinCode === 'ok', 'le retardataire est dans la room ssi son inscription a réussi')
    if (startCode === 'START_FAILED') assert.equal(room.status, 'lobby')
    seen.push(`${startCode}/${joinCode}`)
  }
  t.diagnostic(`issues (lancement/inscription) : ${seen.join(', ')}`)
})

test('inscription arrivée juste avant un lancement décidé sur l’ancienne liste : retardataire tiré, ou lancement rendu au lobby', async () => {
  const code = await seedLobbyRoom([H, P2, P3])
  // L'hôte décide hors ligne sur 3 joueurs ; l'inscription atteint le serveur
  // avant son passage en 'starting'.
  const [join, start] = await orderedRace([L, lateJoinOf(code)], [H, startOf(code)])
  assert.equal(codeOf(join), 'ok')
  const room = await assertEveryPlayerAssigned(code)
  if (codeOf(start) === 'ok') {
    assert.equal(room.status, 'playing')
    assert.ok(room.players[L.uid], 'retardataire inclus et tiré')
  } else {
    // Phase 2 calculée sur la liste périmée : assignedCount ≠ playerCount,
    // rejetée en entier, et la room revient au lobby (jamais de zombie).
    assert.equal(codeOf(start), 'START_FAILED')
    assert.equal(room.status, 'lobby')
  }
})

test('inscription arrivée après le passage en starting : refusée, partie lancée sans elle', async () => {
  const code = await seedLobbyRoom([H, P2, P3])
  await admin('PUT', `rooms/${code}/status`, 'starting')
  assert.equal(await outcome(lateJoinOf(code)()), 'ROOM_UNAVAILABLE')
  await admin('PUT', `rooms/${code}/status`, 'lobby')
  await H.waitFor(code, (r) => r?.status === 'lobby')
  assert.equal(await outcome(startOf(code)()), 'ok')
  const room = await assertEveryPlayerAssigned(code)
  assert.equal(room.status, 'playing')
  assert.ok(!room.players[L.uid])
})
