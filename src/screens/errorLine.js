// Ligne d'erreur qui survit aux re-rendus complets des écrans de room.
//
// Chaque mise à jour de room remplace tout le innerHTML de l'écran, y
// compris celles d'un autre joueur : une ligne d'erreur recréée vide à
// chaque rendu effaçait le message avant qu'on ait pu le lire. Le texte est
// donc tenu par l'écran (variable de module) et ré-injecté à chaque rendu.
//
// Le rôle alert, lui, n'est posé que sur une ligne vide : un nœud
// role="alert" recréé avec son texte déjà dedans serait ré-annoncé par les
// lecteurs d'écran à chaque mise à jour sans rapport. Un message persistant
// reste visible sans rôle live (il a déjà été annoncé à son écriture), et
// clearErrorLine() remet le rôle avant la prochaine tentative, pour que le
// message suivant soit annoncé.

import { escapeHtml } from './escapeHtml.js'

// `tone` : 'error' (rouge d'alerte) ou 'info', pour un message qui informe
// sans signaler d'échec (« tu es toujours en jeu ») : couleur du texte
// courant, comme l'avis de refus (#refusal-notice, DESIGN.md).
export function errorLineHtml(id, text, tone = 'error') {
  const toneClass = tone === 'info' ? ' is-info' : ''
  return text
    ? `<p id="${id}" class="error-line${toneClass}">${escapeHtml(text)}</p>`
    : `<p id="${id}" class="error-line" role="alert"></p>`
}

// Au début d'une action : vide la ligne et la réarme en région live.
export function clearErrorLine(container, id) {
  const el = container.querySelector(`#${id}`)
  if (!el) return
  el.setAttribute('role', 'alert')
  el.classList.remove('is-info')
  el.textContent = ''
}

// Relu au moment de l'erreur, pas capturé au clic : l'écran a pu être re-rendu
// pendant l'attente. Sans effet si la ligne n'existe plus (écran quitté).
export function showErrorLine(container, id, text, tone = 'error') {
  const el = container.querySelector(`#${id}`)
  if (!el) return
  el.classList.toggle('is-info', tone === 'info')
  el.textContent = text
}
