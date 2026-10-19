import {
  startGame,
  addCustomMission,
  deleteCustomMission,
  updateCustomMission,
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
import { focusScreen, captureFocusedId, restoreFocus } from './screenFocus.js'
import { navigate } from '../router.js'
import { withTimeout } from './withTimeout.js'
import { escapeHtml } from './escapeHtml.js'
import { archivedNoticeHtml, ARCHIVED_TITLE, ARCHIVED_TITLE_ATTRS } from './archivedNotice.js'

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
// Ses propres missions (« Tes missions ») : celle en cours de modification,
// son brouillon, la ligne d'erreur de la liste, et la mission dont l'envoi
// est en cours (boutons désactivés, même recréés par un re-rendu).
let editingMissionId = null
let editDraft = ''
let myMissionsError = ''
let myMissionPendingId = null
// Dernier rendu, pour re-rendre le lobby depuis un gestionnaire (entrée ou
// sortie du mode modification) avec la room la plus récente, pas celle,
// peut-être périmée, de la closure du clic.
let latestRender = null

// À appeler par roomScreen.js à chaque entrée dans une room (code différent
// ou ré-entrée) : sans ça, l'état d'une room quittée sans démarrer
// resterait affiché dans la suivante, par exemple une sélection encore
// cochée sur "custom" alors que cette nouvelle room n'a aucune mission
// personnalisée (radio à la fois disabled et checked).
//
// `keepDrafts` : retour dans la MÊME room (depuis « Comment jouer », par
// exemple). Le mode choisi et la mission en cours de frappe sont gardés ;
// tout le reste (erreurs, envois en cours, boîtes) repart de zéro.
export function resetLobbyState({ keepDrafts = false } = {}) {
  if (!keepDrafts) {
    selectedMissionMode = 'fixed'
    missionDraft = ''
  }
  addMissionError = ''
  lobbyError = ''
  addMissionPending = false
  startPending = false
  reopenPending = false
  focusStartAfterReopen = false
  leavingRoom = false
  openLobbyDialog = null
  editingMissionId = null
  editDraft = ''
  myMissionsError = ''
  myMissionPendingId = null
  latestRender = null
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
  latestRender = { container, room, uid }
  // Les missions de ce joueur, les seules dont il voit le texte. Celles des
  // autres, hôte compris, ne se voient que par leur nombre : on fait
  // confiance à la bonne foi de leurs auteurs, personne ne les modère.
  const myMissions = customMissions
    .filter((mission) => mission.authorUid === uid)
    .sort((a, b) => a.createdAt - b.createdAt)
  // Plus rien à modifier : la mission a disparu (supprimée depuis un autre
  // onglet), ou la room a quitté le lobby. Le brouillon part avec.
  if (editingMissionId && (room.status !== 'lobby' || room.expired || !room.customMissions?.[editingMissionId])) {
    editingMissionId = null
    editDraft = ''
  }

  // Le sujet de la boîte ouverte a disparu (le joueur est parti, la mission
  // a été retirée depuis un autre appareil) : la boîte n'a plus d'objet.
  if (openLobbyDialog) {
    const gone = openLobbyDialog.kind === 'kick' && !room.players[openLobbyDialog.id]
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
  //
  // Room gelée (plus de 30 jours, voir roomScreen.js) : plus aucun geste,
  // ni lancement, ni reprise. Le lobby se lit encore, et une carte le dit.
  const archived = room.expired === true
  const startInterrupted = isHost && room.status === 'starting' && !startPending && !archived
  // Ajouter, retirer ou supprimer n'est possible qu'en 'lobby' (règles). En
  // 'starting', ces gestes sont masqués plutôt que proposés pour échouer,
  // surtout quand un lancement interrompu y laisse la room longtemps.
  const lobbyOpen = room.status === 'lobby' && !archived
  // Quitter la route remet l'état du lobby à zéro (resetLobbyState) alors
  // qu'un envoi peut encore courir : pas de lien « Comment jouer » pendant
  // un lancement, un ajout de mission ou un départ en cours.
  const rulesLinkAvailable = lobbyOpen && !startPending && !addMissionPending && !leavingRoom
  const addIsSecondary = canStart || startInterrupted

  container.innerHTML = `
    <section id="lobby">
      ${archived ? `<h1 tabindex="-1" ${ARCHIVED_TITLE_ATTRS}>${ARCHIVED_TITLE}</h1>` : '<h1 tabindex="-1">En attente des joueurs</h1>'}
      ${archived ? archivedNoticeHtml('lobby') : `<p class="room-code-share">
        Code à partager
        <span class="room-code-tag room-code-tag--display">
          <span class="hole" aria-hidden="true"></span>
          <span class="room-code"><span aria-hidden="true">${escapeHtml(room.code)}</span><span class="visually-hidden">${escapeHtml(spellOut(room.code))}</span></span>
        </span>
      </p>
      ${rulesLinkAvailable ? `<p class="lobby-rules-link"><a href="#/regles?room=${encodeURIComponent(room.code)}">Comment jouer</a></p>` : ''}`}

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
        <p>${missionCountLabel(customMissionCount, { archived })}</p>
        ${lobbyOpen && myMissions.length > 0 ? myMissionListHtml(myMissions) : ''}
        ${lobbyOpen ? errorLineHtml('my-missions-error', myMissionsError) : ''}
      </div>

      ${
        archived
          ? ''
          : startInterrupted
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

  bindMyMissionControls(container, { room, uid })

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

// « Tes missions » : les missions de ce joueur, qu'il est seul à voir et
// seul à pouvoir modifier ou supprimer, pendant le lobby. Les boutons
// portent des id stables (par mission) pour que restoreFocus garde le focus
// d'un rendu à l'autre.
function myMissionListHtml(myMissions) {
  return `
    <p id="my-missions-hint" class="list-hint">Tes missions, visibles par toi seul. Les autres joueurs n’en voient que le nombre.</p>
    <ul id="my-mission-list" role="list" aria-describedby="my-missions-hint">
      ${myMissions.map((mission) => (mission.id === editingMissionId ? editingRowHtml(mission) : missionRowHtml(mission))).join('')}
    </ul>
  `
}

function missionRowHtml(mission) {
  const id = escapeHtml(mission.id)
  const disabled = myMissionPendingId === mission.id ? ' disabled' : ''
  return `
    <li>
      <p class="mission-row-text">«\u00a0${escapeHtml(mission.text)}\u00a0»</p>
      <div class="row-actions">
        <button id="edit-mission-${id}" type="button" class="button-secondary row-action" data-edit-mission-id="${id}"${disabled}>Modifier<span class="visually-hidden"> cette mission</span></button>
        <button id="delete-mission-${id}" type="button" class="button-secondary row-action" data-delete-mission-id="${id}"${disabled}>Supprimer<span class="visually-hidden"> cette mission</span></button>
      </div>
    </li>
  `
}

// Pas de <form> : le style global des formulaires (carte à bord arraché)
// n'a pas sa place dans une ligne de liste. Entrée valide, Échap annule.
function editingRowHtml(mission) {
  const id = escapeHtml(mission.id)
  const disabled = myMissionPendingId === mission.id ? ' disabled' : ''
  return `
    <li class="is-editing">
      <label class="mission-edit-label">
        Modifier la mission
        <input id="edit-mission-text" autocomplete="off" maxlength="${MAX_MISSION_TEXT_LENGTH}" aria-describedby="my-missions-error"${myMissionPendingId === mission.id ? ' readonly aria-busy="true"' : ''} />
      </label>
      <div class="row-actions">
        <button id="save-mission-${id}" type="button" class="button-secondary row-action" data-save-mission-id="${id}"${disabled}>Enregistrer</button>
        <button id="cancel-edit-${id}" type="button" class="button-secondary row-action" data-cancel-edit-id="${id}"${disabled}>Annuler</button>
      </div>
    </li>
  `
}

// Re-rend le lobby avec la room la plus récente (entrée ou sortie du mode
// modification, qui ne vient d'aucune mise à jour de room), puis pose le
// focus sur le premier des `selectors` qui existe, dans CET ordre : une
// liste « a, b » passée à querySelector rendrait le premier dans l'ordre du
// document, ici toujours le champ d'ajout, placé avant la liste.
//
// Si le joueur a mis le focus ailleurs dans le lobby pendant l'envoi (il
// tape une nouvelle mission, choisit un mode), on le lui laisse : c'est le
// cas d'un re-rendu après une réponse du serveur. Le focus ne suit le geste
// que s'il est encore dans la liste de ses missions, ou perdu (body).
function rerenderLobby(...selectors) {
  if (!latestRender || !latestRender.container.querySelector('#lobby')) return
  const { container, room, uid } = latestRender
  const active = document.activeElement
  const userMovedOn = active && active !== document.body && container.contains(active) && !active.closest('#my-mission-list')
  const focused = captureFocusedId(container)
  renderLobbyView(container, { room, uid })
  if (userMovedOn) {
    restoreFocus(container, focused)
    return
  }
  const target = selectors.map((selector) => container.querySelector(selector)).find(Boolean)
  if (target) target.focus()
  else if (selectors.length) focusScreen(container)
}

function setMyMissionsError(container, text) {
  myMissionsError = text
  if (text) showErrorLine(container, 'my-missions-error', text)
  else clearErrorLine(container, 'my-missions-error')
}

function bindMyMissionControls(container, { room, uid }) {
  const editInput = container.querySelector('#edit-mission-text')
  if (editInput) {
    editInput.value = editDraft
    editInput.addEventListener('input', () => { editDraft = editInput.value })
    editInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        container.querySelector('[data-save-mission-id]')?.click()
      } else if (event.key === 'Escape') {
        event.preventDefault()
        container.querySelector('[data-cancel-edit-id]')?.click()
      }
    })
  }

  for (const button of container.querySelectorAll('[data-edit-mission-id]')) {
    button.addEventListener('click', () => {
      const missionId = button.dataset.editMissionId
      editingMissionId = missionId
      editDraft = room.customMissions?.[missionId]?.text ?? ''
      setMyMissionsError(container, '')
      rerenderLobby('#edit-mission-text')
    })
  }

  for (const button of container.querySelectorAll('[data-cancel-edit-id]')) {
    button.addEventListener('click', () => {
      const missionId = button.dataset.cancelEditId
      editingMissionId = null
      editDraft = ''
      setMyMissionsError(container, '')
      rerenderLobby(`#edit-mission-${CSS.escape(missionId)}`)
    })
  }

  for (const button of container.querySelectorAll('[data-save-mission-id]')) {
    button.addEventListener('click', async () => {
      const missionId = button.dataset.saveMissionId
      if (myMissionPendingId) return
      const text = editDraft.trim()
      if (!text) {
        setMyMissionsError(container, 'Écris une mission avant de l’enregistrer.')
        container.querySelector('#edit-mission-text')?.focus()
        return
      }
      setMyMissionsError(container, '')
      myMissionPendingId = missionId
      rerenderLobby('#edit-mission-text')
      try {
        await withTimeout(updateCustomMission({ uid, code: room.code, missionId, text }), LOBBY_ACTION_TIMEOUT_MS, LOBBY_ACTION_TIMEOUT_MESSAGE)
        editingMissionId = null
        editDraft = ''
        myMissionPendingId = null
        rerenderLobby(`#edit-mission-${CSS.escape(missionId)}`)
        if (latestRender?.container.querySelector('#lobby')) {
          setStatusAnnouncement(`Mission modifiée\u00a0: «\u00a0${text.slice(0, 60)}\u00a0».`)
        }
      } catch (err) {
        myMissionPendingId = null
        rerenderLobby('#edit-mission-text')
        setMyMissionsError(latestRender?.container ?? container, errorMessageFor(err))
      }
    })
  }

  for (const button of container.querySelectorAll('[data-delete-mission-id]')) {
    button.addEventListener('click', async () => {
      const missionId = button.dataset.deleteMissionId
      if (myMissionPendingId) return
      // Pas de boîte de confirmation : une mission à soi se réécrit en un
      // instant, l'interruption coûterait plus que l'erreur.
      setMyMissionsError(container, '')
      myMissionPendingId = missionId
      // Position de la mission dans la liste, pour rendre le focus à celle
      // qui prendra sa place (la suivante), sinon à la précédente, sinon au
      // champ d'ajout.
      const rows = [...container.querySelectorAll('#my-mission-list [data-delete-mission-id]')]
      const position = rows.findIndex((row) => row.dataset.deleteMissionId === missionId) + 1
      try {
        await withTimeout(deleteCustomMission({ uid, code: room.code, missionId }), LOBBY_ACTION_TIMEOUT_MS, LOBBY_ACTION_TIMEOUT_MESSAGE)
        myMissionPendingId = null
        rerenderLobby(
          `#my-mission-list li:nth-child(${position}) [data-edit-mission-id]`,
          `#my-mission-list li:nth-child(${position - 1}) [data-edit-mission-id]`,
          '#mission-text',
        )
        if (latestRender?.container.querySelector('#lobby')) {
          setStatusAnnouncement(`Mission supprimée, ${latestCustomMissionCount} au total.`)
        }
      } catch (err) {
        myMissionPendingId = null
        rerenderLobby(`#delete-mission-${CSS.escape(missionId)}`)
        setMyMissionsError(latestRender?.container ?? container, errorMessageFor(err))
      }
    })
  }
}

// Le code de room épelé pour les lecteurs d'écran (« A B C D »), qui lisent
// sinon « ABCD » comme un mot. La version visible porte aria-hidden, plutôt
// qu'un aria-label sur le span, mal pris en charge sur un élément générique.
function spellOut(code) {
  return code.split('').join(' ')
}

// Lobby gelé : plus rien ne s'ajoutera, « pour l'instant » serait faux.
function missionCountLabel(count, { archived = false } = {}) {
  if (count === 0) return archived ? 'Aucune mission personnalisée n’a été ajoutée.' : 'Aucune mission personnalisée ajoutée pour l’instant.'
  if (count === 1) return '1 mission personnalisée ajoutée.'
  return `${count} missions personnalisées ajoutées.`
}
