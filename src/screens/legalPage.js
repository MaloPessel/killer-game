import { CONTACT_EMAIL } from '../contact.js'
import { isAppCheckActive } from '../data/index.js'
import { escapeHtml } from './escapeHtml.js'
import { recaptchaNoticeHtml } from './recaptchaNotice.js'

// Page « Mentions légales et confidentialité » (#/mentions, lot 7). Texte
// repris du brouillon de PLAN-PUBLIC.md (étape 1, E), valeurs vérifiées
// avant la bascule. Seuls restent entre crochets : l'e-mail de contact
// (contact.js) et, quand App Check est actif, les deux points reCAPTCHA à
// trancher dans la procédure du levier d'urgence. Ce texte n'est pas un avis
// juridique.
//
// L'éditeur reste anonyme : l'article 1-1, II, de la LCEN (loi n° 2004-575
// du 21 juin 2004, texte en vigueur sur Légifrance, JORFTEXT000000801164)
// permet à un particulier de ne publier que le nom et l'adresse de son
// hébergeur, à condition de lui avoir communiqué son identité. Le téléphone
// de l'hébergeur n'est exigé qu'au I, pour un éditeur identifié. Aucun nom
// ne doit apparaître ici.

// Le contact vient d'une seule constante (contact.js). Sans « @ », c'est
// encore un marqueur à compléter : affiché tel quel, sans lien mailto, son
// premier mot lié au suivant par une espace insécable (jamais coupé en fin
// de ligne).
function contactHtml() {
  if (!CONTACT_EMAIL.includes('@')) return escapeHtml(CONTACT_EMAIL).replace(/^\[(\S+) /, '[$1&nbsp;')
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
          <dd>Particulier ayant choisi de rester anonyme, conformément à l’article&nbsp;1-1, II, de la loi n°&nbsp;2004-575 du 21&nbsp;juin 2004 pour la confiance dans l’économie numérique. Son identité a été communiquée à l’hébergeur.</dd>
          <dt>Contact</dt>
          <dd>${contact}</dd>
          <dt>Hébergement du site</dt>
          <dd>
            Netlify, Inc.<br />
            101 2nd Street, San Francisco, CA&nbsp;94105, États-Unis<br />
            <a href="mailto:privacy@netlify.com">privacy@netlify.com</a> · <a href="https://www.netlify.com" target="_blank" rel="noopener noreferrer">netlify.com<span class="visually-hidden"> (nouvel onglet)</span></a>
          </dd>
          <dt>Hébergement des données de jeu</dt>
          <dd>
            Google Ireland Limited (Firebase)<br />
            Gordon House, Barrow Street, Dublin&nbsp;4, D04&nbsp;E5W5, Irlande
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
          <li>les données de partie&nbsp;: code de la partie, cible et mission attribuées, missions personnalisées que tu as écrites, déclarations, confirmations et refus d’élimination.</li>
        </ul>
        <p><strong>Finalité et base légale&nbsp;:</strong> faire fonctionner la partie que tu as rejointe (exécution du service demandé, art.&nbsp;6.1.b du RGPD).</p>
        <p><strong>Destinataires&nbsp;:</strong> les autres joueurs de ta partie voient ton pseudo et l’historique des éliminations. Leurs appareils reçoivent aussi le texte des missions personnalisées, que l’écran ne montre qu’à leur auteur avant le tirage. Ta cible et ta mission ne s’affichent que pour toi. Techniquement, d’autres appareils en connaissent une partie&nbsp;: celui de l’hôte, qui tire toutes les attributions au lancement&nbsp;; ceux de tous les joueurs de la partie, qui reçoivent chaque accusation en attente (qui accuse qui, avec quelle mission)&nbsp;; et celui de ta cible, qui tire ta nouvelle mission si elle refuse ton élimination.</p>
        <p><strong>Lieu de stockage&nbsp;:</strong> les données de partie sont stockées dans l’Union européenne (Belgique, région europe-west1). L’authentification Firebase peut traiter ton identifiant anonyme et ton adresse IP aux États-Unis&nbsp;; Google adhère au cadre EU-U.S. Data Privacy Framework. Les adresses IP journalisées par Firebase Authentication sont conservées quelques semaines.</p>
        <p><strong>Durée de conservation&nbsp;:</strong> une partie est figée 30&nbsp;jours après sa création, puis supprimée avec ses données lors de la purge mensuelle suivante, donc au plus tard deux mois environ après sa création. L’horodatage de ta dernière création de partie, qui sert à limiter le spam, est supprimé de la même façon. L’identifiant anonyme reste dans ton navigateur jusqu’à ce que tu effaces les données du site.</p>
        <p><strong>Stockage local&nbsp;:</strong> le site garde ton identifiant de session dans ton navigateur. ${appCheck ? 'C’est strictement nécessaire au service. [À&nbsp;TRANCHER&nbsp;: consentement pour les cookies de reCAPTCHA, voir plus bas.]' : 'C’est strictement nécessaire au service&nbsp;: aucun bandeau de consentement n’est donc requis.'}</p>
        <p><strong>Tes droits&nbsp;:</strong> accès, rectification, effacement. Écris à ${contact} en donnant le code de la partie et ton pseudo, puisque rien d’autre ne permet de te retrouver. Tu peux aussi saisir la CNIL (<a href="https://www.cnil.fr" target="_blank" rel="noopener noreferrer">cnil.fr<span class="visually-hidden"> (nouvel onglet)</span></a>).</p>
        <p><strong>Hébergeur du site&nbsp;:</strong> Netlify, qui héberge le site, enregistre techniquement l’adresse IP des visiteurs et la conserve selon sa propre <a href="https://www.netlify.com/privacy/" target="_blank" rel="noopener noreferrer">politique de confidentialité<span class="visually-hidden"> (nouvel onglet)</span></a>. Netlify adhère aussi au cadre EU-U.S. Data Privacy Framework.</p>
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
