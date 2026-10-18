// Missions personnalisées : ajout, plafond par joueur, modération par l'hôte
// (rapport d'audit : C5 ; point 3 du plan validé).
import { test, describe } from 'node:test'
import {
  setupRulesEnv, assertFails, assertSucceeds,
  CODE, HOST, P2, P3, STRANGER, lobbyRoom, playingRoom,
} from './helpers.mjs'

const { as, seed } = await setupRulesEnv()

const missionsRef = (db, id) => db.ref(`rooms/${CODE}/customMissions/${id}`)
const mission = (id, authorUid, text = 'Faire rire ta cible.') => ({ id, text, authorUid, createdAt: 1 })

describe('ajout', () => {
  const id = `${P2}_0`

  test('un membre ajoute une mission pendant le lobby', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(missionsRef(as(P2), id).set(mission(id, P2)))
  })

  test("un inconnu n'ajoute pas de mission", async () => {
    await seed(lobbyRoom())
    const strangerId = `${STRANGER}_0`
    await assertFails(missionsRef(as(STRANGER), strangerId).set(mission(strangerId, STRANGER)))
  })

  test("on n'ajoute pas de mission une fois la partie lancée", async () => {
    await seed(playingRoom())
    await assertFails(missionsRef(as(P2), id).set(mission(id, P2)))
  })

  test('texte vide ou de plus de 200 caractères refusé', async () => {
    await seed(lobbyRoom())
    await assertFails(missionsRef(as(P2), id).set(mission(id, P2, '')))
    await assertFails(missionsRef(as(P2), id).set(mission(id, P2, 'x'.repeat(201))))
    await assertSucceeds(missionsRef(as(P2), id).set(mission(id, P2, 'x'.repeat(200))))
  })

  test("on ne signe pas une mission au nom d'un autre", async () => {
    await seed(lobbyRoom())
    await assertFails(missionsRef(as(P2), id).set(mission(id, P3)))
  })

  test('on ne réécrit pas une mission existante', async () => {
    await seed(lobbyRoom({ customMissions: { [id]: mission(id, P2) } }))
    await assertFails(missionsRef(as(P2), id).set(mission(id, P2, 'Autre texte')))
  })
})

describe('au plus 5 missions par joueur', () => {
  test('les clés {uid}_0 à {uid}_4 sont acceptées', async () => {
    await seed(lobbyRoom())
    for (let i = 0; i < 5; i++) {
      await assertSucceeds(missionsRef(as(P2), `${P2}_${i}`).set(mission(`${P2}_${i}`, P2)))
    }
  })

  test('une 6e mission ({uid}_5) est refusée', async () => {
    await seed(lobbyRoom())
    await assertFails(missionsRef(as(P2), `${P2}_5`).set(mission(`${P2}_5`, P2)))
    await assertSucceeds(missionsRef(as(P2), `${P2}_0`).set(mission(`${P2}_0`, P2)))
  })

  test("une clé au préfixe d'un autre joueur est refusée", async () => {
    await seed(lobbyRoom())
    await assertFails(missionsRef(as(P2), `${P3}_0`).set(mission(`${P3}_0`, P2)))
    await assertSucceeds(missionsRef(as(P2), `${P2}_0`).set(mission(`${P2}_0`, P2)))
  })

  test('une clé libre est refusée (uuid, index à deux chiffres, uid seul)', async () => {
    await seed(lobbyRoom())
    for (const key of ['custom-0b7c', `${P2}_10`, `${P2}_00`, P2, `${P2}_-1`]) {
      await assertFails(missionsRef(as(P2), key).set(mission(key, P2)))
    }
    await assertSucceeds(missionsRef(as(P2), `${P2}_0`).set(mission(`${P2}_0`, P2)))
  })
})

describe('suppression de mission, en lobby uniquement', () => {
  const id = `${P2}_0`
  const withMission = (base) => base({ customMissions: { [id]: mission(id, P2) } })

  test("l'hôte supprime la mission d'un joueur", async () => {
    await seed(withMission(lobbyRoom))
    await assertSucceeds(missionsRef(as(HOST), id).remove())
  })

  test('un auteur supprime sa propre mission', async () => {
    await seed(withMission(lobbyRoom))
    await assertSucceeds(missionsRef(as(P2), id).remove())
  })

  test("un autre joueur ne supprime pas la mission d'un autre", async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(missionsRef(as(P3), id).remove())
    await assertFails(missionsRef(as(STRANGER), id).remove())
    await assertSucceeds(missionsRef(as(HOST), id).remove())
  })

  test("personne n'efface toutes les missions d'un coup", async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(as(HOST).ref(`rooms/${CODE}/customMissions`).remove())
  })

  test('aucune suppression une fois la partie lancée', async () => {
    await seed(playingRoom({ room: { customMissions: { [id]: mission(id, P2) } } }))
    await assertFails(missionsRef(as(HOST), id).remove())
    await assertFails(missionsRef(as(P2), id).remove())
    await seed(withMission(lobbyRoom))
    await assertSucceeds(missionsRef(as(HOST), id).remove())
  })
})
