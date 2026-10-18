// Appartenance à une room : rejoindre, quitter, expulser, compteur de joueurs,
// et ce qu'un joueur peut changer sur sa propre entrée (rapport d'audit :
// C3, C5, I2 ; points 2 et 3 du plan validé).
import { test, describe } from 'node:test'
import {
  setupRulesEnv, assertFails, assertSucceeds, SERVER_TIME,
  CODE, HOST, P2, P3, STRANGER, lobbyRoom, playingRoom,
} from './helpers.mjs'

const { as, seed, readAsAdmin } = await setupRulesEnv()

const newcomer = (pseudo = 'Nouveau') => ({ pseudo, alive: true, joinedAt: SERVER_TIME })

// Inscription telle que l'écrit joinRoom : sa propre entrée et le compteur,
// sans rien lire de la room au préalable, hormis playerCount.
function join(uid, newCount, entry = newcomer()) {
  return {
    [`rooms/${CODE}/players/${uid}`]: entry,
    [`rooms/${CODE}/playerCount`]: newCount,
  }
}

describe('rejoindre', () => {
  test('rejoindre en écrivant sa propre entrée et playerCount + 1', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 4)))
    if ((await readAsAdmin(`rooms/${CODE}/playerCount`)) !== 4) throw new Error('compteur non incrémenté')
  })

  test('on ne rejoint pas une partie lancée ou en cours de lancement', async () => {
    for (const status of ['starting', 'playing', 'finished']) {
      await seed(lobbyRoom({ status }))
      await assertFails(as(STRANGER).ref().update(join(STRANGER, 4)))
    }
    await seed(lobbyRoom())
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 4)))
  })

  test("on ne rejoint pas une room qui n'existe pas", async () => {
    await assertFails(
      as(STRANGER).ref().update({
        [`rooms/ZZZZZZ/players/${STRANGER}`]: newcomer(),
        [`rooms/ZZZZZZ/playerCount`]: 1,
      }),
    )
    await assertFails(as(STRANGER).ref(`rooms/ZZZZZZ/players/${STRANGER}`).set(newcomer()))
  })

  test("on n'écrit pas l'entrée d'un autre joueur", async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref().update(join(P2, 4)))
    await assertFails(as(HOST).ref(`rooms/${CODE}/players/${P2}/pseudo`).set('Usurpé'))
  })

  test('un pseudo vide ou de plus de 40 caractères est refusé', async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref().update(join(STRANGER, 4, newcomer(''))))
    await assertFails(as(STRANGER).ref().update(join(STRANGER, 4, newcomer('x'.repeat(41)))))
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 4, newcomer('x'.repeat(40)))))
  })

  test('on rejoint vivant, avec joinedAt à l’heure du serveur', async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref().update(join(STRANGER, 4, { pseudo: 'X', alive: false, joinedAt: SERVER_TIME })))
    await assertFails(as(STRANGER).ref().update(join(STRANGER, 4, { pseudo: 'X', alive: true, joinedAt: 1 })))
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 4)))
  })

  test('un joueur change son pseudo pendant le lobby', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(P2).ref(`rooms/${CODE}/players/${P2}/pseudo`).set('Deuxième'))
  })
})

