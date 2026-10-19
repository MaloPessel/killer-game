import { archivedNoticeHtml, ARCHIVED_TITLE, ARCHIVED_TITLE_ATTRS } from './archivedNotice.js'

// Room gelée (plus de 30 jours) : la partie ne finira jamais, « attends la
// fin » n'a plus de sens. Même titre que le lobby et la partie archivés (le
// focus y arrive au gel), et le talon rappelle l'élimination.
export function renderDeadView(container, { room } = {}) {
  const archived = room?.expired === true
  container.innerHTML = `
    <section id="dead">
      ${archived ? `<h1 tabindex="-1" ${ARCHIVED_TITLE_ATTRS}>${ARCHIVED_TITLE}</h1>` : '<h1 tabindex="-1">Tu es éliminé</h1>'}
      ${
        archived
          ? archivedNoticeHtml('dead')
          : `<div class="paper-lift">
        <div class="stub-card">
          <p>Tu as confirmé ton élimination&nbsp;: ta cible et ta mission sont passées à ton tueur. Attends la fin de la partie pour connaître le résultat.</p>
        </div>
      </div>`
      }
    </section>
  `
}
