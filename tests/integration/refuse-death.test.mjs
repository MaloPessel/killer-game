// Refus de mort, avec le vrai module pour tous les joueurs (portage de
// test-lot6-death-refusal.mjs §1 et de test-lot6b-refuse-death.mjs).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { get, ref, update } from 'firebase/database'
import {
  createPlayer, closeAll, seedPlayingRoom, seedLobbyRoom, serverRoom, serverPrivate, outcome, sleep,
  claimPendingOn, noClaimOn, CATALOG_IDS,
} from './harness.mjs'

let K, V, Y, X
before(async () => {
  ;[K, V, Y, X] = await Promise.all(['K', 'V', 'Y', 'X'].map((name) => createPlayer(name)))
})
after(closeAll)

async function declare(code, killer, victim) {
  await killer.repo.declareKill({ code, killerUid: killer.uid })
  await victim.waitFor(code, claimPendingOn(victim))
}

test('refus réel : le tueur garde sa cible, change de mission et reçoit le signal', async () => {
  const code = await seedPlayingRoom([K, V, Y, X])
  await declare(code, K, V)
  const claim = (await serverRoom(code)).claims[V.uid]
  const victimBefore = await serverPrivate(code, V.uid)

  assert.equal(await outcome(V.repo.refuseDeath({ code, victimUid: V.uid })), 'ok')

  const killer = await serverPrivate(code, K.uid)
  assert.notEqual(killer.missionId, claim.missionId, 'nouvelle mission')
  assert.ok(CATALOG_IDS.includes(killer.missionId), 'tirée dans le pool fixe')
  assert.equal(killer.targetUid, V.uid, 'même cible')
  assert.equal(killer.refusedByUid, V.uid, 'signal déposé')
  const room = await serverRoom(code)
  assert.equal(room.players[V.uid].alive, true)
  assert.equal(room.players[V.uid].deathRefusalUsed, true)
  assert.equal(room.claims?.[V.uid], undefined)
  assert.equal(room.kills?.[V.uid], undefined)
  assert.deepEqual(await serverPrivate(code, V.uid), victimBefore, 'private/ de la victime intact')
  await assert.rejects(get(ref(X.db, `private/${code}/${K.uid}`)), /permission/i, 'un tiers ne lit pas le private/ du tueur')
})

test('après un refus : redéclaration, second refus refusé, puis confirmation', async () => {
  const code = await seedPlayingRoom([K, V, Y, X])
  await declare(code, K, V)
  await V.repo.refuseDeath({ code, victimUid: V.uid })

  await K.waitFor(code, noClaimOn(V))
  await V.waitFor(code, (r) => r.players[V.uid].deathRefusalUsed === true)
  await declare(code, K, V)
  assert.equal(await outcome(V.repo.refuseDeath({ code, victimUid: V.uid })), 'DEATH_REFUSAL_ALREADY_USED')
  assert.equal((await serverRoom(code)).claims?.[V.uid]?.status, 'pending', 'claim toujours en attente')

  assert.equal(await outcome(V.repo.confirmKill({ code, victimUid: V.uid })), 'ok')
  const room = await serverRoom(code)
  assert.equal(room.players[V.uid].alive, false)
  assert.equal(room.kills?.[V.uid]?.killerUid, K.uid)
  assert.equal(room.players[V.uid].deathRefusalUsed, true, 'flag conservé après la mort')
  assert.equal((await serverPrivate(code, K.uid)).targetUid, Y.uid, 'K hérite de Y')
  assert.equal(await outcome(V.repo.refuseDeath({ code, victimUid: V.uid })), 'NO_PENDING_CLAIM')
})

test('codes d’erreur des pré-vérifications', async () => {
  const code = await seedPlayingRoom([K, V, Y])
  assert.equal(await outcome(V.repo.refuseDeath({ code: 'ZZZZZZ', victimUid: V.uid })), 'ROOM_NOT_FOUND')
  assert.equal(await outcome(V.repo.refuseDeath({ code, victimUid: V.uid })), 'NO_PENDING_CLAIM')
})

