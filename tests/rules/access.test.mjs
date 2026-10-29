// Lecture : qui peut voir quoi, et énumération des rooms (rapport d'audit, C3).
import { test, describe } from 'node:test'
import {
  setupRulesEnv, assertFails, assertSucceeds,
  CODE, HOST, P2, STRANGER, lobbyRoom, playingRoom,
} from './helpers.mjs'

const { as, anonymous, seed } = await setupRulesEnv()

// Room complète, avec chaque champ présent, pour qu'un refus de lecture
// porte sur une vraie donnée et pas sur un nœud vide.
function fullRoom(status) {
  const data = playingRoom({
    claims: { [P2]: { killerUid: HOST, missionId: 'compliment', status: 'pending', declaredAt: 1 } },
    room: {
      status,
      winnerUid: HOST,
      customMissions: { [`${P2}_0`]: { id: `${P2}_0`, text: 'Chanter', authorUid: P2, createdAt: 1 } },
      kills: { p9: { killerUid: HOST, victimUid: 'p9', missionId: 'song', confirmedAt: 1 } },
    },
  })
  return data
}

const ROOM_FIELDS = [
  'code', 'hostUid', 'status', 'createdAt', 'playerCount', 'players', 'customMissions',
  'claims', 'kills', 'startedAt', 'winnerUid', 'missionMode', 'kicked', 'lastKickedUid', 'assignedCount',
]

describe('lecture : parcours légitimes', () => {
  test('un membre lit toute la room, quel que soit le statut', async () => {
    for (const status of ['lobby', 'starting', 'playing', 'finished']) {
      await seed(fullRoom(status))
      await assertSucceeds(as(P2).ref(`rooms/${CODE}`).get())
    }
  })

  test('un joueur lit son propre private/', async () => {
    await seed(playingRoom())
    await assertSucceeds(as(P2).ref(`private/${CODE}/${P2}`).get())
  })

  test("un joueur ne lit pas le private/ d'un autre", async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref(`private/${CODE}/${HOST}`).get())
  })

  test('personne ne lit private/{code} en entier', async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`private/${CODE}`).get())
  })

  test('personne ne liste les rooms à la racine', async () => {
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref('rooms').get())
    await assertFails(as(HOST).ref('rooms').get())
  })

  test('personne ne liste private/ ni users/ à la racine', async () => {
    await seed({ ...playingRoom(), users: { [HOST]: { lastRoomAt: 1 } } })
    await assertFails(as(HOST).ref('private').get())
    await assertFails(as(HOST).ref('users').get())
  })

  test('un visiteur non authentifié ne lit rien', async () => {
    await seed(lobbyRoom())
    await assertFails(anonymous().ref(`rooms/${CODE}`).get())
    await assertFails(anonymous().ref(`rooms/${CODE}/playerCount`).get())
  })
})

describe('C3 : un non-membre ne lit que playerCount, et seulement en lobby', () => {
  for (const status of ['lobby', 'starting', 'playing', 'finished']) {
    test(`statut '${status}' : la room entière est illisible`, async () => {
      await seed(fullRoom(status))
      await assertFails(as(STRANGER).ref(`rooms/${CODE}`).get())
    })

    test(`statut '${status}' : aucun champ lisible${status === 'lobby' ? ' sauf playerCount' : ''}`, async () => {
      await seed(fullRoom(status))
      for (const field of ROOM_FIELDS) {
        const read = as(STRANGER).ref(`rooms/${CODE}/${field}`).get()
        if (field === 'playerCount' && status === 'lobby') await assertSucceeds(read)
        else await assertFails(read)
      }
      // Ni l'entrée d'un autre joueur, ni une mission, ni un claim isolés.
      await assertFails(as(STRANGER).ref(`rooms/${CODE}/players/${HOST}`).get())
      await assertFails(as(STRANGER).ref(`rooms/${CODE}/customMissions/${P2}_0`).get())
      await assertFails(as(STRANGER).ref(`rooms/${CODE}/claims/${P2}`).get())
    })
  }

  test('le compteur est lisible en lobby, puis ne l’est plus une fois la partie lancée', async () => {
    await seed(lobbyRoom())
    const snapshot = await assertSucceeds(as(STRANGER).ref(`rooms/${CODE}/playerCount`).get())
    if (snapshot.val() !== 3) throw new Error(`compteur lu : ${snapshot.val()}, attendu 3`)
    await seed(lobbyRoom({ status: 'starting' }))
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/playerCount`).get())
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/playerCount`).get())
  })

  test("le compteur d'une room inexistante n'est pas lisible (pas d'oracle supplémentaire)", async () => {
    await assertFails(as(STRANGER).ref('rooms/ZZZZZZ/playerCount').get())
  })

  test('chacun lit sa propre entrée players/{uid}, même sans être membre (renvoie null)', async () => {
    await seed(lobbyRoom())
    const own = await assertSucceeds(as(STRANGER).ref(`rooms/${CODE}/players/${STRANGER}`).get())
    if (own.exists()) throw new Error('un non-membre ne devrait rien trouver à son nom')
    await assertSucceeds(as(STRANGER).ref(`rooms/ZZZZZZ/players/${STRANGER}`).get())
  })
})

describe("users/{uid} : délai entre deux créations", () => {
  test('chacun lit son propre lastRoomAt', async () => {
    await seed({ users: { [HOST]: { lastRoomAt: 1 } } })
    await assertSucceeds(as(HOST).ref(`users/${HOST}/lastRoomAt`).get())
  })

  test("personne ne lit le lastRoomAt d'un autre", async () => {
    await seed({ users: { [HOST]: { lastRoomAt: 1 } } })
    await assertFails(as(P2).ref(`users/${HOST}`).get())
  })
})
