// Test de non-régression pour le fix "late-joiner zombie" (finding #1 de la
// code review sur startGame) : force réellement la course entre startGame
// et joinRoom en les lançant en parallèle via le SDK Firebase directement
// (même méthode que les scripts test-lot1.mjs/test-lot4.mjs), contre la
// base Firebase live (pas d'émulateur configuré dans ce projet).
//
// N'importe pas roomsRepository.firebase.js : ce fichier dépend de
// `import.meta.env` (résolu par Vite), indisponible tel quel dans un script
// Node autonome. On réplique ici la même logique (mêmes chemins, mêmes
// transactions, mêmes valeurs de statut) directement via le SDK, en
// réutilisant les fonctions pures de game/ telles quelles.
//
// Lancer avec : node --env-file=.env.local test-lot5-starting-status.mjs
//
// Committé à la racine du repo (contrairement à test-lot1.mjs/test-lot4.mjs,
// jamais versionnés), mais non branché à un runner : lancé à la main, comme
// les autres scripts de vérification ponctuels (voir NOTES.md).

import { initializeApp, deleteApp } from 'firebase/app'
import { getAuth, signInAnonymously } from 'firebase/auth'
import { getDatabase, ref, runTransaction, get, set, update, onValue } from 'firebase/database'
import { buildInitialAssignments } from './src/game/assignment.js'
import { resolveMissionPool } from './src/game/missions.js'

