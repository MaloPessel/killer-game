// Rétention (lot 6), à travers le vrai src/data/index.js : dans une room de
// plus de 30 jours, chaque geste échoue avec ROOM_EXPIRED (un message qui
// dit la vraie raison) plutôt qu'avec la traduction d'un refus des règles
// (« accusation disparue »…), et rien ne change côté serveur. La lecture,
// elle, continue.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { ref, set, update } from 'firebase/database'
import { createPlayer, closeAll, seedLobbyRoom, seedPlayingRoom, serverRoom, admin, outcome } from './harness.mjs'
import { ROOM_RETENTION_MS } from '../../src/game/retention.js'

let H, P2, P3, S
before(async () => {
  H = await createPlayer('H')
  P2 = await createPlayer('P2')
  P3 = await createPlayer('P3')
  S = await createPlayer('S')
})
after(closeAll)

// Vieillit une room déjà posée : createdAt à 30 jours et une minute.
async function age(code, players) {
  const createdAt = Date.now() - ROOM_RETENTION_MS - 60_000
  await admin('PUT', `rooms/${code}/createdAt`, createdAt)
  await Promise.all(players.map((p) => p.waitFor(code, (r) => r?.createdAt === createdAt)))
}

test('lobby gelé : ni inscription, ni mission, ni départ, ni expulsion, ni lancement', async () => {
  const code = await seedLobbyRoom([H, P2, P3])
  await age(code, [H, P2, P3])
  const before = await serverRoom(code)

  // Un non-membre ne peut rien lire : même message que pour un code faux.
  assert.equal(await outcome(S.repo.joinRoom({ uid: S.uid, pseudo: 'S', code })), 'ROOM_UNAVAILABLE')
  assert.equal(await outcome(P2.repo.addCustomMission({ uid: P2.uid, code, text: 'Faire rire ta cible.' })), 'ROOM_EXPIRED')
  assert.equal(await outcome(P2.repo.leaveRoom({ uid: P2.uid, code })), 'ROOM_EXPIRED')
  assert.equal(await outcome(H.repo.kickPlayer({ uid: H.uid, code, playerUid: P3.uid })), 'ROOM_EXPIRED')
  assert.equal(await outcome(H.repo.startGame({ uid: H.uid, code })), 'ROOM_EXPIRED')

  assert.deepEqual(await serverRoom(code), before)
  // Toujours lisible par ses membres.
  assert.equal((await P2.repo.getRoom(code))?.code, code)
})

test('partie en cours qui atteint 30 jours : plus de déclaration, de confirmation, de refus ni d’annulation', async () => {
  const code = await seedPlayingRoom([H, P2, P3])
  await H.repo.declareKill({ code, killerUid: H.uid })
  await P2.waitFor(code, (r) => r?.claims?.[P2.uid]?.status === 'pending')
  await age(code, [H, P2, P3])
  const before = await serverRoom(code)

  for (const [label, action] of [
    ['confirmation', () => P2.repo.confirmKill({ code, victimUid: P2.uid })],
    ['refus', () => P2.repo.refuseDeath({ code, victimUid: P2.uid })],
    ['annulation', () => H.repo.cancelKill({ code, killerUid: H.uid })],
    ['déclaration', () => P2.repo.declareKill({ code, killerUid: P2.uid })],
  ]) {
    const err = await action().then(() => null, (e) => e)
    assert.equal(err?.code, 'ROOM_EXPIRED', label)
    assert.match(err.message, /30 jours/, label)
  }
  assert.deepEqual(await serverRoom(code), before)
})

test('sans la vérification du client, le serveur refuse quand même', async () => {
  const code = await seedPlayingRoom([H, P2, P3])
  await H.repo.declareKill({ code, killerUid: H.uid })
  await age(code, [H, P2, P3])
  // L'annulation brute (écriture null seule) et la confirmation brute.
  await assert.rejects(set(ref(H.db, `rooms/${code}/claims/${P2.uid}`), null), /permission/i)
  await assert.rejects(
    update(ref(P2.db), {
      [`rooms/${code}/claims/${P2.uid}`]: null,
      [`rooms/${code}/players/${P2.uid}/alive`]: false,
    }),
    /permission/i,
  )
  assert.equal((await serverRoom(code)).claims?.[P2.uid]?.status, 'pending')
})