test('refus d’un claim déjà retiré côté serveur, hors ligne : rejeté en entier, rien consommé', async () => {
  const code = await seedPlayingRoom([K, V, Y])
  await declare(code, K, V)
  const killerMissionBefore = (await serverPrivate(code, K.uid)).missionId

  V.offline()
  try {
    await K.repo.cancelKill({ code, killerUid: K.uid })
    assert.equal((await serverRoom(code)).claims?.[V.uid], undefined, 'claim retiré côté serveur')
    let settled = false
    const stale = V.repo.refuseDeath({ code, victimUid: V.uid })
    stale.then(() => { settled = true }, () => { settled = true })
    await sleep(300)
    // Encore en attente : les pré-vérifications sont passées sur le cache,
    // le NO_PENDING_CLAIM qui suit vient donc bien du serveur (remappé).
    assert.equal(settled, false, 'update() en file hors ligne')
    V.online()
    assert.equal(await outcome(stale), 'NO_PENDING_CLAIM')
  } finally {
    V.online()
  }
  assert.equal((await serverRoom(code)).players[V.uid].deathRefusalUsed, undefined, 'refus non consommé')
  assert.equal((await serverPrivate(code, K.uid)).missionId, killerMissionBefore, 'mission du tueur inchangée')
})

test('schéma fermé de private/ : le même refus avec une clé inconnue est rejeté en entier', async () => {
  const code = await seedPlayingRoom([K, V, Y])
  await declare(code, K, V)
  await assert.rejects(
    update(ref(V.db), {
      [`rooms/${code}/claims/${V.uid}`]: null,
      [`rooms/${code}/players/${V.uid}/deathRefusalUsed`]: true,
      [`private/${code}/${K.uid}/refusedByUid`]: V.uid,
      [`private/${code}/${K.uid}/bogus`]: 'x',
    }),
    /permission/i,
  )
  const room = await serverRoom(code)
  assert.equal(room.claims?.[V.uid]?.status, 'pending')
  assert.equal(room.players[V.uid].deathRefusalUsed, undefined)
})

test('mode custom avec une seule mission : le tueur la garde, le refus passe quand même', async () => {
  // Vrai lancement par le vrai startGame, en mode 'custom'.
  const code = await seedLobbyRoom([V, K, Y], {
    customMissions: { [`${V.uid}_0`]: { id: `${V.uid}_0`, text: 'Unique mission perso', authorUid: V.uid, createdAt: 1 } },
  })
  await V.repo.startGame({ uid: V.uid, code, missionMode: 'custom' })
  await Promise.all([V, K, Y].map((p) => p.waitFor(code, (r) => r.status === 'playing' && r.private?.[p.uid]?.targetUid)))
  const killer = (await serverPrivate(code, K.uid)).targetUid === V.uid ? K : Y
  const oldMission = (await serverPrivate(code, killer.uid)).missionId
  await declare(code, killer, V)
  const victimBefore = await serverPrivate(code, V.uid)

  assert.equal(await outcome(V.repo.refuseDeath({ code, victimUid: V.uid })), 'ok')
  const killerPrivate = await serverPrivate(code, killer.uid)
  assert.equal(killerPrivate.missionId, oldMission, 'pool épuisé : mission conservée')
  assert.equal(killerPrivate.targetUid, V.uid)
  assert.equal(killerPrivate.refusedByUid, V.uid)
  const room = await serverRoom(code)
  assert.equal(room.missionMode, 'custom', 'missionMode écrit par le vrai startGame')
  assert.equal(room.players[V.uid].deathRefusalUsed, true)
  assert.deepEqual(await serverPrivate(code, V.uid), victimBefore)
})

test('room ancienne sans missionMode : la mission est retirée dans le pool fixe', async () => {
  const code = await seedPlayingRoom([K, V, Y], { legacy: true, missions: ['selfie', 'selfie', 'selfie'] })
  assert.equal((await serverRoom(code)).missionMode, undefined)
  await declare(code, K, V)
  assert.equal(await outcome(V.repo.refuseDeath({ code, victimUid: V.uid })), 'ok')
  const killer = await serverPrivate(code, K.uid)
  assert.notEqual(killer.missionId, 'selfie')
  assert.ok(CATALOG_IDS.includes(killer.missionId))
  assert.equal(killer.targetUid, V.uid)
  assert.equal(killer.refusedByUid, V.uid)
})
