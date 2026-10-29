import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check'

// App Check (reCAPTCHA Enterprise) : atteste que les requêtes viennent bien
// de notre page, pas d'un script qui réutiliserait la config web publique.
// La console Firebase le laisse en surveillance (« Non appliqué ») : les
// requêtes sans jeton valide passent, elles sont seulement comptées. Rien
// ici ne doit donc pouvoir empêcher un vrai joueur de jouer.
//
// Inactif sans VITE_RECAPTCHA_SITE_KEY : prod tant que la bascule n'a pas eu
// lieu, Deploy Previews. Netlify ne la définit que pour les Branch deploys
// (staging). Inactif aussi hors navigateur (tests d'intégration sous Node) :
// le fournisseur reCAPTCHA a besoin du DOM. Et inactif avec les émulateurs,
// qui ne vérifient pas App Check, même si .env.local contient la clé : seuls
// les scénarios navigateur l'y activent (VITE_APPCHECK_E2E_STUBS, posée par
// tests/e2e/harness.mjs, qui intercepte alors les appels à Google).

// Délai au-delà duquel on renonce au jeton reCAPTCHA. Sans lui, un script
// reCAPTCHA qui ne se charge jamais (bloqueur, réseau filtré) bloquerait
// tout : le SDK attend la fin de son chargement sans délai ni gestion
// d'erreur, Realtime Database attend le jeton avant d'ouvrir sa connexion,
// et Auth avant chacune de ses requêtes. Passé ce délai, le SDK envoie un
// jeton factice, accepté tant que l'application n'est pas stricte. À
// revoir avant d'activer l'application stricte : un joueur sur un réseau
// lent serait alors refusé. Inférieur aux 8 s du bandeau « Serveur
// injoignable » (connectionBanner.js).
export const APP_CHECK_TOKEN_TIMEOUT_MS = 5000

// Le délai court une seule fois, depuis le chargement de la page, tant que
// reCAPTCHA n'est pas prêt : chaque appelant (Auth, la connexion Realtime
// Database…) demande son jeton, et un délai par appel les aurait
// additionnés (15 s mesurées avec reCAPTCHA bloqué). Une fois ce délai
// passé sans reCAPTCHA, un appel échoue tout de suite ; si le script finit
// par arriver, les appels suivants redeviennent normaux. reCAPTCHA prêt,
// chaque appel garde son propre délai, par prudence.
//
// « Prêt », c'est le rappel ready() de reCAPTCHA, celui qu'attend le SDK :
// enterprise.js (www.google.com) crée grecaptcha.enterprise avant d'avoir
// chargé sa version (www.gstatic.com), et un gstatic bloqué laisserait
// sinon croire à un reCAPTCHA chargé.
//
// Renoncer n'arrête pas la tentative en cours (aucune API pour ça). Une
// seule tentative réelle tourne donc à la fois, reprise par les appels
// suivants au lieu d'en lancer une autre : chaque tentative est une
// évaluation reCAPTCHA, sur un quota gratuit. Et un jeton arrivé après le
// délai est gardé pour le prochain appel, au lieu d'être perdu.
class ReCaptchaEnterpriseProviderWithTimeout extends ReCaptchaEnterpriseProvider {
  initialize(app) {
    this.loadDeadline = Date.now() + APP_CHECK_TOKEN_TIMEOUT_MS
    this.recaptchaReady = false
    this.readyWatched = false
    this.attempt = null
    this.lateToken = null
    super.initialize(app)
    // super.initialize vient d'insérer le script enterprise.js : guetter
    // son chargement, pour savoir reCAPTCHA prêt dès qu'il l'est, et non au
    // premier appel suivant (qui, délai écoulé, échouerait encore).
    this.watchReady()
    document.head
      .querySelector('script[src*="/recaptcha/enterprise.js"]')
      ?.addEventListener('load', () => this.watchReady(), { once: true })
  }

  watchReady() {
    const enterprise = self.grecaptcha?.enterprise
    if (this.readyWatched || !enterprise?.ready) return
    this.readyWatched = true
    enterprise.ready(() => { this.recaptchaReady = true })
  }

  async getToken() {
    const late = this.lateToken
    this.lateToken = null
    if (late && late.expireTimeMillis > Date.now()) return late

    if (!this.attempt) {
      // `abandoned` : un appelant a renoncé à cette tentative. Son jeton,
      // s'il arrive, est alors gardé pour l'appel suivant, sauf si un autre
      // appelant l'a reçu entre-temps (voir plus bas). Un seul gestionnaire
      // par tentative, posé ici : une tentative qui ne se termine jamais
      // (reCAPTCHA bloqué) n'accumule rien.
      const record = { abandoned: false }
      const attempt = super.getToken()
      record.promise = attempt
      this.attempt = record
      attempt.then(
        (token) => {
          if (this.attempt === record) this.attempt = null
          if (record.abandoned && !record.delivered) this.lateToken = token
        },
        () => { if (this.attempt === record) this.attempt = null },
      )
    }
    const record = this.attempt
    this.watchReady()
    const ready = this.recaptchaReady
    const delay = ready ? APP_CHECK_TOKEN_TIMEOUT_MS : Math.max(0, this.loadDeadline - Date.now())
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        record.abandoned = true
        reject(new Error(`reCAPTCHA sans réponse (${ready ? 'jeton' : 'chargement'})`))
      }, delay)
    })
    try {
      const token = await Promise.race([record.promise, timeout])
      record.delivered = true
      if (this.lateToken === token) this.lateToken = null
      return token
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * À appeler juste après initializeApp, avant Auth et Realtime Database :
 * Auth ne cherche App Check qu'au moment de ses requêtes, mais rien ne doit
 * partir sans lui.
 */
export function startAppCheck(app, { emulator }) {
  const siteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY
  if (!siteKey || typeof document === 'undefined') return null
  if (emulator && import.meta.env.VITE_APPCHECK_E2E_STUBS !== '1') return null

  // Jeton de debug, en dev uniquement (absent d'un build) : localhost n'est
  // pas un domaine de la clé reCAPTCHA. 'true' fait générer un jeton par le
  // SDK, affiché en console, à enregistrer dans la console Firebase (App
  // Check → Apps → Gérer les jetons de débogage) ; toute autre valeur est
  // le jeton lui-même. Ne sert que contre un vrai projet (App Check est
  // coupé avec les émulateurs, voir plus haut).
  const debugToken = import.meta.env.DEV ? import.meta.env.VITE_APPCHECK_DEBUG_TOKEN : ''
  if (debugToken) self.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken === 'true' ? true : debugToken

  return initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProviderWithTimeout(siteKey),
    // Renouvellement automatique avant expiration (jeton de 1 jour, réglé
    // dans la console) : environ une évaluation reCAPTCHA par joueur et par
    // jour, loin du quota gratuit de 10 000 par mois.
    isTokenAutoRefreshEnabled: true,
  })
}
