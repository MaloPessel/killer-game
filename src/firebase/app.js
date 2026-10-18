import { initializeApp } from 'firebase/app'
import { getDatabase, connectDatabaseEmulator } from 'firebase/database'
import { getAuth, connectAuthEmulator } from 'firebase/auth'

// Point d'initialisation unique du SDK Firebase : `data/roomsRepository.firebase.js`
// et `identity/identity.js` importent `db`/`auth` d'ici plutôt que d'appeler
// `initializeApp` eux-mêmes, pour ne jamais risquer une double init.
// Émulateurs locaux (`npm run emulators` + `npm run dev:emulator`), pour
// tester le vrai code sans toucher à la base de prod. Doublement verrouillé :
// la variable doit valoir '1' ET le build doit être un build de dev, donc un
// `npm run build` ne peut jamais pointer sur l'émulateur.
const useEmulator = import.meta.env.DEV && import.meta.env.VITE_FIREBASE_EMULATOR === '1'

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
export const db = getDatabase(app)
export const auth = getAuth(app)

if (useEmulator) {
  // 127.0.0.1 par défaut. Pour tester depuis un téléphone sur le réseau
  // local, mettre ici l'IP de la machine de dev (et lancer les émulateurs
  // avec `host: 0.0.0.0` dans firebase.json, le temps du test).
  const host = import.meta.env.VITE_FIREBASE_EMULATOR_HOST || '127.0.0.1'
  connectDatabaseEmulator(db, host, 9000)
  connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true })
}
