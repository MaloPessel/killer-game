import { getPlayerUid } from '../identity/identity.js'
import { subscribeToRoom, isKickedFrom } from '../data/index.js'
import { deriveViewState } from '../game/deriveViewState.js'
import { renderLobbyView, resetLobbyState, isLeavingRoom } from './lobbyView.js'
import { renderGameView, resetGameViewState } from './gameView.js'
import { renderDeadView } from './deadView.js'
import { renderFinishedView } from './finishedView.js'
import { focusScreen, restoreFocus, captureFocusedId } from './screenFocus.js'
import { closeConfirmDialog } from '../components/confirmDialog.js'
import { setStatusAnnouncement } from './statusAnnouncer.js'
import { syncDocumentTitle } from './documentTitle.js'
import { navigate } from '../router.js'

// Élément à focus en priorité quand la vue *change* pour arriver dans cet
// état (sinon on retombe sur le h1 de l'écran). Uniquement pour les états
// où un élément précis mérite l'attention immédiate du joueur.
const FOCUS_TARGET_BY_STATE = {
  'awaiting-confirmation': '#confirm-kill-btn',
  'not-found': '#room-not-found',
}

// Écran qui ouvre les boîtes de confirmation, par état. Une boîte reste
// ouverte tant que l'écran qui l'a ouverte reste affiché, même si l'état
// change à l'intérieur de cet écran (playing <-> awaiting-confirmation :
// gameView ferme lui-même ses boîtes devenues sans objet). Elle est fermée
// dès qu'on change d'écran, ou sur un écran qui n'en ouvre aucune.
const DIALOG_OWNER_BY_STATE = {
  lobby: 'lobby',
  playing: 'game',
  'awaiting-confirmation': 'game',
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
  // ici l'état de module de lobbyView.js (mode de mission, brouillon,
  // erreurs) et le message d'erreur de gameView.js, qui sinon survivraient
  // à un changement de room dans le même onglet.
  resetLobbyState()
  resetGameViewState()

  let unsubscribe = null
  let cancelled = false
  // null au départ : le premier état reçu (lobby/playing/...) est donc
  // toujours traité comme une transition et prend le focus une fois.
  let previousState = null

  // Extrait en fonction (plutôt qu'un simple .then() au niveau du module)
  // pour pouvoir la relancer depuis le bouton "Réessayer" de l'état d'erreur
  // ci-dessous, sans dupliquer la logique de montage.
  function mount() {
    container.innerHTML = `<section id="room-loading" role="status"><p>Chargement…</p></section>`
    syncDocumentTitle(container, 'Chargement…')

    getPlayerUid()
      .then((uid) => {
        if (cancelled) return
        unsubscribe = subscribeToRoom(
          code,
          (room) => {
            previousState = renderForState(container, room, uid, code, previousState)
          },
          () => {
            // Lecture refusée : ce joueur n'est pas (ou plus) membre. Le
            // listener est déjà annulé par le SDK ; on coupe aussi celui de
            // private/ pour ne rien laisser tourner.
            if (cancelled) return
            if (unsubscribe) unsubscribe()
            unsubscribe = null
            if (isLeavingRoom()) {
              navigate('/')
              return
            }
            const wasInRoom = previousState !== null && previousState !== 'not-found'
            previousState = 'unavailable'
            // Rendu immédiat, sans cause : le lobby périmé ne doit pas rester
            // affiché, ni cliquable, le temps d'une lecture (qui peut traîner
            // hors ligne). Puis précisé si le joueur a été expulsé : seul lui
            // peut lire son entrée de kicked/. Sans réponse, le message reste
            // sans cause.
            renderAccessLost(container, code, { wasInRoom, kicked: false })
            isKickedFrom({ code, uid })
              .catch(() => false)
              .then((kicked) => {
                if (cancelled || !kicked || !container.querySelector('#room-unavailable')) return
                renderAccessLost(container, code, { wasInRoom, kicked })
              })
          },
        )
      })
      .catch((err) => {
        // Sans ce .catch, un signInAnonymously en échec (hors ligne, quota,
        // Anonymous Auth désactivée) laissait l'écran bloqué indéfiniment
        // sur "Chargement…", avec seulement un rejet de promesse silencieux
        // en console — aucune indication à l'utilisateur, aucun moyen de
        // s'en sortir sans recharger la page à l'aveugle.
        if (cancelled) return
        renderIdentityError(container, err, mount)
      })
  }

  mount()

  return () => {
    cancelled = true
    if (unsubscribe) unsubscribe()
  }
}

