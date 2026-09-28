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
 * sur un élément du conteneur. Réassigne aussi la valeur capturée par
 * `captureFocusedId` si l'élément restauré en a une (ex. un champ de saisie
 * en cours de frappe), puisqu'un remplacement complet du DOM via innerHTML
 * repart sinon d'un champ vide — et la position du curseur avec elle,
 * sans quoi réassigner `.value` seule ramène systématiquement le curseur
 * en fin de texte, y compris en pleine frappe au milieu d'un mot.
 */
export function restoreFocus(container, focused) {
  if (focused?.heading) {
    container.querySelector('h1')?.focus()
    return
  }
  if (!focused?.id) return
  const target = container.querySelector(`#${CSS.escape(focused.id)}`)
  if (!target) return
  if (focused.value !== undefined && 'value' in target) {
    target.value = focused.value
    if (focused.selectionStart != null && 'setSelectionRange' in target) {
      target.setSelectionRange(focused.selectionStart, focused.selectionEnd)
    }
  }
  target.focus()
}

/**
 * Capture l'id (et, s'il en a une, la valeur + la position du curseur) de
 * l'élément actuellement focus s'il est dans le conteneur, à appeler juste
 * avant de remplacer le DOM.
 *
 * Le h1 de l'écran n'a pas d'id : il est capturé par un marqueur
 * (`{ heading: true }`) plutôt que par id, et restoreFocus remet le focus
 * sur le h1 du nouveau rendu. Sans ça, le focus posé sur le h1 par
 * focusScreen (changement d'état, fermeture d'une boîte) retombait sur
 * document.body à la première mise à jour sans rapport. Marqueur seulement
 * si le h1 avait le focus : restoreFocus ne le prend jamais de lui-même.
 */
export function captureFocusedId(container) {
  const focused = document.activeElement
  if (focused && focused.tagName === 'H1' && container.contains(focused)) {
    return { heading: true }
  }
  if (focused && focused.id && container.contains(focused)) {
    return {
      id: focused.id,
      value: 'value' in focused ? focused.value : undefined,
      ...readSelection(focused),
    }
  }
  return null
}

// Position du curseur d'un champ texte, ou rien. Un input radio/checkbox a
// bien selectionStart, mais il vaut null (ou lève selon le moteur), et
// setSelectionRange y lève InvalidStateError : sans ce filtre, restaurer le
// focus d'un bouton radio du lobby faisait échouer tout le re-rendu.
function readSelection(el) {
  try {
    if (typeof el.selectionStart !== 'number') return {}
    return { selectionStart: el.selectionStart, selectionEnd: el.selectionEnd }
  } catch {
    return {}
  }
}
