import {
  startGame,
  addCustomMission,
  deleteCustomMission,
  leaveRoom,
  kickPlayer,
  reopenLobby,
  MIN_PLAYERS_TO_START,
  MAX_MISSION_TEXT_LENGTH,
} from '../data/index.js'
import { errorMessageFor } from '../errors/errorMessages.js'
import { setStatusAnnouncement } from './statusAnnouncer.js'
import { errorLineHtml, clearErrorLine, showErrorLine } from './errorLine.js'
import { openConfirmDialog, closeConfirmDialog } from '../components/confirmDialog.js'
import { focusScreen } from './screenFocus.js'
import { navigate } from '../router.js'
import { withTimeout } from './withTimeout.js'
import { escapeHtml } from './escapeHtml.js'

// Même délai que les boîtes de gameView.js, pour la même raison : une boîte
// en vol bloque Annuler, et le SDK met les écritures hors ligne en file sans
// jamais rejeter. Les trois actions du lobby se relancent sans risque (elles
// relisent la room et ne font rien si le joueur ou la mission a déjà
// disparu) : pas besoin de mémoriser la requête comme runDialogAction.
const LOBBY_ACTION_TIMEOUT_MS = 12000
const LOBBY_ACTION_TIMEOUT_MESSAGE =
  'Ça prend du temps… Vérifie ta connexion. Si tu fermes ou réessaies, ce changement peut quand même aboutir plus tard.'

// État du lobby tenu en dehors du DOM. renderLobbyView remplace tout le
// innerHTML à chaque mise à jour de room, y compris pour une mise à jour
// sans rapport (un autre joueur rejoint, ajoute une mission...) : ce qui ne
// vivrait que dans le DOM serait perdu au rendu suivant.
//
// - selectedMissionMode : l'état "checked" d'un groupe de radios.
// - missionDraft : le texte de mission en cours de saisie. screenFocus.js ne
//   préserve que le champ focus ; un joueur qui tape puis touche ailleurs
//   (pour fermer le clavier sur mobile) perdait son texte au premier joueur
//   qui rejoignait.
// - addMissionError / lobbyError : les messages d'erreur, sinon effacés par
//   le rendu suivant avant d'avoir été lus (voir errorLine.js).
// - addMissionPending / startPending : le bouton reste désactivé pendant
//   son propre envoi, même re-créé par un re-rendu entre-temps. startGame
//   en déclenche lui-même un (status 'starting', rendu comme le lobby).
let selectedMissionMode = 'fixed'
let missionDraft = ''
let addMissionError = ''
let lobbyError = ''
let addMissionPending = false
let startPending = false
let reopenPending = false
// Vrai entre le clic sur « Rouvrir le lobby » et le premier rendu du lobby
// rouvert : c'est CE rendu qui pose le focus sur « Démarrer la partie ».
// Attendre la fin de reopenLobby (l'accusé du serveur) laissait le focus sur
// body pendant tout l'aller-retour : le SDK applique l'écriture localement,
// le lobby est re-rendu aussitôt, et le bouton qui avait le focus disparaît.
let focusStartAfterReopen = false
// Vrai dès que le joueur confirme son départ : la lecture de la room lui est
// alors retirée (il n'en est plus membre), et roomScreen.js doit le ramener
// à l'accueil au lieu d'afficher « tu ne fais plus partie de la partie ».
//
// Reste vrai si la boîte expire (12 s) pendant que l'écriture est toujours
// en vol, même si le joueur choisit alors « Rester » : le départ peut encore
// aboutir, et l'accueil est alors la bonne destination. S'il était retiré
// par l'hôte dans cette fenêtre, il arriverait aussi à l'accueil, sans le
// message de retrait : accepté, il avait demandé à partir.
let leavingRoom = false
// La boîte ouverte depuis le lobby, et ce qu'elle concerne : un rendu qui ne
// trouve plus ce joueur ou cette mission (parti, déjà retiré) la ferme.
let openLobbyDialog = null

