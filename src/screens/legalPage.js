import { CONTACT_EMAIL } from '../contact.js'
import { isAppCheckActive } from '../data/index.js'
import { escapeHtml } from './escapeHtml.js'
import { recaptchaNoticeHtml } from './recaptchaNotice.js'

// Page « Mentions légales et confidentialité » (#/mentions, lot 7). Texte
// repris du brouillon de PLAN-PUBLIC.md (étape 1, E). Les mentions entre
// crochets ([À&nbsp;VÉRIFIER], [À&nbsp;COMPLÉTER]) sont volontaires : elles restent
// visibles tant qu'elles ne sont pas tranchées, et la checklist de bascule
// les reprend. Ce texte n'est pas un avis juridique.
//
// L'éditeur reste anonyme : la LCEN permet à un particulier de ne publier
// que les coordonnées de son hébergeur, à condition de lui avoir communiqué
// son identité. Aucun nom ne doit apparaître ici.

// Le contact vient d'une seule constante (contact.js). Sans « @ », c'est
// encore un marqueur à compléter : affiché tel quel, sans lien mailto.
function contactHtml() {
  if (!CONTACT_EMAIL.includes('@')) return escapeHtml(CONTACT_EMAIL).replace('[À ', '[À&nbsp;')
  return `<a href="mailto:${escapeHtml(CONTACT_EMAIL)}">${escapeHtml(CONTACT_EMAIL)}</a>`
}

// Paragraphe sur reCAPTCHA, seulement quand App Check est actif : sur
// staging, et en prod seulement si le levier d'urgence App Check est tiré
// (voir NOTES.md). Les phrases « aucun traceur » et « aucun bandeau » en
// dépendent aussi (renderLegalPage).
function abuseProtectionHtml() {
  if (!isAppCheckActive()) return ''
  return `
    <p id="abuse-protection"><strong>Protection contre les abus&nbsp;:</strong> pour protéger le jeu contre les robots, le site utilise reCAPTCHA Enterprise de Google. À chaque visite, ton navigateur charge des scripts depuis google.com et gstatic.com&nbsp;: Google reçoit ton adresse IP et des informations techniques sur ton navigateur, et peut déposer des cookies. [À&nbsp;TRANCHER avant activation en prod&nbsp;: base légale et consentement.]</p>
    ${recaptchaNoticeHtml()}
  `
}

