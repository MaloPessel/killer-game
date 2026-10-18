// Harnais des tests d'intégration : de vrais joueurs, chacun avec le VRAI
// module de données (src/data/index.js) chargé par son propre serveur Vite,
// contre l'émulateur (`npm run test:integration`). Jamais contre la prod.
//
// Plusieurs joueurs dans un même processus : chaque serveur Vite charge
// src/firebase/app.js avec un VITE_FIREBASE_EMULATOR_INSTANCE différent,
// donc une app Firebase distincte (sa propre identité anonyme, sa propre
// connexion, son propre cache), comme deux navigateurs.
//
// Vérifications : jamais un get() d'un joueur (il a des listeners ouverts,
// donc le SDK répondrait depuis son cache, voir NOTES.md « Second SDK
// gotcha »). L'état serveur est relu par l'API REST de l'émulateur en
// accès administrateur (`Bearer owner`), qui ignore les règles et n'a aucun
// cache.
import { createServer } from 'vite'
import { updateCurrentUser } from 'firebase/auth'
import { goOffline, goOnline } from 'firebase/database'
import { generateRoomCode } from '../../src/game/lobby.js'
import { MISSIONS } from '../../src/game/missions.js'

const ROOT = new URL('../../', import.meta.url).pathname
// Projet et espace de noms fixés par la config émulateur de src/firebase/app.js.
const NS = 'demo-killer-default-rtdb'
const DATABASE = 'http://127.0.0.1:9000'

