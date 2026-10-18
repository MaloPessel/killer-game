// Missions personnalisées : ajout, plafond par joueur, modification et
// suppression par leur seul auteur (l'hôte ne les voit pas et ne les modère
// pas), suppression par l'hôte seulement en expulsant leur auteur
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

  test("personne ne réécrit la mission d'un autre (son auteur peut la modifier, voir plus bas)", async () => {
    await seed(lobbyRoom({ customMissions: { [id]: mission(id, P2) } }))
    await assertFails(missionsRef(as(P3), id).set(mission(id, P3, 'Autre texte')))
    await assertFails(missionsRef(as(HOST), id).set(mission(id, HOST, 'Autre texte')))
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

describe('modification de sa propre mission, en lobby uniquement', () => {
  const id = `${P2}_0`
  const withMission = (base) => base({ customMissions: { [id]: mission(id, P2) } })

  test('un auteur modifie le texte de sa mission', async () => {
    await seed(withMission(lobbyRoom))
    await assertSucceeds(missionsRef(as(P2), id).child('text').set('Nouveau texte.'))
    await assertSucceeds(missionsRef(as(P2), id).set(mission(id, P2, 'Réécrite en entier.')))
  })

  test('même validation qu’à la création : texte vide ou trop long refusé', async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(missionsRef(as(P2), id).child('text').set(''))
    await assertFails(missionsRef(as(P2), id).child('text').set('x'.repeat(201)))
    await assertFails(missionsRef(as(P2), id).child('text').set(42))
    await assertSucceeds(missionsRef(as(P2), id).child('text').set('x'.repeat(200)))
  })

  test('ni l’auteur, ni l’identifiant ne changent', async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(missionsRef(as(P2), id).child('authorUid').set(P3))
    await assertFails(missionsRef(as(P2), id).child('id').set(`${P2}_1`))
    await assertFails(missionsRef(as(P2), id).child('extra').set('x'))
    // createdAt non plus : il fixe l'ordre de « Tes missions ».
    await assertFails(missionsRef(as(P2), id).child('createdAt').set(0))
    await assertFails(missionsRef(as(P2), id).set({ ...mission(id, P2, 'Réécrite'), createdAt: 999 }))
    await assertSucceeds(missionsRef(as(P2), id).set(mission(id, P2, 'Réécrite')))
  })

  test("personne d'autre ne modifie la mission, pas même l'hôte", async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(missionsRef(as(HOST), id).child('text').set('Par l’hôte'))
    await assertFails(missionsRef(as(P3), id).child('text').set('Par un autre'))
    await assertFails(missionsRef(as(STRANGER), id).child('text').set('Par un inconnu'))
    await assertSucceeds(missionsRef(as(P2), id).child('text').set('Par son auteur'))
  })

  test('aucune modification une fois la partie lancée, ni pendant le lancement', async () => {
    for (const status of ['starting', 'playing']) {
      await seed(withMission((o) => lobbyRoom({ ...o, status })))
      await assertFails(missionsRef(as(P2), id).child('text').set('Trop tard'))
    }
    await seed(withMission(lobbyRoom))
    await assertSucceeds(missionsRef(as(P2), id).child('text').set('À temps'))
  })
})

describe('suppression de mission, en lobby uniquement', () => {
  const id = `${P2}_0`
  const withMission = (base) => base({ customMissions: { [id]: mission(id, P2) } })

  test('un auteur supprime sa propre mission', async () => {
    await seed(withMission(lobbyRoom))
    await assertSucceeds(missionsRef(as(P2), id).remove())
  })

  test("l'hôte ne supprime plus la mission d'un joueur (il ne la voit pas)", async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(missionsRef(as(HOST), id).remove())
    await assertSucceeds(missionsRef(as(P2), id).remove())
  })

  test("un autre joueur ne supprime pas la mission d'un autre", async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(missionsRef(as(P3), id).remove())
    await assertFails(missionsRef(as(STRANGER), id).remove())
    await assertSucceeds(missionsRef(as(P2), id).remove())
  })

  test("l'hôte supprime les missions d'un joueur seulement dans l'écriture qui l'expulse", async () => {
    await seed(withMission(lobbyRoom))
    const kickP2 = {
      [`rooms/${CODE}/players/${P2}`]: null,
      [`rooms/${CODE}/playerCount`]: 2,
      [`rooms/${CODE}/lastKickedUid`]: P2,
      [`rooms/${CODE}/kicked/${P2}`]: true,
    }
    // Sans expulser l'auteur dans la même écriture : refusé.
    await assertFails(as(HOST).ref().update({ [`rooms/${CODE}/customMissions/${id}`]: null }))
    // Expulsion d'un autre joueur, avec la mission de P2 en passager : refusé.
    await assertFails(as(HOST).ref().update({
      [`rooms/${CODE}/players/${P3}`]: null,
      [`rooms/${CODE}/playerCount`]: 2,
      [`rooms/${CODE}/lastKickedUid`]: P3,
      [`rooms/${CODE}/kicked/${P3}`]: true,
      [`rooms/${CODE}/customMissions/${id}`]: null,
    }))
    await assertSucceeds(as(HOST).ref().update({ ...kickP2, [`rooms/${CODE}/customMissions/${id}`]: null }))
  })

  test("personne n'efface toutes les missions d'un coup", async () => {
    await seed(withMission(lobbyRoom))
    await assertFails(as(HOST).ref(`rooms/${CODE}/customMissions`).remove())
    await assertFails(as(P2).ref(`rooms/${CODE}/customMissions`).remove())
  })

  test('aucune suppression une fois la partie lancée', async () => {
    await seed(playingRoom({ room: { customMissions: { [id]: mission(id, P2) } } }))
    await assertFails(missionsRef(as(HOST), id).remove())
    await assertFails(missionsRef(as(P2), id).remove())
    await seed(withMission(lobbyRoom))
    await assertSucceeds(missionsRef(as(P2), id).remove())
  })
})
