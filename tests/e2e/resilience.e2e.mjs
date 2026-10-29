// Robustesse (lot 4 de la sortie publique) : écrans de message (h1, pas de
// rouge d'alerte), liens au code invalide, bandeau de connexion dans le
// lobby et en jeu, lancement interrompu puis lobby rouvert.
import { start, player, createRoom, joinRoom, admin, check, finish, BASE, SHOTS } from './harness.mjs'
import { CONNECTION_LOST_MESSAGE, SERVER_UNREACHABLE_MESSAGE } from '../../src/screens/connectionBanner.js'
import { CONTACT_EMAIL } from '../../src/contact.js'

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

  // Mentions légales et confidentialité (lot 7), depuis le lien de l'accueil.
  // Sans App Check (le cas de la prod) : ni paragraphe reCAPTCHA, ni mention.
  await visitor.page.goto(BASE)
  await visitor.page.waitForSelector('#home')
  await visitor.page.click('#home a[href="#/mentions"]')
  await visitor.page.waitForSelector('#legal h1')
  const legal = await visitor.page.evaluate((contactEmail) => {
    const h1 = document.querySelector('#legal h1')
    const text = document.querySelector('#legal').textContent.replace(/\s+/g, ' ')
    return {
      focused: document.activeElement === h1,
      title: document.title,
      // Texte normalisé : espaces insécables devenues espaces simples.
      editor: text.includes('Éditeur Particulier ayant choisi de rester anonyme, conformément à l’article 1-1, II, de la loi n° 2004-575 du 21 juin 2004 pour la confiance dans l’économie numérique. Son identité a été communiquée à l’hébergeur.'),
      host: text.includes('Netlify, Inc. 101 2nd Street, San Francisco, CA 94105, États-Unis privacy@netlify.com · netlify.com')
        && text.includes('Google Ireland Limited (Firebase) Gordon House, Barrow Street, Dublin 4, D04 E5W5, Irlande'),
      // Éditeur anonyme (art. 1-1, II) : ni téléphone d'hébergeur, ni marqueur à vérifier.
      noPhone: !text.includes('Téléphone'),
      markers: text.match(/\[À [A-ZÉ]+/g) ?? [],
      netlifyPrivacy: Boolean(document.querySelector('#legal a[href="https://www.netlify.com/privacy/"][target="_blank"]')),
      // La constante de contact.js (le texte est déjà normalisé, espaces
      // insécables compris).
      contact: text.includes(`Contact ${contactEmail}`),
      contactIsLink: contactEmail.includes('@'),
      mailtoContact: [...document.querySelectorAll('#legal a[href^="mailto:"]')].map((a) => a.href).filter((h) => !h.endsWith('privacy@netlify.com')),
      realLife: Boolean(document.querySelector('#real-life-heading')),
      abuse: Boolean(document.querySelector('#abuse-protection, #recaptcha-notice')),
      noTracker: text.includes('aucun traceur') && text.includes('aucun bandeau de consentement'),
      home: Boolean(document.querySelector('#legal a.cta-link[href="#/"]')),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }
  }, CONTACT_EMAIL)
  check('mentions : titre focusé, onglet nommé', legal.focused && legal.title.startsWith('Mentions légales et confidentialité'), JSON.stringify(legal))
  check('mentions : éditeur anonyme (LCEN art. 1-1, II), hébergeurs complets, sans téléphone', legal.editor && legal.host && legal.noPhone, JSON.stringify(legal))
  // Sans App Check, seul le contact reste à compléter.
  // Le contact apparaît deux fois (ligne Contact et « Tes droits »).
  const expectedMarkers = legal.contactIsLink ? [] : ['[À COMPLÉTER', '[À COMPLÉTER']
  check('mentions : plus aucun marqueur hors contact, politique de Netlify liée', legal.markers.join() === expectedMarkers.join() && legal.netlifyPrivacy, JSON.stringify(legal.markers))
  // Sans « @ » (à compléter) : texte seul. Avec : un lien mailto vers cette
  // adresse, à ses deux places (ligne Contact et « Tes droits »).
  const expectedMailto = legal.contactIsLink ? [`mailto:${CONTACT_EMAIL}`, `mailto:${CONTACT_EMAIL}`] : []
  check('mentions : contact tiré de contact.js, lien seulement si c’est une adresse', legal.contact && legal.mailtoContact.join() === expectedMailto.join(), JSON.stringify(legal))
  check('mentions : vraie vie, retour à l’accueil, sans reCAPTCHA hors App Check', legal.realLife && legal.home && !legal.abuse && legal.noTracker, JSON.stringify(legal))
  check('mentions : pas de défilement horizontal à 390 px', !legal.overflow)
  for (const scheme of ['light', 'dark']) {
    await visitor.page.emulateMedia({ colorScheme: scheme })
    await visitor.page.screenshot({ path: `${SHOTS}/legal-${scheme}-390.png`, fullPage: true })
  }
  await visitor.page.emulateMedia({ colorScheme: 'light' })
  await visitor.page.setViewportSize({ width: 320, height: 700 })
  check('mentions : pas de défilement horizontal à 320 px', await visitor.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
  await visitor.page.setViewportSize({ width: 1280, height: 900 })
  await visitor.page.screenshot({ path: `${SHOTS}/legal-light-1280.png`, fullPage: true })
  await visitor.page.setViewportSize({ width: 390, height: 844 })

  // « Comment jouer » (lot 7), depuis le lien de l'accueil.
  await visitor.page.goto(BASE)
  await visitor.page.waitForSelector('#home')
  await visitor.page.click('#home .masthead a[href="#/regles"]')
  await visitor.page.waitForSelector('#rules h1')
  const rules = await visitor.page.evaluate(() => {
    const h1 = document.querySelector('#rules h1')
    const card = document.querySelector('#safety-card')
    const rect = card?.getBoundingClientRect()
    return {
      focused: document.activeElement === h1,
      title: document.title,
      // L'encadré vient juste après l'introduction, et son titre est dans
      // le premier écran à 390 × 844.
      safetySecond: card?.parentElement === document.querySelector('#rules .rules-intro')?.nextElementSibling,
      safetyHeadingVisible: (card?.querySelector('h2')?.getBoundingClientRect().bottom ?? 9999) < window.innerHeight,
      safetyLabel: card?.getAttribute('aria-labelledby') === 'safety-heading' && document.querySelector('#safety-heading')?.textContent === 'Joue sans danger',
      safetyText: card?.textContent.includes('Si une mission l’exige, ne la fais pas.') && rect?.height > 0,
      headings: [...document.querySelectorAll('#rules h2')].map((h) => h.textContent),
      back: document.querySelector('#rules a.cta-link')?.getAttribute('href'),
      ribbons: document.querySelectorAll('#rules .cta-link, #rules button').length,
      numbers: /au moins 3\sjoueurs, et 30 au plus/.test(document.querySelector('#rules').textContent),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }
  })
  check('comment jouer : titre focusé, onglet nommé', rules.focused && rules.title.startsWith('Comment jouer'), JSON.stringify(rules))
  check('comment jouer : « Joue sans danger » juste après l’introduction, visible sans défiler', rules.safetySecond && rules.safetyHeadingVisible && rules.safetyLabel && rules.safetyText, JSON.stringify(rules))
  check('comment jouer : sections et nombres tirés du jeu', rules.headings.length === 6 && rules.numbers, JSON.stringify(rules.headings))
  check('comment jouer : un seul ruban, retour à l’accueil', rules.ribbons === 1 && rules.back === '#/', JSON.stringify(rules))
  check('comment jouer : pas de défilement horizontal à 390 px', !rules.overflow)
  for (const scheme of ['light', 'dark']) {
    await visitor.page.emulateMedia({ colorScheme: scheme })
    await visitor.page.screenshot({ path: `${SHOTS}/rules-${scheme}-390.png`, fullPage: true })
  }
  await visitor.page.emulateMedia({ colorScheme: 'light' })
  await visitor.page.setViewportSize({ width: 320, height: 700 })
  check('comment jouer : pas de défilement horizontal à 320 px', await visitor.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
  await visitor.page.screenshot({ path: `${SHOTS}/rules-light-320.png`, fullPage: true })
  await visitor.page.setViewportSize({ width: 1280, height: 900 })
  await visitor.page.screenshot({ path: `${SHOTS}/rules-light-1280.png`, fullPage: true })
  await visitor.page.setViewportSize({ width: 390, height: 844 })
  await visitor.page.click('#rules a.cta-link')
  await visitor.page.waitForSelector('#home')
  await visitor.page.screenshot({ path: `${SHOTS}/home-390.png`, fullPage: true })

  // Accueil sur un réseau lent : boutons occupés pendant l'envoi, puis
  // rétablis sur erreur, focus compris. Les requêtes Auth (émulateur) sont
  // retenues 1,5 s : la connexion anonyme a lieu au premier envoi, d'où un
  // joueur neuf pour chaque bouton (au second envoi, elle est déjà faite).
  // Sans App Check (le cas de la prod) : pas de mention reCAPTCHA.
  const slowPlayer = async (name) => {
    const p = await player(name)
    await p.context.route('http://127.0.0.1:9099/**', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500))
      await route.continue().catch(() => {})
    })
    return p
  }
  const slowNet = await slowPlayer('Lent')
  check('sans App Check : pas de mention reCAPTCHA', (await slowNet.page.locator('#recaptcha-notice').count()) === 0)
  const buttonState = (page, form) =>
    page.locator(`#${form} button[type=submit]`).evaluate((b) => ({ text: b.textContent, busy: b.getAttribute('aria-busy'), disabled: b.disabled }))
  await slowNet.page.fill('#join-form input[name=pseudo]', 'Lent')
  await slowNet.page.fill('#join-form input[name=code]', 'ZZZZZZ')
  await slowNet.page.focus('#join-form button[type=submit]')
  await slowNet.page.keyboard.press('Enter')
  const joining = await buttonState(slowNet.page, 'join-form')
  check('rejoindre : « Connexion… », aria-busy, désactivé', joining.text === 'Connexion…' && joining.busy === 'true' && joining.disabled, JSON.stringify(joining))
  await slowNet.page.waitForFunction(() => document.querySelector('#join-error').textContent.trim() !== '', null, { timeout: 15000 })
  const afterError = await buttonState(slowNet.page, 'join-form')
  check('rejoindre : bouton rétabli après l’erreur', afterError.text === 'Rejoindre' && afterError.busy === null && !afterError.disabled, JSON.stringify(afterError))
  const refocused = await slowNet.page.evaluate(() => document.activeElement === document.querySelector('#join-form button[type=submit]'))
  check('rejoindre : le focus revient sur le bouton après l’erreur', refocused)
  await slowNet.context.close()
  const slowCreator = await slowPlayer('Lente')
  await slowCreator.page.fill('#create-form input[name=pseudo]', 'Lente')
  await slowCreator.page.click('#create-form button[type=submit]')
  const creating = await buttonState(slowCreator.page, 'create-form')
  check('créer : « Création… », aria-busy, désactivé', creating.text === 'Création…' && creating.busy === 'true' && creating.disabled, JSON.stringify(creating))
  await slowCreator.page.screenshot({ path: `${SHOTS}/home-busy-390.png` })
  await slowCreator.page.waitForSelector('#lobby', { timeout: 15000 })
  check('créer : la room s’ouvre après l’attente', true)
  await slowCreator.context.close()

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
