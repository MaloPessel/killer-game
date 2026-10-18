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

let vite = null
let browser = null
const consoleErrors = []

export async function start() {
  vite = spawn('npx', ['vite', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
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
  browser = await chromium.launch()
}

/** Un joueur : son propre contexte (stockage isolé), déjà sur l'accueil. */
export async function player(name, options = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options })
  const page = await context.newPage()
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(`${name} : ${msg.text()}`) })
  page.on('pageerror', (err) => consoleErrors.push(`${name} : ${err.message}`))
  await page.goto(BASE)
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
