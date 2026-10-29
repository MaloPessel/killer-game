import { escapeHtml } from './escapeHtml.js'
import { focusScreen } from './screenFocus.js'
import { syncDocumentTitle } from './documentTitle.js'

/**
 * Écran simple, sans jeu : un titre, une explication, un retour à
 * l'accueil. Pour les cas « partie introuvable », « partie inaccessible »,
 * « retiré de la partie », « connexion impossible ». Une situation, pas une
 * erreur : pas de rouge d'alerte, et un vrai h1 (structure, titre d'onglet,
 * focus à l'arrivée) plutôt qu'un paragraphe en role="alert".
 *
 * `focus` : faux quand l'appelant gère lui-même le focus (roomScreen.js ne
 * le déplace qu'à un changement d'état, et le rend sinon à l'élément qui
 * l'avait). `retry` : { label, onClick } ajoute une action « Réessayer », qui
 * prend alors le ruban (One Ribbon Rule) ; le retour à l'accueil devient un
 * simple lien.
 */
export function renderMessageScreen(container, { title, message, focus = true, retry = null }) {
  container.innerHTML = `
    <section id="message-screen">
      <h1 tabindex="-1">${escapeHtml(title)}</h1>
      <p class="message-screen-text">${escapeHtml(message)}</p>
      ${retry ? `<button id="message-retry-btn" type="button">${escapeHtml(retry.label)}</button>` : ''}
      <a href="#/"${retry ? '' : ' class="cta-link"'}>Retour à l’accueil</a>
    </section>
  `
  if (retry) container.querySelector('#message-retry-btn').addEventListener('click', retry.onClick)
  syncDocumentTitle(container)
  if (focus) focusScreen(container)
}
