// Déroulé d'une partie : déclarer, confirmer, refuser, annuler, journal des
// kills, et qui peut écrire dans private/ (rapport d'audit : C4, I3,
// limitation n°5, faux tueur).
//
// Partie de référence (helpers.mjs) : HOST → P2 → P3 → HOST.
import { test, describe } from 'node:test'
import {
  setupRulesEnv, assertFails, assertSucceeds, SERVER_TIME,
  CODE, HOST, P2, P3, STRANGER, playingRoom, claimOnP2,
} from './helpers.mjs'

const { as, seed } = await setupRulesEnv()

const claimRef = (db, victimUid) => db.ref(`rooms/${CODE}/claims/${victimUid}`)
const pendingClaim = (killerUid, missionId) => ({
  killerUid, missionId, status: 'pending', declaredAt: Date.now(),
})

describe('déclarer un kill : parcours légitimes', () => {
  test('un tueur déclare un kill sur sa vraie cible', async () => {
    await seed(playingRoom())
    await assertSucceeds(claimRef(as(HOST), P2).set(pendingClaim(HOST, 'compliment')))
  })

  test("on ne déclare pas sur quelqu'un qui n'est pas sa cible", async () => {
    await seed(playingRoom())
    await assertFails(claimRef(as(HOST), P3).set(pendingClaim(HOST, 'compliment')))
  })

  test("on ne déclare pas au nom d'un autre tueur", async () => {
    await seed(playingRoom())
    await assertFails(claimRef(as(P3), P2).set(pendingClaim(HOST, 'compliment')))
  })

  test('un joueur mort ne déclare pas', async () => {
    await seed(playingRoom({ players: { [HOST]: { pseudo: 'Hôte', alive: false, joinedAt: 1 } } }))
    await assertFails(claimRef(as(HOST), P2).set(pendingClaim(HOST, 'compliment')))
  })

  test('une seconde déclaration sur la même victime est refusée', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(claimRef(as(HOST), P2).set(pendingClaim(HOST, 'compliment')))
  })

  test("un inconnu ne déclare rien", async () => {
    await seed(playingRoom())
    await assertFails(claimRef(as(STRANGER), P2).set(pendingClaim(STRANGER, 'x')))
  })
})

describe('confirmer : parcours actuel en deux temps (remplacé au lot 3)', () => {
  test('la victime consomme le claim, se marque morte, transmet sa cible, puis écrit le journal', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    const victim = as(P2)
    await assertSucceeds(claimRef(victim, P2).remove())
    await assertSucceeds(
      victim.ref().update({
        [`rooms/${CODE}/players/${P2}/alive`]: false,
        [`private/${CODE}/${P2}/targetUid`]: null,
        [`private/${CODE}/${P2}/missionId`]: null,
        [`private/${CODE}/${HOST}/targetUid`]: P3,
        [`private/${CODE}/${HOST}/missionId`]: 'selfie',
      }),
    )
    await assertSucceeds(
      victim.ref(`rooms/${CODE}/kills/${P2}`).set({
        killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
      }),
    )
  })

  test("on n'écrit pas le journal d'une autre victime", async () => {
    await seed(playingRoom({ players: { [P2]: { pseudo: 'Deux', alive: false, joinedAt: 1 } } }))
    await assertFails(
      as(HOST).ref(`rooms/${CODE}/kills/${P2}`).set({
        killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
      }),
    )
  })

  test('on n’écrit pas son propre journal tant qu’on est vivant', async () => {
    await seed(playingRoom())
    await assertFails(
      as(P2).ref(`rooms/${CODE}/kills/${P2}`).set({
        killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
      }),
    )
  })
})

describe('refuser sa mort : parcours légitimes', () => {
  const refusal = (missionId = 'song') => ({
    [`rooms/${CODE}/claims/${P2}`]: null,
    [`rooms/${CODE}/players/${P2}/deathRefusalUsed`]: true,
    [`private/${CODE}/${HOST}/refusedByUid`]: P2,
    [`private/${CODE}/${HOST}/missionId`]: missionId,
  })

  test('la victime refuse en une seule écriture à quatre chemins', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertSucceeds(as(P2).ref().update(refusal()))
  })

  test('un second refus est refusé', async () => {
    await seed(
      playingRoom({
        claims: claimOnP2(),
        players: { [P2]: { pseudo: 'Deux', alive: true, joinedAt: 1, deathRefusalUsed: true } },
      }),
    )
    await assertFails(as(P2).ref().update(refusal()))
  })

  test('le signal de refus ne se forge pas sans dépenser le refus', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref(`private/${CODE}/${HOST}/refusedByUid`).set(P2))
  })

  test('un refus sans claim en attente est refusé', async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref().update(refusal()))
  })

  test('la mission de remplacement doit exister dans le pool de la partie', { todo: 'lot 3 : missionId validé' }, async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(refusal('mission-inventée')))
    await assertSucceeds(as(P2).ref().update(refusal('song')))
  })
})

