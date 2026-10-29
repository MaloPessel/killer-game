// App Check (lot 5), en surveillance seulement : il doit attester les
// requêtes quand tout va bien, et ne jamais empêcher de jouer sinon.
// - jeton obtenu, envoyé à Realtime Database et Auth, puis réutilisé après
//   un rechargement (rangé dans IndexedDB : pas de nouvelle évaluation
//   reCAPTCHA, qui coûte du quota gratuit) ;
// - scripts reCAPTCHA bloqués (bloqueur, réseau filtré), tous ou seulement
//   ceux de www.gstatic.com : sans le délai de
//   src/firebase/appCheck.js, le SDK attendrait indéfiniment, et avec lui
//   Auth et Realtime Database ; la room doit se créer quand même ;
// - échange refusé par Google (quota dépassé, clé invalide) : idem ;
// - reCAPTCHA lent : une seule évaluation, et son jeton tardif est gardé ;
// - la mention reCAPTCHA de l'accueil (badge masqué).
// Les appels à Google sont des doublures (voir stubAppCheck, harness.mjs).
import { start, player, createRoom, joinRoom, check, finish, SHOTS, BASE, TEST_APP_CHECK_TOKEN } from './harness.mjs'
import { APP_CHECK_TOKEN_TIMEOUT_MS } from '../../src/firebase/appCheck.js'

const realToken = (t) => t === TEST_APP_CHECK_TOKEN
// Attendues pour les joueurs sans jeton : le chargement refusé des scripts
// reCAPTCHA, l'échange refusé, et l'erreur que le SDK App Check en
// journalise.
const expectedConsoleErrors = /^(Bloqué|Gstatic|Refusé|Lent) : .*(ERR_BLOCKED_BY_CLIENT|403|app-check|AppCheck|reCAPTCHA)/i

