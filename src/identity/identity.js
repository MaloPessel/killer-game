import { signInAnonymously } from 'firebase/auth'
import { auth } from '../firebase/app.js'

// Session Firebase Auth mise en cache pour ne lancer signInAnonymously()
// qu'une fois par onglet, même si getPlayerUid() est appelé plusieurs fois
// avant que la première connexion n'ait fini de résoudre. Un échec n'est en
// revanche jamais mis en cache durablement (voir plus bas) : sinon une
// coupure réseau au tout premier appel condamnerait l'identité du joueur
// pour le reste de la session de l'onglet, sans plus jamais retenter.
let signInPromise = null

/**
 * Identité du joueur, persistée au niveau du navigateur (browserLocalPersistence,
 * portée par localStorage) plutôt que par onglet — une vraie partie dure
 * plusieurs jours, et un joueur doit retrouver son identité (donc sa
 * cible/mission privées) après avoir fermé puis rouvert l'app, pas
 * seulement après un simple rechargement de page.
 *
 * Conséquence assumée : plusieurs onglets du même navigateur partagent
 * maintenant la même identité (localStorage n'est pas isolé par onglet,
 * contrairement à sessionStorage/browserSessionPersistence utilisés avant
 * ce changement) — voir NOTES.md pour l'impact sur le workflow de test
 * multi-onglets.
 */
export async function getPlayerUid() {
  if (!signInPromise) {
    // La persistance (localStorage, puis IndexedDB pour migrer les anciennes
    // sessions) est fixée une fois pour toutes par initializeAuth dans
    // src/firebase/app.js : la redéfinir ici pourrait défaire ce réglage.
    signInPromise = signInAnonymously(auth)
      .catch((err) => {
        // Ne jamais laisser une tentative ratée figée en cache : le prochain
        // appelant doit relancer un vrai signInAnonymously(), pas ré-attendre
        // indéfiniment la même promesse déjà rejetée.
        signInPromise = null
        throw err
      })
  }
  const { user } = await signInPromise
  return user.uid
}
