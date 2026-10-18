// Robustesse (lot 4 de la sortie publique) : écrans de message (h1, pas de
// rouge d'alerte), liens au code invalide, bandeau de connexion dans le
// lobby et en jeu, lancement interrompu puis lobby rouvert.
import { start, player, createRoom, joinRoom, admin, check, finish, BASE, SHOTS } from './harness.mjs'
import { CONNECTION_LOST_MESSAGE, SERVER_UNREACHABLE_MESSAGE } from '../../src/screens/connectionBanner.js'

// Nombre de lignes du bandeau avec ce texte, à la largeur courante.
const bannerLines = (page, text) =>
  page.evaluate((text) => {
    // Mesuré sur un clone, hors de la région live : le vrai bandeau n'est
    // jamais touché par le test.
    const banner = document.querySelector('#connection-banner')
    const clone = banner.cloneNode(false)
    clone.removeAttribute('id')
    clone.removeAttribute('role')
    clone.style.position = 'absolute'
    clone.style.visibility = 'hidden'
    clone.style.width = `${banner.getBoundingClientRect().width}px`
    clone.textContent = text
    document.body.append(clone)
    const style = getComputedStyle(clone)
    const lines = Math.round((clone.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight))
    clone.remove()
    return lines
  }, text)

const bannerText = (page) => page.evaluate(() => document.querySelector('#connection-banner')?.textContent ?? null)
const waitBanner = (page, includes, timeout = 15000) =>
  page.waitForFunction((text) => {
    const banner = document.querySelector('#connection-banner')?.textContent ?? ''
    return text === '' ? banner === '' : banner.includes(text)
  }, includes, { timeout })

async function screenFacts(page) {
  return page.evaluate(() => {
    const h1 = document.querySelector('#message-screen h1')
    const text = document.querySelector('.message-screen-text')
    return {
      h1: h1?.textContent,
      focused: document.activeElement === h1,
      alert: Boolean(document.querySelector('#message-screen [role="alert"]')),
      textColor: text ? getComputedStyle(text).color : null,
      title: document.title,
    }
  })
}
// L'élément qui a le focus, lisible dans un message d'échec.
const describeFocus = (page) =>
  page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return 'body (aucun élément)'
    const text = el.textContent?.trim().slice(0, 40)
    return `<${el.tagName.toLowerCase()}${el.id ? ` id="${el.id}"` : ''}>${text ? ` « ${text} »` : ''}`
  })

// Alerte rouge du thème clair (--danger, #9e1e28).
const isAlertRed = (color) => color?.replace(/\s/g, '') === 'rgb(158,30,40)'

