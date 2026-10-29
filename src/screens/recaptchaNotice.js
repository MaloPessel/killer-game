import { isAppCheckActive } from '../data/index.js'

// Mention reCAPTCHA. App Check masque le badge de reCAPTCHA (il le rend dans
// un conteneur en display: none), et les conditions de Google n'autorisent
// ce masquage que si cette mention, avec ses deux liens, figure dans le
// parcours de l'utilisateur. Rendue uniquement quand App Check est actif :
// sur staging, jamais en prod tant que le « levier d'urgence App Check »
// (PLAN-PUBLIC.md ; « App Check emergency lever » dans NOTES.md) n'est pas
// tiré. L'accueil l'affiche, et la page mentions et confidentialité
// (legalPage.js) la reprend telle quelle.
//
// Liens dans un nouvel onglet : l'accueil garde le pseudo déjà tapé, et
// hors de l'accueil, quitter l'app couperait la partie.
export function recaptchaNoticeHtml() {
  if (!isAppCheckActive()) return ''
  return `
    <p id="recaptcha-notice" class="fine-print">
      Ce site est protégé par reCAPTCHA : les
      <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">règles de confidentialité<span class="visually-hidden"> (nouvel onglet)</span></a>
      et les
      <a href="https://policies.google.com/terms" target="_blank" rel="noopener noreferrer">conditions d’utilisation<span class="visually-hidden"> (nouvel onglet)</span></a>
      de Google s’appliquent.
    </p>`
}