describe('compteur de joueurs', () => {
  test('une entrée sans incrément du compteur est refusée', async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/players/${STRANGER}`).set(newcomer()))
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 4)))
  })

  test('un compteur qui ne vaut pas exactement + 1 est refusé', async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref().update(join(STRANGER, 5)))
    await assertFails(as(STRANGER).ref().update(join(STRANGER, 3)))
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 4)))
  })

  test('le compteur ne bouge pas sans entrée de joueur qui apparaît ou disparaît', async () => {
    await seed(lobbyRoom())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/playerCount`).set(4))
    await assertFails(as(P2).ref(`rooms/${CODE}/playerCount`).set(4))
    await assertFails(as(P2).ref(`rooms/${CODE}/playerCount`).set(2))
    await assertFails(as(P2).ref(`rooms/${CODE}/playerCount`).remove())
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 4)))
  })

  test('le compteur ne bouge plus une fois la partie lancée', async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/playerCount`).set(2))
  })

  test('le 31e joueur est refusé', async () => {
    await seed(lobbyRoom({ playerCount: 30 }))
    await assertFails(as(STRANGER).ref().update(join(STRANGER, 31)))
    await seed(lobbyRoom({ playerCount: 29 }))
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 30)))
  })

  test('deux inscriptions simultanées sur le même compteur lu : une passe, l’autre est rejetée puis réessaie', async () => {
    await seed(lobbyRoom())
    const joiners = [STRANGER, 'autre']
    // Les deux ont lu playerCount = 3 et écrivent 4 en même temps.
    const results = await Promise.allSettled(joiners.map((uid) => as(uid).ref().update(join(uid, 4))))
    const winners = joiners.filter((_, i) => results[i].status === 'fulfilled')
    const losers = joiners.filter((_, i) => results[i].status === 'rejected')
    if (winners.length !== 1 || losers.length !== 1) {
      throw new Error(`attendu 1 acceptée et 1 rejetée, obtenu ${winners.length} et ${losers.length}`)
    }
    if (!/permission/i.test(results.find((r) => r.status === 'rejected').reason?.message ?? '')) {
      throw new Error('le rejet devrait venir des règles')
    }
    // Comme joinRoom : le perdant relit le compteur, puis réessaie.
    const [loser] = losers
    const reread = (await as(loser).ref(`rooms/${CODE}/playerCount`).get()).val()
    if (reread !== 4) throw new Error(`compteur relu : ${reread}, attendu 4`)
    await assertSucceeds(as(loser).ref().update(join(loser, reread + 1)))
    if ((await readAsAdmin(`rooms/${CODE}/playerCount`)) !== 5) throw new Error('compteur final incohérent')
    const players = await readAsAdmin(`rooms/${CODE}/players`)
    if (Object.keys(players).length !== 5) throw new Error('nombre de joueurs incohérent avec le compteur')
  })
})

describe('quitter le lobby', () => {
  const leave = (uid, newCount, extra = {}) => ({
    [`rooms/${CODE}/players/${uid}`]: null,
    [`rooms/${CODE}/playerCount`]: newCount,
    ...extra,
  })

  test('un joueur quitte le lobby en supprimant son entrée et en décrémentant le compteur', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(P2).ref().update(leave(P2, 2)))
  })

  test('un départ sans décrément, ou avec un mauvais décrément, est refusé', async () => {
    await seed(lobbyRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}`).remove())
    await assertFails(as(P2).ref().update(leave(P2, 1)))
    await assertSucceeds(as(P2).ref().update(leave(P2, 2)))
  })

  test('le départ efface aussi les missions du joueur qui part', async () => {
    await seed(
      lobbyRoom({
        customMissions: { [`${P2}_0`]: { id: `${P2}_0`, text: 'Chanter', authorUid: P2, createdAt: 1 } },
      }),
    )
    await assertSucceeds(as(P2).ref().update(leave(P2, 2, { [`rooms/${CODE}/customMissions/${P2}_0`]: null })))
  })

  test("l'hôte ne quitte pas sa propre room", async () => {
    await seed(lobbyRoom())
    await assertFails(as(HOST).ref().update(leave(HOST, 2)))
    await assertSucceeds(as(P2).ref().update(leave(P2, 2)))
  })

  test('on ne quitte pas une partie lancée', async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref().update(leave(P2, 2)))
    await seed(lobbyRoom())
    await assertSucceeds(as(P2).ref().update(leave(P2, 2)))
  })

  test('après son départ, le joueur ne lit plus la room', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(P2).ref().update(leave(P2, 2)))
    await assertFails(as(P2).ref(`rooms/${CODE}/players`).get())
  })
})