export function renderLegalPage(container) {
  const contact = contactHtml()
  // App Check actif (staging, ou levier d'urgence tiré en prod) : Google
  // charge ses scripts et peut déposer des cookies, donc « aucun traceur » et
  // « aucun bandeau de consentement » ne tiennent plus.
  const appCheck = isAppCheckActive()
  container.innerHTML = `
    <section id="legal">
      <h1 tabindex="-1">Mentions légales et confidentialité</h1>

      <section class="reading-group">
        <h2 id="legal-notice-heading">Mentions légales</h2>
        <dl class="legal-facts">
          <dt>Éditeur</dt>
          <dd>Particulier, identité communiquée à l’hébergeur (LCEN, art.&nbsp;[À&nbsp;VÉRIFIER&nbsp;: numérotation issue de la loi SREN n°&nbsp;2024-449 du 21&nbsp;mai 2024]).</dd>
          <dt>Contact</dt>
          <dd>${contact}</dd>
          <dt>Hébergement du site</dt>
          <dd>
            Netlify, Inc.<br />
            101 2nd Street, San Francisco, CA 94105, États-Unis [À&nbsp;VÉRIFIER]<br />
            Téléphone&nbsp;: [À&nbsp;COMPLÉTER]<br />
            <a href="mailto:privacy@netlify.com">privacy@netlify.com</a> · <a href="https://www.netlify.com" target="_blank" rel="noopener noreferrer">netlify.com<span class="visually-hidden"> (nouvel onglet)</span></a>
          </dd>
          <dt>Hébergement des données de jeu</dt>
          <dd>
            Google Ireland Limited (Firebase)<br />
            Gordon House, Barrow Street, Dublin&nbsp;4, Irlande [À&nbsp;VÉRIFIER]
          </dd>
        </dl>
      </section>

      <section class="reading-group">
        <h2 id="privacy-heading">Confidentialité</h2>
        <p>Le jeu du Killer ne demande ni compte, ni e-mail, ni nom réel. ${appCheck ? 'Il n’affiche aucune publicité et n’utilise aucun outil de mesure d’audience (voir «&nbsp;Protection contre les abus&nbsp;» plus bas).' : 'Il n’affiche aucune publicité et n’utilise aucun traceur ni outil de mesure d’audience.'}</p>
        <p><strong>Données enregistrées&nbsp;:</strong></p>
        <ul class="reading-list">
          <li>un identifiant anonyme, créé par Firebase Authentication à ta première visite et gardé dans ton navigateur pour que tu retrouves ta partie&nbsp;;</li>
          <li>le pseudo que tu choisis (n’y mets pas ton nom complet si tu ne veux pas être reconnaissable)&nbsp;;</li>
          <li>les données de partie&nbsp;: code de la room, cible et mission attribuées, missions personnalisées que tu as écrites, déclarations, confirmations et refus d’élimination.</li>
        </ul>
        <p><strong>Finalité et base légale&nbsp;:</strong> faire fonctionner la partie que tu as rejointe (exécution du service demandé, art.&nbsp;6.1.b du RGPD).</p>
        <p><strong>Destinataires&nbsp;:</strong> les autres joueurs de ta room voient ton pseudo et l’historique des éliminations. Leurs appareils reçoivent aussi le texte des missions personnalisées, que l’écran ne montre qu’à leur auteur avant le tirage. Ta cible et ta mission ne s’affichent que pour toi. Techniquement, d’autres appareils en connaissent une partie&nbsp;: celui de l’hôte, qui tire toutes les attributions au lancement&nbsp;; ceux de tous les joueurs de la room, qui reçoivent chaque accusation en attente (qui accuse qui, avec quelle mission)&nbsp;; et celui de ta cible, qui tire ta nouvelle mission si elle refuse ton élimination.</p>
        <p><strong>Lieu de stockage&nbsp;:</strong> les données de partie sont stockées dans l’Union européenne (Belgique, région europe-west1). L’authentification Firebase peut traiter ton identifiant anonyme aux États-Unis (Google, cadre EU-US Data Privacy Framework) [À&nbsp;VÉRIFIER].</p>
        <p><strong>Durée de conservation&nbsp;:</strong> une room est figée 30&nbsp;jours après sa création, puis supprimée avec ses données lors de la purge mensuelle suivante, donc au plus tard deux mois environ après sa création. L’horodatage de ta dernière création de room, qui sert à limiter le spam, est supprimé de la même façon. L’identifiant anonyme reste dans ton navigateur jusqu’à ce que tu effaces les données du site.</p>
        <p><strong>Stockage local&nbsp;:</strong> le site garde ton identifiant de session dans ton navigateur. ${appCheck ? 'C’est strictement nécessaire au service. [À&nbsp;TRANCHER&nbsp;: consentement pour les cookies de reCAPTCHA, voir plus bas.]' : 'C’est strictement nécessaire au service&nbsp;: aucun bandeau de consentement n’est donc requis.'}</p>
        <p><strong>Tes droits&nbsp;:</strong> accès, rectification, effacement. Écris à ${contact} en donnant le code de la room et ton pseudo, puisque rien d’autre ne permet de te retrouver. Tu peux aussi saisir la CNIL (<a href="https://www.cnil.fr" target="_blank" rel="noopener noreferrer">cnil.fr<span class="visually-hidden"> (nouvel onglet)</span></a>).</p>
        <p><strong>Hébergeur du site&nbsp;:</strong> Netlify enregistre l’adresse IP des visiteurs dans ses journaux techniques [À&nbsp;VÉRIFIER&nbsp;: durée de conservation selon la politique de Netlify].</p>
        ${abuseProtectionHtml()}
      </section>

      <section class="reading-group">
        <h2 id="real-life-heading">Jouer dans la vraie vie</h2>
        <p>Le jeu se déroule dans le monde réel, et chaque joueur reste responsable de ses actes. Aucune mission ne justifie de se mettre en danger ou de mettre quelqu’un d’autre en danger (circulation, hauteur, objets dangereux…), d’entrer dans un lieu privé sans y être invité, ou d’avoir un contact physique avec quelqu’un qui n’y a pas consenti. Si une mission l’exige, ne la fais pas.</p>
        <p>Les missions personnalisées sont écrites par les joueurs eux-mêmes&nbsp;: l’éditeur ne les relit pas et n’en est pas responsable. Personne ne relit les missions des autres, pas même l’hôte de la partie&nbsp;: chacun est responsable de celles qu’il écrit, et peut les modifier ou les supprimer avant le lancement. L’hôte reste l’arbitre de la partie.</p>
      </section>

      <a class="cta-link" href="#/">Retour à l’accueil</a>
    </section>
  `
}
