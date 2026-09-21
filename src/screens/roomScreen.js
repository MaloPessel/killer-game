import { getPlayerUid } from '../identity/identity.js'
import { subscribeToRoom } from '../data/index.js'
import { deriveViewState } from '../game/deriveViewState.js'
import { renderLobbyView } from './lobbyView.js'

/**
 * Monte l'écran "room" : s'abonne en live à la room et redélègue au
 * sous-écran adapté selon deriveViewState(room, uid). Retourne une fonction
 * de nettoyage à appeler quand on quitte la route (désabonnement).
 */
export function renderRoomScreen(container, code) {
  let unsubscribe = null
  let cancelled = false

  container.innerHTML = `<section id="room-loading"><p>Chargement…</p></section>`

  getPlayerUid().then((uid) => {
    if (cancelled) return
    unsubscribe = subscribeToRoom(code, (room) => {
      renderForState(container, room, uid, code)
    })
  })

  return () => {
    cancelled = true
    if (unsubscribe) unsubscribe()
  }
}

function renderForState(container, room, uid, code) {
  const state = deriveViewState(room, uid)

  switch (state) {
    case 'not-found':
      container.innerHTML = `
        <section>
          <p>Room "${code}" introuvable.</p>
          <a href="#/">Retour à l'accueil</a>
        </section>
      `
      break
    case 'lobby':
      renderLobbyView(container, { room, uid })
      break
    case 'playing':
    case 'awaiting-confirmation':
      container.innerHTML = `<section><p>Partie en cours — l'écran de jeu arrive au Lot 3.</p></section>`
      break
    case 'dead':
      container.innerHTML = `<section><p>Tu es éliminé — arrive au Lot 4.</p></section>`
      break
    case 'finished':
      container.innerHTML = `<section><p>Partie terminée — arrive au Lot 4.</p></section>`
      break
  }
}
