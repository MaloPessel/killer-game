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

  // « Comment jouer » depuis le lobby : retour au même lobby, avec la
  // mission en cours de frappe et le mode choisi gardés.
  await host.page.click('#mission-mode-both')
  await host.page.fill('#mission-text', 'Brouillon en cours')
  await host.page.click('#lobby a[href^="#/regles"]')
  await host.page.waitForSelector('#rules h1')
  const backHref = await host.page.locator('#rules a.cta-link').getAttribute('href')
  check('comment jouer depuis le lobby : « Retour à la partie » vers la room', backHref === `#/room/${code}` && (await host.page.locator('#rules a.cta-link').textContent()) === 'Retour à la partie', backHref)
  await host.page.click('#rules a.cta-link')
  await host.page.waitForSelector('#lobby')
  const kept = await host.page.evaluate(() => ({
    draft: document.querySelector('#mission-text')?.value,
    mode: document.querySelector('input[name=missionMode]:checked')?.value,
  }))
  check('retour au lobby : brouillon de mission et mode gardés', kept.draft === 'Brouillon en cours' && kept.mode === 'both', JSON.stringify(kept))
  await host.page.screenshot({ path: `${SHOTS}/lobby-rules-link-390.png` })
  // Tout autre retour (ici par l'accueil, sans recharger la page) repart
  // d'un lobby vierge.
  await host.page.evaluate(() => { location.hash = '#/' })
  await host.page.waitForSelector('#home')
  await host.page.evaluate((code) => { location.hash = `#/room/${code}` }, code)
  await host.page.waitForSelector('#lobby')
  const fresh = await host.page.evaluate(() => ({
    draft: document.querySelector('#mission-text')?.value,
    mode: document.querySelector('input[name=missionMode]:checked')?.value,
  }))
  check('retour par l’accueil : brouillon et mode remis à zéro', fresh.draft === '' && fresh.mode === 'fixed', JSON.stringify(fresh))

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

  // Missions : chacun voit, modifie et supprime les siennes ; les autres,
  // hôte compris, n'en voient que le nombre.
  const missionText = 'Faire chanter ta cible sans qu’elle s’en rende compte.'
  await p2.page.fill('#mission-text', missionText)
  await p2.page.click('#add-mission-btn')
  await p2.page.waitForSelector('#my-mission-list li')
  check('mission : listée chez son auteur', (await p2.page.locator('#my-mission-list .mission-row-text').textContent()).includes('Faire chanter'))
  await host.page.waitForFunction(() => document.querySelector('#lobby')?.textContent.includes('1 mission personnalisée'))
  const hostSeesText = await host.page.evaluate((text) => document.body.textContent.includes(text.slice(0, 20)), missionText)
  check('mission : l’hôte n’en voit que le nombre, ni texte ni liste', !hostSeesText && (await host.page.locator('#my-mission-list, #host-mission-list').count()) === 0)
  check('mission : les autres joueurs non plus', (await p3.page.locator('#my-mission-list').count()) === 0)

  // Modification en place.
  await p2.page.click('[data-edit-mission-id]')
  await p2.page.waitForSelector('#edit-mission-text')
  check('modifier : le champ prend le focus, prérempli', await p2.page.evaluate((text) => document.activeElement?.id === 'edit-mission-text' && document.activeElement.value === text, missionText))
  await p2.page.fill('#edit-mission-text', 'Faire danser ta cible.')
  await p2.page.screenshot({ path: `${SHOTS}/lobby-mission-edit-390.png`, fullPage: true })
  await p2.page.keyboard.press('Enter')
  await p2.page.waitForSelector('[data-edit-mission-id]')
  const missionId = Object.keys(await admin('GET', `rooms/${code}/customMissions`))[0]
  check('modifier : texte enregistré côté serveur', (await admin('GET', `rooms/${code}/customMissions/${missionId}/text`)) === 'Faire danser ta cible.')
  check('modifier : focus revenu sur « Modifier »', await p2.page.evaluate(() => document.activeElement?.dataset.editMissionId !== undefined))
  await p2.page.screenshot({ path: `${SHOTS}/lobby-my-missions-390.png`, fullPage: true })

  // Suppression, sans boîte de confirmation. Avec deux missions : le focus
  // passe à celle qui prend la place de la supprimée, puis, quand il n'en
  // reste plus, au champ d'ajout.
  await p2.page.fill('#mission-text', 'Faire siffler ta cible.')
  await p2.page.click('#add-mission-btn')
  await p2.page.waitForFunction(() => document.querySelectorAll('#my-mission-list li').length === 2)
  await p2.page.locator('[data-delete-mission-id]').first().click()
  await p2.page.waitForFunction(() => document.querySelectorAll('#my-mission-list li').length === 1, null, { timeout: 8000 })
  await p2.page.waitForFunction(() => document.activeElement?.dataset.editMissionId !== undefined, null, { timeout: 5000 }).catch(() => {})
  check('supprimer : focus sur la mission qui prend la place', await p2.page.evaluate(() =>
    document.activeElement?.dataset.editMissionId !== undefined && document.querySelector('#my-mission-list .mission-row-text').textContent.includes('siffler')))
  await p2.page.click('[data-delete-mission-id]')
  await p2.page.waitForFunction(() => !document.querySelector('#my-mission-list'), null, { timeout: 8000 })
  check('supprimer : missions supprimées côté serveur', !(await admin('GET', `rooms/${code}/customMissions`)))
  await p2.page.waitForFunction(() => document.activeElement?.id === 'mission-text', null, { timeout: 5000 }).catch(() => {})
  check('supprimer la dernière : focus sur le champ d’ajout', await p2.page.evaluate(() => document.activeElement?.id === 'mission-text'))

  // P4 propose une mission avant d'être expulsé : elle doit disparaître avec lui.
  await p4.page.fill('#mission-text', 'Mission de passage.')
  await p4.page.click('#add-mission-btn')
  await p4.page.waitForSelector('#my-mission-list li')

  // Retrait et bannissement de P4.
  await host.page.locator('#player-list button', { hasText: 'Alex' }).click()
  await confirmDialog(host.page)
  await p4.page.waitForFunction(() => document.querySelector('#message-screen p')?.textContent.includes('L’hôte t’a retiré de cette partie'), null, { timeout: 8000 })
  check('retrait : le joueur retiré le voit (« Retiré de la partie »)', (await p4.page.locator('#message-screen h1').textContent()) === 'Retiré de la partie')
  await waitRoster(host.page, 3)
  room = await admin('GET', `rooms/${code}`)
  check('retrait : compteur à 3, joueur banni', room.playerCount === 3 && room.kicked && Object.keys(room.players).length === 3)
  check('retrait : les missions de l’expulsé sont supprimées', !room.customMissions)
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
