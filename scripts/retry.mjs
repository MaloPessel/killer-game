// Nouvelle tentative pour les appels réseau de scripts/purge-rooms.mjs.
//
// La CLI firebase ne réessaie pas quand fetch lui-même échoue (connexion
// coupée, délai dépassé, DNS) : un seul raté réseau faisait échouer toute la
// purge. Seules ces erreurs passagères sont réessayées ; une vraie erreur
// (index manquant, permission refusée) s'arrête tout de suite.

const TRANSIENT = /Failed to make request|Timeout reached|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|socket hang up|fetch failed|UND_ERR/i

export function isTransientNetworkError(message) {
  return TRANSIENT.test(String(message ?? ''))
}

/**
 * Appelle `attempt()` jusqu'à `delaysMs.length + 1` fois. `attempt` rend
 * `{ ok: true, value }` ou `{ ok: false, message }`. Entre deux essais :
 * `onRetry(message, n)` puis une pause. Rend le dernier résultat.
 */
export async function withRetry(attempt, { delaysMs = [1000, 3000], onRetry = () => {}, sleep } = {}) {
  const wait = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  let result = await attempt()
  for (let i = 0; !result.ok && i < delaysMs.length && isTransientNetworkError(result.message); i++) {
    onRetry(result.message, i + 2)
    await wait(delaysMs[i])
    result = await attempt()
  }
  return result
}
