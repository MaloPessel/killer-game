import { startGame, addCustomMission, MIN_PLAYERS_TO_START, MAX_MISSION_TEXT_LENGTH } from '../data/index.js'
import { errorMessageFor } from '../errors/errorMessages.js'
import { setStatusAnnouncement } from './statusAnnouncer.js'
import { errorLineHtml, clearErrorLine, showErrorLine } from './errorLine.js'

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
}

// Nombre de missions personnalisées du dernier rendu, relu par l'annonce
// qui suit un ajout réussi (voir #add-mission-form). La closure du handler,
// elle, ne connaît que la room de son propre rendu, antérieur à l'ajout.
let latestCustomMissionCount = 0

export function renderLobbyView(container, { room, uid }) {
  const isHost = uid === room.hostUid
  const playerEntries = Object.entries(room.players)
  const canStart = isHost && playerEntries.length >= MIN_PLAYERS_TO_START
  const customMissionCount = Object.keys(room.customMissions ?? {}).length
  latestCustomMissionCount = customMissionCount

  // Une seule action ruban à l'écran (One Ribbon Rule, DESIGN.md) : quand
  // l'hôte peut démarrer, c'est « Démarrer la partie » qui la porte, et
  // l'ajout de mission passe en secondaire. Tant que le démarrage n'est pas
  // possible (bouton retiré, pas pâli), ou pour les autres joueurs, l'ajout
  // reste le seul geste vif. Même bascule que #declare-kill-btn dans
  // gameView.js ; handlers et focus ciblent le bouton par son id.
  const addIsSecondary = canStart

  container.innerHTML = `
    <section id="lobby">
      <h1 tabindex="-1">En attente des joueurs</h1>
      <p class="room-code-share">
        Code à partager
        <span class="room-code-tag room-code-tag--display">
          <span class="hole" aria-hidden="true"></span>
          <span class="room-code"><span aria-hidden="true">${room.code}</span><span class="visually-hidden">${spellOut(room.code)}</span></span>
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
                </li>
              `
            )
            .join('')}
        </ul>
      </div>

      <div class="lobby-group">
        <h2>Missions personnalisées</h2>
        <div class="paper-lift">
          <form id="add-mission-form">
            <label>
              Ajouter une mission
              <input id="mission-text" name="text" required autocomplete="off" maxlength="${MAX_MISSION_TEXT_LENGTH}" aria-describedby="add-mission-error" />
            </label>
            <button id="add-mission-btn" type="submit"${addIsSecondary ? ' class="button-secondary"' : ''}${addMissionPending ? ' disabled' : ''}>Ajouter</button>
            ${errorLineHtml('add-mission-error', addMissionError)}
          </form>
        </div>
        <p>${missionCountLabel(customMissionCount)}</p>
      </div>

      ${
        isHost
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
          : '<p>En attente que l’hôte démarre la partie…</p>'
      }

      ${errorLineHtml('lobby-error', lobbyError)}
    </section>
  `

  // Valeur posée par le DOM plutôt que par un attribut value="…" du gabarit :
  // aucun échappement d'attribut à gérer pour un texte libre.
  const missionInput = container.querySelector('#mission-text')
  missionInput.value = missionDraft
  missionInput.addEventListener('input', () => {
    missionDraft = missionInput.value
  })

  container.querySelector('#add-mission-form').addEventListener('submit', async (event) => {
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

  if (isHost) {
    const startForm = container.querySelector('#start-form')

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

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
