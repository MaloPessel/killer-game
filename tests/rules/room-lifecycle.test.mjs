// Cycle de vie d'une room : création, lancement, statut, gagnant
// (rapport d'audit : C1, C2, C5, I1, délai de création, rétention).
import { test, describe } from 'node:test'
import {
  setupRulesEnv, assertFails, assertSucceeds, SERVER_TIME, DAY_MS,
  CODE, HOST, P2, P3, STRANGER, lobbyRoom, playingRoom,
} from './helpers.mjs'

const { as, anonymous, seed, reset } = await setupRulesEnv()

// Création telle que l'écrit createRoom : un seul update() qui pose la room
// (code de 6 caractères, compteur à 1, horodatages serveur) et lastRoomAt.
const CODE6 = 'ABCDEF'
function creation(code, uid, { hostUid = uid } = {}) {
  return {
    [`rooms/${code}`]: {
      code,
      hostUid,
      status: 'lobby',
      createdAt: SERVER_TIME,
      playerCount: 1,
      players: { [uid]: { pseudo: 'Hôte', alive: true, joinedAt: SERVER_TIME } },
    },
    [`users/${uid}/lastRoomAt`]: SERVER_TIME,
  }
}

describe('création', () => {
  test('un joueur authentifié crée une room dont il est hôte', async () => {
    await assertSucceeds(as(HOST).ref().update(creation(CODE6, HOST)))
  })

  test('on ne crée pas une room par-dessus une room existante', async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref().update(creation(CODE, STRANGER)))
  })

  test("on ne crée pas une room au nom d'un autre hôte", async () => {
    await assertFails(as(HOST).ref().update(creation(CODE6, HOST, { hostUid: P2 })))
  })

  test('on ne crée pas une room directement en partie', async () => {
    const payload = creation(CODE6, HOST)
    payload[`rooms/${CODE6}`].status = 'playing'
    await assertFails(as(HOST).ref().update(payload))
  })

  test('un visiteur non authentifié ne crée rien', async () => {
    const payload = creation(CODE6, HOST)
    await assertFails(anonymous().ref().update(payload))
  })
})

describe('C5 : création bornée', () => {
  // Chaque test refuse une variante, puis vérifie que la création normale
  // passe : le refus vient bien de la variante, pas d'autre chose.
  async function expectOnlyVariantRejected(mutate) {
    await reset()
    const variant = creation(CODE6, HOST)
    mutate(variant)
    await assertFails(as(HOST).ref().update(variant))
    await assertSucceeds(as(HOST).ref().update(creation(CODE6, HOST)))
  }

  for (const code of ['ABCD', 'abcdef', 'ABCDE0', 'ABCDEFG', '<b>XYZ', 'A'.repeat(200)]) {
    test(`un code hors format est refusé : ${code.slice(0, 12)}`, async () => {
      await assertFails(as(HOST).ref().update(creation(code, HOST)))
      await assertSucceeds(as(HOST).ref().update(creation(CODE6, HOST)))
    })
  }

  test('createdAt doit être l’heure du serveur', async () => {
    await expectOnlyVariantRejected((p) => { p[`rooms/${CODE6}`].createdAt = 12345 })
  })

  test('joinedAt du créateur doit être l’heure du serveur', async () => {
    await expectOnlyVariantRejected((p) => { p[`rooms/${CODE6}`].players[HOST].joinedAt = 12345 })
  })

  test('la création ne contient que le créateur', async () => {
    await expectOnlyVariantRejected((p) => {
      p[`rooms/${CODE6}`].players[P2] = { pseudo: 'Fantôme', alive: true, joinedAt: SERVER_TIME }
    })
  })

  test('la création ne contient ni journal, ni claims, ni missions, ni gagnant', async () => {
    const extras = {
      kills: { [HOST]: { killerUid: HOST, victimUid: HOST, missionId: 'x', confirmedAt: 1 } },
      claims: { [HOST]: { killerUid: HOST, missionId: 'x', status: 'pending', declaredAt: 1 } },
      customMissions: { [`${HOST}_0`]: { id: `${HOST}_0`, text: 'x', authorUid: HOST, createdAt: 1 } },
      winnerUid: HOST,
      startedAt: 1,
      missionMode: 'fixed',
      kicked: { [P2]: true },
      lastKickedUid: P2,
      assignedCount: 1,
    }
    for (const [field, value] of Object.entries(extras)) {
      await expectOnlyVariantRejected((p) => { p[`rooms/${CODE6}`][field] = value })
    }
  })

  test('la création démarre avec playerCount à 1', async () => {
    await expectOnlyVariantRejected((p) => { p[`rooms/${CODE6}`].playerCount = 0 })
    await expectOnlyVariantRejected((p) => { p[`rooms/${CODE6}`].playerCount = 30 })
  })

  test('un créateur ne démarre pas mort', async () => {
    await expectOnlyVariantRejected((p) => { p[`rooms/${CODE6}`].players[HOST].alive = false })
  })
})

