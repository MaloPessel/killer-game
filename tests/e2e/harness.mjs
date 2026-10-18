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
const consoleErrors = []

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
export async function start({ build = false, csp = null } = {}) {
  injectedCsp = csp
  if (build) {
    await run(['vite', 'build', '--mode', 'e2e', '--outDir', 'dist-e2e', '--emptyOutDir'], { VITE_FIREBASE_EMULATOR: '1' })
  }
  const args = build
    ? ['vite', 'preview', '--outDir', 'dist-e2e', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1']
    : ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1']
  vite = spawn('npx', args, {
    cwd: ROOT,
    env: { ...process.env, VITE_FIREBASE_EMULATOR: '1' },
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
 */
export async function player(name, { url = BASE, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options })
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
  await page.goto(url)
  await page.waitForSelector('#home')
  return { name, page, context }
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
export async function finish(error) {
  if (error) check(`exception : ${error.message.split('\n')[0]}`, false)
  const unexpected = consoleErrors.filter(
    (e) => !/PERMISSION_DENIED|permission_denied|Permission denied|ERR_INTERNET_DISCONNECTED/i.test(e),
  )
  check('aucune erreur console inattendue', unexpected.length === 0, unexpected.slice(0, 4).join(' | '))
  await browser?.close().catch(() => {})
  try { process.kill(-vite.pid) } catch {}
  console.log(failures === 0 ? '\nTOUT PASSE' : `\n${failures} ÉCHEC(S)`)
  process.exit(failures === 0 ? 0 : 1)
}
