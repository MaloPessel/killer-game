// Courses autour d'un même claim, avec le vrai module pour tous les joueurs
// (portage de test-lot6-death-refusal.mjs §2 et de test-lot7-cancel-kill.mjs
// §3-4, plus les courses ajoutées au lot 3 : double confirmation, fin de
// partie, confirmation hors ligne rejetée tardivement).
//
// Deux sortes de manches pour chaque course :
// - à ordre imposé (orderedRace) : les deux décisions sont prises sur le même
//   état, et l'une des deux écritures arrive forcément après l'autre. Chaque
//   ordre est joué, et l'état final doit correspondre au gagnant attendu ;
// - simultanées (race) : lancées au même instant, sans ordre garanti. Seuls
//   l'unicité du gagnant et la cohérence de l'état final sont vérifiées.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  createPlayer, closeAll, seedPlayingRoom, serverRoom, serverPrivate, outcome, race, orderedRace, sleep,
  claimPendingOn, noClaimOn, CATALOG_IDS,
} from './harness.mjs'

let K, V, V2, Y, X, Z
before(async () => {
  ;[K, V, Y, X, Z] = await Promise.all(['K', 'V', 'Y', 'X', 'Z'].map((name) => createPlayer(name)))
  V2 = await createPlayer('V-onglet2', { sameUidAs: V })
})
after(closeAll)

async function declareSeen(code, killer, victim, ...watchers) {
  await killer.repo.declareKill({ code, killerUid: killer.uid })
  await Promise.all([victim, killer, ...watchers].map((p) => p.waitFor(code, claimPendingOn(victim))))
}

function winnerOf([first, second], [firstName, secondName]) {
  const wins = [first.status === 'fulfilled', second.status === 'fulfilled']
  if (wins[0] === wins[1]) return { winner: null }
  const loser = wins[0] ? second : first
  return { winner: wins[0] ? firstName : secondName, loserCode: loser.reason?.code ?? String(loser.reason) }
}

test('deux onglets de V : la bonne identité est partagée', () => {
  assert.equal(V2.uid, V.uid)
})

/**
 * Joue une course : `rounds` manches à ordre imposé (moitié A d'abord,
 * moitié B d'abord), puis `simultaneous` manches lancées au même instant.
 * `setup()` rend le code de la room ; `actors` = [[nomA, joueurA, actionA],
 * [nomB, joueurB, actionB]] ; `verify(code, gagnant)` contrôle l'état final.
 */
async function playRace({ rounds = 6, simultaneous = 2, setup, actors, verify, players }) {
  const [[nameA, playerA, actionA], [nameB, playerB, actionB]] = actors
  for (let round = 0; round < rounds + simultaneous; round++) {
    const code = await setup()
    let results
    let expected = null
    if (round < rounds) {
      const aFirst = round % 2 === 0
      expected = aFirst ? nameA : nameB
      const ordered = aFirst
        ? await orderedRace([playerA, () => actionA(code)], [playerB, () => actionB(code)])
        : await orderedRace([playerB, () => actionB(code)], [playerA, () => actionA(code)])
      results = aFirst ? ordered : [ordered[1], ordered[0]]
    } else {
      results = await race(() => actionA(code), () => actionB(code), { secondFirst: round % 2 === 1 })
    }
    const { winner, loserCode } = winnerOf(results, [nameA, nameB])
    const label = `${round < rounds ? `ordre imposé, ${expected} d’abord` : 'simultanée'} (manche ${round})`
    assert.ok(winner, `${label} : exactement un gagnant`)
    if (expected) assert.equal(winner, expected, `${label} : le premier arrivé gagne`)
    assert.equal(loserCode, 'NO_PENDING_CLAIM', `${label} : le perdant est refusé proprement`)
    await verify(code, winner, label)
    for (const p of players) p.leave(code)
  }
}

test('course confirmation (onglet 1) contre refus (onglet 2) : un seul gagnant, dans les deux ordres', async () => {
  await playRace({
    rounds: 8,
    players: [K, V, V2, Y],
    setup: async () => {
      const code = await seedPlayingRoom([K, V, Y], { missions: ['compliment', 'selfie', 'handshake'] })
      V2.enter(code)
      await declareSeen(code, K, V, V2)
      return code
    },
    actors: [
      ['confirmation', V, (code) => V.repo.confirmKill({ code, victimUid: V.uid })],
      ['refus', V2, (code) => V2.repo.refuseDeath({ code, victimUid: V.uid })],
    ],
    verify: async (code, winner, label) => {
      const room = await serverRoom(code)
      const killer = await serverPrivate(code, K.uid)
      assert.equal(room.claims?.[V.uid], undefined, label)
      if (winner === 'confirmation') {
        assert.equal(room.players[V.uid].alive, false, label)
        assert.equal(room.players[V.uid].deathRefusalUsed, undefined, `${label} : refus perdant non consommé`)
        assert.equal(room.kills?.[V.uid]?.killerUid, K.uid, label)
        assert.equal(killer.targetUid, Y.uid, label)
        assert.equal(killer.missionId, 'selfie', `${label} : mission héritée de V, pas celle du refus perdant`)
        assert.equal(killer.refusedByUid, undefined, label)
      } else {
        assert.equal(room.players[V.uid].alive, true, label)
        assert.equal(room.players[V.uid].deathRefusalUsed, true, label)
        assert.equal(room.kills?.[V.uid], undefined, `${label} : confirmation perdante, aucun journal`)
        assert.equal(killer.targetUid, V.uid, label)
        assert.ok(killer.missionId !== 'compliment' && CATALOG_IDS.includes(killer.missionId), label)
        assert.equal(killer.refusedByUid, V.uid, label)
      }
    },
  })
})