describe('délai de 30 s entre deux créations', () => {
  test('une création sans lastRoomAt est refusée', async () => {
    const payload = creation(CODE6, HOST)
    delete payload[`users/${HOST}/lastRoomAt`]
    await assertFails(as(HOST).ref().update(payload))
    await assertSucceeds(as(HOST).ref().update(creation(CODE6, HOST)))
  })

  test('une seconde création moins de 30 s après la première est refusée', async () => {
    await seed({ users: { [HOST]: { lastRoomAt: Date.now() - 5_000 } } })
    await assertFails(as(HOST).ref().update(creation(CODE6, HOST)))
    // Témoin : un autre joueur, sans création récente, passe.
    await assertSucceeds(as(P2).ref().update(creation('BCDEFG', P2)))
  })

  test('deux créations à la suite par le même joueur : la seconde est refusée', async () => {
    await assertSucceeds(as(HOST).ref().update(creation(CODE6, HOST)))
    await assertFails(as(HOST).ref().update(creation('BCDEFG', HOST)))
  })

  test('une seconde création plus de 30 s après la première réussit', async () => {
    await seed({ users: { [HOST]: { lastRoomAt: Date.now() - 31_000 } } })
    await assertSucceeds(as(HOST).ref().update(creation(CODE6, HOST)))
  })

  test('lastRoomAt ne peut être ni reculé ni effacé par son propriétaire', async () => {
    await seed({ users: { [HOST]: { lastRoomAt: Date.now() - 60_000 } } })
    await assertFails(as(HOST).ref(`users/${HOST}/lastRoomAt`).set(1))
    await assertFails(as(HOST).ref(`users/${HOST}/lastRoomAt`).remove())
    await assertSucceeds(as(HOST).ref().update(creation(CODE6, HOST)))
  })

  test("personne n'écrit le lastRoomAt d'un autre", async () => {
    await assertFails(as(P2).ref(`users/${HOST}/lastRoomAt`).set(SERVER_TIME))
  })

  // Accepté : la règle de users/ ne peut pas savoir quelle room est créée
  // dans la même écriture. Écrire lastRoomAt seul ne fait que retarder sa
  // propre prochaine création, sans effet sur personne d'autre.
  test('écrire lastRoomAt seul ne fait que retarder sa propre création', async () => {
    await assertSucceeds(as(HOST).ref(`users/${HOST}/lastRoomAt`).set(SERVER_TIME))
    await assertFails(as(HOST).ref().update(creation(CODE6, HOST)))
  })
})