// Un non-membre ne peut rien lire de la room : code faux, partie déjà
// lancée et room qui ne le concerne pas donnent le même écran. Seule
// l'expulsion se distingue, grâce à ce que le joueur peut lire à son propre
// nom (kicked/{uid}). Un joueur qui était dans la room sans en avoir été
// expulsé l'a très probablement quittée depuis un autre onglet (tous les
// onglets d'un navigateur partagent la même identité), mais une lecture de
// kicked/ ratée donnerait le même résultat : le message ne l'affirme pas.
// Une room purgée, elle, arrive en null, pas en refus.
function renderAccessLost(container, code, { wasInRoom, kicked }) {
  closeConfirmDialog()
  setStatusAnnouncement('')
  const message = kicked
    ? 'L’hôte t’a retiré de cette partie.'
    : wasInRoom
      ? 'Tu ne fais plus partie de cette partie (tu l’as peut-être quittée depuis un autre onglet).'
      : `Code invalide ou partie déjà lancée (${escapeHtml(code)}).`
  container.innerHTML = `
    <section>
      <p id="room-unavailable" role="alert" tabindex="-1">${message}</p>
      <a href="#/" class="cta-link">Retour à l’accueil</a>
    </section>
  `
  syncDocumentTitle(container, kicked ? 'Retiré de la partie' : wasInRoom ? 'Hors de la partie' : 'Partie inaccessible')
  focusScreen(container, '#room-unavailable')
}

function renderIdentityError(container, err, onRetry) {
  container.innerHTML = `
    <section>
      <p id="identity-error" role="alert" tabindex="-1">
        Impossible de vérifier ton identité de joueur. Vérifie ta connexion et réessaie.
      </p>
      <button id="identity-retry-btn">Réessayer</button>
      <a href="#/" class="cta-link">Retour à l’accueil</a>
    </section>
  `
  syncDocumentTitle(container, 'Erreur de connexion')
  console.error('getPlayerUid() a échoué :', err)
  focusScreen(container, '#identity-error')
  container.querySelector('#identity-retry-btn').addEventListener('click', onRetry)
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

  // Les boîtes de confirmation sont ouvertes depuis gameView ou lobbyView,
  // qui les ferment eux-mêmes quand leur objet disparaît (claim retiré,
  // joueur parti). Mais si l'écran qui l'a ouverte n'est plus rendu du tout
  // (écran de mort, de fin, ou partie lancée sous une boîte du lobby), cette
  // fermeture n'a jamais lieu : c'est le cas quand la disparition du claim et le changement
  // d'écran arrivent dans un même événement (reconnexion après une coupure,
  // mort confirmée depuis un autre onglet). Vérifié en live : sans ceci, la
  // boîte reste ouverte, modale, par-dessus l'écran suivant. Fermée AVANT le
  // rendu, pour que la prise de focus de cet écran ne soit pas bloquée par
  // la modale. No-op si rien n'est ouvert. Même raison pour la région live
  // de l'avis de refus (statusAnnouncer.js) : seul gameView la tient à jour,
  // elle garderait sinon un texte périmé, lisible au lecteur d'écran.
  const dialogOwner = DIALOG_OWNER_BY_STATE[state]
  if (!dialogOwner || dialogOwner !== DIALOG_OWNER_BY_STATE[previousState]) {
    closeConfirmDialog()
  }
  if (state !== 'playing' && state !== 'awaiting-confirmation') {
    setStatusAnnouncement('')
  }

  switch (state) {
    case 'not-found':
      container.innerHTML = `
        <section>
          <p id="room-not-found" role="alert" tabindex="-1">Room "${escapeHtml(code)}" introuvable.</p>
          <a href="#/" class="cta-link">Retour à l’accueil</a>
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

  syncDocumentTitle(container, state === 'not-found' ? 'Room introuvable' : undefined)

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
