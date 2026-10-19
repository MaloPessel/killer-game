// Rétention (lot 6) : une room de plus de 30 jours (createdAt, heure du
// serveur) est gelée. Plus aucune écriture, quelle que soit sa forme, mais
// la lecture reste possible jusqu'à la purge (scripts/purge-rooms.mjs), pour
// que l'écran de fin reste consultable.
//
// Chaque test rejoue une écriture réelle de l'app (mêmes chemins que
// roomsRepository.firebase.js) : refusée sur une room de 31 jours, acceptée
// sur la même room à 29 jours. Le gel est porté par les règles .write, pas
// .validate : RTDB n'évalue jamais .validate sur une écriture null, et
// annuler une accusation n'écrit que des null.
import { test, describe } from 'node:test'
import {
  setupRulesEnv, assertFails, assertSucceeds, SERVER_TIME, DAY_MS,
  CODE, HOST, P2, P3, STRANGER, lobbyRoom, playingRoom, claimOnP2,
} from './helpers.mjs'

const { as, seed } = await setupRulesEnv()

const OLD = () => Date.now() - 31 * DAY_MS
const YOUNG = () => Date.now() - 29 * DAY_MS

/**
 * `makeSeed(createdAt)` rend l'état de départ, `write(createdAt)` l'écriture
 * (elle-même tentée par le bon joueur). Gelée à 31 jours, acceptée à 29.
 */
async function expectFrozenOnlyWhenOld(makeSeed, write) {
  await seed(makeSeed(OLD()))
  await assertFails(write())
  await seed(makeSeed(YOUNG()))
  await assertSucceeds(write())
}

const lobbyAt = (createdAt, overrides = {}) => lobbyRoom({ createdAt, ...overrides })
const playingAt = (createdAt, options = {}) => playingRoom({ ...options, room: { createdAt, ...options.room } })

describe('rétention : lobby gelé', () => {
  test('changer son pseudo', () =>
    expectFrozenOnlyWhenOld(lobbyAt, () => as(P2).ref(`rooms/${CODE}/players/${P2}/pseudo`).set('Deux bis')))

  test('ajouter une mission personnalisée', () =>
    expectFrozenOnlyWhenOld(lobbyAt, () =>
      as(P2).ref(`rooms/${CODE}/customMissions/${P2}_0`).set({ id: `${P2}_0`, text: 'Faire rire ta cible.', authorUid: P2, createdAt: Date.now() }),
    ))

  const withMission = (createdAt) =>
    lobbyAt(createdAt, { customMissions: { [`${P2}_0`]: { id: `${P2}_0`, text: 'Faire rire ta cible.', authorUid: P2, createdAt: 1 } } })

  test('modifier sa mission', () =>
    expectFrozenOnlyWhenOld(withMission, () => as(P2).ref(`rooms/${CODE}/customMissions/${P2}_0/text`).set('Autre chose.')))

  test('supprimer sa mission (écriture null seule)', () =>
    expectFrozenOnlyWhenOld(withMission, () => as(P2).ref(`rooms/${CODE}/customMissions/${P2}_0`).remove()))

  test('quitter le lobby', () =>
    expectFrozenOnlyWhenOld(lobbyAt, () =>
      as(P2).ref().update({ [`rooms/${CODE}/players/${P2}`]: null, [`rooms/${CODE}/playerCount`]: 2 }),
    ))

  test('expulser un joueur', () =>
    expectFrozenOnlyWhenOld(lobbyAt, () =>
      as(HOST).ref().update({
        [`rooms/${CODE}/players/${P2}`]: null,
        [`rooms/${CODE}/playerCount`]: 2,
        [`rooms/${CODE}/lastKickedUid`]: P2,
        [`rooms/${CODE}/kicked/${P2}`]: true,
      }),
    ))

  test('lancer la partie (phase 1)', () =>
    expectFrozenOnlyWhenOld(lobbyAt, () => as(HOST).ref(`rooms/${CODE}/status`).set('starting')))

  const phase2 = () => ({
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
  })

  test('lancer la partie (phase 2 : attributions et private/)', () =>
    expectFrozenOnlyWhenOld((createdAt) => lobbyAt(createdAt, { status: 'starting' }), () => as(HOST).ref().update(phase2())))

  test('rouvrir le lobby après un lancement interrompu', () =>
    expectFrozenOnlyWhenOld((createdAt) => lobbyAt(createdAt, { status: 'starting' }), () => as(HOST).ref(`rooms/${CODE}/status`).set('lobby')))
})