try {
  await start()
  // Liens au code invalide, dont des caractères qu'une clé RTDB refuse.
  const visitor = await player('Visiteur')
  for (const bad of ['ab.cd', 'XYZ', 'A#B$C']) {
    await visitor.page.goto(`${BASE}#/room/${encodeURIComponent(bad)}`)
    await visitor.page.waitForSelector('#message-screen h1')
    const facts = await screenFacts(visitor.page)
    check(`lien invalide « ${bad} » : « Partie inaccessible », focus sur le titre`, facts.h1 === 'Partie inaccessible' && facts.focused && !facts.alert, JSON.stringify(facts))
  }
  await visitor.page.screenshot({ path: `${SHOTS}/message-screen-390.png`, fullPage: true })

  const players = []
  for (const name of ['Camille', 'Dominique', 'Sacha']) players.push(await player(name))
  const [host, p2, p3] = players
  const code = await createRoom(host)
  for (const p of [p2, p3]) await joinRoom(p, code)

  // Lien d'une vraie room ouvert par un non-membre.
  await visitor.page.goto(`${BASE}#/room/${code}`)
  await visitor.page.waitForSelector('#message-screen h1')
  const facts = await screenFacts(visitor.page)
  check('non-membre : h1 et focus, ni role alert ni rouge', facts.h1 === 'Partie inaccessible' && facts.focused && !facts.alert && !isAlertRed(facts.textColor), JSON.stringify(facts))
  check('non-membre : titre d’onglet', facts.title.startsWith('Partie inaccessible'), facts.title)

  // Bandeau de connexion dans le lobby.
  check('bandeau vide tant que tout va bien', (await bannerText(p2.page)) === '')
  await p2.context.setOffline(true)
  await waitBanner(p2.page, 'Connexion perdue')
  check('lobby hors ligne : bandeau affiché', true)
  for (const [label, text] of [['connexion perdue', CONNECTION_LOST_MESSAGE], ['serveur injoignable', SERVER_UNREACHABLE_MESSAGE]]) {
    const lines = await bannerLines(p2.page, text)
    check(`bandeau « ${label} » : 2 lignes au plus à 390 px`, lines <= 2, `${lines} lignes`)
  }
  await p2.page.screenshot({ path: `${SHOTS}/banner-lobby-390.png` })
  await p2.context.setOffline(false)
  await waitBanner(p2.page, '', 20000)
  check('lobby de retour en ligne : bandeau effacé', true)

  // Lancement interrompu : room laissée en 'starting', l'hôte rouvre l'onglet.
  await admin('PUT', `rooms/${code}/status`, 'starting')
  await host.page.reload()
  await host.page.waitForSelector('#reopen-form')
  check('hôte : carte « Lancement interrompu »', (await host.page.locator('#reopen-form h2').textContent()) === 'Lancement interrompu')
  await p2.page.waitForFunction(() => document.querySelector('#lobby')?.textContent.includes('L’hôte lance la partie'))
  check('joueur : « L’hôte lance la partie… », sans bouton Quitter', (await p2.page.locator('#leave-btn').count()) === 0)
  check('starting : ni ajout de mission ni retrait proposés', (await p2.page.locator('#add-mission-form').count()) === 0 && (await host.page.locator('#player-list button').count()) === 0)
  await host.page.screenshot({ path: `${SHOTS}/reopen-390.png`, fullPage: true })
  await host.page.click('#reopen-lobby-btn')
  await host.page.waitForSelector('#start-btn:not([disabled])')
  // On attend l'état voulu (focus sur le bouton), avec un plafond, plutôt
  // que de le lire à l'instant où le bouton apparaît : sur une machine plus
  // lente, l'ordre des événements peut varier. En cas d'échec, on affiche
  // l'élément qui a réellement le focus.
  const startFocused = await host.page
    .waitForFunction(() => document.activeElement?.id === 'start-btn', null, { timeout: 5000 })
    .then(() => true, () => false)
  check('lobby rouvert : focus sur « Démarrer la partie »', startFocused, startFocused ? '' : `focus réel : ${await describeFocus(host.page)}`)
  check('lobby rouvert côté serveur', (await admin('GET', `rooms/${code}/status`)) === 'lobby')
  await host.page.click('#start-btn')
  for (const p of players) await p.page.waitForSelector('#target-card')
  check('relance : tout le monde en jeu', true)

  // Bandeau en jeu.
  await p3.context.setOffline(true)
  await waitBanner(p3.page, 'Connexion perdue')
  await p3.page.screenshot({ path: `${SHOTS}/banner-game-390.png` })
  await p3.context.setOffline(false)
  await waitBanner(p3.page, '', 20000)
  check('jeu : bandeau affiché hors ligne, effacé au retour', true)

  // Retour à l'accueil : plus de surveillance.
  await p3.page.goto(BASE)
  await p3.page.waitForSelector('#home')
  // Quitter le fragment recharge la page : le bandeau n'existe même plus.
  check('accueil : aucun bandeau', ['', null].includes(await bannerText(p3.page)))

  // Mode sombre, pour la capture.
  const dark = await player('Sombre', { colorScheme: 'dark' })
  await dark.page.goto(`${BASE}#/room/${code}`)
  await dark.page.waitForSelector('#message-screen h1')
  await dark.page.screenshot({ path: `${SHOTS}/message-screen-dark-390.png` })
  await finish()
} catch (err) {
  await finish(err)
}
