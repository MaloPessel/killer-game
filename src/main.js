import './style.css'
import { onRouteChange } from './router.js'
import { renderHomeScreen } from './screens/homeScreen.js'
import { renderRoomScreen } from './screens/roomScreen.js'
import { renderLegalPage } from './screens/legalPage.js'
import { renderRulesPage } from './screens/rulesPage.js'
import { focusScreen } from './screens/screenFocus.js'
import { syncDocumentTitle } from './screens/documentTitle.js'
import { getPlayerUid } from './identity/identity.js'
import { closeConfirmDialog } from './components/confirmDialog.js'
import { setStatusAnnouncement } from './screens/statusAnnouncer.js'
import * as roomsData from './data/index.js'
import { trackInputModality } from './inputModality.js'

// Expose la couche de données en mode dev pour du debug/test manuel depuis
// la console (utilisé pour valider le Lot 1 avant que l'UI n'existe).
if (import.meta.env.DEV) {
  window.killerDebug = { ...roomsData, getPlayerUid }
}

trackInputModality()

const app = document.querySelector('#app')
let cleanupCurrentScreen = null
let previousRoute = null

const STATIC_SCREENS = {
  home: (container) => renderHomeScreen(container),
  legal: (container) => renderLegalPage(container),
  rules: (container, route) => renderRulesPage(container, { roomCode: route.roomCode }),
}

onRouteChange((route) => {
  // La boîte de confirmation vit sur document.body, hors de #app : un
  // changement de route (y compris via le bouton précédent du navigateur,
  // qu'une <dialog> modale ne bloque pas) ne la démonte pas toute seule —
  // sans cet appel elle resterait ouverte par-dessus le nouvel écran, avec
  // sa closure onConfirm toujours liée à l'ancienne room/uid.
  closeConfirmDialog()
  // Même chose pour la région live de statusAnnouncer.js, elle aussi hors
  // de #app : aucun écran d'une autre route ne la remettrait à zéro.
  setStatusAnnouncement('')

  if (cleanupCurrentScreen) {
    cleanupCurrentScreen()
    cleanupCurrentScreen = null
  }

  const previous = previousRoute
  previousRoute = route
  if (route.name === 'room') {
    // renderRoomScreen gère lui-même le focus initial une fois la room
    // chargée (transition d'état null -> état réel, cf. roomScreen.js).
    cleanupCurrentScreen = renderRoomScreen(app, route.code, {
      returningFromRules: previous?.name === 'rules' && previous.roomCode === route.code,
    })
    return
  }
  // Écrans sans room : rendu, titre d'onglet, focus sur le h1.
  STATIC_SCREENS[route.name](app, route)
  syncDocumentTitle(app)
  focusScreen(app)
})