describe('annuler son accusation : parcours légitimes', () => {
  test('le tueur retire son propre claim', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertSucceeds(claimRef(as(HOST), P2).remove())
  })

  test("un tiers ne retire pas le claim d'un autre", async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(claimRef(as(P3), P2).remove())
    await assertFails(claimRef(as(STRANGER), P2).remove())
  })
})

describe('C4 : private/ verrouillé (lot 3)', () => {
  const todo = 'lot 3 : écritures de private/ restreintes par champ'

  test('un joueur ne réécrit pas sa propre cible', { todo }, async () => {
    await seed(playingRoom())
    await assertFails(as(P3).ref(`private/${CODE}/${P3}/targetUid`).set(P2))
  })

  test('… et ne peut donc pas déclarer sur une autre cible que la sienne', { todo }, async () => {
    await seed(playingRoom())
    await as(P3).ref(`private/${CODE}/${P3}/targetUid`).set(P2).catch(() => {})
    await assertFails(claimRef(as(P3), P2).set(pendingClaim(P3, 'handshake')))
  })

  test("un joueur ne réécrit pas la cible ou la mission d'un autre", { todo }, async () => {
    await seed(playingRoom())
    await assertFails(as(P3).ref(`private/${CODE}/${HOST}/targetUid`).set(P3))
    await assertFails(as(P3).ref(`private/${CODE}/${HOST}/missionId`).set('song'))
  })

  test("un joueur n'efface pas le private/ d'un autre", { todo }, async () => {
    await seed(playingRoom())
    await assertFails(as(P3).ref(`private/${CODE}/${HOST}`).remove())
  })

  test('un joueur ne choisit pas sa propre mission', { todo }, async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref(`private/${CODE}/${P2}/missionId`).set('handshake'))
  })

  test("l'hôte ne réécrit plus les attributions une fois la partie lancée", { todo }, async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`private/${CODE}/${P2}/targetUid`).set(HOST))
  })

  test("un inconnu n'écrit rien dans private/", async () => {
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref(`private/${CODE}/${HOST}/targetUid`).set(P3))
  })
})

describe('confirmKill fusionné en une seule écriture (lot 3)', () => {
  const todo = 'lot 3 : spec de la limitation n°5'

  const mergedConfirmation = ({ handoffTarget = P3, handoffMission = 'selfie', killerInLog = HOST } = {}) => ({
    [`rooms/${CODE}/claims/${P2}`]: null,
    [`rooms/${CODE}/players/${P2}/alive`]: false,
    [`private/${CODE}/${P2}/targetUid`]: null,
    [`private/${CODE}/${P2}/missionId`]: null,
    [`private/${CODE}/${HOST}/targetUid`]: handoffTarget,
    [`private/${CODE}/${HOST}/missionId`]: handoffMission,
    [`rooms/${CODE}/kills/${P2}`]: {
      killerUid: killerInLog, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
    },
  })

  test('la confirmation fusionnée passe', { todo }, async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('limitation n°5 : la victime ne supprime pas le claim seule, sans mourir ni dépenser son refus', { todo }, async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(claimRef(as(P2), P2).remove())
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('faux tueur : le journal doit nommer le vrai auteur du claim', { todo }, async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(mergedConfirmation({ killerInLog: P3 })))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('la victime ne transmet que sa propre cible et sa propre mission', { todo }, async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(mergedConfirmation({ handoffTarget: HOST })))
    await assertFails(as(P2).ref().update(mergedConfirmation({ handoffMission: 'song' })))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('fin de partie : status, winnerUid et journal dans la même écriture', { todo }, async () => {
    // Plus que HOST et P2 en vie : HOST → P2 → HOST.
    const data = playingRoom({
      claims: claimOnP2(),
      players: { [P3]: { pseudo: 'Trois', alive: false, joinedAt: 1 } },
      privates: { [P2]: { targetUid: HOST, missionId: 'selfie' }, [P3]: null },
    })
    await seed(data)
    const gameOver = (winnerUid) => ({
      [`rooms/${CODE}/claims/${P2}`]: null,
      [`rooms/${CODE}/players/${P2}/alive`]: false,
      [`private/${CODE}/${P2}/targetUid`]: null,
      [`private/${CODE}/${P2}/missionId`]: null,
      [`private/${CODE}/${HOST}/targetUid`]: null,
      [`private/${CODE}/${HOST}/missionId`]: null,
      [`rooms/${CODE}/status`]: 'finished',
      [`rooms/${CODE}/winnerUid`]: winnerUid,
      [`rooms/${CODE}/kills/${P2}`]: {
        killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
      },
    })
    await assertFails(as(P2).ref().update(gameOver(P2)))
    await assertSucceeds(as(P2).ref().update(gameOver(HOST)))
  })
})
