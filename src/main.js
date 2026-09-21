import './style.css'
import { onRouteChange } from './router.js'
import { renderHomeScreen } from './screens/homeScreen.js'
import { renderRoomScreen } from './screens/roomScreen.js'
import { getPlayerUid } from './identity/identity.js'
import * as roomsData from './data/index.js'

// Expose la couche de données en mode dev pour du debug/test manuel depuis
// la console (utilisé pour valider le Lot 1 avant que l'UI n'existe).
if (import.meta.env.DEV) {
  window.killerDebug = { ...roomsData, getPlayerUid }
}

const app = document.querySelector('#app')
let cleanupCurrentScreen = null

onRouteChange((route) => {
  if (cleanupCurrentScreen) {
    cleanupCurrentScreen()
    cleanupCurrentScreen = null
  }

  if (route.name === 'room') {
    cleanupCurrentScreen = renderRoomScreen(app, route.code)
  } else {
    renderHomeScreen(app)
  }
})
