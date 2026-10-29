// Harnais des scénarios navigateur (`npm run test:e2e`) : un serveur Vite en
// mode émulateur, un Chromium headless, un contexte isolé par joueur (donc
// une identité anonyme par joueur, comme des fenêtres privées). Jamais
// contre la prod : `npm run test:e2e` lance les émulateurs autour.
//
// Chaque scénario est un script autonome qui finit par finish() :
// process.exit(0) si tout passe, 1 sinon.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

const ROOT = new URL('../../', import.meta.url).pathname
// Captures d'écran (gitignorées), à regarder après coup.
export const SHOTS = new URL('./.shots/', import.meta.url).pathname
mkdirSync(SHOTS, { recursive: true })

const PORT = 5199
export const BASE = `http://127.0.0.1:${PORT}/`
const NS = 'demo-killer-default-rtdb'

let failures = 0
export function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
  if (!ok) failures++
}

/** État serveur, en accès administrateur (règles ignorées, aucun cache). */
export async function admin(method, path, body) {
  const res = await fetch(`http://127.0.0.1:9000/${path}.json?ns=${NS}`, {
    method,
    headers: { Authorization: 'Bearer owner' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return res.json()
}

/**
 * Attend que l'état serveur satisfasse `predicate(valeur)`. Un écran qui
 * change (écran de mort…) ne le prouve pas : le SDK rend d'abord l'écriture
 * localement, avant l'accusé du serveur.
 */
export async function waitForServer(path, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await admin('GET', path)
    if (predicate(value)) return value
    if (Date.now() > deadline) throw new Error(`état serveur jamais atteint sur ${path}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

let vite = null
let browser = null
let injectedCsp = null
let appCheckEnabled = false
const consoleErrors = []

// App Check dans les scénarios (`start({ appCheck: true })`) : le build ou
// le serveur de dev reçoit une clé de site factice, et les appels à Google
// sont interceptés par des doublures qui reproduisent ce que fait le vrai
// reCAPTCHA Enterprise, relevé en chargeant le vrai script sous la CSP :
// enterprise.js (www.google.com) charge sa version sur www.gstatic.com, crée
// une iframe www.google.com/recaptcha/enterprise/anchor, et execute() fait
// un fetch vers www.google.com/recaptcha/enterprise/clr. Le navigateur
// applique la CSP avant l'interception : une doublure bloquée par la CSP
// est une violation, comme pour le vrai script. Puis l'échange du jeton
// reCAPTCHA contre un jeton App Check (content-firebaseappcheck).
export const TEST_RECAPTCHA_SITE_KEY = 'e2e-recaptcha-site-key'
const TEST_RECAPTCHA_TOKEN = 'e2e-recaptcha-token'
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
// Un JWT (non signé) : le SDK en lit la date d'émission.
export const TEST_APP_CHECK_TOKEN = `${b64url({ alg: 'none' })}.${b64url({ iat: Math.floor(Date.now() / 1000), sub: 'e2e' })}.e2e`

const RECAPTCHA_ENTERPRISE_STUB = `(() => {
  const queue = []
  let loaded = false
  let onSuccess = null
  window.grecaptcha = { enterprise: {
    ready(cb) { loaded ? cb() : queue.push(cb) },
    // Le SDK n'accepte le jeton que si le widget a appelé son callback, ce
    // que le vrai reCAPTCHA fait à chaque execute() réussi.
    render(container, { sitekey, callback }) {
      onSuccess = callback
      const frame = document.createElement('iframe')
      frame.src = 'https://www.google.com/recaptcha/enterprise/anchor?k=' + encodeURIComponent(sitekey)
      document.getElementById(container).appendChild(frame)
      return 0
    },
    async execute() {
      await fetch('https://www.google.com/recaptcha/enterprise/clr?k=${TEST_RECAPTCHA_SITE_KEY}', { method: 'POST', body: '' })
      onSuccess?.('${TEST_RECAPTCHA_TOKEN}')
      return '${TEST_RECAPTCHA_TOKEN}'
    },
  } }
  window.__recaptchaReleaseLoaded = () => { loaded = true; queue.splice(0).forEach((cb) => cb()) }
  const script = document.createElement('script')
  script.src = 'https://www.gstatic.com/recaptcha/releases/e2e/recaptcha__fr.js'
  document.head.appendChild(script)
})()`

/**
 * Doublures reCAPTCHA et App Check sur un contexte, et relevé de ce qui
 * part : échanges de jeton, connexions Realtime Database et requêtes Auth
 * (avec ou sans le jeton App Check). `recaptcha: 'blocked'` simule un
 * bloqueur (scripts reCAPTCHA refusés), `recaptcha: 'release-blocked'` un
 * filtre qui ne bloque que www.gstatic.com (enterprise.js arrive, sa
 * version jamais), `recaptcha: 'slow'` une version qui n'arrive qu'au bout
 * de 7 s ; `exchange: 'failing'` un échange refusé par Google
 * (quota dépassé, clé invalide).
 */
async function stubAppCheck(context, { recaptcha = 'ok', exchange = 'ok' } = {}) {
  const report = { exchanges: 0, rtdb: [], auth: [] }
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
  await context.route(/^https:\/\/(www\.google\.com|www\.gstatic\.com|recaptcha\.google\.com)\/recaptcha\//, async (route) => {
    const url = route.request().url()
    if (recaptcha === 'blocked' || (recaptcha === 'release-blocked' && url.startsWith('https://www.gstatic.com/'))) {
      return route.abort('blockedbyclient')
    }
    if (url.includes('/enterprise.js')) return route.fulfill({ contentType: 'text/javascript', body: RECAPTCHA_ENTERPRISE_STUB })
    if (url.includes('/releases/') && recaptcha === 'slow') await new Promise((resolve) => setTimeout(resolve, 7000))
    if (url.includes('/releases/')) return route.fulfill({ contentType: 'text/javascript', body: 'window.__recaptchaReleaseLoaded()' })
    if (url.includes('/enterprise/anchor')) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>anchor</title>' })
    if (url.includes('/enterprise/clr')) return route.fulfill({ headers: cors, contentType: 'application/json', body: '{}' })
    return route.fulfill({ status: 404, body: '' })
  })
  await context.route('https://content-firebaseappcheck.googleapis.com/**', (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    report.exchanges++
    const body = request.postDataJSON()
    if (exchange === 'failing' || body?.recaptcha_enterprise_token !== TEST_RECAPTCHA_TOKEN) {
      return route.fulfill({ status: 403, headers: cors, contentType: 'application/json', body: '{"error":{"code":403}}' })
    }
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ token: TEST_APP_CHECK_TOKEN, ttl: '86400s' }) })
  })
  return report
}

/** Jeton App Check porté par une URL Realtime Database (paramètre `ac`), ou null. */
const appCheckParam = (url) => new URL(url).searchParams.get('ac')

function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn('npx', args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (d) => { output += d })
    child.stderr.on('data', (d) => { output += d })
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`npx ${args.join(' ')} : ${output.slice(-500)}`))))
  })
}

/**
 * Démarre le serveur et le navigateur.
 * - par défaut : `vite` (dev) en mode émulateur ;
 * - `{ build: true, csp }` : un vrai build (`vite build --mode e2e`, seul
 *   mode de build qui sache se brancher sur l'émulateur, voir
 *   src/firebase/app.js) servi par `vite preview`, et la CSP `csp` ajoutée à
 *   chaque document HTML de l'app, puisque vite preview n'applique pas
 *   public/_headers.
 */
export async function start({ build = false, csp = null, appCheck = false } = {}) {
  injectedCsp = csp
  appCheckEnabled = appCheck
  // Toujours posées, même vides : les variables du processus priment sur
  // .env.local, qui ne doit pas pouvoir activer App Check (ni un jeton de
  // debug) dans un scénario qui ne l'a pas demandé.
  const env = {
    VITE_FIREBASE_EMULATOR: '1',
    VITE_RECAPTCHA_SITE_KEY: appCheck ? TEST_RECAPTCHA_SITE_KEY : '',
    VITE_APPCHECK_E2E_STUBS: appCheck ? '1' : '',
    VITE_APPCHECK_DEBUG_TOKEN: '',
  }
  if (build) {
    await run(['vite', 'build', '--mode', 'e2e', '--outDir', 'dist-e2e', '--emptyOutDir'], env)
  }
  const args = build
    ? ['vite', 'preview', '--outDir', 'dist-e2e', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1']
    : ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1']
  vite = spawn('npx', args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    // Son propre groupe de processus : tuer npx ne tue pas vite.
    detached: true,
  })
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('vite ne démarre pas')), 30000)
    vite.stdout.on('data', (data) => {
      if (String(data).includes('Local')) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  // Local Network Access : une page servie par route.fulfill (injection de
  // la CSP) n'a pas d'adresse d'origine connue, Chromium la traite comme
  // publique et lui refuse l'accès aux émulateurs sur 127.0.0.1. Sans rapport
  // avec la CSP testée ; désactivé seulement quand une CSP est injectée, les
  // autres scénarios gardent un Chromium standard.
  browser = await chromium.launch(
    csp ? { args: ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessRespectPreflightResults'] } : {},
  )
}

/**
 * Un joueur : son propre contexte (stockage isolé), déjà sur l'accueil.
 * `url` : adresse de départ (BASE par défaut, ou BASE avec un paramètre).
 * `appCheck` (si `start({ appCheck: true })`) : options des doublures, voir
 * stubAppCheck. Le joueur rendu porte alors `appCheck`, le relevé.
 * `waitUntil` : passé à page.goto. Par défaut 'load', que retardent les
 * scripts reCAPTCHA lents ('domcontentloaded' pour jouer pendant l'attente,
 * comme un vrai joueur, l'accueil étant affiché bien avant).
 */
export async function player(name, { url = BASE, appCheck: appCheckOptions, waitUntil = 'load', ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options })
  const appCheck = appCheckEnabled ? await stubAppCheck(context, appCheckOptions) : null
  if (injectedCsp) {
    // La CSP part avec chaque document de l'app, comme Netlify le ferait.
    // Seules les URL de l'app passent par ce relais, jamais le trafic des
    // émulateurs (long-polling compris), qu'il ralentirait.
    await context.route(`${BASE}**`, async (route) => {
      const request = route.request()
      if (request.resourceType() !== 'document') return route.continue()
      const response = await route.fetch()
      return route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': injectedCsp } })
    })
    // Chaque violation est aussi relevée dans la page (évènement standard),
    // en plus du message que Chromium écrit en console.
    await context.addInitScript(() => {
      window.__cspViolations = []
      document.addEventListener('securitypolicyviolation', (event) => {
        window.__cspViolations.push(`${event.violatedDirective} ← ${event.blockedURI || 'inline'}`)
      })
    })
  }
  const page = await context.newPage()
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(`${name} : ${msg.text()}`) })
  page.on('pageerror', (err) => consoleErrors.push(`${name} : ${err.message}`))
  if (appCheck) {
    // Connexions Realtime Database (websocket, ou requêtes du long-polling)
    // et requêtes Auth, avec le jeton App Check qu'elles portent.
    page.on('websocket', (ws) => { if (ws.url().includes(':9000/')) appCheck.rtdb.push(appCheckParam(ws.url())) })
    page.on('request', (request) => {
      const url = request.url()
      if (url.startsWith('http://127.0.0.1:9000/') && url.includes('.lp?') && url.includes('start=t')) appCheck.rtdb.push(appCheckParam(url))
      if (url.startsWith('http://127.0.0.1:9099/') && request.method() === 'POST') appCheck.auth.push(request.headers()['x-firebase-appcheck'] ?? null)
    })
  }
  await page.goto(url, { waitUntil })
  await page.waitForSelector('#home')
  return { name, page, context, appCheck }
}

export async function createRoom(p) {
  await p.page.fill('#create-form input[name=pseudo]', p.name)
  await p.page.click('#create-form button[type=submit]')
  await p.page.waitForSelector('#lobby')
  return (await p.page.locator('.room-code [aria-hidden=true]').textContent()).trim()
}

export async function joinRoom(p, code, { expectLobby = true } = {}) {
  await p.page.fill('#join-form input[name=pseudo]', p.name)
  await p.page.fill('#join-form input[name=code]', code)
  await p.page.click('#join-form button[type=submit]')
  if (expectLobby) await p.page.waitForSelector('#lobby')
}

export async function confirmDialog(page) {
  await page.waitForSelector('dialog.confirm-dialog[open]')
  await page.locator('dialog.confirm-dialog[open] .confirm-dialog-confirm').click()
}

/**
 * Fin du scénario : vérifie la console (hors refus serveur attendus et
 * erreurs réseau des coupures simulées), ferme tout, sort avec le bon code.
 */
export async function finish(error, { expectedConsoleErrors = null } = {}) {
  if (error) check(`exception : ${error.message.split('\n')[0]}`, false)
  const unexpected = consoleErrors.filter(
    (e) =>
      !/PERMISSION_DENIED|permission_denied|Permission denied|ERR_INTERNET_DISCONNECTED/i.test(e) &&
      !expectedConsoleErrors?.test(e),
  )
  check('aucune erreur console inattendue', unexpected.length === 0, unexpected.slice(0, 4).join(' | '))
  await browser?.close().catch(() => {})
  try { process.kill(-vite.pid) } catch {}
  console.log(failures === 0 ? '\nTOUT PASSE' : `\n${failures} ÉCHEC(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
