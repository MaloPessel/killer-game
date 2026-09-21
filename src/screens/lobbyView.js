import { startGame, MIN_PLAYERS_TO_START } from '../data/index.js'

export function renderLobbyView(container, { room, uid }) {
  const isHost = uid === room.hostUid
  const playerEntries = Object.entries(room.players)
  const canStart = isHost && playerEntries.length >= MIN_PLAYERS_TO_START

  container.innerHTML = `
    <section id="lobby">
      <h1 tabindex="-1">En attente des joueurs</h1>
      <p>Code à partager : <span class="room-code">${room.code}</span></p>

      <ul id="player-list">
        ${playerEntries
          .map(
            ([playerUid, player]) => `
              <li>
                ${escapeHtml(player.pseudo)}
                ${playerUid === room.hostUid ? ' — hôte' : ''}
                ${playerUid === uid ? ' (toi)' : ''}
              </li>
            `
          )
          .join('')}
      </ul>

      ${
        isHost
          ? `
            <button id="start-btn" ${canStart ? '' : 'disabled'}>Démarrer la partie</button>
            ${canStart ? '' : `<p>Il faut au moins ${MIN_PLAYERS_TO_START} joueurs pour démarrer.</p>`}
          `
          : '<p>En attente que l’hôte démarre la partie…</p>'
      }

      <p id="lobby-error" role="alert"></p>
    </section>
  `

  if (isHost) {
    container.querySelector('#start-btn').addEventListener('click', async () => {
      const errorEl = container.querySelector('#lobby-error')
      try {
        await startGame({ uid, code: room.code })
      } catch (err) {
        errorEl.textContent = err.message
      }
    })
  }
}

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
