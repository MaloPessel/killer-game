export function renderFinishedView(container, { room, uid }) {
  const winner = room.players[room.winnerUid]
  const isWinner = room.winnerUid === uid

  container.innerHTML = `
    <section id="finished">
      <h1 tabindex="-1">Partie terminée</h1>
      <div class="result-card">
        <p class="result-message ${isWinner ? 'result-message--win' : 'result-message--lose'}">
          ${
            isWinner
              ? 'Bravo, tu as gagné !'
              : `${escapeHtml(winner?.pseudo ?? '?')} a gagné la partie.`
          }
        </p>
      </div>
      <a href="#/" class="cta-link">Retour à l'accueil</a>
    </section>
  `
}

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
