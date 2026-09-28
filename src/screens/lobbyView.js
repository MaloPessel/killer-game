import { startGame, addCustomMission, MIN_PLAYERS_TO_START, MAX_MISSION_TEXT_LENGTH } from '../data/index.js'
import { errorMessageFor } from '../errors/errorMessages.js'
import { setStatusAnnouncement } from './statusAnnouncer.js'

// Mode de mission choisi par l'hôte, tenu en dehors du DOM. renderLobbyView
// remplace tout le innerHTML à chaque mise à jour de room, y compris pour
// une mise à jour sans rapport (un autre joueur rejoint, ajoute une
// mission...) : l'état "checked" d'un groupe de radios ne survivrait pas à
// un re-rendu s'il n'était dérivé que du DOM, contrairement à la valeur
// d'un champ texte focus que screenFocus.js sait préserver.
let selectedMissionMode = 'fixed'

// À appeler par roomScreen.js à chaque entrée dans une room (code différent
// ou ré-entrée) : sans ça, une sélection faite dans une room quittée sans
// démarrer resterait affichée dans la room suivante, potentiellement encore
// cochée sur "custom" alors que cette nouvelle room n'a aucune mission
// personnalisée (radio à la fois disabled et checked).
export function resetSelectedMissionMode() {
  selectedMissionMode = 'fixed'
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

      <ul id="player-list" role="list">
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

      <div class="paper-lift">
        <form id="add-mission-form">
          <label>
            Ajouter une mission personnalisée
            <input id="mission-text" name="text" required autocomplete="off" maxlength="${MAX_MISSION_TEXT_LENGTH}" />
          </label>
          <button type="submit">Ajouter</button>
        </form>
      </div>
      <p>${missionCountLabel(customMissionCount)}</p>
      <p id="add-mission-error" role="alert"></p>

      ${
        isHost
          ? `
            <div class="paper-lift">
              <form id="start-form">
                <fieldset>
                  <legend>Missions pour cette partie</legend>
                  <label>
                    <input type="radio" name="missionMode" value="fixed" ${selectedMissionMode === 'fixed' ? 'checked' : ''} />
                    Liste fixe uniquement
                  </label>
                  <label>
                    <input type="radio" name="missionMode" value="custom" ${customMissionCount === 0 ? 'disabled aria-describedby="custom-mode-hint"' : ''} ${selectedMissionMode === 'custom' ? 'checked' : ''} />
                    Missions personnalisées uniquement
                  </label>
                  ${customMissionCount === 0 ? '<p id="custom-mode-hint" class="field-hint">Ajoute au moins une mission personnalisée pour choisir ce mode.</p>' : ''}
                  <label>
                    <input type="radio" name="missionMode" value="both" ${selectedMissionMode === 'both' ? 'checked' : ''} />
                    Les deux combinées
                  </label>
                </fieldset>
                <button id="start-btn" type="submit" ${canStart ? '' : 'disabled class="button-unavailable" aria-describedby="start-hint"'}>Démarrer la partie</button>
                ${canStart ? '' : `<p id="start-hint">Il faut au moins ${MIN_PLAYERS_TO_START} joueurs pour démarrer.</p>`}
              </form>
            </div>
          `
          : '<p>En attente que l’hôte démarre la partie…</p>'
      }

      <p id="lobby-error" role="alert"></p>
    </section>
  `

  container.querySelector('#add-mission-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const errorEl = container.querySelector('#add-mission-error')
    errorEl.textContent = ''
    const text = container.querySelector('#mission-text').value.trim()
    if (!text) return

    const submitBtn = event.target.querySelector('button[type="submit"]')
    submitBtn.disabled = true
    try {
      await addCustomMission({ uid, code: room.code, text })
      // Le succès a déclenché un re-rendu du lobby (write -> subscribe) : on
      // requête l'input courant plutôt que de réutiliser une référence
      // potentiellement détachée par ce re-rendu.
      const currentInput = container.querySelector('#mission-text')
      if (currentInput) currentInput.value = ''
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
      errorEl.textContent = errorMessageFor(err)
      submitBtn.disabled = false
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
      const errorEl = container.querySelector('#lobby-error')
      const submitBtn = event.target.querySelector('button[type="submit"]')
      submitBtn.disabled = true
      try {
        await startGame({ uid, code: room.code, missionMode: selectedMissionMode })
      } catch (err) {
        errorEl.textContent = errorMessageFor(err)
        submitBtn.disabled = false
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
