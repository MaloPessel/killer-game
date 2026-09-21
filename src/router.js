/**
 * Routeur hash minimal, deux routes : #/ (accueil) et #/room/:code (room).
 */

export function getRoute() {
  const hash = window.location.hash.slice(1) || '/'
  const roomMatch = hash.match(/^\/room\/([^/]+)$/)
  if (roomMatch) return { name: 'room', code: roomMatch[1] }
  return { name: 'home' }
}

export function navigate(path) {
  window.location.hash = path
}

/**
 * S'abonne aux changements de route et déclenche immédiatement le callback
 * une première fois avec la route courante. Retourne une fonction de
 * désabonnement.
 */
export function onRouteChange(callback) {
  const handler = () => callback(getRoute())
  window.addEventListener('hashchange', handler)
  handler()
  return () => window.removeEventListener('hashchange', handler)
}
