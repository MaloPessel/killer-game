// Bandeau « connexion perdue », monté une fois sur document.body, hors de
// #app : les écrans remplacent tout leur innerHTML à chaque mise à jour de
// room, un bandeau rendu par eux clignoterait. Région role="status" toujours
// présente (vide quand tout va bien), pour que l'apparition du texte soit
// annoncée par les lecteurs d'écran.
//
// Deux situations :
// - la connexion a fonctionné puis s'est coupée : bandeau après un court
//   délai (une micro-coupure ne mérite pas d'alerte) ;
// - elle n'a jamais pu s'établir : bandeau après un délai plus long, avec
//   l'hypothèse d'un serveur saturé (plan gratuit, 100 connexions
//   simultanées au plus, les suivantes étant refusées).
const LOST_DELAY_MS = 2000
const NEVER_CONNECTED_DELAY_MS = 8000

export const CONNECTION_LOST_MESSAGE =
  'Connexion au serveur perdue. Reconnexion en cours… Ce que tu fais maintenant partira au retour du réseau.'
export const SERVER_UNREACHABLE_MESSAGE =
  'Impossible de joindre le serveur. Vérifie ta connexion ; si elle fonctionne, le serveur est peut-être saturé : réessaie dans quelques minutes.'

let region = null

function ensureRegion() {
  if (region) return region
  region = document.createElement('div')
  region.id = 'connection-banner'
  region.className = 'connection-banner'
  region.setAttribute('role', 'status')
  document.body.prepend(region)
  return region
}

function show(text) {
  const el = ensureRegion()
  if (el.textContent !== text) el.textContent = text
}

/**
 * Surveille la connexion tant que l'écran qui l'appelle est monté.
 * `subscribe(callback)` : subscribeToConnection de la couche de données.
 * Rend la fonction d'arrêt, qui vide aussi le bandeau.
 */
export function watchConnection(subscribe) {
  ensureRegion()
  let everConnected = false
  let timer = setTimeout(() => show(SERVER_UNREACHABLE_MESSAGE), NEVER_CONNECTED_DELAY_MS)
  const unsubscribe = subscribe((connected) => {
    clearTimeout(timer)
    timer = null
    if (connected) {
      everConnected = true
      show('')
      return
    }
    timer = setTimeout(
      () => show(everConnected ? CONNECTION_LOST_MESSAGE : SERVER_UNREACHABLE_MESSAGE),
      everConnected ? LOST_DELAY_MS : NEVER_CONNECTED_DELAY_MS,
    )
  })
  return () => {
    clearTimeout(timer)
    unsubscribe()
    show('')
  }
}