try {
  await start({ appCheck: true })

  // Mention reCAPTCHA exigée par Google (badge masqué), seulement quand App
  // Check est actif (son absence sans App Check : resilience.e2e.mjs).
  const reader = await player('Lecteur')
  const notice = await reader.page.locator('#recaptcha-notice').evaluate((p) => ({
    text: p.textContent.replace(/\s+/g, ' ').trim(),
    links: [...p.querySelectorAll('a')].map((a) => `${a.href} ${a.target} ${a.rel}`),
    visible: p.getBoundingClientRect().height > 0,
  })).catch(() => null)
  check(
    'mention reCAPTCHA visible sur l’accueil, avec ses deux liens',
    notice?.visible && notice.text.startsWith('Ce site est protégé par reCAPTCHA') &&
      notice.links.join() === 'https://policies.google.com/privacy _blank noopener noreferrer,https://policies.google.com/terms _blank noopener noreferrer',
    JSON.stringify(notice),
  )
  for (const scheme of ['light', 'dark']) {
    await reader.page.emulateMedia({ colorScheme: scheme })
    await reader.page.screenshot({ path: `${SHOTS}/home-recaptcha-${scheme}-390.png`, fullPage: true })
  }
  await reader.page.setViewportSize({ width: 1280, height: 900 })
  await reader.page.screenshot({ path: `${SHOTS}/home-recaptcha-light-1280.png`, fullPage: true })

  // Page mentions (lot 7) : avec App Check, le paragraphe « Protection contre
  // les abus » et la même mention reCAPTCHA (absents sans : resilience).
  const legalReader = await player('Mentions')
  await legalReader.page.goto(`${BASE}#/mentions`)
  await legalReader.page.waitForSelector('#legal h1')
  const legalAbuse = await legalReader.page.evaluate(() => ({
    paragraph: document.querySelector('#legal #abuse-protection')?.textContent.includes('reCAPTCHA Enterprise') ?? false,
    notice: document.querySelectorAll('#legal #recaptcha-notice a').length,
    contradictions: ['aucun traceur', 'aucun bandeau'].filter((t) => document.querySelector('#legal').textContent.includes(t)),
  }))
  check('mentions avec App Check : paragraphe reCAPTCHA et mention avec ses deux liens', legalAbuse.paragraph && legalAbuse.notice === 2, JSON.stringify(legalAbuse))
  check('mentions avec App Check : ni « aucun traceur » ni « aucun bandeau »', legalAbuse.contradictions.length === 0, JSON.stringify(legalAbuse))
  await reader.context.close()

  // Cas nominal, et réutilisation du jeton après rechargement.
  const host = await player('Camille')
  const code = await createRoom(host)
  check(
    'jeton App Check obtenu et envoyé (Realtime Database, Auth)',
    host.appCheck.exchanges === 1 && host.appCheck.rtdb.length > 0 && host.appCheck.rtdb.every(realToken) && host.appCheck.auth.every(realToken),
    `échanges ${host.appCheck.exchanges}, Realtime Database ${host.appCheck.rtdb.length}, Auth ${host.appCheck.auth.length}`,
  )
  const connectionsBefore = host.appCheck.rtdb.length
  await host.page.reload()
  await host.page.waitForSelector('#lobby')
  check(
    'après rechargement : même jeton, sans nouvel échange',
    host.appCheck.exchanges === 1 && host.appCheck.rtdb.length > connectionsBefore && host.appCheck.rtdb.every(realToken),
    `échanges ${host.appCheck.exchanges}, connexions ${host.appCheck.rtdb.length}`,
  )

  // reCAPTCHA bloqué, puis échange refusé : on joue quand même, avec un
  // jeton factice que la base accepte tant qu'App Check n'est pas appliqué.
  for (const [name, options, label] of [
    ['Bloqué', { recaptcha: 'blocked' }, 'reCAPTCHA bloqué'],
    ['Gstatic', { recaptcha: 'release-blocked' }, 'seul www.gstatic.com bloqué'],
    ['Refusé', { exchange: 'failing' }, 'échange du jeton refusé'],
  ]) {
    const p = await player(name, { appCheck: options })
    const startedAt = Date.now()
    await joinRoom(p, code)
    const elapsed = Date.now() - startedAt
    check(`${label} : la room se rejoint quand même`, true, `${elapsed} ms`)
    check(
      `${label} : en ${APP_CHECK_TOKEN_TIMEOUT_MS / 1000} s au plus (plus une marge)`,
      elapsed < APP_CHECK_TOKEN_TIMEOUT_MS + 4000,
      `${elapsed} ms`,
    )
    check(
      `${label} : connexion ouverte avec un jeton factice`,
      p.appCheck.rtdb.length > 0 && !p.appCheck.rtdb.some(realToken),
      `${p.appCheck.rtdb.length} connexion(s)`,
    )
  }
  await host.page.waitForFunction(() => document.querySelectorAll('#player-list li').length === 4)
  check('l’hôte voit les trois joueurs arrivés sans jeton valide', true)

  // reCAPTCHA lent (7 s) : on joue d'abord avec un jeton factice, une seule
  // évaluation part quand le script arrive (pas une par appel qui a
  // renoncé), et son jeton, arrivé après le délai, n'est pas perdu : le
  // SDK le reprend à sa nouvelle tentative (30 s après l'échec), le range
  // dans IndexedDB, et un rechargement s'en sert sans nouvel échange.
  // 'domcontentloaded' : le script lent retarde l'évènement load, mais pas
  // l'accueil, et le joueur doit rejoindre pendant l'attente.
  const slowStart = Date.now()
  const slow = await player('Lent', { appCheck: { recaptcha: 'slow' }, waitUntil: 'domcontentloaded' })
  await joinRoom(slow, code)
  const slowJoin = Date.now() - slowStart
  check('reCAPTCHA lent : la room se rejoint avant son arrivée', slowJoin < 7000 && !slow.appCheck.rtdb.some(realToken), `${slowJoin} ms`)
  await slow.page.waitForTimeout(10000 - (Date.now() - slowStart))
  check('reCAPTCHA lent : une seule évaluation une fois le script arrivé', slow.appCheck.exchanges === 1, `échanges ${slow.appCheck.exchanges}`)
  await slow.page.waitForTimeout(28000)
  check('reCAPTCHA lent : la nouvelle tentative du SDK reprend ce jeton, sans évaluation', slow.appCheck.exchanges === 1, `échanges ${slow.appCheck.exchanges}`)
  const slowConnections = slow.appCheck.rtdb.length
  await slow.page.reload()
  await slow.page.waitForSelector('#lobby')
  check(
    'reCAPTCHA lent : le jeton arrivé en retard sert après rechargement',
    slow.appCheck.exchanges === 1 && slow.appCheck.rtdb.length > slowConnections && realToken(slow.appCheck.rtdb.at(-1)),
    `échanges ${slow.appCheck.exchanges}, dernier jeton ${realToken(slow.appCheck.rtdb.at(-1)) ? 'réel' : 'factice'}`,
  )
  await finish(null, { expectedConsoleErrors })
} catch (err) {
  await finish(err, { expectedConsoleErrors })
}
