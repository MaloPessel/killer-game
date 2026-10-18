// Lobby (lot 2 de la sortie publique, bannissement compris) : création et
// délai, inscription, lien d'un non-membre, missions modérées par l'hôte,
// retrait et bannissement, départ et retour, lancement.
import {
  start, player, createRoom, joinRoom, confirmDialog, admin, check, finish, BASE, SHOTS,
} from './harness.mjs'

const rosterCount = (page) => page.locator('#player-list li').count()
const waitRoster = (page, n) =>
  page.waitForFunction((n) => document.querySelectorAll('#player-list li').length === n, n, { timeout: 8000 })

try {
  await start()
  const host = await player('Camille')
  const code = await createRoom(host)
  check('création : code de 6 caractères', /^[A-HJ-NP-Z2-9]{6}$/.test(code), code)

  // Délai de 30 s entre deux créations.
  await host.page.goto(BASE)
  await host.page.waitForSelector('#home')
  await host.page.fill('#create-form input[name=pseudo]', 'Camille')
  await host.page.click('#create-form button[type=submit]')
  await host.page.waitForFunction(() => document.querySelector('#create-error')?.textContent.includes('Attends encore'), null, { timeout: 8000 })
  check('délai : seconde création refusée avec un message', true)
  await host.page.goto(`${BASE}#/room/${code}`)
  await host.page.waitForSelector('#lobby')

  const p2 = await player('Dominique')
  const p3 = await player('Sacha')
  const p4 = await player('Alex')
  for (const p of [p2, p3, p4]) await joinRoom(p, code)
  await waitRoster(host.page, 4)
  let room = await admin('GET', `rooms/${code}`)
  check('inscription : 4 joueurs, compteur cohérent', room.playerCount === 4 && Object.keys(room.players).length === 4)

  // Non-membre et mauvais code.
  const stranger = await player('Intrus')
  await stranger.page.goto(`${BASE}#/room/${code}`)
  await stranger.page.waitForSelector('#message-screen h1')
  check('lien ouvert par un non-membre : « Partie inaccessible »', (await stranger.page.locator('#message-screen h1').textContent()) === 'Partie inaccessible')
  await stranger.page.goto(BASE)
  await stranger.page.waitForSelector('#home')
  await joinRoom(stranger, 'ZZZZZZ', { expectLobby: false })
  await stranger.page.waitForFunction(() => document.querySelector('#join-error')?.textContent.includes('Code invalide'), null, { timeout: 8000 })
  check('mauvais code : message unique', true)

  // Missions : visibles par l'hôte seul, supprimables par lui.
  await p2.page.fill('#mission-text', 'Faire chanter ta cible sans qu’elle s’en rende compte.')
  await p2.page.click('#add-mission-btn')
  await host.page.waitForSelector('#host-mission-list li')
  check('mission : listée chez l’hôte avec son auteur', (await host.page.locator('.mission-row-author').textContent()).includes('Dominique'))
  check('mission : liste absente chez les autres', (await p3.page.locator('#host-mission-list').count()) === 0)
  await host.page.screenshot({ path: `${SHOTS}/lobby-host-390.png`, fullPage: true })
  await host.page.locator('#host-mission-list button').click()
  await confirmDialog(host.page)
  await host.page.waitForFunction(() => !document.querySelector('#host-mission-list'), null, { timeout: 8000 })
  check('mission : supprimée côté serveur', !(await admin('GET', `rooms/${code}/customMissions`)))

  // Retrait et bannissement de P4.
  await host.page.locator('#player-list button', { hasText: 'Alex' }).click()
  await confirmDialog(host.page)
  await p4.page.waitForFunction(() => document.querySelector('#message-screen p')?.textContent.includes('L’hôte t’a retiré de cette partie'), null, { timeout: 8000 })
  check('retrait : le joueur retiré le voit (« Retiré de la partie »)', (await p4.page.locator('#message-screen h1').textContent()) === 'Retiré de la partie')
  await waitRoster(host.page, 3)
  room = await admin('GET', `rooms/${code}`)
  check('retrait : compteur à 3, joueur banni', room.playerCount === 3 && room.kicked && Object.keys(room.players).length === 3)
  await p4.page.goto(BASE)
  await p4.page.waitForSelector('#home')
  await joinRoom(p4, code, { expectLobby: false })
  await p4.page.waitForFunction(() => document.querySelector('#join-error')?.textContent.includes('L’hôte t’a retiré de cette partie'), null, { timeout: 8000 })
  check('bannissement : l’expulsé ne peut pas revenir', true)

  // Départ volontaire, puis retour.
  await p3.page.click('#leave-btn')
  await confirmDialog(p3.page)
  await p3.page.waitForSelector('#home')
  await waitRoster(host.page, 2)
  await joinRoom(p3, code)
  await waitRoster(host.page, 3)
  check('départ puis retour d’un joueur parti de lui-même', (await rosterCount(host.page)) === 3)

  // Lancement.
  await host.page.click('#start-btn')
  for (const p of [host, p2, p3]) await p.page.waitForSelector('#target-card', { timeout: 10000 })
  check('lancement : 3 joueurs en jeu', true)
  await stranger.page.goto(BASE)
  await stranger.page.waitForSelector('#home')
  await joinRoom(stranger, code, { expectLobby: false })
  await stranger.page.waitForFunction(() => document.querySelector('#join-error')?.textContent.includes('Code invalide'), null, { timeout: 8000 })
  check('partie lancée : inscription refusée', true)
  await finish()
} catch (err) {
  await finish(err)
}