test('course annulation (K) contre refus (V) : un seul gagnant, dans les deux ordres', async () => {
  await playRace({
    players: [K, V, Y],
    setup: async () => {
      const code = await seedPlayingRoom([K, V, Y])
      await declareSeen(code, K, V)
      return code
    },
    actors: [
      ['annulation', K, (code) => K.repo.cancelKill({ code, killerUid: K.uid })],
      ['refus', V, (code) => V.repo.refuseDeath({ code, victimUid: V.uid })],
    ],
    verify: async (code, winner, label) => {
      const room = await serverRoom(code)
      const killer = await serverPrivate(code, K.uid)
      assert.equal(room.claims?.[V.uid], undefined, label)
      assert.equal(room.players[V.uid].alive, true, label)
      assert.equal(room.kills, undefined, label)
      assert.equal(killer.targetUid, V.uid, label)
      if (winner === 'annulation') {
        assert.equal(room.players[V.uid].deathRefusalUsed, undefined, `${label} : V garde son refus`)
        assert.equal(killer.refusedByUid, undefined, label)
      } else {
        assert.equal(room.players[V.uid].deathRefusalUsed, true, label)
        assert.equal(killer.refusedByUid, V.uid, label)
      }
    },
  })
})

test('course annulation (K) contre confirmation (V) : un seul gagnant, dans les deux ordres', async () => {
  await playRace({
    players: [K, V, Y],
    setup: async () => {
      const code = await seedPlayingRoom([K, V, Y])
      await declareSeen(code, K, V)
      return code
    },
    actors: [
      ['annulation', K, (code) => K.repo.cancelKill({ code, killerUid: K.uid })],
      ['confirmation', V, (code) => V.repo.confirmKill({ code, victimUid: V.uid })],
    ],
    verify: async (code, winner, label) => {
      const room = await serverRoom(code)
      const killer = await serverPrivate(code, K.uid)
      assert.equal(room.claims?.[V.uid], undefined, label)
      if (winner === 'annulation') {
        assert.equal(room.players[V.uid].alive, true, label)
        assert.equal(room.kills, undefined, label)
        assert.equal(killer.targetUid, V.uid, label)
      } else {
        assert.equal(room.players[V.uid].alive, false, label)
        assert.equal(room.kills?.[V.uid]?.killerUid, K.uid, label)
        assert.equal(killer.targetUid, Y.uid, label)
      }
    },
  })
})

test('deux confirmations simultanées (deux onglets de V) : une seule aboutit, un seul héritage', async () => {
  await playRace({
    rounds: 4,
    players: [K, V, V2, Y],
    setup: async () => {
      const code = await seedPlayingRoom([K, V, Y], { missions: ['compliment', 'selfie', 'handshake'] })
      V2.enter(code)
      await declareSeen(code, K, V, V2)
      return code
    },
    actors: [
      ['onglet 1', V, (code) => V.repo.confirmKill({ code, victimUid: V.uid })],
      ['onglet 2', V2, (code) => V2.repo.confirmKill({ code, victimUid: V.uid })],
    ],
    verify: async (code, _winner, label) => {
      const room = await serverRoom(code)
      const killer = await serverPrivate(code, K.uid)
      assert.equal(room.players[V.uid].alive, false, label)
      assert.deepEqual(Object.keys(room.kills ?? {}), [V.uid], `${label} : une seule ligne de journal`)
      assert.equal(room.kills[V.uid].killerUid, K.uid, label)
      assert.equal(killer.targetUid, Y.uid, label)
      assert.equal(killer.missionId, 'selfie', label)
      assert.equal(room.status, 'playing', label)
    },
  })
})