describe('lancement en deux phases', () => {
  const phase2 = (assignedCount = 3) => ({
    [`rooms/${CODE}/startedAt`]: Date.now(),
    [`rooms/${CODE}/assignedCount`]: assignedCount,
    [`rooms/${CODE}/status`]: 'playing',
    [`rooms/${CODE}/missionMode`]: 'fixed',
    [`private/${CODE}/${HOST}/targetUid`]: P2,
    [`private/${CODE}/${HOST}/missionId`]: 'compliment',
    [`private/${CODE}/${P2}/targetUid`]: P3,
    [`private/${CODE}/${P2}/missionId`]: 'selfie',
    [`private/${CODE}/${P3}/targetUid`]: HOST,
    [`private/${CODE}/${P3}/missionId`]: 'handshake',
  })

  test("l'hôte passe la room de 'lobby' à 'starting'", async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(HOST).ref(`rooms/${CODE}/status`).set('starting'))
  })

  test('un autre joueur ne lance pas la partie', async () => {
    await seed(lobbyRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/status`).set('starting'))
  })

  test("phase 2 : l'hôte écrit startedAt, missionMode, status et toutes les assignations", async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    await assertSucceeds(as(HOST).ref().update(phase2()))
  })

  test('startedAt ne se pose qu’en phase 2, par l’hôte', async () => {
    await seed(lobbyRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/startedAt`).set(Date.now()))
    await seed(lobbyRoom({ status: 'starting' }))
    await assertFails(as(P2).ref(`rooms/${CODE}/startedAt`).set(Date.now()))
    await assertSucceeds(as(HOST).ref().update(phase2()))
  })

  test('la phase 2 doit attribuer exactement autant de joueurs que le compteur', async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    await assertFails(as(HOST).ref().update(phase2(2)))
    const missing = phase2()
    delete missing[`rooms/${CODE}/assignedCount`]
    await assertFails(as(HOST).ref().update(missing))
    await assertSucceeds(as(HOST).ref().update(phase2(3)))
  })

  test('assignedCount ne s’écrit qu’en phase 2, une seule fois', async () => {
    await seed(lobbyRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/assignedCount`).set(3))
    await seed(playingRoom({ room: { assignedCount: 3 } }))
    await assertFails(as(HOST).ref(`rooms/${CODE}/assignedCount`).set(3))
    await assertFails(as(HOST).ref(`rooms/${CODE}/assignedCount`).remove())
  })

  test('missionMode : valeur invalide refusée', async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    await assertFails(as(HOST).ref(`rooms/${CODE}/missionMode`).set('xyz'))
  })

  test('missionMode : seulement par l’hôte, et seulement en phase 2', async () => {
    await seed(lobbyRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/missionMode`).set('fixed'))
    await seed(lobbyRoom({ status: 'starting' }))
    await assertFails(as(P2).ref(`rooms/${CODE}/missionMode`).set('fixed'))
    await assertSucceeds(as(HOST).ref().update(phase2()))
  })

  test('missionMode : une valeur non-chaîne rejette toute la phase 2', async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    await assertFails(as(HOST).ref().update({ ...phase2(), [`rooms/${CODE}/missionMode`]: 42 }))
    // Témoin : la même phase 2 passe avec une vraie valeur.
    await assertSucceeds(as(HOST).ref().update({ ...phase2(), [`rooms/${CODE}/missionMode`]: 'custom' }))
  })

  test('phase 2 sans missionMode (ancien client) : acceptée, rien ne l’exige', async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    const legacy = phase2()
    delete legacy[`rooms/${CODE}/missionMode`]
    await assertSucceeds(as(HOST).ref().update(legacy))
  })

  test('missionMode : ni réécriture ni suppression une fois posé', async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/missionMode`).set('both'))
    await assertFails(as(HOST).ref(`rooms/${CODE}/missionMode`).remove())
  })

  test("on ne repasse pas de 'playing' à 'lobby' par une écriture directe", async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/status`).set('lobby'))
  })
})