export const CATALOG_IDS = MISSIONS.map((m) => m.id)
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function admin(method, path, body) {
  const res = await fetch(`${DATABASE}/${path}.json?ns=${NS}`, {
    method,
    headers: { Authorization: 'Bearer owner' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`admin ${method} ${path} : ${res.status} ${await res.text()}`)
  return res.json()
}
export const serverRoom = (code) => admin('GET', `rooms/${code}`)
export const serverPrivate = (code, uid) => admin('GET', `private/${code}/${uid}`)

const servers = []
let instanceCount = 0
// Vite lit process.env de façon asynchrone pendant createServer : deux
// joueurs créés en parallèle liraient le même VITE_FIREBASE_EMULATOR_INSTANCE,
// donc la même app et la même identité. On sérialise les créations.
let creating = Promise.resolve()

/**
 * Un joueur. `sameUidAs` : un second onglet du même navigateur (même
 * identité anonyme, connexion et cache séparés), comme le permet
 * browserLocalPersistence dans la vraie app.
 */
export function createPlayer(name, options = {}) {
  const next = creating.then(() => createPlayerNow(name, options))
  creating = next.catch(() => {})
  return next
}

async function createPlayerNow(name, { sameUidAs } = {}) {
  process.env.VITE_FIREBASE_EMULATOR = '1'
  process.env.VITE_FIREBASE_EMULATOR_INSTANCE = `${name}-${++instanceCount}`
  const vite = await createServer({
    root: ROOT,
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    appType: 'custom',
    logLevel: 'error',
  })
  servers.push(vite)
  const fb = await vite.ssrLoadModule('/src/firebase/app.js')
  // Avant getPlayerUid() : signInAnonymously() rend l'utilisateur anonyme
  // déjà connecté plutôt que d'en créer un nouveau.
  if (sameUidAs) await updateCurrentUser(fb.auth, sameUidAs.auth.currentUser)
  const identity = await vite.ssrLoadModule('/src/identity/identity.js')
  const repo = await vite.ssrLoadModule('/src/data/index.js')
  const uid = await identity.getPlayerUid()
  const sessions = new Map()

  const player = {
    name,
    uid,
    repo,
    db: fb.db,
    auth: fb.auth,
    /**
     * Ouvre le vrai subscribeToRoom, comme roomScreen.js : c'est cet
     * abonnement qui donne au module un cache chaud (voir NOTES.md, piège du
     * cache froid de runTransaction). Idempotent par code.
     */
    enter(code) {
      if (sessions.has(code)) return sessions.get(code)
      const session = { latest: undefined, error: null, waiters: new Set() }
      const notify = () => {
        for (const waiter of [...session.waiters]) waiter()
      }
      session.unsubscribe = repo.subscribeToRoom(
        code,
        (room) => {
          session.latest = room
          notify()
        },
        (err) => {
          session.error = err
          notify()
        },
      )
      sessions.set(code, session)
      return session
    },
    /** Attend que SON listener livre un état qui satisfait `predicate`. */
    waitFor(code, predicate, timeoutMs = 10000) {
      const session = player.enter(code)
      return new Promise((resolve, reject) => {
        const check = () => {
          if (session.latest !== undefined && predicate(session.latest)) {
            clearTimeout(timer)
            session.waiters.delete(check)
            resolve(session.latest)
          }
        }
        const timer = setTimeout(() => {
          session.waiters.delete(check)
          reject(new Error(`${name} : état attendu jamais livré sur ${code}`))
        }, timeoutMs)
        session.waiters.add(check)
        check()
      })
    },
    leave(code) {
      sessions.get(code)?.unsubscribe()
      sessions.delete(code)
    },
    offline: () => goOffline(fb.db),
    online: () => goOnline(fb.db),
  }
  return player
}

export async function closeAll() {
  await Promise.all(servers.splice(0).map((vite) => vite.close()))
}

/**
 * Pose en accès administrateur une partie en cours, cycle déterministe
 * chain[i] → chain[i + 1], puis attend que chaque joueur la voie avec sa
 * propre cible (vrai subscribeToRoom). La création et le lancement réels
 * sont couverts ailleurs (règles, parcours navigateur) ; ici, on évite le
 * délai de 30 s entre deux créations par joueur, incompatible avec des
 * dizaines de manches.
 *
 * `missions` : mission de chaque joueur de la chaîne (catalogue par défaut).
 * `dead` : joueurs déjà éliminés, hors de la chaîne. `legacy` : room
 * lancée avant missionMode (champ absent).
 */
export async function seedPlayingRoom(chain, { missions, dead = [], legacy = false, customMissions, missionMode = 'fixed' } = {}) {
  const code = generateRoomCode()
  const now = Date.now()
  const players = {}
  for (const p of [...chain, ...dead]) {
    players[p.uid] = { pseudo: p.name, alive: !dead.includes(p), joinedAt: now }
  }
  const room = {
    code,
    hostUid: chain[0].uid,
    status: 'playing',
    createdAt: now,
    playerCount: chain.length + dead.length,
    startedAt: now,
    players,
    ...(legacy ? {} : { missionMode }),
    ...(customMissions ? { customMissions } : {}),
  }
  const privates = {}
  chain.forEach((p, i) => {
    privates[p.uid] = {
      targetUid: chain[(i + 1) % chain.length].uid,
      missionId: missions?.[i] ?? CATALOG_IDS[i % CATALOG_IDS.length],
    }
  })
  await admin('PUT', `rooms/${code}`, room)
  await admin('PUT', `private/${code}`, privates)
  await Promise.all(
    [...chain, ...dead].map((p) =>
      p.waitFor(code, (r) => r?.status === 'playing' && (dead.includes(p) || r.private?.[p.uid]?.targetUid)),
    ),
  )
  return code
}

/** Pose une room en lobby (accès administrateur) et y fait entrer les joueurs. */
export async function seedLobbyRoom(players, { customMissions } = {}) {
  const code = generateRoomCode()
  const now = Date.now()
  await admin('PUT', `rooms/${code}`, {
    code,
    hostUid: players[0].uid,
    status: 'lobby',
    createdAt: now,
    playerCount: players.length,
    players: Object.fromEntries(players.map((p) => [p.uid, { pseudo: p.name, alive: true, joinedAt: now }])),
    ...(customMissions ? { customMissions } : {}),
  })
  await Promise.all(players.map((p) => p.waitFor(code, (r) => r?.status === 'lobby')))
  return code
}

export const claimPendingOn = (victim) => (room) => room?.claims?.[victim.uid]?.status === 'pending'
export const noClaimOn = (victim) => (room) => !room?.claims?.[victim.uid]

/** Le code d'erreur applicatif d'une promesse, ou 'ok'. */
export async function outcome(promise) {
  try {
    await promise
    return 'ok'
  } catch (err) {
    return err?.code ?? err?.message ?? String(err)
  }
}

/**
 * Lance deux actions presque en même temps, l'une ou l'autre en premier.
 * Chaque joueur a sa propre connexion et son propre cache : les deux
 * pré-vérifications voient encore le claim, et c'est le serveur qui
 * tranche, dans l'ordre d'arrivée.
 */
export async function race(first, second, { secondFirst = false, gapMs = 0 } = {}) {
  const launch = async (fn, delay) => {
    if (delay) await sleep(delay)
    return fn()
  }
  const [a, b] = secondFirst ? [gapMs, 0] : [0, gapMs]
  return Promise.allSettled([launch(first, a), launch(second, b)])
}

const settle = (promise) => promise.then(
  (value) => ({ status: 'fulfilled', value }),
  (reason) => ({ status: 'rejected', reason }),
)

/**
 * Course à ordre d'arrivée imposé, équivalent de la barrière des anciens
 * scripts : `late` prend sa décision sur le même état que `early` (ses
 * pré-vérifications passent sur son cache), mais hors ligne, donc son
 * écriture n'atteint le serveur qu'après celle de `early`. Le serveur tranche
 * alors entre deux écritures fondées sur le même état, dans un ordre connu.
 * Résultats rendus dans l'ordre [early, late].
 */
export async function orderedRace([earlyPlayer, earlyAction], [latePlayer, lateAction]) {
  latePlayer.offline()
  let late
  let early
  try {
    late = settle(lateAction())
    // Laisse aux pré-vérifications de `late` le temps de passer sur le cache.
    await sleep(150)
    early = await settle(earlyAction())
  } finally {
    latePlayer.online()
  }
  return [early, await late]
}
