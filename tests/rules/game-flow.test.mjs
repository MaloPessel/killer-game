// Déroulé d'une partie : déclarer, confirmer, refuser, annuler, journal des
// kills, et qui peut écrire dans private/ (rapport d'audit : C4, I3,
// limitation n°5, faux tueur).
//
// Partie de référence (helpers.mjs) : HOST → P2 → P3 → HOST.
import { test, describe } from 'node:test'
import { MISSIONS } from '../../src/game/missions.js'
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

// Confirmation telle que l'écrit confirmKill depuis le lot 3 : une seule
// écriture. Avec P2 qui meurt, HOST hérite de sa cible (P3) et de sa
// mission (selfie), et le journal nomme le vrai tueur.
const mergedConfirmation = ({ handoffTarget = P3, handoffMission = 'selfie', killerInLog = HOST, killer = HOST, extra = {} } = {}) => ({
  [`rooms/${CODE}/claims/${P2}`]: null,
  [`rooms/${CODE}/players/${P2}/alive`]: false,
  [`private/${CODE}/${P2}/targetUid`]: null,
  [`private/${CODE}/${P2}/missionId`]: null,
  [`private/${CODE}/${killer}/targetUid`]: handoffTarget,
  [`private/${CODE}/${killer}/missionId`]: handoffMission,
  [`rooms/${CODE}/kills/${P2}`]: {
    killerUid: killerInLog, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
  },
  ...extra,
})

describe('confirmer sa mort : une seule écriture (lot 3)', () => {
  test('la confirmation fusionnée passe', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('l’ancienne confirmation en deux temps est rejetée dès sa première écriture', async () => {
    // La transaction de l'ancien confirmKill ne supprimait que le claim :
    // exactement la triche de la limitation n°5, désormais refusée.
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(claimRef(as(P2), P2).remove())
  })

  test('limitation n°5 : la victime ne supprime pas le claim seule, sans mourir ni dépenser son refus', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(claimRef(as(P2), P2).remove())
    // Ni en réécrivant un refus déjà dépensé.
    await seed(playingRoom({ claims: claimOnP2(), players: { [P2]: { pseudo: 'Deux', alive: true, joinedAt: 1, deathRefusalUsed: true } } }))
    await assertFails(as(P2).ref().update({
      [`rooms/${CODE}/claims/${P2}`]: null,
      [`rooms/${CODE}/players/${P2}/deathRefusalUsed`]: true,
    }))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('faux tueur : le journal doit nommer le vrai auteur du claim et sa mission', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(mergedConfirmation({ killerInLog: P3 })))
    const wrongMission = mergedConfirmation()
    wrongMission[`rooms/${CODE}/kills/${P2}`].missionId = 'song'
    await assertFails(as(P2).ref().update(wrongMission))
    const wrongTime = mergedConfirmation()
    wrongTime[`rooms/${CODE}/kills/${P2}`].confirmedAt = 1
    await assertFails(as(P2).ref().update(wrongTime))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('le journal ne s’écrit plus après coup, séparément', async () => {
    await seed(playingRoom({ players: { [P2]: { pseudo: 'Deux', alive: false, joinedAt: 1 } } }))
    await assertFails(
      as(P2).ref(`rooms/${CODE}/kills/${P2}`).set({
        killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
      }),
    )
  })

  test('la victime ne transmet que sa propre cible et sa propre mission, au seul auteur du claim', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(mergedConfirmation({ handoffTarget: HOST })))
    await assertFails(as(P2).ref().update(mergedConfirmation({ handoffMission: 'song' })))
    // Vers un autre joueur que le tueur : P3 n'a pas déclaré ce claim.
    await assertFails(as(P2).ref().update(mergedConfirmation({ killer: P3 })))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })

  test('on ne meurt pas sans confirmer : alive ne passe à faux qu’avec le claim supprimé', async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/alive`).set(false))
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/alive`).set(false))
  })

  test('fin de partie : status, winnerUid et journal dans la même écriture', async () => {
    // Plus que HOST et P2 en vie : HOST → P2 → HOST.
    await seed(playingRoom({
      claims: claimOnP2(),
      players: { [P3]: { pseudo: 'Trois', alive: false, joinedAt: 1 } },
      privates: { [P2]: { targetUid: HOST, missionId: 'selfie' }, [P3]: null },
    }))
    const gameOver = (winnerUid, { withStatus = true } = {}) => ({
      [`rooms/${CODE}/claims/${P2}`]: null,
      [`rooms/${CODE}/players/${P2}/alive`]: false,
      [`private/${CODE}/${P2}/targetUid`]: null,
      [`private/${CODE}/${P2}/missionId`]: null,
      [`private/${CODE}/${HOST}/targetUid`]: null,
      [`private/${CODE}/${HOST}/missionId`]: null,
      [`private/${CODE}/${HOST}/refusedByUid`]: null,
      ...(withStatus ? { [`rooms/${CODE}/status`]: 'finished', [`rooms/${CODE}/winnerUid`]: winnerUid } : {}),
      [`rooms/${CODE}/kills/${P2}`]: {
        killerUid: HOST, victimUid: P2, missionId: 'compliment', confirmedAt: SERVER_TIME,
      },
    })
    await assertFails(as(P2).ref().update(gameOver(P2)))
    await assertSucceeds(as(P2).ref().update(gameOver(HOST)))
  })

  test('pas de fin de partie quand il reste du monde', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(mergedConfirmation({
      extra: { [`rooms/${CODE}/status`]: 'finished', [`rooms/${CODE}/winnerUid`]: HOST },
    })))
  })

  test('la confirmation purge les claims déclarés par la victime', async () => {
    // P2 avait déclaré sur P3 ; P2 meurt : son claim est purgé dans la même écriture.
    await seed(playingRoom({
      claims: { ...claimOnP2(), [P3]: { killerUid: P2, missionId: 'selfie', status: 'pending', declaredAt: 1 } },
    }))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation({ extra: { [`rooms/${CODE}/claims/${P3}`]: null } })))
  })

  test('mesure (limitation n°1) : purger un claim qui n’existe plus fait rejeter toute la confirmation', async () => {
    // Le claim P2→P3 a disparu (P3 a refusé, ou P2 l'a annulé ailleurs) entre
    // la lecture de confirmKill et son écriture. Constat attendu, mesuré ici :
    // RTDB évalue bien .write sur un null écrit là où rien n'existe, et
    // aucune branche ne l'accepte. confirmKill doit donc filtrer sa purge.
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(mergedConfirmation({ extra: { [`rooms/${CODE}/claims/${P3}`]: null } })))
    await assertSucceeds(as(P2).ref().update(mergedConfirmation()))
  })
})

