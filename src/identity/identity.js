const STORAGE_KEY = 'killer:uid'

/**
 * Identité du joueur local, isolée par onglet (sessionStorage) plutôt que
 * partagée (localStorage), pour que plusieurs onglets du même navigateur
 * puissent simuler plusieurs joueurs distincts.
 *
 * Déclarée async dès maintenant, même si l'implémentation est synchrone,
 * pour matcher la signature de signInAnonymously() côté Firebase Auth
 * plus tard sans changer les appelants.
 */
export async function getPlayerUid() {
  let uid = sessionStorage.getItem(STORAGE_KEY)
  if (!uid) {
    uid = crypto.randomUUID()
    sessionStorage.setItem(STORAGE_KEY, uid)
  }
  return uid
}
