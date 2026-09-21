const CUSTOM_EVENT = 'killer:local-change'

/**
 * Transport bas niveau générique au-dessus de localStorage : le "faux RTDB".
 * N'a aucune notion de "room" — pure brique d'infrastructure, réutilisable
 * pour n'importe quelle clé JSON.
 */

export function readJSON(key) {
  const raw = localStorage.getItem(key)
  if (raw == null) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function writeJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value))
  dispatchChange(key)
}

export function removeKey(key) {
  localStorage.removeItem(key)
  dispatchChange(key)
}

// Différé via queueMicrotask pour que les callbacks de subscribe() ne
// s'exécutent jamais de façon imbriquée dans l'appel qui a causé l'écriture
// (readRoom -> ... -> writeRoom) — même sémantique qu'un futur onValue
// Firebase, qui notifie toujours de façon asynchrone.
function dispatchChange(key) {
  queueMicrotask(() => {
    window.dispatchEvent(new CustomEvent(CUSTOM_EVENT, { detail: { key } }))
  })
}

/**
 * S'abonne aux changements d'une clé, qu'ils viennent d'un autre onglet
 * (event `storage`, qui ne se déclenche jamais dans l'onglet qui écrit)
 * ou du même onglet (CustomEvent maison, dispatché par writeJSON/removeKey).
 *
 * Le premier appel du callback est volontairement différé (pas synchrone
 * à l'abonnement) pour ne jamais laisser l'UI dépendre d'une résolution
 * immédiate — c'est ainsi que se comportera onValue() avec un vrai réseau.
 *
 * Retourne une fonction de désabonnement.
 */
export function subscribe(key, callback) {
  const notify = () => callback(readJSON(key))

  const onStorage = (event) => {
    if (event.key === key) notify()
  }
  const onCustom = (event) => {
    if (event.detail.key === key) notify()
  }

  window.addEventListener('storage', onStorage)
  window.addEventListener(CUSTOM_EVENT, onCustom)

  const timeoutId = setTimeout(notify, 0)

  return () => {
    clearTimeout(timeoutId)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(CUSTOM_EVENT, onCustom)
  }
}