describe('le journal reste réservé à la victime', () => {
  test("on n'écrit pas le journal d'une autre victime", async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(
      as(HOST).ref(`rooms/${CODE}/kills/${P2}`).set({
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

  test('la mission de remplacement doit exister (catalogue ou missions de la room)', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    await assertFails(as(P2).ref().update(refusal('mission-inventée')))
    await assertSucceeds(as(P2).ref().update(refusal('song')))
    const custom = { id: `${P3}_0`, text: 'Chanter', authorUid: P3, createdAt: 1 }
    await seed(playingRoom({ claims: claimOnP2(), room: { customMissions: { [custom.id]: custom } } }))
    await assertSucceeds(as(P2).ref().update(refusal(custom.id)))
  })

  test('la mission de remplacement ne va qu’au tueur de ce claim', async () => {
    await seed(playingRoom({ claims: claimOnP2() }))
    const wrongKiller = refusal()
    delete wrongKiller[`private/${CODE}/${HOST}/missionId`]
    wrongKiller[`private/${CODE}/${P3}/missionId`] = 'song'
    await assertFails(as(P2).ref().update(wrongKiller))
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

describe('C4 : private/ verrouillé', () => {

  test('un joueur ne réécrit pas sa propre cible', async () => {
    await seed(playingRoom())
    await assertFails(as(P3).ref(`private/${CODE}/${P3}/targetUid`).set(P2))
  })

  test('… et ne peut donc pas déclarer sur une autre cible que la sienne', async () => {
    await seed(playingRoom())
    await as(P3).ref(`private/${CODE}/${P3}/targetUid`).set(P2).catch(() => {})
    await assertFails(claimRef(as(P3), P2).set(pendingClaim(P3, 'handshake')))
  })

  test("un joueur ne réécrit pas la cible ou la mission d'un autre", async () => {
    await seed(playingRoom())
    await assertFails(as(P3).ref(`private/${CODE}/${HOST}/targetUid`).set(P3))
    await assertFails(as(P3).ref(`private/${CODE}/${HOST}/missionId`).set('song'))
  })

  test("un joueur n'efface pas le private/ d'un autre", async () => {
    await seed(playingRoom())
    await assertFails(as(P3).ref(`private/${CODE}/${HOST}`).remove())
  })

  test('un joueur ne choisit pas sa propre mission', async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref(`private/${CODE}/${P2}/missionId`).set('handshake'))
  })

  test("l'hôte ne réécrit plus les attributions une fois la partie lancée", async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`private/${CODE}/${P2}/targetUid`).set(HOST))
  })

  test("un inconnu n'écrit rien dans private/", async () => {
    await seed(playingRoom())
    await assertFails(as(STRANGER).ref(`private/${CODE}/${HOST}/targetUid`).set(P3))
  })
})

describe('lancement : missions valides', () => {
  test('chaque mission du catalogue est acceptée par les règles (catalogue codé en dur des deux côtés)', async () => {
    for (const mission of MISSIONS) {
      await seed(playingRoom({ room: { status: 'starting' }, privates: { [HOST]: null, [P2]: null, [P3]: null } }))
      await assertSucceeds(as(HOST).ref(`private/${CODE}/${P2}/missionId`).set(mission.id))
    }
  })

  test('une mission inconnue est refusée au lancement', async () => {
    await seed(playingRoom({ room: { status: 'starting' }, privates: { [HOST]: null, [P2]: null, [P3]: null } }))
    await assertFails(as(HOST).ref(`private/${CODE}/${P2}/missionId`).set('mission-inventée'))
  })
})
