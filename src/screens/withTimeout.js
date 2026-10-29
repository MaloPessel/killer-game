/**
 * Fait échouer explicitement une promesse qui traîne trop longtemps plutôt
 * que d'attendre indéfiniment, sans rien connaître de ce qu'elle représente
 * (Firebase ou autre). La promesse d'origine continue sa course : RTDB n'a
 * aucun moyen d'annuler une écriture déjà envoyée, seule l'attente s'arrête.
 * Partagé par gameView.js et lobbyView.js, dont les boîtes de confirmation
 * bloquent Annuler tant qu'une action est en vol.
 */
export function withTimeout(promise, ms, timeoutMessage) {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), ms)
    promise.then(
      (value) => {
        clearTimeout(timeoutId)
        resolve(value)
      },
      (err) => {
        clearTimeout(timeoutId)
        reject(err)
      }
    )
  })
}
