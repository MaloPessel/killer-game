import { declareKill, confirmKill, refuseDeath } from '../data/index.js'
import { resolveMissionText } from '../game/missions.js'
import { openConfirmDialog, closeConfirmDialog } from '../components/confirmDialog.js'
import { focusScreen } from './screenFocus.js'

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

// Même délai, même raison que pour confirmKill ci-dessus : refuseDeath est
// lui aussi une écriture RTDB sans mécanisme d'annulation.
const REFUSE_DEATH_TIMEOUT_MS = CONFIRM_KILL_TIMEOUT_MS

const REFUSE_DEATH_TIMEOUT_MESSAGE =
  'Ça prend du temps… Vérifie ta connexion. Si tu annules ou réessaies, ton refus peut quand même aboutir plus tard.'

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
    // retirée, avec un bouton Confirmer toujours actif. Même mécanique,
    // générique, pour la boîte de refus : un claim purgé la ferme aussi, et un
    // refus réussi la ferme dès l'événement local optimiste (voir le handler
    // de #refuse-death-btn pour ce que ça implique côté erreurs tardives).
    // No-op si rien n'est ouvert.
    closeConfirmDialog()
  }
  const killerPseudo = room.players[claimOnMe?.killerUid]?.pseudo ?? '?'
  const myPendingClaim = Object.values(room.claims).find(
    (claim) => claim.killerUid === uid && claim.status === 'pending'
  )
  // Un seul refus par joueur sur toute la partie (voir refuseDeath) : une
  // fois consommé, le bandeau ne propose plus que la confirmation.
  const refusalAvailable = room.players[uid]?.deathRefusalUsed !== true
  // Signal dirigé, déposé dans MON private/ par la victime au moment de son
  // refus — jamais dérivé de deathRefusalUsed, public et lisible par tous :
  // un tueur qui hérite d'une cible ayant déjà refusé face à quelqu'un
  // d'autre ne doit rien en savoir avant sa propre tentative. Rien ne
  // l'efface jamais : l'affichage se dérive de l'état courant. Il disparaît
  // dès que je re-déclare (myPendingClaim), et ne revient jamais après une
  // confirmation, puisque ma cible change alors. Une future « annulation de
  // kill » devra en revanche l'effacer elle-même, sinon il réapparaîtrait.
  const refusedByMyTarget =
    !privateLoading && !myPendingClaim && myPrivate.refusedByUid != null && myPrivate.refusedByUid === myPrivate.targetUid

  container.innerHTML = `
    <section id="game">
      <h1 tabindex="-1">En chasse</h1>

      ${
        claimOnMe?.status === 'pending'
          ? `
            <div id="pending-claim-banner" role="alert">
              <p><strong>${escapeHtml(killerPseudo)}</strong> prétend t'avoir éliminé.</p>
              ${refusalAvailable ? '' : `<p class="claim-note">Tu as déjà utilisé ton unique refus.</p>`}
              <div class="claim-actions">
                ${refusalAvailable ? `<button id="refuse-death-btn" class="button-secondary">Refuser ma mort</button>` : ''}
                <button id="confirm-kill-btn">Confirmer mon élimination</button>
              </div>
            </div>
          `
          : ''
      }

      <div id="target-card">
        <h2>Ta cible</h2>
        <p class="target-pseudo">${privateLoading ? 'Chargement…' : escapeHtml(target?.pseudo ?? '?')}</p>
        <h2>Ta mission</h2>
        <p>${privateLoading ? 'Chargement de ta mission…' : escapeHtml(resolveMissionText(myPrivate.missionId, room.customMissions))}</p>
      </div>

      ${
        refusedByMyTarget
          ? `<p id="refusal-notice" role="status"><strong>${escapeHtml(target?.pseudo ?? 'Ta cible')}</strong> a refusé ton kill et a utilisé son unique refus : ta prochaine tentative ne pourra plus être refusée.</p>`
          : ''
      }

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
      // Même garde que dialogClosed dans le handler de #refuse-death-btn
      // plus bas, pour la même raison, vérifiée en live : la transaction de
      // confirmKill retire le claim localement dès son premier essai (événement
      // optimiste du SDK), avant que `alive: false` ne soit écrit. Le re-rendu
      // intermédiaire qui en résulte ferme la boîte via closeConfirmDialog(),
      // bien avant la fin de confirmKill. Un échec survenu ensuite (la
      // transaction abandonnée au retour en ligne parce que le claim a été
      // purgé entre-temps, ou l'update() qui suit rejeté) ne s'afficherait
      // alors nulle part.
      let dialogClosed = false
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
            realCall.catch((err) => {
              realCall = null
              if (!dialogClosed) return // encore ouverte : la boîte affiche elle-même l'erreur
              // Absent si l'écran est déjà passé en 'dead' : rien à signaler
              // dans ce cas, l'élimination a bien eu lieu.
              const errorEl = container.querySelector('#game-error')
              if (errorEl) errorEl.textContent = `Ton élimination n'a pas pu être enregistrée : ${err.message}`
            })
          }
          return withTimeout(realCall, CONFIRM_KILL_TIMEOUT_MS, CONFIRM_KILL_TIMEOUT_MESSAGE)
        },
      })
      dialogClosed = true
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

  const refuseBtn = container.querySelector('#refuse-death-btn')
  if (refuseBtn) {
    refuseBtn.addEventListener('click', async () => {
      // Même mémo que realCall dans le handler de #confirm-kill-btn plus haut,
      // et pour la même raison (un retry ne doit pas relancer une deuxième
      // écriture concurrente de la première) — mais une closure propre à ce
      // handler, jamais une variable partagée avec celui de la confirmation.
      let realCall = null
      // Passe à true une fois la boîte refermée, quelle qu'en soit la raison.
      // L'écriture du refus retire le claim localement avant même que le
      // serveur l'ait accepté (événement optimiste du SDK). Le re-rendu qui
      // suit appelle alors closeConfirmDialog() (voir claimOnMe plus haut),
      // qui ferme la boîte et fait taire sa session. Un rejet serveur arrivé
      // APRÈS cette fermeture ne s'afficherait donc nulle part : on le
      // remonte dans #game-error, relu au moment du rejet, car le conteneur
      // a pu être re-rendu entre-temps.
      let dialogClosed = false
      await openConfirmDialog({
        title: 'Refuser ta mort ?',
        message: `Tu ne peux refuser qu'une seule fois dans toute la partie. ${killerPseudo} devra retenter son coup.`,
        confirmLabel: 'Refuser ma mort',
        cancelLabel: 'Annuler',
        onConfirm: () => {
          if (!realCall) {
            realCall = refuseDeath({ code: room.code, victimUid: uid })
            realCall.catch((err) => {
              realCall = null
              if (!dialogClosed) return // encore ouverte : la boîte affiche elle-même l'erreur
              const errorEl = container.querySelector('#game-error')
              if (errorEl) errorEl.textContent = `Ton refus n'a pas pu être enregistré : ${err.message}`
            })
          }
          return withTimeout(realCall, REFUSE_DEATH_TIMEOUT_MS, REFUSE_DEATH_TIMEOUT_MESSAGE)
        },
      })
      dialogClosed = true
      // Même remise de focus que pour #confirm-kill-btn : un refus réussi
      // retire le bandeau (et ce bouton) du DOM pendant que la boîte est
      // encore ouverte.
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
