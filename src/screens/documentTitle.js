const APP_NAME = 'Le jeu du Killer'

/**
 * Titre d'onglet de l'écran courant, dérivé de son h1 (« En chasse · Le jeu
 * du Killer ») : sans ça, tous les écrans portaient le même titre, et rien
 * dans la liste des onglets ni pour un lecteur d'écran ne disait où l'on
 * était (WCAG 2.4.2). Le h1 de l'accueil est le nom du jeu lui-même, d'où
 * le titre seul. `fallback` sert aux écrans sans h1 (chargement, room
 * introuvable, erreur d'identité). À appeler après chaque rendu : ne touche
 * au titre que s'il change, les re-rendus de même état sont donc gratuits.
 */
export function syncDocumentTitle(container, fallback) {
  const heading = container.querySelector('h1')?.textContent.trim() || fallback
  const title = heading && heading !== APP_NAME ? `${heading} · ${APP_NAME}` : APP_NAME
  if (document.title !== title) document.title = title
}
