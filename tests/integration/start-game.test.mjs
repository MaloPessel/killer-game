// Lancement réel (startGame) face à une mission supprimée au dernier moment
// (revue de code du lot 3) : la règle private/$uid/missionId exige une
// mission existante, donc phase 2 doit tirer dans le pool relu après le gel,
// jamais dans celui lu avant, sous peine de bloquer la room en 'starting'.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createPlayer, closeAll, seedLobbyRoom, serverRoom, serverPrivate, admin, sleep, CATALOG_IDS } from './harness.mjs'

let H, P2, P3
before(async () => {
  H = await createPlayer('H')
  P2 = await createPlayer('P2')
  P3 = await createPlayer('P3')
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
