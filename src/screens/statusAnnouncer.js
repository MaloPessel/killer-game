/**
 * Région live polie (role="status") persistante, montée une fois sur
 * document.body, hors de tout conteneur d'écran : chaque écran remplace son
 * innerHTML à chaque mise à jour de room, et un nœud role="status" inséré
 * en même temps que son contenu n'est pas annoncé de façon fiable par tous
 * les lecteurs d'écran. Ici le nœud existe déjà, vide, avant la première
 * annonce ; on ne fait que changer son texte.
 *
 * Visuellement masquée : le texte visible reste rendu par l'écran lui-même
 * (ex. #refusal-notice dans gameView.js), cette région ne sert qu'à
 * l'annonce.
 */
let region = null

function getRegion() {
  if (!region) {
    region = document.createElement('div')
    region.className = 'visually-hidden'
    region.setAttribute('role', 'status')
    document.body.append(region)
  }
  return region
}

// Créée dès l'import (gameView.js, chargé au démarrage de l'app) plutôt qu'au
// premier appel : la région doit être dans le DOM avant qu'on y écrive.
getRegion()

// Texte à écrire dans la région dès que la boîte modale ouverte se ferme,
// ou null s'il n'y a rien en attente. Pendant qu'un <dialog> est ouvert en
// modal (showModal(), confirmDialog.js), tout ce qui est hors de la boîte,
// cette région comprise, est inerte : un changement de texte y est perdu,
// jamais annoncé, et rien ne le ré-annonce ensuite puisque le texte ne
// change plus. On attend donc la fermeture pour l'écrire.
let pending = null

function modalDialogOpen() {
  try {
    return document.querySelector('dialog:modal') !== null
  } catch {
    // Navigateur sans :modal : confirmDialog.js est le seul à ouvrir des
    // <dialog>, et toujours en modal.
    return document.querySelector('dialog[open]') !== null
  }
}

function writeRegion(text) {
  const el = getRegion()
  // Comparé au contenu réel de la région, pas au texte en attente : c'est
  // lui qui décide si le lecteur d'écran a quelque chose de nouveau à lire.
  if (el.textContent !== text) el.textContent = text
}

// 'close' ne bouillonne pas, mais la phase de capture sur document le voit
// pour n'importe quel <dialog>. Écouté ici plutôt que signalé par
// confirmDialog.js, pour qu'un composant n'ait pas à importer src/screens/.
// L'événement arrive après dialog.close(), dans une tâche à part : un appel
// fait entre-temps, hors modale, a déjà écrit et vidé `pending`.
document.addEventListener(
  'close',
  (event) => {
    if (!(event.target instanceof HTMLDialogElement)) return
    if (pending === null || modalDialogOpen()) return
    const text = pending
    pending = null
    writeRegion(text)
  },
  true
)

/**
 * Remplace le texte annoncé. Idempotent : réécrire le même texte à chaque
 * rendu ne touche pas au DOM, donc ne ré-annonce rien — pas besoin pour
 * l'appelant de savoir si l'état a changé. Une chaîne vide retire
 * l'annonce, et permet de ré-annoncer le même texte s'il revient ensuite.
 *
 * Boîte modale ouverte : rien n'est écrit, le texte est mémorisé et écrit à
 * sa fermeture. Chaque appel remplace le texte mémorisé, chaîne vide
 * comprise : la région n'annonce à la fermeture que ce qui est encore vrai.
 */
export function setStatusAnnouncement(text) {
  if (modalDialogOpen()) {
    pending = text
    return
  }
  pending = null
  writeRegion(text)
}
