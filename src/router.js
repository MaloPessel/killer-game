/**
 * Routeur hash minimal : #/ (accueil), #/room/:code (room), #/regles
 * (comment jouer, avec ?room=CODE depuis un lobby) et #/mentions (mentions
 * légales et confidentialité).
 */

export function getRoute() {
  const hash = window.location.hash.slice(1) || '/'
  const roomMatch = hash.match(/^\/room\/([^/]+)$/)
  if (roomMatch) return { name: 'room', code: roomMatch[1] }
  if (hash === '/mentions') return { name: 'legal' }
  const rulesMatch = hash.match(/^\/regles(?:\?(.*))?$/)
  if (rulesMatch) return { name: 'rules', roomCode: new URLSearchParams(rulesMatch[1] ?? '').get('room') }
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
