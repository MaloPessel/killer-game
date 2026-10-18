// La CSP de public/_headers ne casse rien : une partie complète (création,
// inscriptions, lancement, refus, confirmations, fin) sur un vrai build, sous
// cette CSP, sans aucune violation. Deux fois : en websocket, puis en
// long-polling forcé (scripts JSONP et iframe servis par l'hôte Realtime
// Database, le repli du SDK quand les websockets sont bloqués).
//
// vite preview n'appliquant pas _headers, la CSP est relue dans le fichier
// et injectée par le harnais. Trois adaptations, et seulement celles-là,
// parce que le test parle aux émulateurs locaux en HTTP au lieu des hôtes
// Google en HTTPS :
// - chaque hôte de l'émulateur est ajouté juste à côté de l'hôte de
//   production qu'il remplace, et seulement là où celui-ci figure : retirer
//   l'hôte Realtime Database d'une directive retire aussi l'émulateur, et le
//   test le voit ;
// - upgrade-insecure-requests est retiré (il ferait passer ces appels HTTP
//   en HTTPS).
//
// App Check est actif (clé de site factice) : les hôtes reCAPTCHA et App
// Check restent ceux de production, inchangés, et le harnais sert des
// doublures à leur place (voir stubAppCheck dans harness.mjs). Le
// navigateur applique la CSP avant l'interception, donc un hôte manquant
// dans une directive reste une violation. Chaque joueur doit en plus avoir
// obtenu un jeton App Check, et l'avoir envoyé à Realtime Database et Auth.
import { readFileSync } from 'node:fs'
import { start, player, createRoom, joinRoom, confirmDialog, admin, waitForServer, check, finish, BASE, TEST_APP_CHECK_TOKEN } from './harness.mjs'

const headers = readFileSync(new URL('../../public/_headers', import.meta.url), 'utf8')
const productionCsp = headers.match(/^\s*Content-Security-Policy:\s*(.+)$/m)?.[1].trim()
if (!productionCsp) throw new Error('aucune Content-Security-Policy dans public/_headers')

const EMULATOR_EQUIVALENTS = {
  'https://*.europe-west1.firebasedatabase.app': 'http://127.0.0.1:9000',
  'wss://*.europe-west1.firebasedatabase.app': 'ws://127.0.0.1:9000',
  'https://identitytoolkit.googleapis.com': 'http://127.0.0.1:9099',
}
const testCsp = productionCsp
  .split(';')
  .map((directive) => directive.trim())
  .filter((directive) => directive && directive !== 'upgrade-insecure-requests')
  .map((directive) =>
    directive
      .split(/\s+/)
      .flatMap((token) => (EMULATOR_EQUIVALENTS[token] ? [token, EMULATOR_EQUIVALENTS[token]] : [token]))
      .join(' '),
  )
  .join('; ')

const violationsOf = (p) => p.page.evaluate(() => window.__cspViolations ?? ['(relevé absent)'])

// Étape en cours, rappelée dans le message si une attente expire.
let currentStep = ''
const step = (label) => { currentStep = label }

async function fullGame(label, url) {
  const players = []
  for (const name of ['Camille', 'Dominique', 'Sacha']) players.push(await player(`${name} (${label})`, { url }))
  const [host, p2, p3] = players
  host.name = 'Camille'
  p2.name = 'Dominique'
  p3.name = 'Sacha'
  step(`${label} : création`)
  const code = await createRoom(host)
  await host.page.fill('#mission-text', 'Faire rire ta cible.')
  await host.page.click('#add-mission-btn')
  step(`${label} : inscriptions`)
  for (const p of [p2, p3]) await joinRoom(p, code)
  await host.page.waitForFunction(() => document.querySelectorAll('#player-list li').length === 3)
  step(`${label} : lancement`)
  await host.page.click('#start-btn')
  for (const p of players) await p.page.waitForSelector('#target-card')

  const room = await admin('GET', `rooms/${code}`)
  const byUid = {}
  for (const [uid, entry] of Object.entries(room.players)) byUid[uid] = players.find((p) => p.name === entry.pseudo)
  const uidOf = (p) => Object.keys(byUid).find((uid) => byUid[uid] === p)
  const targetOf = async (p) => byUid[(await admin('GET', `private/${code}/${uidOf(p)}`))?.targetUid]

  // Un refus, puis l'hôte élimine ses deux cibles jusqu'à la fin.
  step(`${label} : refus`)
  let victim = await targetOf(host)
  await host.page.click('#declare-kill-btn')
  await victim.page.click('#refuse-death-btn')
  await confirmDialog(victim.page)
  await host.page.waitForSelector('#refusal-notice')
  for (let i = 0; i < 2; i++) {
    step(`${label} : élimination ${i + 1}`)
    victim = await targetOf(host)
    await host.page.waitForSelector('#declare-kill-btn:not([disabled])')
    await host.page.click('#declare-kill-btn')
    await victim.page.waitForSelector('#confirm-kill-btn')
    await victim.page.click('#confirm-kill-btn')
    await confirmDialog(victim.page)
    // Attendre que la confirmation soit enregistrée CÔTÉ SERVEUR avant de
    // lire la cible suivante (l'écran de mort est rendu avant l'accusé, et
    // le long-polling est plus lent).
    await waitForServer(`rooms/${code}/players/${uidOf(victim)}/alive`, (alive) => alive === false)
  }
  step(`${label} : écran de fin`)
  for (const p of players) await p.page.waitForSelector('#finished', { timeout: 15000 })
  check(`${label} : partie complète jusqu’à l’écran de fin`, true)

  const violations = (await Promise.all(players.map(violationsOf))).flat()
  check(`${label} : aucune violation de CSP`, violations.length === 0, violations.slice(0, 5).join(' | '))
  for (const p of players) {
    const { exchanges, rtdb, auth } = p.appCheck
    check(
      `${label} : ${p.name} a obtenu un jeton App Check et l’a envoyé`,
      exchanges >= 1 && rtdb.length > 0 && rtdb.every((t) => t === TEST_APP_CHECK_TOKEN) && auth.length > 0 && auth.every((t) => t === TEST_APP_CHECK_TOKEN),
      `échanges ${exchanges}, Realtime Database ${rtdb.length}, Auth ${auth.length}`,
    )
  }
  for (const p of players) await p.context.close()
}

try {
  await start({ build: true, csp: testCsp, appCheck: true })
  console.log(`CSP testée : ${testCsp}\n`)
  await fullGame('websocket', BASE)
  await fullGame('long-polling', `${BASE}?transport=long-polling`)
  await finish()
} catch (err) {
  err.message = `[${currentStep}] ${err.message}`
  await finish(err)
}
