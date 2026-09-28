// Dernier type d'interaction du joueur, posé sur <html data-input="...">.
//
// Les écrans donnent le focus à leur h1 par script (screenFocus.js), pour
// que le lecteur d'écran et le clavier repartent du haut du nouvel écran.
// Chromium affiche alors l'anneau :focus-visible sur ce h1 même pour un
// joueur à la souris, dès le chargement et après un clic suivi d'un
// changement de route. style.css ne garde l'anneau du h1 que si la dernière
// interaction était au clavier ; sans interaction préalable, pas d'anneau.
// Les éléments interactifs gardent leur anneau dans tous les cas.
//
// Phase de capture : un stopPropagation() d'un handler ne doit pas masquer
// l'interaction.
export function trackInputModality() {
  const root = document.documentElement
  window.addEventListener('keydown', () => (root.dataset.input = 'keyboard'), true)
  window.addEventListener('pointerdown', () => (root.dataset.input = 'pointer'), true)
}