describe('expulser un joueur du lobby', () => {
  // Comme kickPlayer : lastKickedUid nomme le joueur retiré dans la même
  // écriture, seule façon pour la règle de vérifier que le décrément de
  // l'hôte correspond à un vrai départ.
  // kicked/{uid} bannit le joueur : il ne pourra plus se réinscrire.
  const kick = (uid, newCount, extra = {}) => ({
    [`rooms/${CODE}/players/${uid}`]: null,
    [`rooms/${CODE}/playerCount`]: newCount,
    [`rooms/${CODE}/lastKickedUid`]: uid,
    [`rooms/${CODE}/kicked/${uid}`]: true,
    ...extra,
  })

  test("l'hôte expulse un joueur en décrémentant le compteur, missions comprises", async () => {
    await seed(
      lobbyRoom({
        customMissions: { [`${P2}_0`]: { id: `${P2}_0`, text: 'Chanter', authorUid: P2, createdAt: 1 } },
      }),
    )
    await assertSucceeds(as(HOST).ref().update(kick(P2, 2, { [`rooms/${CODE}/customMissions/${P2}_0`]: null })))
    await assertFails(as(P2).ref(`rooms/${CODE}`).get())
  })

  test("un joueur qui n'est pas l'hôte n'expulse personne", async () => {
    await seed(lobbyRoom())
    await assertFails(as(P3).ref().update(kick(P2, 2)))
    await assertFails(as(STRANGER).ref().update(kick(P2, 2)))
    await assertSucceeds(as(HOST).ref().update(kick(P2, 2)))
  })

  test('une expulsion sans décrément est refusée', async () => {
    await seed(lobbyRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/players/${P2}`).remove())
    await assertSucceeds(as(HOST).ref().update(kick(P2, 2)))
  })

  test("l'hôte ne décrémente pas le compteur sans retirer vraiment un joueur", async () => {
    // Sans ce verrou, des décréments seuls feraient dépasser les 30 joueurs.
    await seed(lobbyRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/playerCount`).set(2))
    // Ni en nommant un joueur qui reste, ni un joueur déjà parti, ni lui-même.
    await assertFails(as(HOST).ref().update({ [`rooms/${CODE}/playerCount`]: 2, [`rooms/${CODE}/lastKickedUid`]: P2 }))
    await assertFails(as(HOST).ref().update({ [`rooms/${CODE}/playerCount`]: 2, [`rooms/${CODE}/lastKickedUid`]: 'parti' }))
    await assertFails(as(HOST).ref().update({
      [`rooms/${CODE}/players/${HOST}`]: null,
      [`rooms/${CODE}/playerCount`]: 2,
      [`rooms/${CODE}/lastKickedUid`]: HOST,
    }))
    await assertSucceeds(as(HOST).ref().update(kick(P2, 2)))
  })

  test('après une expulsion, un ancien lastKickedUid ne permet pas un second décrément', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(HOST).ref().update(kick(P2, 2)))
    await assertFails(as(HOST).ref(`rooms/${CODE}/playerCount`).set(1))
  })

  test('une expulsion sans bannissement (kicked) est refusée', async () => {
    await seed(lobbyRoom())
    const withoutBan = kick(P2, 2)
    delete withoutBan[`rooms/${CODE}/kicked/${P2}`]
    await assertFails(as(HOST).ref().update(withoutBan))
    await assertSucceeds(as(HOST).ref().update(kick(P2, 2)))
  })

  test("seul l'hôte écrit lastKickedUid", async () => {
    await seed(lobbyRoom())
    await assertFails(as(P3).ref().update({
      [`rooms/${CODE}/players/${P3}`]: null,
      [`rooms/${CODE}/playerCount`]: 2,
      [`rooms/${CODE}/lastKickedUid`]: P3,
    }))
  })

  test("on n'expulse personne d'une partie lancée", async () => {
    await seed(playingRoom())
    await assertFails(as(HOST).ref().update(kick(P2, 2)))
    await seed(lobbyRoom())
    await assertSucceeds(as(HOST).ref().update(kick(P2, 2)))
  })
})

