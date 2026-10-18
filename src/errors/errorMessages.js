// Message à afficher au joueur pour une erreur attrapée par l'UI.
//
// Deux familles d'erreurs arrivent jusqu'aux écrans :
// - celles que l'app produit elle-même, déjà rédigées en français : les
//   erreurs de la couche de données (`failure(code, message)`, un Error
//   simple avec un `.code` applicatif, ex. NO_PENDING_CLAIM) et les timeouts
//   de gameView.js (un Error simple sans code). On les affiche telles quelles.
// - celles du SDK Firebase, en anglais technique, qu'on remplace par un
//   message français générique. Elles se reconnaissent à leur forme, relevée
//   dans le SDK lui-même :
//   - FirebaseError (Auth, App) : `name === 'FirebaseError'`, code
//     `auth/...`, message « Firebase: Error (auth/...). » ;
//   - rejet serveur d'une écriture RTDB : Error simple dont le message
//     commence par son propre code (« PERMISSION_DENIED: ... »,
//     « permission_denied at /rooms/...: ... ») — jamais le cas d'un message
//     applicatif, rédigé en français ;
//   - abandon d'une transaction RTDB : Error simple sans code, dont le
//     message est un mot anglais brut (« disconnect », « maxretry »...).
//
// Tout objet qui n'est pas un Error simple (TypeError d'un bug, FirebaseError,
// valeur non-Error) est aussi remplacé : l'app ne lève que des Error simples.
//
// Seules les erreurs remplacées sont journalisées (console.error), ici même.
//
// Module neutre, hors de src/screens/ : confirmDialog.js (src/components/)
// l'importe aussi, et un composant ne dépend pas des écrans.

// Neutre sur la cause : il couvre aussi un bug de l'app (TypeError...), pas
// seulement un souci de connexion, qui a son propre message ci-dessous quand
// le SDK le signale explicitement.
export const GENERIC_ERROR_MESSAGE =
  'Quelque chose s’est mal passé. Réessaie dans un instant, et si ça continue, recharge la page.'

export const NETWORK_ERROR_MESSAGE = 'Connexion impossible. Vérifie ta connexion internet, puis réessaie.'

// Erreurs du SDK qui méritent mieux que le message générique. Reprise telle
// quelle de l'ancienne table de homeScreen.js, pour ne rien changer à
// l'accueil.
const SDK_MESSAGES = {
  'auth/network-request-failed': NETWORK_ERROR_MESSAGE,
}

const TRANSACTION_ABORT_MESSAGES = new Set(['disconnect', 'maxretry', 'set', 'nodata'])

function isSdkError(err) {
  if (!(err instanceof Error) || err.name !== 'Error') return true
  const message = String(err.message ?? '')
  if (/^firebase/i.test(message)) return true
  if (typeof err.code === 'string' && err.code.startsWith('auth/')) return true
  if (err.code && message.toLowerCase().startsWith(String(err.code).toLowerCase())) return true
  if (!err.code && TRANSACTION_ABORT_MESSAGES.has(message)) return true
  return false
}

/**
 * `overrides` : messages propres à un écran, par code, prioritaires sur tout
 * le reste (ex. homeScreen.js, qui reformule ROOM_UNAVAILABLE pour le joueur
 * qui tape un code).
 */
export function errorMessageFor(err, overrides = {}) {
  const code = err?.code
  if (code != null && Object.hasOwn(overrides, code)) return overrides[code]
  if (isSdkError(err)) {
    // Journalisée seulement quand elle est remplacée : c'est le seul endroit
    // où son texte d'origine reste lisible. Les écrans appelants ne la
    // journalisent pas eux-mêmes (pas de double log). Une erreur conservée
    // telle quelle est un message de l'app, déjà affiché au joueur.
    console.error(err)
    return (code != null && SDK_MESSAGES[code]) || GENERIC_ERROR_MESSAGE
  }
  return err.message
}
