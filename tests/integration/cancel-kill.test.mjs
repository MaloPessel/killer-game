// Annulation d'une accusation, avec le vrai module pour tous les joueurs
// (portage de test-lot7-cancel-kill.mjs §1-2 et de test-lot7b-cancel-kill.mjs).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { ref, update } from 'firebase/database'
import {
  createPlayer, closeAll, seedPlayingRoom, serverRoom, serverPrivate, outcome, sleep,
  claimPendingOn, noClaimOn,
} from './harness.mjs'

let K, V, Y, X
before(async () => {
  ;[K, V, Y, X] = await Promise.all(['K', 'V', 'Y', 'X'].map((name) => createPlayer(name)))
})
after(closeAll)

async function declare(code, killer, victim) {
  await killer.repo.declareKill({ code, killerUid: killer.uid })
  await Promise.all([victim.waitFor(code, claimPendingOn(victim)), killer.waitFor(code, claimPendingOn(victim))])
}
const deleteClaim = (player, code, victimUid) => update(ref(player.db), { [`rooms/${code}/claims/${victimUid}`]: null })

test('seul le tueur retire son propre claim, et l’annulation ne touche à rien d’autre', async () => {
  const code = await seedPlayingRoom([K, V, Y, X])
  const killerBefore = await serverPrivate(code, K.uid)
  await declare(code, K, V)
  await assert.rejects(deleteClaim(Y, code, V.uid), /permission/i, 'un tiers ne retire pas le claim')
  await assert.rejects(deleteClaim(X, code, V.uid), /permission/i)
  await assert.rejects(deleteClaim(K, code, Y.uid), /permission/i, 'claim inexistant')
  await declare(code, Y, X)
  await assert.rejects(deleteClaim(K, code, X.uid), /permission/i, 'claim d’un autre tueur')

  assert.equal(await outcome(K.repo.cancelKill({ code, killerUid: K.uid })), 'ok')
  const room = await serverRoom(code)
  assert.equal(room.claims?.[V.uid], undefined)
  assert.equal(room.claims?.[X.uid]?.killerUid, Y.uid, 'claim Y→X intact')
  assert.equal(room.players[V.uid].alive, true)
  assert.equal(room.players[V.uid].deathRefusalUsed, undefined)
  assert.equal(room.kills, undefined)
  assert.deepEqual(await serverPrivate(code, K.uid), killerBefore, 'cible et mission de K inchangées')

  assert.equal(await outcome(K.repo.cancelKill({ code, killerUid: K.uid })), 'NO_PENDING_CLAIM')
  await K.waitFor(code, noClaimOn(V))
  await declare(code, K, V)
  assert.equal(await outcome(K.repo.cancelKill({ code, killerUid: K.uid })), 'ok', 'cycle déclarer/annuler')
})

test('pré-vérifications : room inexistante, aucun claim, seul un claim CONTRE le tueur', async () => {
  const code = await seedPlayingRoom([K, V, Y])
  assert.equal(await outcome(K.repo.cancelKill({ code: 'ZZZZZZ', killerUid: K.uid })), 'ROOM_NOT_FOUND')
  assert.equal(await outcome(K.repo.cancelKill({ code, killerUid: K.uid })), 'NO_PENDING_CLAIM')
  await declare(code, Y, K)
  assert.equal(await outcome(K.repo.cancelKill({ code, killerUid: K.uid })), 'NO_PENDING_CLAIM')
  assert.equal((await serverRoom(code)).claims?.[K.uid]?.killerUid, Y.uid, 'claim Y→K intact')
})

test('un tueur mort ne retire pas le claim repris par son héritier', async () => {
  const code = await seedPlayingRoom([K, V, Y, X])
  await declare(code, K, V)
  await declare(code, X, K)
  await K.repo.confirmKill({ code, victimUid: K.uid }) // K meurt : K→V purgé, X hérite de V
  await X.waitFor(code, (r) => noClaimOn(V)(r) && r.private?.[X.uid]?.targetUid === V.uid)
  await declare(code, X, V)
  await K.waitFor(code, claimPendingOn(V))
  await assert.rejects(deleteClaim(K, code, V.uid), /permission/i)
  assert.equal((await serverRoom(code)).claims?.[V.uid]?.killerUid, X.uid)
})

test('annulation hors ligne d’un claim que la cible a refusé entre-temps : rejet remappé', async () => {
  const code = await seedPlayingRoom([K, V, Y])
  await declare(code, K, V)
  K.offline()
  try {
    await V.repo.refuseDeath({ code, victimUid: V.uid })
    let settled = false
    const stale = K.repo.cancelKill({ code, killerUid: K.uid })
    stale.then(() => { settled = true }, () => { settled = true })
    await sleep(300)
    assert.equal(settled, false, 'pré-vérifications passées sur le cache, update() en file')
    K.online()
    assert.equal(await outcome(stale), 'NO_PENDING_CLAIM')
  } finally {
    K.online()
  }
  const room = await serverRoom(code)
  assert.equal(room.players[V.uid].deathRefusalUsed, true, 'refus de V conservé')
  assert.equal(room.players[V.uid].alive, true)
  assert.equal((await serverPrivate(code, K.uid)).refusedByUid, V.uid)
})

test('l’annulation conserve refusedByUid ; après une confirmation, plus rien à annuler', async () => {
  const code = await seedPlayingRoom([K, V, Y])
  await declare(code, K, V)
  await V.repo.refuseDeath({ code, victimUid: V.uid })
  await K.waitFor(code, (r) => noClaimOn(V)(r) && r.private?.[K.uid]?.refusedByUid === V.uid)
  await declare(code, K, V)
  assert.equal(await outcome(K.repo.cancelKill({ code, killerUid: K.uid })), 'ok')
  assert.equal((await serverPrivate(code, K.uid)).refusedByUid, V.uid)

  await K.waitFor(code, noClaimOn(V))
  await declare(code, K, V)
  await V.repo.confirmKill({ code, victimUid: V.uid })
  await K.waitFor(code, noClaimOn(V))
  assert.equal(await outcome(K.repo.cancelKill({ code, killerUid: K.uid })), 'NO_PENDING_CLAIM')
  assert.equal((await serverRoom(code)).players[V.uid].alive, false)
})
