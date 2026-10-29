import { getPlayerUid } from '../identity/identity.js'
import { subscribeToRoom, subscribeToConnection, subscribeToServerTimeOffset, isKickedFrom } from '../data/index.js'
import { isRoomExpired, roomExpiresAt } from '../game/retention.js'
import { isRoutableRoomCode } from '../game/lobby.js'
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
import { renderMessageScreen } from './messageScreen.js'
import { watchConnection } from './connectionBanner.js'

// Élément à focus en priorité quand la vue *change* pour arriver dans cet
// état (sinon on retombe sur le h1 de l'écran). Uniquement pour les états
// où un élément précis mérite l'attention immédiate du joueur.
const FOCUS_TARGET_BY_STATE = {
  'awaiting-confirmation': '#confirm-kill-btn',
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

// États qu'une room gelée (plus de 30 jours, game/retention.js) affiche en
// lecture seule, avec la carte « Partie archivée ». Le gel compte comme un
// changement d'état ('lobby:archived'…) : il ferme les boîtes ouvertes (plus
// aucune action ne passerait) et met le focus sur le nouveau titre.
const ARCHIVABLE_STATES = new Set(['lobby', 'playing', 'awaiting-confirmation', 'dead'])

// setTimeout plafonne à 2^31 - 1 ms (environ 24,8 jours) : au-delà, le délai
// déborde et le minuteur part tout de suite. Une room plus lointaine de son
// gel est re-planifiée à chaque mise à jour, et au plus tard à ce plafond.
const MAX_TIMER_MS = 2 ** 31 - 1

/**
 * Monte l'écran "room" : s'abonne en live à la room et redélègue au
 * sous-écran adapté selon deriveViewState(room, uid). Retourne une fonction
 * de nettoyage à appeler quand on quitte la route (désabonnement).
 */
/**
 * `returningFromRules` : on revient de « Comment jouer », ouvert depuis le
 * lobby de cette même room (main.js le sait par la route précédente).
 */
export function renderRoomScreen(container, code, { returningFromRules = false } = {}) {
  // Appelé une fois par entrée dans une room (main.js recrée l'écran à
  // chaque hashchange vers #/room/:code, y compris d'une room vers une
  // autre) : c'est le point naturel pour repartir d'un état local propre,
  // ici l'état de module de lobbyView.js (mode de mission, brouillon,
  // erreurs) et le message d'erreur de gameView.js, qui sinon survivraient
  // à un changement de room dans le même onglet.
  // Retour depuis « Comment jouer » : le mode choisi et la mission en cours
  // de frappe sont gardés (voir resetLobbyState). Tout autre retour repart
  // de zéro.
  resetLobbyState({ keepDrafts: returningFromRules })
  resetGameViewState()

  // Code hors format (lien abîmé, ou caractères qu'une clé RTDB refuse,
  // comme « . » ou « # », qui feraient lever ref()) : même écran qu'un code
  // inconnu, sans rien demander à Firebase. Les anciens codes à 4
  // caractères passent : leurs membres gardent l'accès à leur room (fin de
  // partie, résumé), seules les inscriptions exigent le format à 6.
  if (!isRoutableRoomCode(code)) {
    renderAccessLost(container, code, { wasInRoom: false, kicked: false })
    return () => {}
  }

  let unsubscribe = null
  let stopConnectionWatch = null
  let stopServerOffset = null
  let expiryTimer = null
  // Heure du serveur (décalage mesuré par le SDK) : le gel des 30 jours est
  // jugé par les règles avec `now`, pas avec l'horloge du téléphone.
  let serverOffset = 0
  // Dernière room reçue (undefined avant la première), re-rendue quand elle
  // franchit ses 30 jours sans qu'aucune donnée ne change.
  let latestRoom
  let latestExpired = false
  let latestUid = null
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
        // Bandeau de connexion tant que la room est affichée : c'est son
        // listener qui ouvre la connexion, donc le seul endroit où son état
        // a un sens (l'accueil ne se connecte pas à la base).
        if (!stopConnectionWatch) stopConnectionWatch = watchConnection(subscribeToConnection)
        latestUid = uid
        if (!stopServerOffset) {
          stopServerOffset = subscribeToServerTimeOffset((offset) => {
            serverOffset = offset
            if (latestRoom === undefined || cancelled || previousState === 'unavailable') return
            // Re-mesuré à chaque (re)connexion : on ne re-rend que si l'état
            // de gel bascule, sinon on ne fait que recaler le minuteur.
            if (latestRoom && isRoomExpired(latestRoom, Date.now() + offset) !== latestExpired) renderRoom(latestRoom)
            else scheduleExpiry(latestRoom)
          })
        }
        unsubscribe = subscribeToRoom(
          code,
          (room) => renderRoom(room),
          () => {
            // Lecture refusée : ce joueur n'est pas (ou plus) membre. Le
            // listener est déjà annulé par le SDK ; on coupe aussi celui de
            // private/ pour ne rien laisser tourner.
            if (cancelled) return
            if (unsubscribe) unsubscribe()
            unsubscribe = null
            clearTimeout(expiryTimer)
            if (stopConnectionWatch) stopConnectionWatch()
            stopConnectionWatch = null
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
                if (cancelled || !kicked || !container.querySelector('#message-screen')) return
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

  // Rend la room avec son état de gel (`room.expired`), puis programme un
  // nouveau rendu à l'instant où elle passera ses 30 jours : sans ça, une
  // partie ouverte à l'écran à ce moment-là garderait ses boutons, et chaque
  // geste échouerait (ROOM_EXPIRED) sans que l'écran l'annonce.
  function renderRoom(room) {
    latestRoom = room
    const expired = room ? isRoomExpired(room, Date.now() + serverOffset) : false
    latestExpired = expired
    scheduleExpiry(room)
    previousState = renderForState(container, room ? { ...room, expired } : room, latestUid, code, previousState)
  }

  function scheduleExpiry(room) {
    clearTimeout(expiryTimer)
    const now = Date.now() + serverOffset
    if (!room || isRoomExpired(room, now)) return
    const delay = Math.min(roomExpiresAt(room) - now + 50, MAX_TIMER_MS)
    expiryTimer = setTimeout(() => {
      if (!cancelled && latestRoom === room) renderRoom(room)
    }, delay)
  }

  mount()

  return () => {
    cancelled = true
    clearTimeout(expiryTimer)
    if (unsubscribe) unsubscribe()
    if (stopConnectionWatch) stopConnectionWatch()
    if (stopServerOffset) stopServerOffset()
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
  if (kicked) {
    renderMessageScreen(container, {
      title: 'Retiré de la partie',
      message: 'L’hôte t’a retiré de cette partie.',
    })
  } else if (wasInRoom) {
    renderMessageScreen(container, {
      title: 'Hors de la partie',
      message: 'Tu ne fais plus partie de cette partie (tu l’as peut-être quittée depuis un autre onglet).',
    })
  } else {
    renderMessageScreen(container, {
      title: 'Partie inaccessible',
      message: `Code invalide, partie déjà lancée ou expirée (${readableCode(code)}). Vérifie le code auprès de la personne qui a créé la partie.`,
    })
  }
}

// Le code tel que le joueur l'a tapé ou reçu : le fragment d'URL arrive
// encodé (« A%23B » pour « A#B »).
function readableCode(code) {
  try {
    return decodeURIComponent(code)
  } catch {
    return code
  }
}

function renderIdentityError(container, err, onRetry) {
  console.error('getPlayerUid() a échoué :', err)
  renderMessageScreen(container, {
    title: 'Connexion impossible',
    message: 'Impossible de vérifier ton identité de joueur. Vérifie ta connexion, puis réessaie.',
    retry: { label: 'Réessayer', onClick: onRetry },
  })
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
  const baseState = deriveViewState(room, uid)
  // Une room gelée change la clé d'état (voir ARCHIVABLE_STATES) sans
  // changer d'écran : c'est cette clé que roomScreen garde d'un rendu à
  // l'autre, et qu'il compare.
  const state = room?.expired && ARCHIVABLE_STATES.has(baseState) ? `${baseState}:archived` : baseState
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

  switch (baseState) {
    case 'not-found':
      // Room purgée, ou joueur absent de la liste d'une partie lancée.
      // Focus géré plus bas, comme pour les autres états : seulement au
      // changement d'état, sinon rendu à l'élément qui l'avait.
      renderMessageScreen(container, {
        title: 'Partie introuvable',
        message: `Cette partie (${code}) n’existe plus, ou tu n’en fais pas partie.`,
        focus: false,
      })
      break
    case 'lobby':
      renderLobbyView(container, { room, uid })
      break
    case 'playing':
    case 'awaiting-confirmation':
      renderGameView(container, { room, uid })
      break
    case 'dead':
      renderDeadView(container, { room })
      break
    case 'finished':
      renderFinishedView(container, { room, uid })
      break
  }

  syncDocumentTitle(container)

  if (stateChanged) {
    focusScreen(container, FOCUS_TARGET_BY_STATE[state])
  } else {
    restoreFocus(container, focused)
  }

  return state
}