test('confirmation du dernier kill : fin de partie, gagnant, journal', async () => {
  // K → V → K, Z déjà éliminé : la mort de V termine la partie.
  const code = await seedPlayingRoom([K, V], { dead: [Z] })
  await declareSeen(code, K, V)
  assert.equal(await outcome(V.repo.confirmKill({ code, victimUid: V.uid })), 'ok')
  const room = await serverRoom(code)
  assert.equal(room.status, 'finished')
  assert.equal(room.winnerUid, K.uid)
  assert.equal(room.players[V.uid].alive, false)
  assert.equal(room.kills?.[V.uid]?.killerUid, K.uid)
  assert.equal(await serverPrivate(code, K.uid), null, 'plus de cible ni de mission pour le gagnant')
  assert.equal(await serverPrivate(code, V.uid), null)
  await K.waitFor(code, (r) => r.status === 'finished')
  assert.equal(await outcome(K.repo.declareKill({ code, killerUid: K.uid })), 'ROOM_NOT_PLAYING')
})

test('confirmation du dernier kill depuis deux onglets : une seule fin de partie', async () => {
  await playRace({
    rounds: 2,
    players: [K, V, V2, Z],
    setup: async () => {
      const code = await seedPlayingRoom([K, V], { dead: [Z] })
      V2.enter(code)
      await declareSeen(code, K, V, V2)
      return code
    },
    actors: [
      ['onglet 1', V, (code) => V.repo.confirmKill({ code, victimUid: V.uid })],
      ['onglet 2', V2, (code) => V2.repo.confirmKill({ code, victimUid: V.uid })],
    ],
    verify: async (code, _winner, label) => {
      const room = await serverRoom(code)
      assert.equal(room.status, 'finished', label)
      assert.equal(room.winnerUid, K.uid, label)
      assert.deepEqual(Object.keys(room.kills ?? {}), [V.uid], label)
    },
  })
})

async function offlineConfirmation(code, retract) {
  V.offline()
  let stale
  try {
    await retract()
    let settled = false
    stale = V.repo.confirmKill({ code, victimUid: V.uid })
    stale.then(() => { settled = true }, () => { settled = true })
    await sleep(300)
    assert.equal(settled, false, 'pré-vérifications passées sur le cache, écriture en file hors ligne')
  } finally {
    V.online()
  }
  return outcome(stale)
}

test('confirmation hors ligne d’un claim annulé entre-temps : rejet tardif, V vivant', async () => {
  const code = await seedPlayingRoom([K, V, Y])
  await declareSeen(code, K, V)
  const killerBefore = await serverPrivate(code, K.uid)
  const result = await offlineConfirmation(code, () => K.repo.cancelKill({ code, killerUid: K.uid }))
  assert.equal(result, 'NO_PENDING_CLAIM')
  const room = await serverRoom(code)
  assert.equal(room.players[V.uid].alive, true)
  assert.equal(room.kills, undefined)
  assert.deepEqual(await serverPrivate(code, K.uid), killerBefore, 'rien transmis au tueur')
  assert.ok((await serverPrivate(code, V.uid))?.targetUid, 'V garde sa cible')
  await V.waitFor(code, (r) => r.players[V.uid].alive === true && noClaimOn(V)(r))
})

test('confirmation hors ligne d’un claim purgé (le tueur est mort entre-temps) : rejet tardif', async () => {
  // K → V → Y → X → K. X accuse K, K accuse V ; K confirme sa mort pendant
  // que V est hors ligne : le claim K→V est purgé et X hérite de V.
  const code = await seedPlayingRoom([K, V, Y, X])
  await declareSeen(code, K, V)
  await declareSeen(code, X, K)
  const result = await offlineConfirmation(code, async () => {
    await K.repo.confirmKill({ code, victimUid: K.uid })
  })
  assert.equal(result, 'NO_PENDING_CLAIM')
  const room = await serverRoom(code)
  assert.equal(room.players[V.uid].alive, true)
  assert.equal(room.players[K.uid].alive, false)
  assert.equal(room.kills?.[V.uid], undefined)
  assert.equal((await serverPrivate(code, X.uid)).targetUid, V.uid, 'X a bien hérité de V')
})

test('confirmation dont un claim à purger disparaît entre la lecture et l’écriture : seconde tentative réussie', async () => {
  // K → V → Y → K. V a accusé Y, K a accusé V. Pendant que V est hors ligne
  // (son cache contient encore V→Y), Y refuse cette accusation : la purge de
  // V→Y préparée par confirmKill vise un claim qui n'existe plus, et la
  // première écriture est rejetée en entier. confirmKill relit et réessaie.
  const code = await seedPlayingRoom([K, V, Y])
  await declareSeen(code, V, Y)
  await declareSeen(code, K, V)
  V.offline()
  let pending
  try {
    await Y.repo.refuseDeath({ code, victimUid: Y.uid })
    pending = V.repo.confirmKill({ code, victimUid: V.uid })
    await sleep(300)
  } finally {
    V.online()
  }
  assert.equal(await outcome(pending), 'ok')
  const room = await serverRoom(code)
  assert.equal(room.players[V.uid].alive, false)
  assert.equal(room.kills?.[V.uid]?.killerUid, K.uid)
  assert.equal(room.players[Y.uid].deathRefusalUsed, true, 'le refus de Y est resté acquis')
  assert.equal((await serverPrivate(code, K.uid)).targetUid, Y.uid)
})