describe('bannissement à l’expulsion', () => {
  const kickWithBan = (uid, newCount) => ({
    [`rooms/${CODE}/players/${uid}`]: null,
    [`rooms/${CODE}/playerCount`]: newCount,
    [`rooms/${CODE}/lastKickedUid`]: uid,
    [`rooms/${CODE}/kicked/${uid}`]: true,
  })
  const leave = (uid, newCount) => ({
    [`rooms/${CODE}/players/${uid}`]: null,
    [`rooms/${CODE}/playerCount`]: newCount,
  })

  test('un joueur expulsé ne peut pas revenir', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(HOST).ref().update(kickWithBan(P2, 2)))
    await assertFails(as(P2).ref().update(join(P2, 3)))
    // Témoin : un autre joueur rejoint sans problème la même room.
    await assertSucceeds(as(STRANGER).ref().update(join(STRANGER, 3)))
  })

  test('un joueur parti de lui-même peut revenir', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(P2).ref().update(leave(P2, 2)))
    await assertSucceeds(as(P2).ref().update(join(P2, 3)))
  })

  test("kicked ne s'écrit que dans une expulsion", async () => {
    await seed(lobbyRoom())
    // Sans retirer le joueur, ou pour un joueur absent de la room.
    await assertFails(as(HOST).ref(`rooms/${CODE}/kicked/${P2}`).set(true))
    await assertFails(as(HOST).ref(`rooms/${CODE}/kicked/${STRANGER}`).set(true))
    // Sur soi-même, ou avec une autre valeur que true.
    await assertFails(as(HOST).ref(`rooms/${CODE}/kicked/${HOST}`).set(true))
    const wrongValue = kickWithBan(P2, 2)
    wrongValue[`rooms/${CODE}/kicked/${P2}`] = 'oui'
    await assertFails(as(HOST).ref().update(wrongValue))
    await assertSucceeds(as(HOST).ref().update(kickWithBan(P2, 2)))
  })

  test("seul l'hôte écrit kicked, et seulement pendant le lobby", async () => {
    await seed(lobbyRoom())
    // Un joueur qui part ne se bannit pas lui-même, et n'en bannit pas un autre.
    await assertFails(as(P3).ref().update({ ...leave(P3, 2), [`rooms/${CODE}/kicked/${P3}`]: true }))
    await assertFails(as(P3).ref(`rooms/${CODE}/kicked/${P2}`).set(true))
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/kicked/${P2}`).set(true))
    await seed(playingRoom())
    await assertFails(as(HOST).ref(`rooms/${CODE}/kicked/${P2}`).set(true))
  })

  test('personne ne retire une entrée de kicked', async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(HOST).ref().update(kickWithBan(P2, 2)))
    for (const uid of [HOST, P2, P3, STRANGER]) {
      await assertFails(as(uid).ref(`rooms/${CODE}/kicked/${P2}`).remove())
      await assertFails(as(uid).ref(`rooms/${CODE}/kicked/${P2}`).set(false))
    }
    await assertFails(as(HOST).ref(`rooms/${CODE}/kicked`).remove())
  })

  test("l'expulsé lit sa propre entrée de kicked, et rien d'autre", async () => {
    await seed(lobbyRoom())
    await assertSucceeds(as(HOST).ref().update(kickWithBan(P2, 2)))
    const own = await assertSucceeds(as(P2).ref(`rooms/${CODE}/kicked/${P2}`).get())
    if (own.val() !== true) throw new Error('l’expulsé devrait lire true à son nom')
    await assertFails(as(P2).ref(`rooms/${CODE}/kicked`).get())
    await assertFails(as(STRANGER).ref(`rooms/${CODE}/kicked/${P2}`).get())
  })
})

describe('I2 : son entrée de joueur pendant la partie', () => {
  test('un joueur ne supprime pas son entrée en pleine partie', async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}`).remove())
  })

  test('un joueur mort ne se ressuscite pas', async () => {
    await seed(playingRoom({ players: { [P3]: { pseudo: 'Trois', alive: false, joinedAt: 1 } } }))
    await assertFails(as(P3).ref(`rooms/${CODE}/players/${P3}/alive`).set(true))
    await assertFails(as(P3).ref(`rooms/${CODE}/players/${P3}`).set({ pseudo: 'Trois', alive: true, joinedAt: 1 }))
  })

  test('personne ne se déclare mort pendant le lobby', async () => {
    await seed(lobbyRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/alive`).set(false))
  })

  test('un joueur ne change pas de pseudo en pleine partie', async () => {
    await seed(playingRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/pseudo`).set('Hôte'))
  })

  test('un joueur ne réécrit pas sa date d’arrivée', async () => {
    await seed(lobbyRoom())
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/joinedAt`).set(SERVER_TIME))
  })

  test('le refus de mort une fois dépensé ne se réinitialise pas', async () => {
    await seed(playingRoom({ players: { [P2]: { pseudo: 'Deux', alive: true, joinedAt: 1, deathRefusalUsed: true } } }))
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/deathRefusalUsed`).set(false))
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}/deathRefusalUsed`).remove())
    await assertFails(as(P2).ref(`rooms/${CODE}/players/${P2}`).set({ pseudo: 'Deux', alive: true, joinedAt: 1 }))
  })
})
