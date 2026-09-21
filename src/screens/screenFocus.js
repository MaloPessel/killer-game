/**
 * Déplace le focus vers l'élément pertinent d'un écran qui vient d'être
 * (re-)rendu, au lieu de le laisser retomber sur document.body une fois
 * l'ancien sous-arbre DOM détruit par un innerHTML de remplacement.
 *
 * `preferredSelector` cible un élément plus précis que le titre quand la
 * transition en cours en a un (ex. le bouton de confirmation de kill) ;
 * sinon on retombe sur le h1 de l'écran. Les deux doivent porter
 * tabindex="-1" pour être focusables sans entrer dans l'ordre de tabulation.
 */
export function focusScreen(container, preferredSelector) {
  const target =
    (preferredSelector && container.querySelector(preferredSelector)) ||
    container.querySelector('h1')
  target?.focus()
}

/**
 * Restaure le focus sur l'élément qui l'avait avant un re-rendu, s'il
 * existe toujours au même id dans le nouveau DOM. Utilisé quand l'état de
 * vue n'a pas changé (ex. un autre joueur rejoint le lobby) : la mise à
 * jour ne doit pas voler le focus, juste ne pas le perdre s'il était déjà
 * sur un élément du conteneur.
 */
export function restoreFocus(container, elementId) {
  if (!elementId) return
  container.querySelector(`#${CSS.escape(elementId)}`)?.focus()
}

/**
 * Capture l'id de l'élément actuellement focus s'il est dans le
 * conteneur, à appeler juste avant de remplacer le DOM.
 */
export function captureFocusedId(container) {
  const focused = document.activeElement
  if (focused && focused.id && container.contains(focused)) {
    return focused.id
  }
  return null
}
