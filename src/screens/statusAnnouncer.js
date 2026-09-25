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

/**
 * Remplace le texte annoncé. Idempotent : réécrire le même texte à chaque
 * rendu ne touche pas au DOM, donc ne ré-annonce rien — pas besoin pour
 * l'appelant de savoir si l'état a changé. Une chaîne vide retire
 * l'annonce, et permet de ré-annoncer le même texte s'il revient ensuite.
 */
export function setStatusAnnouncement(text) {
  const el = getRegion()
  if (el.textContent !== text) el.textContent = text
}