// À appeler par roomScreen.js à chaque entrée dans une room (code différent
// ou ré-entrée) : sans ça, l'état d'une room quittée sans démarrer
// resterait affiché dans la suivante, par exemple une sélection encore
// cochée sur "custom" alors que cette nouvelle room n'a aucune mission
// personnalisée (radio à la fois disabled et checked).
export function resetLobbyState() {
  selectedMissionMode = 'fixed'
  missionDraft = ''
  addMissionError = ''
  lobbyError = ''
  addMissionPending = false
  startPending = false
  reopenPending = false
  focusStartAfterReopen = false
  leavingRoom = false
  openLobbyDialog = null
}

/** Vrai si le joueur vient de quitter lui-même la room (voir leavingRoom). */
export function isLeavingRoom() {
  return leavingRoom
}

// Nombre de missions personnalisées du dernier rendu, relu par l'annonce
// qui suit un ajout réussi (voir #add-mission-form). La closure du handler,
// elle, ne connaît que la room de son propre rendu, antérieur à l'ajout.
let latestCustomMissionCount = 0

export function renderLobbyView(container, { room, uid }) {
  const isHost = uid === room.hostUid
  const playerEntries = Object.entries(room.players)
  const canStart = isHost && playerEntries.length >= MIN_PLAYERS_TO_START
  const customMissions = Object.values(room.customMissions ?? {})
  const customMissionCount = customMissions.length
  latestCustomMissionCount = customMissionCount

  // Le sujet de la boîte ouverte a disparu (le joueur est parti, la mission
  // a été retirée depuis un autre appareil) : la boîte n'a plus d'objet.
  if (openLobbyDialog) {
    const gone =
      (openLobbyDialog.kind === 'kick' && !room.players[openLobbyDialog.id]) ||
      (openLobbyDialog.kind === 'mission' && !room.customMissions?.[openLobbyDialog.id])
    if (gone) closeConfirmDialog(openLobbyDialog.key)
  }

  // Une seule action ruban à l'écran (One Ribbon Rule, DESIGN.md) : quand
  // l'hôte peut démarrer, c'est « Démarrer la partie » qui la porte, et
  // l'ajout de mission passe en secondaire. Tant que le démarrage n'est pas
  // possible (bouton retiré, pas pâli), ou pour les autres joueurs, l'ajout
  // reste le seul geste vif. Même bascule que #declare-kill-btn dans
  // gameView.js ; handlers et focus ciblent le bouton par son id.
  //
  // Lancement interrompu : la room est restée en 'starting' alors que CET
  // onglet ne lance rien (startPending faux), c'est-à-dire que l'hôte a perdu
  // le réseau ou fermé son onglet entre les deux phases de startGame. Rien
  // n'a été attribué ; l'hôte rouvre le lobby, puis relance. Dans l'onglet
  // qui lance, 'starting' ne dure que le temps de la phase 2 et reste rendu
  // comme le lobby habituel, bouton désactivé.
  const startInterrupted = isHost && room.status === 'starting' && !startPending
  // Ajouter, retirer ou supprimer n'est possible qu'en 'lobby' (règles). En
  // 'starting', ces gestes sont masqués plutôt que proposés pour échouer,
  // surtout quand un lancement interrompu y laisse la room longtemps.
  const lobbyOpen = room.status === 'lobby'
  const addIsSecondary = canStart || startInterrupted

  container.innerHTML = `
    <section id="lobby">
      <h1 tabindex="-1">En attente des joueurs</h1>
      <p class="room-code-share">
        Code à partager
        <span class="room-code-tag room-code-tag--display">
          <span class="hole" aria-hidden="true"></span>
          <span class="room-code"><span aria-hidden="true">${escapeHtml(room.code)}</span><span class="visually-hidden">${escapeHtml(spellOut(room.code))}</span></span>
        </span>
      </p>

      <div class="lobby-group">
        <h2 id="players-heading">Joueurs</h2>
        <ul id="player-list" role="list" aria-labelledby="players-heading">
          ${playerEntries
            .map(
              ([playerUid, player]) => `
                <li>
                  ${escapeHtml(player.pseudo)}
                  ${playerUid === room.hostUid ? '<span class="tag-chip">hôte</span>' : ''}
                  ${playerUid === uid ? '<span class="tag-chip tag-chip--self">toi</span>' : ''}
                  ${
                    lobbyOpen && isHost && playerUid !== uid
                      ? `<button id="kick-${escapeHtml(playerUid)}" type="button" class="button-secondary row-action" data-kick-uid="${escapeHtml(playerUid)}">Retirer<span class="visually-hidden"> ${escapeHtml(player.pseudo)}</span></button>`
                      : ''
                  }
                </li>
              `
            )
            .join('')}
        </ul>
      </div>

      <div class="lobby-group">
        <h2>Missions personnalisées</h2>
        ${lobbyOpen ? `<div class="paper-lift">
          <form id="add-mission-form">
            <label>
              Ajouter une mission
              <input id="mission-text" name="text" required autocomplete="off" maxlength="${MAX_MISSION_TEXT_LENGTH}" aria-describedby="add-mission-error" />
            </label>
            <button id="add-mission-btn" type="submit"${addIsSecondary ? ' class="button-secondary"' : ''}${addMissionPending ? ' disabled' : ''}>Ajouter</button>
            ${errorLineHtml('add-mission-error', addMissionError)}
          </form>
        </div>` : ''}
        <p>${missionCountLabel(customMissionCount)}</p>
        ${lobbyOpen && isHost && customMissionCount > 0 ? hostMissionListHtml(customMissions, room.players) : ''}
      </div>

      ${
        startInterrupted
          ? `
            <div class="paper-lift">
              <form id="reopen-form" aria-labelledby="reopen-heading">
                <h2 id="reopen-heading">Lancement interrompu</h2>
                <p>Le lancement s’est arrêté avant de distribuer les cibles (connexion perdue ou onglet fermé). Personne n’a encore de cible : rouvre le lobby, puis relance la partie.</p>
                <button id="reopen-lobby-btn" type="submit"${reopenPending ? ' disabled' : ''}>Rouvrir le lobby</button>
              </form>
            </div>
          `
          : isHost
          ? `
            <div class="paper-lift">
              <form id="start-form">
                <fieldset>
                  <legend>Missions pour cette partie</legend>
                  <label>
                    <input id="mission-mode-fixed" type="radio" name="missionMode" value="fixed" ${selectedMissionMode === 'fixed' ? 'checked' : ''} />
                    Liste fixe uniquement
                  </label>
                  <label>
                    <input id="mission-mode-custom" type="radio" name="missionMode" value="custom" ${customMissionCount === 0 ? 'disabled aria-describedby="custom-mode-hint"' : ''} ${selectedMissionMode === 'custom' ? 'checked' : ''} />
                    Missions personnalisées uniquement
                  </label>
                  ${customMissionCount === 0 ? '<p id="custom-mode-hint" class="field-hint">Ajoute au moins une mission personnalisée pour choisir ce mode.</p>' : ''}
                  <label>
                    <input id="mission-mode-both" type="radio" name="missionMode" value="both" ${selectedMissionMode === 'both' ? 'checked' : ''} />
                    Les deux combinées
                  </label>
                </fieldset>
                <button id="start-btn" type="submit" ${canStart ? (startPending ? 'disabled' : '') : 'disabled class="button-unavailable" aria-describedby="start-hint"'}>Démarrer la partie</button>
                ${canStart ? '' : `<p id="start-hint">Il faut au moins ${MIN_PLAYERS_TO_START} joueurs pour démarrer.</p>`}
              </form>
            </div>
          `
          : room.status === 'starting'
          ? '<p>L’hôte lance la partie…</p>'
          : `
            <p>En attente que l’hôte démarre la partie…</p>
            <button id="leave-btn" type="button" class="button-secondary leave-action">Quitter la partie</button>
          `
      }

      ${errorLineHtml('lobby-error', lobbyError)}
    </section>
  `

  // Valeur posée par le DOM plutôt que par un attribut value="…" du gabarit :
  // aucun échappement d'attribut à gérer pour un texte libre.
  // Premier rendu du lobby rouvert (voir focusStartAfterReopen). Posé ici,
  // pendant le rendu : roomScreen.js tente ensuite de rendre le focus au
  // bouton qui l'avait avant, « Rouvrir le lobby », qui n'existe plus, et
  // n'y touche donc pas.
  if (focusStartAfterReopen && lobbyOpen) {
    focusStartAfterReopen = false
    focusStartButton(container)
  }

  // Absent hors du lobby ouvert (voir lobbyOpen).
  const missionInput = container.querySelector('#mission-text')
  if (missionInput) {
    missionInput.value = missionDraft
    missionInput.addEventListener('input', () => {
      missionDraft = missionInput.value
    })
  }

  container.querySelector('#add-mission-form')?.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (addMissionPending) return
    addMissionError = ''
    clearErrorLine(container, 'add-mission-error')
    const text = missionInput.value.trim()
    if (!text) {
      // `required` laisse passer un texte fait d'espaces : sans ce message,
      // le bouton ne faisait tout simplement rien.
      addMissionError = 'Écris une mission avant de l’ajouter.'
      showErrorLine(container, 'add-mission-error', addMissionError)
      missionInput.focus()
      return
    }

    addMissionPending = true
    event.target.querySelector('#add-mission-btn').disabled = true
    try {
      await addCustomMission({ uid, code: room.code, text })
      addMissionPending = false
      // Le succès a déclenché un re-rendu du lobby (write -> subscribe) : on
      // requête l'input courant plutôt que de réutiliser une référence
      // potentiellement détachée par ce re-rendu. On ne vide que si le texte
      // n'a pas changé pendant l'envoi : un joueur qui a déjà commencé à
      // taper la mission suivante la garde.
      if (missionDraft.trim() === text) missionDraft = ''
      const currentInput = container.querySelector('#mission-text')
      if (currentInput) currentInput.value = missionDraft
      // Retour pour les lecteurs d'écran, seulement après un ajout de CE
      // joueur : le compteur visible change aussi quand un autre joueur
      // ajoute une mission, ce qui ne mérite pas d'annonce. Le total est
      // inclus pour que deux ajouts successifs donnent deux textes
      // différents : setStatusAnnouncement ne ré-annonce pas un texte
      // identique. Il vient du dernier rendu, qui contient déjà cette
      // mission (le SDK applique l'écriture localement avant l'accusé du
      // serveur). Pas d'annonce si l'écran a déjà quitté le lobby (partie
      // démarrée entre-temps) : gameView.js vient de vider la région, un
      // texte de lobby n'a rien à y faire.
      if (container.querySelector('#lobby')) {
        setStatusAnnouncement(`Mission ajoutée, ${latestCustomMissionCount} au total.`)
      }
    } catch (err) {
      addMissionPending = false
      addMissionError = errorMessageFor(err)
      showErrorLine(container, 'add-mission-error', addMissionError)
    } finally {
      // Le bouton courant, pas celui du clic : un re-rendu pendant l'envoi
      // l'a recréé désactivé (addMissionPending).
      const currentBtn = container.querySelector('#add-mission-btn')
      if (currentBtn) currentBtn.disabled = false
    }
  })

  for (const button of container.querySelectorAll('[data-kick-uid]')) {
    button.addEventListener('click', () => {
      const playerUid = button.dataset.kickUid
      const pseudo = room.players[playerUid]?.pseudo ?? 'ce joueur'
      confirmLobbyAction(container, {
        subject: { kind: 'kick', id: playerUid },
        title: `Retirer ${pseudo}\u00a0?`,
        message: `${pseudo} quittera le lobby et ne pourra plus revenir dans cette partie. Ses missions personnalisées seront supprimées.`,
        confirmLabel: 'Retirer',
        cancelLabel: 'Garder',
        action: () => kickPlayer({ uid, code: room.code, playerUid }),
        lateErrorPrefix: `${pseudo} n’a pas pu être retiré\u00a0: `,
        returnFocusSelector: '#player-list button, h1',
      })
    })
  }

  for (const button of container.querySelectorAll('[data-delete-mission-id]')) {
    button.addEventListener('click', () => {
      const missionId = button.dataset.deleteMissionId
      const text = room.customMissions?.[missionId]?.text ?? ''
      confirmLobbyAction(container, {
        subject: { kind: 'mission', id: missionId },
        title: 'Supprimer cette mission\u00a0?',
        message: `«\u00a0${text}\u00a0» ne pourra pas être tirée dans cette partie. Son auteur n’est pas prévenu.`,
        confirmLabel: 'Supprimer',
        cancelLabel: 'Garder',
        action: () => deleteCustomMission({ uid, code: room.code, missionId }),
        lateErrorPrefix: 'La mission n’a pas pu être supprimée\u00a0: ',
        returnFocusSelector: '#host-mission-list button, #mission-text',
      })
    })
  }

  container.querySelector('#leave-btn')?.addEventListener('click', async () => {
    const confirmed = await confirmLobbyAction(container, {
      subject: { kind: 'leave', id: uid },
      title: 'Quitter cette partie\u00a0?',
      message: 'Tes missions personnalisées seront supprimées. Tant que la partie n’a pas commencé, tu pourras revenir avec le code.',
      confirmLabel: 'Quitter',
      cancelLabel: 'Rester',
      action: () => {
        leavingRoom = true
        return leaveRoom({ uid, code: room.code }).catch((err) => {
          leavingRoom = false
          throw err
        })
      },
      lateErrorPrefix: 'Ton départ n’a pas pu être enregistré\u00a0: ',
      returnFocusSelector: '#leave-btn',
    })
    if (confirmed) navigate('/')
  })

  container.querySelector('#reopen-form')?.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (reopenPending) return
    lobbyError = ''
    clearErrorLine(container, 'lobby-error')
    reopenPending = true
    focusStartAfterReopen = true
    event.target.querySelector('#reopen-lobby-btn').disabled = true
    try {
      await reopenLobby({ uid, code: room.code })
      // Aucun rendu du lobby rouvert n'a eu lieu (room déjà en 'lobby', rien
      // n'a été écrit) : on pose le focus maintenant.
      if (focusStartAfterReopen) focusStartButton(container)
    } catch (err) {
      focusStartAfterReopen = false
      lobbyError = errorMessageFor(err)
      showErrorLine(container, 'lobby-error', lobbyError)
    } finally {
      reopenPending = false
      const currentBtn = container.querySelector('#reopen-lobby-btn')
      if (currentBtn) currentBtn.disabled = false
    }
  })

  const startForm = container.querySelector('#start-form')
  if (startForm) {
    startForm.addEventListener('change', (event) => {
      if (event.target.name === 'missionMode') {
        selectedMissionMode = event.target.value
      }
    })

    startForm.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (startPending) return
      lobbyError = ''
      clearErrorLine(container, 'lobby-error')
      startPending = true
      event.target.querySelector('#start-btn').disabled = true
      try {
        await startGame({ uid, code: room.code, missionMode: selectedMissionMode })
      } catch (err) {
        lobbyError = errorMessageFor(err)
        showErrorLine(container, 'lobby-error', lobbyError)
      } finally {
        startPending = false
        // Absent si la partie a démarré (écran de jeu). Jamais réactivé s'il
        // est redevenu indisponible entre-temps (un joueur est parti).
        const currentBtn = container.querySelector('#start-btn')
        if (currentBtn && !currentBtn.classList.contains('button-unavailable')) currentBtn.disabled = false
      }
    })
  }
}

