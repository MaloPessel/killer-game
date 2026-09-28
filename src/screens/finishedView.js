import { resolveMissionText } from '../game/missions.js'

export function renderFinishedView(container, { room, uid }) {
  const winner = room.players[room.winnerUid]
  const isWinner = room.winnerUid === uid

  // Un kill par victime, jamais plus (voir game/claims.js) : trier par
  // confirmedAt reconstruit l'ordre chronologique réel de la partie, pas
  // seulement l'ordre d'insertion dans l'objet.
  const killEntries = Object.values(room.kills ?? {}).sort((a, b) => a.confirmedAt - b.confirmedAt)

  container.innerHTML = `
    <section id="finished">
      <h1 tabindex="-1">Partie terminée</h1>
      <div class="paper-lift">
        <div class="result-card">
          <p class="result-message ${isWinner ? 'result-message--win' : 'result-message--lose'}">
            ${
              isWinner
                ? 'Bravo, tu as gagné !'
                : `${escapeHtml(winner?.pseudo ?? '?')} a gagné la partie.`
            }
          </p>
        </div>
      </div>

      ${
        killEntries.length > 0
          ? `
            <div>
              <h2>Résumé de la partie</h2>
              <ol id="kill-log-list" role="list">
                ${killEntries
                  .map(
                    (entry) => `
                      <li>
                        <p>
                          <strong>${escapeHtml(room.players[entry.killerUid]?.pseudo ?? '?')}</strong>
                          a éliminé
                          <strong>${escapeHtml(room.players[entry.victimUid]?.pseudo ?? '?')}</strong>
                        </p>
                        <p class="kill-log-mission">Mission : « ${escapeHtml(resolveMissionText(entry.missionId, room.customMissions))} »</p>
                      </li>
                    `
                  )
                  .join('')}
              </ol>
            </div>
          `
          : ''
      }

      <a href="#/" class="cta-link">Retour à l'accueil</a>
    </section>
  `
}

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
