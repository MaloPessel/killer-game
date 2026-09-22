import { declareKill, confirmKill } from '../data/index.js'
import { MISSIONS } from '../game/missions.js'
import { openConfirmDialog, closeConfirmDialog } from '../components/confirmDialog.js'
import { focusScreen } from './screenFocus.js'

function missionText(missionId, customMissions = {}) {
  return MISSIONS.find((mission) => mission.id === missionId)?.text ?? customMissions[missionId]?.text ?? missionId
}

// Au-delà de ce délai, on traite une confirmation de kill comme bloquée
// plutôt que d'attendre indéfiniment : confirmDialog.js bloque volontairement
// Annuler/Echap/clic-fond tant qu'une confirmation est en vol, ce qui
// piège tout l'écran (showModal()) si la promesse ne se règle jamais — un
// vrai risque, pas théorique, pour un jeu qu'on joue en mouvement avec du
// wifi/4G peu fiable, sur lequel le SDK Firebase met en file les écritures
// hors-ligne sans jamais rejeter la promesse. 12s laisse une large marge
// au-dessus d'un aller-retour normal même dégradé (quelques secondes tout
// au plus), sans laisser le joueur bloqué indéfiniment sur une boîte inerte.
const CONFIRM_KILL_TIMEOUT_MS = 12000

const CONFIRM_KILL_TIMEOUT_MESSAGE =
  'Ça prend du temps… Vérifie ta connexion. Si tu annules ou réessaies, cette tentative peut quand même aboutir plus tard.'

/**
 * Fait échouer explicitement une promesse qui traîne trop longtemps plutôt
 * que d'attendre indéfiniment, sans rien connaître de ce qu'elle représente
 * (Firebase ou autre) — séparé de l'appel à confirmKill() lui-même car le
 * handler de #confirm-kill-btn plus bas a besoin de réessayer sur la MÊME
 * requête en cours plutôt que d'en relancer une nouvelle à chaque essai
 * (voir le commentaire sur `realCall` juste en dessous, qui explique pourquoi).
 */
function withTimeout(promise, ms, timeoutMessage) {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), ms)
    promise.then(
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
  if (claimOnMe?.status !== 'pending') {
    // La boîte de confirmation (montée hors de ce conteneur) peut être
    // restée ouverte pour une réclamation qui vient de disparaître : si le
    // joueur qui l'avait déclarée meurt avant d'être lui-même confirmé,
    // applyKillConfirmation (claims.js) purge sa propre réclamation en
    // attente — sans ça, la boîte continuerait à montrer une accusation déjà
    // retirée, avec un bouton Confirmer toujours actif. No-op si rien n'est
    // ouvert.
    closeConfirmDialog()
  }
  const killerPseudo = room.players[claimOnMe?.killerUid]?.pseudo ?? '?'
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
              <p><strong>${escapeHtml(killerPseudo)}</strong> prétend t'avoir éliminé.</p>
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
      // La vraie requête confirmKill(), mémorisée pour toute la durée de
      // cette boîte plutôt que relancée à chaque essai : si un premier essai
      // expire (timeout) mais que la vraie écriture aboutit quand même plus
      // tard, un second essai qui relancerait sa propre confirmKill() la
      // ferait concourir contre la première pour la même réclamation —
      // claims/{victimUid} est exclusif côté règles/transaction, donc
      // l'appel perdant échoue en NO_PENDING_CLAIM même quand l'élimination,
      // elle, a bien eu lieu : une fausse erreur affichée pour une action qui
      // a en fait réussi. Réessayer ici ne fait que reposer un nouveau
      // timeout sur la même requête en cours, jamais une deuxième requête —
      // SAUF si cette requête a fini par vraiment échouer (pas un timeout
      // local, un vrai rejet de confirmKill) : dans ce cas on oublie la
      // requête ratée pour qu'un nouvel essai en relance une vraie, plutôt
      // que de rejouer indéfiniment la même erreur déjà réglée.
      let realCall = null
      // Interpolé via textContent dans la boîte, pas innerHTML : pas besoin
      // d'escapeHtml ici, contrairement aux autres valeurs dynamiques du fichier.
      await openConfirmDialog({
        title: 'Confirmer ton élimination ?',
        message: `${killerPseudo} prétend t'avoir éliminé. Cette action est définitive : ta cible et ta mission passeront à ${killerPseudo}.`,
        confirmLabel: 'Confirmer mon élimination',
        cancelLabel: 'Annuler',
        onConfirm: () => {
          if (!realCall) {
            realCall = confirmKill({ code: room.code, victimUid: uid })
            realCall.catch(() => {
              realCall = null
            })
          }
          return withTimeout(realCall, CONFIRM_KILL_TIMEOUT_MS, CONFIRM_KILL_TIMEOUT_MESSAGE)
        },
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
    })
  }
}

function escapeHtml(str) {
  const div = document.createElement('div')
  div.textContent = str
  return div.innerHTML
}