// Le geste suivant après la réouverture : relancer la partie, ou le h1 si
// le démarrage n'est pas possible (focusScreen y retombe seul). Pas de
// liste « bouton, h1 » : querySelector rendrait le premier dans l'ordre du
// document, c'est-à-dire le h1.
function focusStartButton(container) {
  focusScreen(container, '#start-btn:not([disabled])')
}

/**
 * Ouvre une boîte de confirmation pour une action du lobby, et rend le focus
 * au bon endroit à la fermeture : le lobby est re-rendu à chaque mise à jour
 * de room, donc le bouton qui a ouvert la boîte peut avoir été remplacé (ou
 * retiré, si l'action a réussi), et la restauration native du <dialog>
 * échoue alors sans bruit. Même correction que runDialogAction (gameView.js).
 */
//
// Le SDK applique l'écriture localement avant la réponse du serveur : un
// retrait ou une suppression fait disparaître son objet du lobby tout de
// suite, et le re-rendu ferme la boîte (voir openLobbyDialog) bien avant
// que le serveur ait tranché. Un refus arrivé après cette fermeture
// (partie lancée entre-temps, connexion revenue trop tard) ne
// s'afficherait nulle part : il est remonté dans #lobby-error, comme
// runDialogAction le fait dans #game-error (gameView.js).
async function confirmLobbyAction(container, { subject, title, message, confirmLabel, cancelLabel, action, lateErrorPrefix, returnFocusSelector }) {
  const key = `lobby-${subject.kind}`
  openLobbyDialog = { ...subject, key }
  let dialogClosed = false
  // Textes posés par textContent dans la boîte : pas d'échappement à faire.
  const confirmed = await openConfirmDialog({
    key,
    title,
    message,
    confirmLabel,
    cancelLabel,
    onConfirm: () => {
      lobbyError = ''
      clearErrorLine(container, 'lobby-error')
      const call = action()
      call.catch((err) => {
        if (!dialogClosed) return // encore ouverte : la boîte affiche elle-même l'erreur
        lobbyError = `${lateErrorPrefix}${errorMessageFor(err)}`
        showErrorLine(container, 'lobby-error', lobbyError)
      })
      return withTimeout(call, LOBBY_ACTION_TIMEOUT_MS, LOBBY_ACTION_TIMEOUT_MESSAGE)
    },
  })
  dialogClosed = true
  if (openLobbyDialog?.key === key) openLobbyDialog = null
  if (container.querySelector('#lobby') && !container.contains(document.activeElement)) {
    focusScreen(container, returnFocusSelector)
  }
  return confirmed
}