describe('rétention : partie en cours qui atteint 30 jours', () => {
  // La partie a été lancée récemment, mais la room a été créée il y a plus
  // de 30 jours : c'est createdAt qui compte, pas startedAt.
  const pending = (createdAt) => playingAt(createdAt, { claims: claimOnP2(), room: { startedAt: Date.now() - DAY_MS } })

  test('confirmer sa mort (écriture fusionnée de confirmKill)', () =>
    expectFrozenOnlyWhenOld(pending, () =>
      as(P2).ref().update({
        [`rooms/${CODE}/claims/${P2}`]: null,
        [`rooms/${CODE}/players/${P2}/alive`]: false,
        [`private/${CODE}/${P2}/targetUid`]: null,
        [`private/${CODE}/${P2}/missionId`]: null,
        [`private/${CODE}/${HOST}/targetUid`]: P3,
        [`private/${CODE}/${HOST}/missionId`]: 'selfie',
        [`rooms/${CODE}/kills/${P2}`]: { killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME },
      }),
    ))

  test('refuser sa mort', () =>
    expectFrozenOnlyWhenOld(pending, () =>
      as(P2).ref().update({
        [`rooms/${CODE}/claims/${P2}`]: null,
        [`rooms/${CODE}/players/${P2}/deathRefusalUsed`]: true,
        [`private/${CODE}/${HOST}/refusedByUid`]: P2,
        [`private/${CODE}/${HOST}/missionId`]: 'song',
      }),
    ))

  test('annuler son accusation (écriture null seule)', () =>
    expectFrozenOnlyWhenOld(pending, () => as(HOST).ref(`rooms/${CODE}/claims/${P2}`).remove()))

  test('finir la partie (dernière confirmation, gagnant compris)', () => {
    // Plus que HOST et P2 en vie, HOST a P2 pour cible et P2 a HOST : la
    // confirmation de P2 termine la partie.
    const endgame = (createdAt) =>
      playingAt(createdAt, {
        claims: claimOnP2(),
        players: { [P3]: { pseudo: 'Trois', alive: false, joinedAt: 1 } },
        privates: { [P2]: { targetUid: HOST, missionId: 'selfie' }, [P3]: {} },
      })
    return expectFrozenOnlyWhenOld(endgame, () =>
      as(P2).ref().update({
        [`rooms/${CODE}/claims/${P2}`]: null,
        [`rooms/${CODE}/players/${P2}/alive`]: false,
        [`private/${CODE}/${P2}/targetUid`]: null,
        [`private/${CODE}/${P2}/missionId`]: null,
        [`private/${CODE}/${HOST}/targetUid`]: null,
        [`private/${CODE}/${HOST}/missionId`]: null,
        [`rooms/${CODE}/kills/${P2}`]: { killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME },
        [`rooms/${CODE}/status`]: 'finished',
        [`rooms/${CODE}/winnerUid`]: HOST,
      }),
    )
  })
})

describe('rétention : la lecture reste possible', () => {
  test('un membre lit toujours la room et son private/ après 30 jours', async () => {
    await seed(playingAt(OLD(), { room: { status: 'finished', winnerUid: HOST } }))
    await assertSucceeds(as(P2).ref(`rooms/${CODE}`).get())
    await assertSucceeds(as(P2).ref(`private/${CODE}/${P2}`).get())
  })

  test('un inconnu ne lit toujours rien', async () => {
    await seed(playingAt(OLD()))
    await assertFails(as(STRANGER).ref(`rooms/${CODE}`).get())
  })
})

describe('rétention : la limite des 30 jours', () => {
  test('gelée une minute après 30 jours, ouverte une minute avant', async () => {
    const join = () =>
      as(STRANGER).ref().update({
        [`rooms/${CODE}/players/${STRANGER}`]: { pseudo: 'Tard', alive: true, joinedAt: SERVER_TIME },
        [`rooms/${CODE}/playerCount`]: 4,
      })
    await seed(lobbyRoom({ createdAt: Date.now() - 30 * DAY_MS - 60_000 }))
    await assertFails(join())
    await seed(lobbyRoom({ createdAt: Date.now() - 30 * DAY_MS + 60_000 }))
    await assertSucceeds(join())
  })

  test('une room sans createdAt est gelée (aucune room de l’app n’en manque)', async () => {
    const room = lobbyRoom()
    delete room.rooms[CODE].createdAt
    await seed(room)
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/pseudo`).set('Deux bis'))
  })
})