describe('lancement interrompu : l’hôte rouvre le lobby depuis starting', () => {
  test("l'hôte repasse de 'starting' à 'lobby'", async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    await assertSucceeds(as(HOST).ref(`rooms/${CODE}/status`).set('lobby'))
  })

  test('personne d’autre ne le fait', async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    await assertFails(as(P2).ref(`rooms/${CODE}/status`).set('lobby'))
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/status`).set('lobby'))
  })

  test("seulement depuis 'starting' : jamais d'une partie lancée ou terminée", async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/status`).set('lobby'))
    await seed(playingRoom({ room: { status: 'finished', winnerUid: HOST } }))
    await assertFails(as(HOST).ref(`rooms/${CODE}/status`).set('lobby'))
  })

  test('ABA : une ancienne phase 2, calculée avant une nouvelle inscription, est rejetée après la relance', async () => {
    // L'onglet A de l'hôte a calculé sa phase 2 pour 3 joueurs, puis est
    // resté bloqué ; l'hôte rouvre le lobby depuis l'onglet B, un 4e joueur
    // rejoint, B relance (status de nouveau 'starting'). La phase 2 de A
    // arrive alors : elle oublierait le 4e joueur, et assignedCount la trahit.
    await seed(lobbyRoom({ status: 'starting' }))
    await assertSucceeds(as(HOST).ref(`rooms/${CODE}/status`).set('lobby'))
    await assertSucceeds(as(STRANGER).ref().update({
      [`rooms/${CODE}/players/${STRANGER}`]: { pseudo: 'Quatre', alive: true, joinedAt: { '.sv': 'timestamp' } },
      [`rooms/${CODE}/playerCount`]: 4,
    }))
    await assertSucceeds(as(HOST).ref(`rooms/${CODE}/status`).set('starting'))
    const stalePhase2 = {
      [`rooms/${CODE}/startedAt`]: Date.now(),
      [`rooms/${CODE}/assignedCount`]: 3,
      [`rooms/${CODE}/status`]: 'playing',
      [`rooms/${CODE}/missionMode`]: 'fixed',
      [`private/${CODE}/${HOST}/targetUid`]: P2,
      [`private/${CODE}/${HOST}/missionId`]: 'compliment',
      [`private/${CODE}/${P2}/targetUid`]: P3,
      [`private/${CODE}/${P2}/missionId`]: 'selfie',
      [`private/${CODE}/${P3}/targetUid`]: HOST,
      [`private/${CODE}/${P3}/missionId`]: 'handshake',
    }
    await assertFails(as(HOST).ref().update(stalePhase2))
    // Témoin : la phase 2 de B, qui compte 4 joueurs, passe.
    await assertSucceeds(as(HOST).ref().update({
      ...stalePhase2,
      [`rooms/${CODE}/assignedCount`]: 4,
      [`private/${CODE}/${P3}/targetUid`]: STRANGER,
      [`private/${CODE}/${STRANGER}/targetUid`]: HOST,
      [`private/${CODE}/${STRANGER}/missionId`]: 'song',
    }))
  })

  test('une phase 2 arrivée après la réouverture est rejetée en entier', async () => {
    await seed(lobbyRoom({ status: 'starting' }))
    await assertSucceeds(as(HOST).ref(`rooms/${CODE}/status`).set('lobby'))
    await assertFails(
      as(HOST).ref().update({
        [`rooms/${CODE}/startedAt`]: Date.now(),
        [`rooms/${CODE}/assignedCount`]: 3,
        [`rooms/${CODE}/status`]: 'playing',
        [`rooms/${CODE}/missionMode`]: 'fixed',
        [`private/${CODE}/${HOST}/targetUid`]: P2,
        [`private/${CODE}/${HOST}/missionId`]: 'compliment',
        [`private/${CODE}/${P2}/targetUid`]: P3,
        [`private/${CODE}/${P2}/missionId`]: 'selfie',
        [`private/${CODE}/${P3}/targetUid`]: HOST,
        [`private/${CODE}/${P3}/missionId`]: 'handshake',
      }),
    )
  })
})

