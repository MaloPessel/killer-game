import { signInAnonymously, setPersistence, browserLocalPersistence } from 'firebase/auth'
import { auth } from '../firebase/app.js'

// Session Firebase Auth mise en cache pour ne lancer signInAnonymously()
// qu'une fois par onglet, même si getPlayerUid() est appelé plusieurs fois
// avant que la première connexion n'ait fini de résoudre.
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
    signInPromise = setPersistence(auth, browserLocalPersistence).then(() => signInAnonymously(auth))
  }
  const { user } = await signInPromise
  return user.uid
}