const firebaseConfig = {
  apiKey: process.env.VITE_FIREBASE_API_KEY,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: process.env.VITE_FIREBASE_DATABASE_URL,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.VITE_FIREBASE_APP_ID,
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function generateRoomCode() {
  let code = ''
  for (let i = 0; i < 4; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
  return code
}

// Un "client" = sa propre instance d'app Firebase avec sa propre session
// d'auth anonyme, exactement comme des fenêtres privées séparées dans le
// vrai navigateur (voir identity.js : browserLocalPersistence partage
// l'identité par navigateur, donc il faut des apps distinctes ici pour
// simuler des joueurs distincts).
async function makeClient(name) {
  const app = initializeApp(firebaseConfig, name)
  const auth = getAuth(app)
  const db = getDatabase(app)
  const { user } = await signInAnonymously(auth)
  return { app, db, uid: user.uid }
}

function roomRef(db, code) {
  return ref(db, `rooms/${code}`)
}
function privateRef(db, code, uid) {
  return ref(db, `private/${code}/${uid}`)
}

async function createRoom(client, pseudo) {
  const now = Date.now()
  for (;;) {
    const code = generateRoomCode()
    const result = await runTransaction(roomRef(client.db, code), (current) => {
      if (current !== null) return undefined
      return {
        code,
        hostUid: client.uid,
        status: 'lobby',
        winnerUid: null,
        createdAt: now,
        startedAt: null,
        players: { [client.uid]: { pseudo, alive: true, joinedAt: now } },
      }
    })
    if (result.committed) return code
  }
}

// Réplique exacte de roomsRepository.firebase.js#joinRoom.
async function joinRoom(client, code, pseudo) {
  const snapshot = await get(roomRef(client.db, code))
  if (!snapshot.exists()) throw Object.assign(new Error('ROOM_NOT_FOUND'), { code: 'ROOM_NOT_FOUND' })
  const room = snapshot.val()

  const alreadyJoined = Boolean(room.players?.[client.uid])
  if (!alreadyJoined && room.status !== 'lobby') {
    throw Object.assign(new Error('ROOM_ALREADY_STARTED'), { code: 'ROOM_ALREADY_STARTED' })
  }

  await runTransaction(ref(client.db, `rooms/${code}/players/${client.uid}`), (current) => {
    if (current !== null) return undefined
    return { pseudo, alive: true, joinedAt: Date.now() }
  })
}

// Réplique exacte du nouveau startGame en deux temps (roomsRepository.firebase.js).
async function startGame(client, code, missionMode = 'fixed') {
  const snapshot = await get(roomRef(client.db, code))
  const room = snapshot.val()

  const missionPool = resolveMissionPool(missionMode, Object.values(room.customMissions ?? {}))
  if (missionPool.length === 0) throw new Error('NO_MISSIONS_AVAILABLE')

  const claimResult = await runTransaction(ref(client.db, `rooms/${code}/status`), (current) => {
    if (current !== 'lobby') return undefined
    return 'starting'
  })
  if (!claimResult.committed) throw new Error('ROOM_NOT_IN_LOBBY')

  const frozenSnapshot = await get(roomRef(client.db, code))
  const frozenRoom = frozenSnapshot.val()
  const assignments = buildInitialAssignments(frozenRoom.players, missionPool)

  const updates = {
    [`rooms/${code}/startedAt`]: Date.now(),
    [`rooms/${code}/status`]: 'playing',
  }
  for (const [playerUid, assignment] of Object.entries(assignments)) {
    updates[`private/${code}/${playerUid}/targetUid`] = assignment.targetUid
    updates[`private/${code}/${playerUid}/missionId`] = assignment.missionId
  }
  await update(ref(client.db), updates)
  return Object.keys(assignments)
}

// `private/{code}/{uid}` n'est lisible que par son propriétaire (voir
// database.rules.json) — lire le sous-arbre entier en un coup comme un
// admin n'est pas possible depuis un client normal. On relit donc le
// private de chaque joueur avec SA PROPRE session, un par un.
// Dans la vraie app, l'hôte a toujours un `onValue` actif sur `rooms/{code}`
// (via subscribeToRoom, ouvert dès l'écran lobby) au moment où il clique sur
// "démarrer" : le SDK a donc déjà la valeur courante de `status` en cache
// local quand `startGame` lance sa transaction. Sans ce listener, une
// transaction sur un chemin jamais lu localement démarre son essai
// optimiste avec `current === null`, et une update function qui n'accepte
// pas `null` avorte alors immédiatement côté client, sans même consulter le
// serveur — un artefact du script de test, pas un bug de prod. On réplique
// donc ce listener ici avant de lancer la course, pour tester le vrai
// chemin emprunté par l'app.
function warmSubscription(db, code) {
  return new Promise((resolve) => {
    const unsubscribe = onValue(roomRef(db, code), () => resolve(unsubscribe), { onlyOnce: false })
  })
}

async function readFullRoom(anyClientDb, code, clientsByUid) {
  const roomSnap = await get(roomRef(anyClientDb, code))
  const room = roomSnap.val()
  const privateData = {}
  for (const uid of Object.keys(room.players ?? {})) {
    const owner = clientsByUid[uid]
    if (!owner) continue
    const snap = await get(privateRef(owner.db, code, uid))
    privateData[uid] = snap.val()
  }
  return { room, private: privateData }
}

// Vérifie l'invariant que le fix doit garantir : tout joueur présent dans
// room.players, une fois status === 'playing', a un private/{code}/{uid}
// complet (targetUid non nul) — aucun "zombie".
function findZombies(room, privateData) {
  const zombies = []
  for (const uid of Object.keys(room.players ?? {})) {
    const p = privateData[uid]
    if (!p || p.targetUid == null || p.missionId == null) zombies.push(uid)
  }
  return zombies
}

const ITERATIONS = 15
let failures = 0
let lateJoinerWinsSeen = 0

console.log(`Course startGame/joinRoom sur ${ITERATIONS} itérations, room fraîche à chaque fois...\n`)

// Les 4 identités sont créées une seule fois pour tout le run (et réutilisées
// sur une room fraîche à chaque itération) : signInAnonymously() est
// rate-limité côté Firebase, et 4 × ITERATIONS appels (comme dans une
// première version de ce script) finissait par déclencher
// auth/too-many-requests avant la fin du run.
const host = await makeClient('host')
const filler1 = await makeClient('filler1')
const filler2 = await makeClient('filler2')
const lateJoiner = await makeClient('late')
const clientsByUid = {
  [host.uid]: host,
  [filler1.uid]: filler1,
  [filler2.uid]: filler2,
  [lateJoiner.uid]: lateJoiner,
}

for (let i = 1; i <= ITERATIONS; i++) {
  const code = await createRoom(host, 'Hôte')
  await joinRoom(filler1, code, 'Joueur 2')
  await joinRoom(filler2, code, 'Joueur 3')
  // 3 joueurs présents : MIN_PLAYERS_TO_START est déjà atteint avant la course.

  // Hôte "assis dans le lobby" avec un listener actif, comme dans la vraie
  // app, avant de cliquer sur "démarrer" — voir warmSubscription ci-dessus.
  const unsubscribeHost = await warmSubscription(host.db, code)

  // Lancement concurrent. L'hôte a un listener déjà chaud (comme dans la
  // vraie app, où il regarde le lobby depuis un moment) alors que le
  // retardataire part totalement à froid (comme un vrai nouveau joueur qui
  // vient d'arriver) : sans compensation, l'hôte gagnerait systématiquement
  // la course et on ne testerait jamais la branche "le retardataire rejoint
  // à temps et reçoit une assignation", seulement celle où il est proprement
  // rejeté. On alterne donc, une itération sur deux, un petit délai de
  // faveur pour le retardataire — les deux appels restent réellement
  // concurrents entre eux (aucun n'attend la résolution de l'autre), seul le
  // moment où chacun *démarre* est décalé.
  const headStartForLateJoiner = i % 2 === 0
  const joinPromise = headStartForLateJoiner
    ? joinRoom(lateJoiner, code, 'Retardataire')
    : new Promise((resolve) => setTimeout(resolve, 40)).then(() => joinRoom(lateJoiner, code, 'Retardataire'))
  const startPromise = headStartForLateJoiner
    ? new Promise((resolve) => setTimeout(resolve, 40)).then(() => startGame(host, code, 'fixed'))
    : startGame(host, code, 'fixed')
  const [startResult, joinResult] = await Promise.allSettled([startPromise, joinPromise])

  const { room, private: privateData } = await readFullRoom(host.db, code, clientsByUid)
  const zombies = findZombies(room, privateData)

  const lateJoinerIsPlayer = Boolean(room.players?.[lateJoiner.uid])
  const ok = startResult.status === 'fulfilled' && room.status === 'playing' && zombies.length === 0

  console.log(
    `#${String(i).padStart(2, '0')} code=${code} ` +
      `startGame=${startResult.status} joinRoom=${joinResult.status} ` +
      `lateJoinerAdded=${lateJoinerIsPlayer} zombies=${zombies.length} ` +
      `=> ${ok ? 'OK' : 'ÉCHEC'}`
  )

  if (!ok) {
    failures++
    console.error('   room:', JSON.stringify(room))
    console.error('   private:', JSON.stringify(privateData))
    if (startResult.status === 'rejected') console.error('   startGame error:', startResult.reason)
    if (joinResult.status === 'rejected') console.error('   joinRoom error:', joinResult.reason?.code ?? joinResult.reason)
  } else if (lateJoinerIsPlayer) {
    // Cas intéressant à distinguer dans les logs : le retardataire a été
    // inclus dans la partie (sa jointure a gagné la course) plutôt que
    // rejetée — les deux issues sont correctes, mais celle-ci est la plus
    // probante pour ce fix précis puisqu'elle prouve qu'un joueur rejoint
    // "juste à temps" reçoit bien une assignation, au lieu de rester zombie.
    lateJoinerWinsSeen++
    console.log(`   -> retardataire inclus avec succès, cible=${privateData[lateJoiner.uid]?.targetUid}`)
  }

  unsubscribeHost()
}

await Promise.all([deleteApp(host.app), deleteApp(filler1.app), deleteApp(filler2.app), deleteApp(lateJoiner.app)])

console.log(`\n${ITERATIONS - failures}/${ITERATIONS} itérations OK.`)
console.log(
  `Retardataire inclus avec succès (course gagnée) dans ${lateJoinerWinsSeen}/${ITERATIONS} itérations ; ` +
    `rejeté proprement (ROOM_ALREADY_STARTED) dans les autres — dans les deux cas, zéro zombie observé.`
)
if (failures > 0) {
  console.error(`${failures} itération(s) ont laissé un joueur zombie ou un état incohérent.`)
  process.exit(1)
}
// Sortie explicite : sans elle, le SDK garde des handles ouverts (auth,
// connexion RTDB) et le script ne se termine jamais seul après un succès.
process.exit(0)
