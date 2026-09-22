import { declareKill, confirmKill } from '../data/index.js'
import { MISSIONS } from '../game/missions.js'
import { openConfirmDialog } from '../components/confirmDialog.js'
import { focusScreen } from './screenFocus.js'

function missionText(missionId, customMissions = {}) {
  return MISSIONS.find((mission) => mission.id === missionId)?.text ?? customMissions[missionId]?.text ?? missionId
}

// Au-delà de ce délai, on traite confirmKill comme bloqué plutôt que
// d'attendre indéfiniment : confirmDialog.js bloque volontairement
// Annuler/Echap/clic-fond tant qu'une confirmation est en vol, ce qui
// piège tout l'écran (showModal()) si la promesse ne se règle jamais — un
// vrai risque, pas théorique, pour un jeu qu'on joue en mouvement avec du
// wifi/4G peu fiable, sur lequel le SDK Firebase met en file les écritures
// hors-ligne sans jamais rejeter la promesse. 12s laisse une large marge
// au-dessus d'un aller-retour normal même dégradé (quelques secondes tout
// au plus), sans laisser le joueur bloqué indéfiniment sur une boîte inerte.
const CONFIRM_KILL_TIMEOUT_MS = 12000

/**
 * Fait explicitement échouer une confirmation de kill qui traîne trop
 * longtemps plutôt que de laisser confirmKill() en attente indéfiniment.
 *
 * Limite assumée, pas résolue ici : le SDK Realtime Database n'expose aucun
 * moyen d'annuler une écriture déjà lancée (runTransaction()/update() côté
 * confirmKill n'ont pas d'équivalent AbortController) — si la vraie requête
 * finit par aboutir après ce timeout, elle aboutit pour de vrai, et la
 * victime finira par apparaître comme éliminée via l'abonnement
 * subscribeToRoom habituel, que le joueur ait entre-temps cliqué Annuler,
 * réessayé, ou quitté la room. Cliquer Annuler après ce message ferme donc
 * la boîte sans garantir que la tentative précédente n'aboutira pas quand
 * même — d'où le message qui le dit explicitement plutôt que de laisser
 * croire que "Annuler" reprend totalement la main. Résoudre ça pour de vrai
 * demanderait une action compensatoire côté serveur (Cloud Function), hors
 * scope ici. Ce que cette fonction garantit, en revanche, côté boîte de
 * dialogue elle-même : une résolution tardive de cet appel ne rouvre ni ne
 * corrompt une boîte que le joueur aurait rouverte entre-temps pour une
 * autre confirmation — voir le jeton de session dans confirmDialog.js.
 */
function confirmKillWithTimeout(payload) {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      reject(
        new Error(
          'Ça prend du temps… Vérifie ta connexion. Si tu annules ou réessaies, cette tentative peut quand même aboutir plus tard.'
        )
      )
    }, CONFIRM_KILL_TIMEOUT_MS)

    confirmKill(payload).then(
      (value) => {
        clearTimeout(timeoutId)
        resolve(value)
      },
      (err) => {
        clearTimeout(timeoutId)
        reject(err)
      }
    )
  })
}

export function renderGameView(container, { room, uid }) {
  // targetUid/missionId vivent sous room.private[uid] (lecture verrouillée
  // au propriétaire côté rules) plutôt que dans room.players[uid], qui reste
  // public — voir database.rules.json et roomsRepository.firebase.js.
  const myPrivate = room.private?.[uid]
  // Tant que status === 'playing' est déjà atteignable côté UI (deriveViewState),
  // targetUid/missionId sont toujours écrits ensemble côté serveur avant que
  // 'playing' ne soit visible (voir startGame) — un targetUid/missionId
  // encore null ici ne peut donc venir que du listener private/{code}/{uid}
  // de CE client qui n'a pas encore livré son premier instantané (reload en
  // pleine partie, reconnexion), jamais d'une vraie absence de données.
  const privateLoading = !myPrivate || myPrivate.targetUid == null || myPrivate.missionId == null
  const target = room.players[myPrivate?.targetUid]
  const claimOnMe = room.claims[uid]
  const myPendingClaim = Object.values(room.claims).find(
    (claim) => claim.killerUid === uid && claim.status === 'pending'
  )

  container.innerHTML = `
    <section id="game">
      <h1 tabindex="-1">En chasse</h1>

      ${
        claimOnMe?.status === 'pending'
          ? `
            <div id="pending-claim-banner" role="alert">
              <p><strong>${escapeHtml(room.players[claimOnMe.killerUid]?.pseudo ?? '?')}</strong> prétend t'avoir éliminé.</p>
              <button id="confirm-kill-btn">Confirmer mon élimination</button>
            </div>
          `
          : ''
      }

      <div id="target-card">
        <h2>Ta cible</h2>
        <p class="target-pseudo">${privateLoading ? 'Chargement…' : escapeHtml(target?.pseudo ?? '?')}</p>
        <h2>Ta mission</h2>
        <p>${privateLoading ? 'Chargement de ta mission…' : escapeHtml(missionText(myPrivate.missionId, room.customMissions))}</p>
      </div>

      ${
        privateLoading
          ? ''
          : myPendingClaim
            ? `<p>Kill déclaré, en attente que ${escapeHtml(target?.pseudo ?? 'ta cible')} le confirme…</p>`
            : `<button id="declare-kill-btn">J'ai éliminé ma cible</button>`
      }

      <p id="game-error" role="alert"></p>
    </section>
  `

  const declareBtn = container.querySelector('#declare-kill-btn')
  if (declareBtn) {
    declareBtn.addEventListener('click', async () => {
      declareBtn.disabled = true
      const errorEl = container.querySelector('#game-error')
      try {
        await declareKill({ code: room.code, killerUid: uid })
      } catch (err) {
        errorEl.textContent = err.message
        declareBtn.disabled = false
      }
    })
  }

  const confirmBtn = container.querySelector('#confirm-kill-btn')
  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
      const killerPseudo = room.players[claimOnMe.killerUid]?.pseudo ?? '?'
      // Interpolé via textContent dans la boîte, pas innerHTML : pas besoin
      // d'escapeHtml ici, contrairement aux autres valeurs dynamiques du fichier.
      const confirmed = await openConfirmDialog({
        title: 'Confirmer ton élimination ?',
        message: `${killerPseudo} prétend t'avoir éliminé. Cette action est définitive : ta cible et ta mission passeront à ${killerPseudo}.`,
        confirmLabel: 'Confirmer mon élimination',
        cancelLabel: 'Annuler',
        onConfirm: () => confirmKillWithTimeout({ code: room.code, victimUid: uid }),
      })
      // roomScreen.js re-rend gameView pour CHAQUE mise à jour de room, pas
      // seulement sur un changement d'état (voir renderForState) : une mise à
      // jour sans rapport (un autre joueur agit ailleurs dans la chaîne)
      // pendant que la boîte est ouverte détache déjà #confirm-kill-btn du
      // DOM. À la fermeture — annulée ou confirmée — la restauration native
      // du <dialog> cible ce bouton devenu obsolète et échoue silencieusement ;
      // en cas de confirmation, l'écran passe en plus en 'dead', ce qui met
      // aussi en échec la remise au h1 par roomScreen.js (bloquée tant que le
      // <dialog> modal a le focus). On corrige les deux cas ici, quelle que
      // soit l'issue de la boîte.
      if (!container.contains(document.activeElement)) {
        focusScreen(container)
      }
      if (!confirmed) return
    })
  }
}

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
