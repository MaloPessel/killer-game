import { initializeApp } from 'firebase/app'
import { getDatabase, connectDatabaseEmulator, forceLongPolling } from 'firebase/database'
import { initializeAuth, browserLocalPersistence, indexedDBLocalPersistence, connectAuthEmulator } from 'firebase/auth'
import { startAppCheck } from './appCheck.js'

// Point d'initialisation unique du SDK Firebase : `data/roomsRepository.firebase.js`
// et `identity/identity.js` importent `db`/`auth` d'ici plutôt que d'appeler
// `initializeApp` eux-mêmes, pour ne jamais risquer une double init.
// Émulateurs locaux (`npm run emulators` + `npm run dev:emulator`), pour
// tester le vrai code sans toucher à la base de prod. Doublement verrouillé :
// la variable doit valoir '1' ET le build doit être un build de dev ou le
// build de test explicite (`--mode e2e`, ci-dessous). Un `npm run build`
// ordinaire, en mode 'production', ne peut jamais pointer sur l'émulateur.
//
// Le mode 'e2e' (`vite build --mode e2e`, tests/e2e/csp.e2e.mjs) compile aussi
// ce branchement : la CSP de public/_headers ne se vérifie que sur un vrai
// build (en dev, Vite injecte ses styles en ligne). Un `npm run build`
// ordinaire est en mode 'production' et ne le contient jamais.
const testBuild = import.meta.env.MODE === 'e2e'
const useEmulator = (import.meta.env.DEV || testBuild) && import.meta.env.VITE_FIREBASE_EMULATOR === '1'

// Build de test uniquement : `?transport=long-polling` force le repli en
// long-polling du SDK (scripts JSONP et iframe), pour vérifier que la CSP
// l'autorise aussi. Avant getDatabase, qui ouvre la connexion.
if (testBuild && typeof location !== 'undefined' && new URLSearchParams(location.search).get('transport') === 'long-polling') {
  forceLongPolling()
}

// En mode émulateur, la config ne doit rien à la prod : projet `demo-*`
// (firebase-tools n'appelle alors aucune API réelle, et l'émulateur charge
// database.rules.json dans `demo-killer-default-rtdb`, l'espace de noms que
// vise cette URL). L'app porte aussi un autre nom, parce que l'auth persiste
// l'utilisateur sous une clé qui en dépend : sans ça, basculer d'un mode à
// l'autre sur la même origine réutiliserait l'identité de l'autre mode, et
// un rafraîchissement de jeton raté déconnecterait le vrai joueur de prod.
const EMULATOR_PROJECT_ID = 'demo-killer'
const emulatorConfig = {
  apiKey: 'demo-api-key',
  authDomain: `${EMULATOR_PROJECT_ID}.firebaseapp.com`,
  databaseURL: `https://${EMULATOR_PROJECT_ID}-default-rtdb.firebaseio.com`,
  projectId: EMULATOR_PROJECT_ID,
  // Factice : seul App Check s'en sert (URL d'échange du jeton), et les
  // scénarios navigateur qui l'activent interceptent cet appel.
  appId: '1:000000000000:web:0000000000000000',
}

const firebaseConfig = useEmulator ? emulatorConfig : {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

// VITE_FIREBASE_EMULATOR_INSTANCE (tests d'intégration uniquement) : un nom
// d'app par serveur Vite, pour faire jouer plusieurs vrais joueurs, chacun
// avec sa propre identité et sa propre connexion, dans un même processus
// (voir tests/integration/harness.mjs). Le registre des apps Firebase est
// partagé par tout le processus, d'où un nom distinct par joueur.
const emulatorAppName = import.meta.env.VITE_FIREBASE_EMULATOR_INSTANCE
  ? `emulator-${import.meta.env.VITE_FIREBASE_EMULATOR_INSTANCE}`
  : 'emulator'
export const app = useEmulator ? initializeApp(firebaseConfig, emulatorAppName) : initializeApp(firebaseConfig)
// Avant Auth et Realtime Database (voir appCheck.js). Sans effet sans
// VITE_RECAPTCHA_SITE_KEY, ni avec les émulateurs hors scénarios navigateur.
export const appCheck = startAppCheck(app, { emulator: useEmulator })
export const db = getDatabase(app)
// initializeAuth plutôt que getAuth : getAuth branche aussi le module de
// connexion par popup/redirection, que le SDK initialise d'office sur mobile,
// Safari et iOS, en chargeant un script de apis.google.com et une iframe
// <authDomain>/__/auth/iframe. Avec l'auth anonyme seule, ces chargements ne
// servent à rien, et la CSP (public/_headers) devrait sinon les autoriser.
//
// Persistance : localStorage d'abord (identité partagée par les onglets et
// conservée d'une visite à l'autre, voir identity.js), puis IndexedDB. Ce
// second choix n'est pas un repli de confort : getAuth, utilisé jusqu'au lot
// 5, rangeait la session dans IndexedDB à chaque chargement de page. Sans le
// déclarer ici, le SDK ne la retrouverait pas, et un joueur dont la session
// y est restée recevrait un nouvel uid, donc perdrait l'accès à sa partie.
// Listée en second, elle est relue puis migrée vers localStorage. Sous Node
// (tests), aucune des deux n'existe et le SDK garde la session en mémoire.
export const auth = initializeAuth(app, { persistence: [browserLocalPersistence, indexedDBLocalPersistence] })

if (useEmulator) {
  // 127.0.0.1 par défaut. Pour tester depuis un téléphone sur le réseau
  // local, mettre ici l'IP de la machine de dev (et lancer les émulateurs
  // avec `host: 0.0.0.0` dans firebase.json, le temps du test).
  const host = import.meta.env.VITE_FIREBASE_EMULATOR_HOST || '127.0.0.1'
  connectDatabaseEmulator(db, host, 9000)
  connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true })
}
