let dialogEl = null

function ensureDialog() {
  if (dialogEl) return dialogEl

  dialogEl = document.createElement('dialog')
  dialogEl.className = 'confirm-dialog'
  dialogEl.innerHTML = `
    <div class="confirm-dialog-card">
      <h2 id="confirm-dialog-title"></h2>
      <p id="confirm-dialog-message"></p>
      <p id="confirm-dialog-error" role="alert"></p>
      <div class="confirm-dialog-actions">
        <button type="button" class="confirm-dialog-cancel button-secondary"></button>
        <button type="button" class="confirm-dialog-confirm"></button>
      </div>
    </div>
  `
  document.body.appendChild(dialogEl)

  // Un clic sur le <dialog> lui-même (pas sur sa carte interne) touche le
  // fond assombri : équivaut à Annuler. Bloqué, comme Annuler et Echap
  // ci-dessous, tant que la confirmation est en cours (onConfirm en vol) —
  // sinon la fermeture est immédiate et rapporte une annulation alors que
  // l'action, elle, continue et finit par aboutir.
  dialogEl.addEventListener('click', (event) => {
    if (event.target !== dialogEl) return
    if (dialogEl.querySelector('.confirm-dialog-confirm').disabled) return
    dialogEl.close()
  })

  // Echap déclenche 'cancel' avant 'close' et ferme par défaut — même garde
  // que le clic sur le fond pendant qu'une confirmation est en vol.
  dialogEl.addEventListener('cancel', (event) => {
    if (dialogEl.querySelector('.confirm-dialog-confirm').disabled) event.preventDefault()
  })

  return dialogEl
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
 * fond). Ne rejette jamais : une erreur d'`onConfirm()` s'affiche dans la
 * boîte elle-même et la laisse ouverte pour réessayer.
 *
 * Un champ `tone`/`variant` pourra être ajouté plus tard (ex. pour une
 * annulation de kill ou un refus de mort à venir) sans changer cette forme.
 */
export function openConfirmDialog({ title, message, confirmLabel, cancelLabel, onConfirm }) {
  const dialog = ensureDialog()
  if (dialog.open) dialog.close()
  // close() ci-dessus ne réinitialise returnValue que s'il reçoit un
  // argument : sans ce reset explicite, rouvrir ce singleton après un appel
  // précédent confirmé referme ici sur un Annuler/Echap en résolvant `true`
  // (returnValue encore à 'confirmed' de la fois précédente).
  dialog.returnValue = ''

  const titleEl = dialog.querySelector('#confirm-dialog-title')
  const messageEl = dialog.querySelector('#confirm-dialog-message')
  const errorEl = dialog.querySelector('#confirm-dialog-error')
  const confirmBtn = dialog.querySelector('.confirm-dialog-confirm')
  const cancelBtn = dialog.querySelector('.confirm-dialog-cancel')

  titleEl.textContent = title
  messageEl.textContent = message
  errorEl.textContent = ''
  confirmBtn.textContent = confirmLabel
  cancelBtn.textContent = cancelLabel
  confirmBtn.disabled = false
  cancelBtn.disabled = false

  return new Promise((resolve) => {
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
        dialog.close('confirmed')
      } catch (err) {
        errorEl.textContent = err.message
        confirmBtn.disabled = false
        cancelBtn.disabled = false
      }
    }

    function handleCancel() {
      dialog.close()
    }

    function handleClose() {
      cleanup()
      resolve(dialog.returnValue === 'confirmed')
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