// Liste des missions visible par l'hôte seul : arbitre de la partie, il doit
// pouvoir retirer une mission inappropriée avant le tirage. Les autres
// joueurs ne voient toujours que le nombre de missions. L'auteur est nommé,
// pour que l'hôte sache à qui en parler.
function hostMissionListHtml(customMissions, players) {
  const sorted = [...customMissions].sort((a, b) => a.createdAt - b.createdAt)
  return `
    <p id="host-mission-hint" class="list-hint">Visibles par toi seul, en tant qu’hôte. Retire celles qui ne conviennent pas avant de lancer la partie.</p>
    <ul id="host-mission-list" role="list" aria-describedby="host-mission-hint">
      ${sorted
        .map(
          (mission) => `
            <li>
              <p class="mission-row-text">«\u00a0${escapeHtml(mission.text)}\u00a0»</p>
              <p class="mission-row-author">par ${escapeHtml(players[mission.authorUid]?.pseudo ?? 'un joueur parti')}</p>
              <button id="delete-mission-${escapeHtml(mission.id)}" type="button" class="button-secondary row-action" data-delete-mission-id="${escapeHtml(mission.id)}">Supprimer<span class="visually-hidden"> cette mission</span></button>
            </li>
          `
        )
        .join('')}
    </ul>
  `
}

// Le code de room épelé pour les lecteurs d'écran (« A B C D »), qui lisent
// sinon « ABCD » comme un mot. La version visible porte aria-hidden, plutôt
// qu'un aria-label sur le span, mal pris en charge sur un élément générique.
function spellOut(code) {
  return code.split('').join(' ')
}

function missionCountLabel(count) {
  if (count === 0) return 'Aucune mission personnalisée ajoutée pour l’instant.'
  if (count === 1) return '1 mission personnalisée ajoutée.'
  return `${count} missions personnalisées ajoutées.`
}
