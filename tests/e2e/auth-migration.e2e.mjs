// Migration de la session anonyme (lot 5) : avec getAuth, le SDK rangeait
// la session dans IndexedDB à chaque chargement. Depuis initializeAuth, il
// doit encore l'y retrouver, la migrer vers localStorage, et garder le même
// uid : sinon un joueur de prod perdrait l'accès à sa partie au déploiement.
//
// `--app-check` : le même scénario avec App Check actif (doublures
// reCAPTCHA, voir harness.mjs), initialisé avant Auth dans
// src/firebase/app.js : il ne doit rien changer à cette migration.
import { start, player, createRoom, check, finish, BASE } from './harness.mjs'

const appCheck = process.argv.includes('--app-check')
if (appCheck) console.log('Avec App Check actif\n')

// Clé et base du SDK Firebase Auth (persistances localStorage et IndexedDB).
const readAuth = (page) =>
  page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('firebase:authUser:'))
    return key ? { key, uid: JSON.parse(localStorage.getItem(key)).uid, raw: localStorage.getItem(key) } : null
  })

try {
  await start({ appCheck })
  const host = await player('Camille')
  const code = await createRoom(host)
  const before = await readAuth(host.page)
  check('session de départ dans localStorage', Boolean(before?.uid), before?.key)

  // État laissé par l'ancien bundle : la session dans IndexedDB seulement.
  await host.page.evaluate(async ({ key, raw }) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('firebaseLocalStorageDb', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('firebaseLocalStorage', { keyPath: 'fbase_key' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise((resolve, reject) => {
      const tx = db.transaction('firebaseLocalStorage', 'readwrite')
      tx.objectStore('firebaseLocalStorage').put({ fbase_key: key, value: JSON.parse(raw) })
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    localStorage.removeItem(key)
  }, before)
  check('état préparé : plus rien dans localStorage', (await readAuth(host.page)) === null)

  await host.page.goto(`${BASE}#/room/${code}`)
  await host.page.reload()
  await host.page.waitForSelector('#lobby', { timeout: 15000 }).catch(() => {})
  const after = await readAuth(host.page)
  check('même uid après rechargement', after?.uid === before.uid, `${before.uid} → ${after?.uid}`)
  check('session revenue dans localStorage', Boolean(after))
  check('le joueur retrouve sa room (hôte, lobby visible)', (await host.page.locator('#lobby .tag-chip--self').count()) === 1)
  if (appCheck) check('App Check a bien tourné (jeton obtenu)', host.appCheck.exchanges >= 1, `échanges ${host.appCheck.exchanges}`)
  await finish()
} catch (err) {
  await finish(err)
}
