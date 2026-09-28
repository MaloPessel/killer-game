import { errorMessageFor } from '../errors/errorMessages.js'

let refs = null
let sessionId = 0
// Clé passée par l'appelant de la boîte actuellement ouverte (voir
// closeConfirmDialog). Seulement significative tant que la boîte est ouverte.
let currentKey = null

function ensureDialog() {
  if (refs) return refs

  const dialog = document.createElement('dialog')
  dialog.className = 'confirm-dialog paper-lift'
  dialog.setAttribute('aria-labelledby', 'confirm-dialog-title')
  dialog.setAttribute('aria-describedby', 'confirm-dialog-message')
  dialog.innerHTML = `
    <div class="confirm-dialog-card">
      <h2 id="confirm-dialog-title"></h2>
      <p id="confirm-dialog-message"></p>
      <p id="confirm-dialog-error" class="error-line" role="alert"></p>
      <div class="confirm-dialog-actions">
        <button type="button" class="confirm-dialog-cancel button-secondary"></button>
        <button type="button" class="confirm-dialog-confirm"></button>
      </div>
    </div>
  `
  document.body.appendChild(dialog)

  refs = {
    dialog,
    titleEl: dialog.querySelector('#confirm-dialog-title'),
    messageEl: dialog.querySelector('#confirm-dialog-message'),
    errorEl: dialog.querySelector('#confirm-dialog-error'),
    confirmBtn: dialog.querySelector('.confirm-dialog-confirm'),
    cancelBtn: dialog.querySelector('.confirm-dialog-cancel'),
  }

  // Un clic sur le <dialog> lui-même (pas sur sa carte interne) touche le
  // fond assombri : équivaut à Annuler. Bloqué, comme Annuler et Echap
  // ci-dessous, tant que la confirmation est en cours (onConfirm en vol) —
  // sinon la fermeture est immédiate et rapporte une annulation alors que
  // l'action, elle, continue et finit par aboutir.
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) return
    if (refs.confirmBtn.disabled) return
    dialog.close()
  })

  // Echap déclenche 'cancel' avant 'close' et ferme par défaut — même garde
  // que le clic sur le fond pendant qu'une confirmation est en vol.
  dialog.addEventListener('cancel', (event) => {
    if (refs.confirmBtn.disabled) event.preventDefault()
  })

  return refs
}

/**
 * Ferme la boîte sans attendre, si elle est ouverte — y compris pendant
 * qu'un onConfirm est en vol (contrairement à Annuler/Echap/clic sur le
 * fond, volontairement bloqués tant qu'une confirmation est en cours).
 *
 * Sans argument : fermeture inconditionnelle, à appeler quand l'écran qui
 * l'a ouverte disparaît pour une autre raison que la boîte elle-même
 * (changement de route, main.js) : montée sur document.body, la boîte ne
 * fait sinon partie d'aucun sous-arbre qu'un changement d'écran démonte, et
 * resterait ouverte au-dessus du nouvel écran avec une closure onConfirm
 * toujours liée à l'ancienne room/uid.
 *
 * Avec `key` : ne ferme que si la boîte ouverte a été ouverte avec cette
 * même clé, no-op total sinon (y compris sans invalider la session en
 * cours). gameView.js ferme ainsi chaque boîte sur la condition de SON rôle
 * uniquement : un joueur à la fois victime (claim sur lui) et tueur (claim
 * déclaré par lui) ne doit pas voir sa boîte d'annulation fermée parce que
 * le claim sur lui a disparu, ni l'inverse.
 */
export function closeConfirmDialog(key) {
  if (key !== undefined && (!refs?.dialog.open || currentKey !== key)) return
  if (refs?.dialog.open) refs.dialog.close()
  // Invalide toute session en vol même si aucune nouvelle boîte ne se
  // rouvre ensuite (sans quoi un handleConfirm() encore en attente au
  // moment de cette fermeture forcée resterait « courant » et continuerait
  // à écrire dans la boîte, désormais cachée, une fois sa promesse réglée).
  sessionId++
}

/**
 * Ouvre une boîte de confirmation générique, stylée, montée en singleton sur
 * document.body (pas dans l'arbre d'un écran) pour survivre à un re-rendu de
 * ce dernier pendant que la boîte est ouverte — voir gameView.js et le plan
 * pour le cas concret (confirmKill fait passer l'écran en 'dead' pendant que
 * la boîte est encore ouverte).
 *
 * Résout `true` seulement si `onConfirm()` a réussi et fermé la boîte ;
 * résout `false` pour toute annulation (bouton Annuler, Echap, clic sur le
 * fond, ou fermeture forcée par closeConfirmDialog()). Ne rejette jamais :
 * une erreur d'`onConfirm()` s'affiche dans la boîte elle-même et la laisse
 * ouverte pour réessayer.
 *
 * `key` (facultatif) identifie le rôle de l'appelant, pour qu'un
 * closeConfirmDialog(key) ne ferme que ses propres boîtes (voir plus haut).
 */
export function openConfirmDialog({ title, message, confirmLabel, cancelLabel, onConfirm, key = null }) {
  const { dialog, titleEl, messageEl, errorEl, confirmBtn, cancelBtn } = ensureDialog()
  if (dialog.open) dialog.close()
  currentKey = key

  // Identifie cet appel face aux autres appels sur ce même singleton. Un
  // onConfirm() en vol quand closeConfirmDialog() force la fermeture (ou
  // qu'un timeout côté appelant règle sa propre promesse sans annuler la
  // vraie requête sous-jacente) continue de tourner après coup — si une
  // nouvelle boîte s'est rouverte entre-temps, sa résolution tardive ne doit
  // pas toucher au dialogue de CETTE nouvelle session (le fermer, réécrire
  // son message d'erreur, rebasculer ses boutons).
  const mySession = ++sessionId

  titleEl.textContent = title
  messageEl.textContent = message
  errorEl.textContent = ''
  confirmBtn.textContent = confirmLabel
  cancelBtn.textContent = cancelLabel
  confirmBtn.disabled = false
  cancelBtn.disabled = false

  return new Promise((resolve) => {
    // Variable de clôture plutôt que dialog.returnValue : ce dernier est un
    // champ DOM qui survit à cet appel sur le singleton réutilisé, et
    // n'est remis à zéro par close() que si on lui passe un argument — une
    // boîte rouverte après un précédent appel confirmé aurait autrement
    // résolu son premier Annuler/Echap à `true`.
    let confirmed = false

    function cleanup() {
      confirmBtn.removeEventListener('click', handleConfirm)
      cancelBtn.removeEventListener('click', handleCancel)
      dialog.removeEventListener('close', handleClose)
    }

    async function handleConfirm() {
      confirmBtn.disabled = true
      cancelBtn.disabled = true
      errorEl.textContent = ''
      try {
        await onConfirm()
        if (mySession !== sessionId) return // une session plus récente a pris le relais entre-temps
        confirmed = true
        dialog.close()
      } catch (err) {
        if (mySession !== sessionId) return
        errorEl.textContent = errorMessageFor(err)
        confirmBtn.disabled = false
        cancelBtn.disabled = false
      }
    }

    function handleCancel() {
      dialog.close()
    }

    function handleClose() {
      cleanup()
      resolve(confirmed)
    }

    confirmBtn.addEventListener('click', handleConfirm)
    cancelBtn.addEventListener('click', handleCancel)
    dialog.addEventListener('close', handleClose)

    dialog.showModal()
    // Action irréversible : un Entrée/Espace réflexe juste après l'apparition
    // de la boîte ne doit pas confirmer par accident.
    cancelBtn.focus()
  })
}
