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

export function errorLineHtml(id, text) {
  return text
    ? `<p id="${id}" class="error-line">${escapeHtml(text)}</p>`
    : `<p id="${id}" class="error-line" role="alert"></p>`
}

// Au début d'une action : vide la ligne et la réarme en région live.
export function clearErrorLine(container, id) {
  const el = container.querySelector(`#${id}`)
  if (!el) return
  el.setAttribute('role', 'alert')
  el.textContent = ''
}

// Relu au moment de l'erreur, pas capturé au clic : l'écran a pu être re-rendu
// pendant l'attente. Sans effet si la ligne n'existe plus (écran quitté).
export function showErrorLine(container, id, text) {
  const el = container.querySelector(`#${id}`)
  if (el) el.textContent = text
}

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
