import { getPlayerUid } from '../identity/identity.js'
import { subscribeToRoom } from '../data/index.js'
import { deriveViewState } from '../game/deriveViewState.js'
import { renderLobbyView, resetSelectedMissionMode } from './lobbyView.js'
import { renderGameView } from './gameView.js'
import { renderDeadView } from './deadView.js'
import { renderFinishedView } from './finishedView.js'
import { focusScreen, restoreFocus, captureFocusedId } from './screenFocus.js'

// Élément à focus en priorité quand la vue *change* pour arriver dans cet
// état (sinon on retombe sur le h1 de l'écran). Uniquement pour les états
// où un élément précis mérite l'attention immédiate du joueur.
const FOCUS_TARGET_BY_STATE = {
  'awaiting-confirmation': '#confirm-kill-btn',
  'not-found': '#room-not-found',
}

/**
 * Monte l'écran "room" : s'abonne en live à la room et redélègue au
 * sous-écran adapté selon deriveViewState(room, uid). Retourne une fonction
 * de nettoyage à appeler quand on quitte la route (désabonnement).
 */
export function renderRoomScreen(container, code) {
  // Appelé une fois par entrée dans une room (main.js recrée l'écran à
  // chaque hashchange vers #/room/:code, y compris d'une room vers une
  // autre) : c'est le point naturel pour repartir d'un état local propre,
  // ici la sélection de mode de mission de lobbyView.js, qui sinon
  // survivrait à un changement de room dans le même onglet.
  resetSelectedMissionMode()

  let unsubscribe = null
  let cancelled = false
  // null au départ : le premier état reçu (lobby/playing/...) est donc
  // toujours traité comme une transition et prend le focus une fois.
  let previousState = null

  container.innerHTML = `<section id="room-loading" role="status"><p>Chargement…</p></section>`

  getPlayerUid().then((uid) => {
    if (cancelled) return
    unsubscribe = subscribeToRoom(code, (room) => {
      previousState = renderForState(container, room, uid, code, previousState)
    })
  })

  return () => {
    cancelled = true
    if (unsubscribe) unsubscribe()
  }
}

/**
 * Rend le sous-écran pour l'état courant et gère le focus en conséquence.
 * Chaque mise à jour de room peut venir d'un autre joueur (un autre joueur
 * rejoint le lobby, une kill est déclarée ailleurs dans la chaîne...) : on
 * ne déplace le focus que quand l'état affiché à CE joueur change vraiment
 * (nouvel écran, ou élément actionnable qui vient d'apparaître comme le
 * bouton de confirmation). Si l'état ne change pas, on se contente de
 * restaurer le focus sur l'élément qui l'avait déjà, pour ne pas le voler
 * au joueur au milieu d'une interaction à cause d'une mise à jour qui ne
 * le concerne pas.
 */
function renderForState(container, room, uid, code, previousState) {
  const state = deriveViewState(room, uid)
  const stateChanged = state !== previousState
  const focused = stateChanged ? null : captureFocusedId(container)

  switch (state) {
    case 'not-found':
      container.innerHTML = `
        <section>
          <p id="room-not-found" role="alert" tabindex="-1">Room "${escapeHtml(code)}" introuvable.</p>
          <a href="#/" class="cta-link">Retour à l'accueil</a>
        </section>
      `
      break
    case 'lobby':
      renderLobbyView(container, { room, uid })
      break
    case 'playing':
    case 'awaiting-confirmation':
      renderGameView(container, { room, uid })
      break
    case 'dead':
      renderDeadView(container)
      break
    case 'finished':
      renderFinishedView(container, { room, uid })
      break
  }

  if (stateChanged) {
    focusScreen(container, FOCUS_TARGET_BY_STATE[state])
  } else {
    restoreFocus(container, focused)
  }

  return state
}

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