describe('C1 : status ne peut être ni supprimé, ni remis en lobby hors de la réouverture par l’hôte', () => {
  test("un inconnu ne supprime pas le status d'une partie en cours", async () => {
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/status`).remove())
  })

  test("un membre, même l'hôte, ne supprime pas le status", async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/status`).remove())
    await assertFails(as(HOST).ref(`rooms/${CODE}/status`).remove())
  })

  test("personne ne remet en 'lobby' une room dont le status a disparu", async () => {
    // État qu'aurait laissé l'ancienne faille, s'il existe encore en base.
    const data = playingRoom()
    delete data.rooms[CODE].status
    await seed(data)
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/status`).set('lobby'))
    await assertFails(as(HOST).ref(`rooms/${CODE}/status`).set('lobby'))
  })

  test('un inconnu ne fait avancer aucun statut', async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/status`).set('starting'))
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/status`).set('finished'))
  })
})

describe('C2 : winnerUid et startedAt', () => {
  test('un inconnu n’écrit pas winnerUid', async () => {
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/winnerUid`).set(P2))
  })

  test("un inconnu ne réécrit pas le gagnant d'une partie terminée", async () => {
    await seed(playingRoom({ room: { status: 'finished', winnerUid: HOST } }))
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/winnerUid`).set(P2))
  })

  test("un membre ne réécrit pas le gagnant d'une partie terminée", async () => {
    await seed(playingRoom({ room: { status: 'finished', winnerUid: HOST } }))
    await assertFails(as(P2).ref(`rooms/${CODE}/winnerUid`).set(P2))
    await assertFails(as(P2).ref(`rooms/${CODE}/winnerUid`).remove())
  })

  test('un membre ne pose pas winnerUid tant que la partie continue', async () => {
    // Sinon la vraie fin de partie, qui écrit winnerUid une seule fois,
    // serait rejetée en entier.
    await seed(playingRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/winnerUid`).set(P2))
  })

  test('un inconnu ne supprime pas startedAt, un membre non plus', async () => {
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/startedAt`).remove())
    await assertFails(as(HOST).ref(`rooms/${CODE}/startedAt`).remove())
  })
})

describe('I1 : fin de partie', () => {
  test('un joueur mort ne termine pas la partie', async () => {
    await seed(playingRoom({ players: { [P3]: { pseudo: 'Trois', alive: false, joinedAt: 1 } } }))
    await assertFails(as(P3).ref(`rooms/${CODE}/status`).set('finished'))
  })

  test('un joueur vivant ne termine pas la partie à lui seul', async () => {
    await seed(playingRoom())
    await assertFails(
      as(P2).ref().update({ [`rooms/${CODE}/status`]: 'finished', [`rooms/${CODE}/winnerUid`]: P2 }),
    )
  })
})

// Les autres écritures gelées (confirmation, refus, annulation, missions,
// départ, expulsion, lancement…) : retention.test.mjs.
describe('rétention : room gelée après 30 jours (lot 6)', () => {

  function lateJoin() {
    return {
      [`rooms/${CODE}/players/${STRANGER}`]: { pseudo: 'Tard', alive: true, joinedAt: SERVER_TIME },
      [`rooms/${CODE}/playerCount`]: 4,
    }
  }

  test('on ne rejoint pas une room en lobby créée il y a plus de 30 jours', async () => {
    await seed(lobbyRoom({ createdAt: Date.now() - 31 * DAY_MS }))
    await assertFails(as(STRANGER).ref().update(lateJoin()))
    // Témoin : la même inscription passe sur une room récente.
    await seed(lobbyRoom({ createdAt: Date.now() - 29 * DAY_MS }))
    await assertSucceeds(as(STRANGER).ref().update(lateJoin()))
  })

  test('on ne déclare plus de kill dans une partie créée il y a plus de 30 jours', async () => {
    const claim = { killerUid: HOST, missionId: 'compliment', status: 'pending', declaredAt: Date.now() }
    await seed(playingRoom({ room: { createdAt: Date.now() - 31 * DAY_MS } }))
    await assertFails(as(HOST).ref(`rooms/${CODE}/claims/${P2}`).set(claim))
    // Témoin : la même déclaration passe dans une partie récente.
    await seed(playingRoom({ room: { createdAt: Date.now() - 29 * DAY_MS } }))
    await assertSucceeds(as(HOST).ref(`rooms/${CODE}/claims/${P2}`).set(claim))
  })
})
