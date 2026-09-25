export function renderDeadView(container) {
  container.innerHTML = `
    <section id="dead">
      <h1 tabindex="-1">Tu es éliminé</h1>
      <div class="paper-lift">
        <div class="stub-card">
          <p>Ta cible a confirmé ton élimination. Attends la fin de la partie pour connaître le résultat.</p>
        </div>
      </div>
    </section>
  `
}
