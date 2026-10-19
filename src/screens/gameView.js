import { declareKill, confirmKill, refuseDeath, cancelKill } from '../data/index.js'
import { resolveMissionText } from '../game/missions.js'
import { findPendingClaimByKiller } from '../game/claims.js'
import { openConfirmDialog, closeConfirmDialog } from '../components/confirmDialog.js'
import { focusScreen } from './screenFocus.js'
import { setStatusAnnouncement } from './statusAnnouncer.js'
import { errorMessageFor } from '../errors/errorMessages.js'
import { errorLineHtml, clearErrorLine, showErrorLine } from './errorLine.js'
import { withTimeout } from './withTimeout.js'
import { escapeHtml } from './escapeHtml.js'
import { archivedNoticeHtml, ARCHIVED_TITLE, ARCHIVED_TITLE_ATTRS } from './archivedNotice.js'

// Libellé du bouton de déclaration, repris tel quel par « Comment jouer »
// (rulesPage.js) : les règles ne peuvent pas citer un bouton qui n'existe plus.
export const DECLARE_KILL_LABEL = 'J’ai éliminé ma cible'

// Au-delà de ce délai, on traite une action confirmée par boîte
// (confirmation, refus, annulation) comme bloquée plutôt que d'attendre
// indéfiniment : confirmDialog.js bloque volontairement Annuler/Echap/
// clic-fond tant qu'une confirmation est en vol, ce qui piège tout l'écran
// (showModal()) si la promesse ne se règle jamais — un vrai risque, pas
// théorique, pour un jeu qu'on joue en mouvement avec du wifi/4G peu
// fiable, sur lequel le SDK Firebase met en file les écritures hors-ligne
// sans jamais rejeter la promesse. 12s laisse une large marge au-dessus
// d'un aller-retour normal même dégradé (quelques secondes tout au plus),
// sans laisser le joueur bloqué indéfiniment sur une boîte inerte. Même
// délai pour les trois actions : ce sont toutes des écritures RTDB sans
// mécanisme d'annulation.
const DIALOG_ACTION_TIMEOUT_MS = 12000

const CONFIRM_KILL_TIMEOUT_MESSAGE =
  'Ça prend du temps… Vérifie ta connexion. Si tu annules ou réessaies, cette tentative peut quand même aboutir plus tard.'

const REFUSE_DEATH_TIMEOUT_MESSAGE =
  'Ça prend du temps… Vérifie ta connexion. Si tu annules ou réessaies, ton refus peut quand même aboutir plus tard.'

const CANCEL_KILL_TIMEOUT_MESSAGE =
  'Ça prend du temps… Vérifie ta connexion. Si tu fermes ou réessaies, ton annulation peut quand même aboutir plus tard.'

// Clés passées à openConfirmDialog/closeConfirmDialog : un même joueur peut
// être à la fois victime (claim sur lui) et tueur (claim déclaré par lui),
// et chaque boîte ne doit se fermer que sur la condition de son propre rôle.
// Confirmer et refuser partagent la même, puisqu'elles portent sur le même
// claim (celui sur moi).
const CLAIM_ON_ME_DIALOG = 'claim-on-me'
const MY_CLAIM_DIALOG = 'my-claim'

// Dernier message de #game-error, ré-injecté à chaque rendu (voir
// errorLine.js) : sinon la mise à jour suivante, de n'importe quel joueur,
// l'effaçait. Surtout pour le rejet tardif de runDialogAction, qui arrive
// typiquement à une reconnexion, au milieu d'une rafale de mises à jour.
// Vidé au début de la prochaine action du joueur.
let gameError = ''

// Vrai pendant l'appel à declareKill : le bouton reste désactivé même
// re-créé par un re-rendu entre-temps. declareKill attend deux lectures
// avant sa transaction, et une mise à jour de room tombée dans cette
// fenêtre recréait le bouton actif ; un second clic échouait alors en
// CLAIM_ALREADY_PENDING alors que la première déclaration avait abouti.
let declarePending = false

// Appelé par roomScreen.js à chaque entrée dans une room.
export function resetGameViewState() {
  gameError = ''
  gameErrorTone = 'error'
  declarePending = false
}

// Tonalité du message de #game-error : 'info' pour un rejet tardif qui ne
// laisse rien de cassé (le kill a disparu, le joueur est toujours en jeu),
// 'error' pour tout le reste. Tenue avec le texte, re-rendue avec lui.
let gameErrorTone = 'error'

function setGameError(container, text, tone = 'error') {
  gameError = text
  gameErrorTone = tone
  showErrorLine(container, 'game-error', text, tone)
}

function clearGameError(container) {
  gameError = ''
  gameErrorTone = 'error'
  clearErrorLine(container, 'game-error')
}

// withTimeout (./withTimeout.js) est séparé de l'appel à l'action
// elle-même car runDialogAction plus bas a besoin de réessayer sur la MÊME
// requête en cours plutôt que d'en relancer une nouvelle à chaque essai
// (voir le commentaire sur `realCall`, qui explique pourquoi).

/**
 * Ouvre une boîte de confirmation dont le bouton Confirmer lance une
 * écriture RTDB (`action`), et attend sa fermeture. Commun aux trois
 * boutons #confirm-kill-btn, #refuse-death-btn et #cancel-kill-btn ; ce qui
 * diffère entre eux est entièrement passé en paramètre, sans valeur par
 * défaut : clé et textes de la boîte, message de timeout, préfixe du
 * message d'erreur tardif et message dédié au claim disparu (le rejet
 * tardif le plus courant), et cible du focus au retour.
 *
 * Tout l'état (realCall, dialogClosed) est local à CET appel : à appeler
 * une fois par clic, jamais mémorisé. Aucun état au niveau du module ni
 * partagé entre deux boutons, par construction : la fonction ne ferme sur
 * aucune variable mutable extérieure, et deux appels (deux clics, deux
 * boutons) ont chacun leurs propres variables.
 *
 * `returnFocusSelector` : sélecteur passé à focusScreen au retour si le
 * focus a quitté le conteneur, ou null pour le h1. Explicite à chaque appel
 * plutôt que par défaut, parce que c'est une décision propre à chaque
 * action (voir le handler de #cancel-kill-btn).
 */
async function runDialogAction({
  container,
  key,
  title,
  message,
  confirmLabel,
  cancelLabel,
  action,
  timeoutMessage,
  lateErrorPrefix,
  lateClaimGoneMessage,
  returnFocusSelector,
}) {
  // La vraie requête, mémorisée pour toute la durée de cette boîte plutôt
  // que relancée à chaque essai : si un premier essai expire (timeout) mais
  // que la vraie écriture aboutit quand même plus tard, un second essai qui
  // relancerait sa propre écriture la ferait concourir contre la première
  // pour le même claim — claims/{victimUid} est exclusif côté
  // règles/transaction, donc l'appel perdant échoue en NO_PENDING_CLAIM même
  // quand l'action, elle, a bien eu lieu : une fausse erreur affichée pour
  // une action qui a en fait réussi. Réessayer ici ne fait que reposer un
  // nouveau timeout sur la même requête en cours, jamais une deuxième
  // requête — SAUF si cette requête a fini par vraiment échouer (pas un
  // timeout local, un vrai rejet) : dans ce cas on oublie la requête ratée
  // pour qu'un nouvel essai en relance une vraie, plutôt que de rejouer
  // indéfiniment la même erreur déjà réglée.
  let realCall = null
  // Passe à true une fois la boîte refermée, quelle qu'en soit la raison.
  // Vérifié en live pour les trois actions : le SDK applique runTransaction()
  // comme update() de façon optimiste, donc le claim disparaît localement
  // avant que le serveur ait accepté quoi que ce soit. Le re-rendu qui suit
  // ferme la boîte via closeConfirmDialog() (voir claimOnMe et
  // myPendingClaim dans renderGameView) et fait taire sa session, bien avant
  // que l'écriture se règle — pour confirmKill, un rendu intermédiaire
  // « En chasse » sans bandeau précède même l'écran de mort. Un rejet
  // serveur arrivé APRÈS cette fermeture ne s'afficherait donc nulle part :
  // on le remonte dans #game-error, relu au moment du rejet, car le
  // conteneur a pu être re-rendu entre-temps.
  let dialogClosed = false
  // Textes interpolés via textContent dans la boîte, pas innerHTML : pas
  // besoin d'escapeHtml ici, contrairement aux autres valeurs dynamiques du
  // fichier.
  await openConfirmDialog({
    key,
    title,
    message,
    confirmLabel,
    cancelLabel,
    onConfirm: () => {
      clearGameError(container)
      if (!realCall) {
        realCall = action()
        realCall.catch((err) => {
          realCall = null
          if (!dialogClosed) return // encore ouverte : la boîte affiche elle-même l'erreur
          // #game-error est absent si l'écran est déjà passé en 'dead' après
          // une confirmation : rien ne s'affiche alors, et c'est voulu,
          // l'élimination a bien eu lieu.
          // Le cas typique d'un rejet tardif : le claim a disparu pendant que
          // ce joueur était hors ligne (annulé, purgé, déjà tranché). On dit
          // alors ce qui s'est passé et où il en est, plutôt que de préfixer
          // le message générique de la couche de données.
          if (err?.code === 'NO_PENDING_CLAIM') setGameError(container, lateClaimGoneMessage, 'info')
          else setGameError(container, `${lateErrorPrefix}${errorMessageFor(err)}`)
        })
      }
      return withTimeout(realCall, DIALOG_ACTION_TIMEOUT_MS, timeoutMessage)
    },
  })
  dialogClosed = true
  // roomScreen.js re-rend gameView pour CHAQUE mise à jour de room, pas
  // seulement sur un changement d'état (voir renderForState) : une mise à
  // jour sans rapport (un autre joueur agit ailleurs dans la chaîne) pendant
  // que la boîte est ouverte détache déjà le bouton qui l'a ouverte. À la
  // fermeture — annulée ou confirmée — la restauration native du <dialog>
  // cible ce bouton devenu obsolète et échoue silencieusement ; une action
  // réussie retire en plus ce bouton du DOM, et une confirmation fait passer
  // l'écran en 'dead', ce qui met aussi en échec la remise au h1 par
  // roomScreen.js (bloquée tant que le <dialog> modal a le focus). On corrige
  // tous ces cas ici, quelle que soit l'issue de la boîte.
  if (!container.contains(document.activeElement)) {
    focusScreen(container, returnFocusSelector)
  }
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
  const myPendingClaim = findPendingClaimByKiller(room, uid)
  if (claimOnMe?.status !== 'pending') {
    // La boîte de confirmation (montée hors de ce conteneur) peut être
    // restée ouverte pour une réclamation qui vient de disparaître : si le
    // joueur qui l'avait déclarée meurt avant d'être lui-même confirmé,
    // applyKillConfirmation (claims.js) purge sa propre réclamation en
    // attente — sans ça, la boîte continuerait à montrer une accusation déjà
    // retirée, avec un bouton Confirmer toujours actif. Même mécanique,
    // générique, pour la boîte de refus : un claim purgé la ferme aussi, et un
    // refus réussi la ferme dès l'événement local optimiste (voir
    // runDialogAction pour ce que ça implique côté erreurs tardives),
    // et une annulation par mon tueur la ferme de même. Fermeture par clé :
    // sans effet sur ma boîte d'annulation de tueur, si c'est elle qui est
    // ouverte. No-op si rien n'est ouvert.
    closeConfirmDialog(CLAIM_ON_ME_DIALOG)
  }
  if (!myPendingClaim) {
    // Symétrique, côté tueur : mon claim a disparu pendant que ma boîte
    // d'annulation était ouverte (ma cible a confirmé ou refusé, ou mon
    // annulation vient d'être appliquée localement, événement optimiste).
    // Sans effet sur une boîte confirmation/refus de victime ouverte.
    closeConfirmDialog(MY_CLAIM_DIALOG)
  }
  const killerPseudo = room.players[claimOnMe?.killerUid]?.pseudo ?? '?'
  // Un seul refus par joueur sur toute la partie (voir refuseDeath) : une
  // fois consommé, le bandeau ne propose plus que la confirmation.
  const refusalAvailable = room.players[uid]?.deathRefusalUsed !== true
  // Signal dirigé, déposé dans MON private/ par la victime au moment de son
  // refus — jamais dérivé de deathRefusalUsed, public et lisible par tous :
  // un tueur qui hérite d'une cible ayant déjà refusé face à quelqu'un
  // d'autre ne doit rien en savoir avant sa propre tentative. Rien ne
  // l'efface jamais : l'affichage se dérive de l'état courant. Il disparaît
  // dès que je re-déclare (myPendingClaim), et ne revient jamais après une
  // confirmation, puisque ma cible change alors. Il réapparaît en revanche
  // si j'annule ma redéclaration (plus de claim, même cible) : c'est voulu,
  // cancelKill ne l'efface pas, et l'information reste vraie (le refus de
  // ma cible est consommé, ma prochaine tentative ne pourra pas être refusée).
  // Room gelée (plus de 30 jours, voir roomScreen.js) : la cible et la
  // mission se lisent encore, mais plus aucun geste n'est proposé (ni
  // déclaration, ni réponse à une accusation, ni annulation), et l'avis de
  // refus n'a plus d'objet.
  const archived = room.expired === true
  const refusedByMyTarget =
    !archived && !privateLoading && !myPendingClaim && myPrivate.refusedByUid != null && myPrivate.refusedByUid === myPrivate.targetUid

  // Ce conteneur est entièrement re-rendu à chaque mise à jour de room, y
  // compris celles d'un joueur tiers : un nœud role="alert" recréé à chaque
  // fois serait ré-annoncé par les lecteurs d'écran (et le bandeau
  // rejouerait claim-arrive) sur chaque action de n'importe qui. On ne pose
  // donc le rôle live, et avec lui l'animation, qu'à la vraie apparition,
  // en comparant avec ce que le rendu précédent affichait encore. Pas
  // stateChanged (roomScreen.js) : un claim purgé remplacé par celui d'un
  // héritier dans le même événement laisse l'état à 'awaiting-confirmation'
  // alors que c'est une nouvelle accusation — d'où la clé par killerUid
  // plutôt qu'un simple "déjà affiché". L'avis de refus, lui, passe par la
  // région live persistante de statusAnnouncer.js (voir plus bas).
  const claimBannerIsNew =
    container.querySelector('#pending-claim-banner')?.dataset.killerUid !== claimOnMe?.killerUid

  // Annonce de l'avis de refus : texte brut (textContent, pas d'échappement)
  // écrit à chaque rendu dans une région live qui, elle, survit aux
  // re-rendus. Le même texte réécrit ne ré-annonce rien ; une chaîne vide
  // quand l'avis n'est pas affiché permet de le ré-annoncer s'il revient
  // (annulation d'une redéclaration, voir refusedByMyTarget).
  //
  // Formulation neutre sur la mission (« peut-être changé ») : refuseDeath
  // donne au tueur une nouvelle mission, sauf quand le pool est épuisé (mode
  // 'custom' avec une seule mission), et l'avis, dérivé de refusedByUid
  // seul, ne sait pas lequel des deux cas s'est produit.
  setStatusAnnouncement(
    refusedByMyTarget
      ? `${target?.pseudo ?? 'Ta cible'} a refusé ton kill : son unique refus est consommé. Ta mission a peut-être changé, vérifie-la avant de retenter. Ta prochaine tentative ne pourra plus être refusée.`
      : ''
  )

  // Une seule action ruban à l'écran (One Ribbon Rule, DESIGN.md) : tant
  // que le bandeau d'accusation est affiché, c'est sa confirmation qui la
  // porte, et la déclaration passe en secondaire. Elle redevient ruban dès
  // que le bandeau disparaît. Handler et focus ciblent le bouton par son
  // id, jamais par sa classe.
  const declareIsSecondary = claimOnMe?.status === 'pending'

  container.innerHTML = `
    <section id="game">
      ${archived ? `<h1 tabindex="-1" ${ARCHIVED_TITLE_ATTRS}>${ARCHIVED_TITLE}</h1>` : '<h1 tabindex="-1">En chasse</h1>'}

      ${
        !archived && claimOnMe?.status === 'pending'
          ? `
            <div id="pending-claim-banner" data-killer-uid="${escapeHtml(claimOnMe.killerUid)}" ${claimBannerIsNew ? 'role="alert"' : ''}>
              <p><strong>${escapeHtml(killerPseudo)}</strong> prétend t’avoir éliminé.</p>
              ${refusalAvailable ? '' : `<p class="claim-note">Tu as déjà utilisé ton unique refus.</p>`}
              <div class="claim-actions">
                ${refusalAvailable ? `<button id="refuse-death-btn" class="button-secondary">Refuser ma mort</button>` : ''}
                <button id="confirm-kill-btn">Confirmer mon élimination</button>
              </div>
            </div>
          `
          : ''
      }

      <div class="paper-lift">
        <div id="target-card">
          <h2>Ta cible</h2>
          <p class="target-pseudo">${privateLoading ? 'Chargement…' : escapeHtml(target?.pseudo ?? '?')}</p>
          <h2>Ta mission</h2>
          <p>${privateLoading ? 'Chargement de ta mission…' : escapeHtml(resolveMissionText(myPrivate.missionId, room.customMissions))}</p>
        </div>
      </div>

      ${
        refusedByMyTarget
          ? `<p id="refusal-notice"><strong>${escapeHtml(target?.pseudo ?? 'Ta cible')}</strong> a refusé ton kill : son unique refus est consommé. Ta mission a peut-être changé, vérifie-la avant de retenter. Ta prochaine tentative ne pourra plus être refusée.</p>`
          : ''
      }

      ${
        archived
          ? archivedNoticeHtml('game')
          : privateLoading
          ? ''
          : myPendingClaim
            ? `
              <div id="pending-declaration">
                <p>Kill déclaré, en attente que ${escapeHtml(target?.pseudo ?? 'ta cible')} le confirme…</p>
                <div class="claim-actions">
                  <button id="cancel-kill-btn" class="button-secondary">Annuler mon accusation</button>
                </div>
              </div>
            `
            : `<button id="declare-kill-btn"${declareIsSecondary ? ' class="button-secondary"' : ''}${declarePending ? ' disabled' : ''}>${DECLARE_KILL_LABEL}</button>`
      }

      ${errorLineHtml('game-error', gameError, gameErrorTone)}
    </section>
  `

  const declareBtn = container.querySelector('#declare-kill-btn')
  if (declareBtn) {
    declareBtn.addEventListener('click', async () => {
      if (declarePending) return
      declarePending = true
      declareBtn.disabled = true
      clearGameError(container)
      try {
        await declareKill({ code: room.code, killerUid: uid })
      } catch (err) {
        setGameError(container, errorMessageFor(err))
      } finally {
        declarePending = false
        // Le bouton courant, pas celui du clic : un re-rendu a pu le recréer.
        // Absent après un succès (remplacé par #pending-declaration).
        const currentBtn = container.querySelector('#declare-kill-btn')
        if (currentBtn) currentBtn.disabled = false
      }
    })
  }

  const confirmBtn = container.querySelector('#confirm-kill-btn')
  if (confirmBtn) {
    confirmBtn.addEventListener('click', () =>
      runDialogAction({
        container,
        key: CLAIM_ON_ME_DIALOG,
        title: 'Confirmer ton élimination ?',
        message: `${killerPseudo} prétend t’avoir éliminé. Cette action est définitive : ta cible et ta mission passeront à ${killerPseudo}.`,
        confirmLabel: 'Confirmer mon élimination',
        cancelLabel: 'Annuler',
        action: () => confirmKill({ code: room.code, victimUid: uid }),
        timeoutMessage: CONFIRM_KILL_TIMEOUT_MESSAGE,
        lateErrorPrefix: "Ton élimination n’a pas pu être enregistrée : ",
        lateClaimGoneMessage: 'Le kill a été annulé avant que ta confirmation arrive : tu es toujours en jeu.',
        // h1 : l'écran passe en 'dead' en cas de succès.
        returnFocusSelector: null,
      })
    )
  }

  const refuseBtn = container.querySelector('#refuse-death-btn')
  if (refuseBtn) {
    refuseBtn.addEventListener('click', () =>
      runDialogAction({
        container,
        key: CLAIM_ON_ME_DIALOG,
        title: 'Refuser ta mort ?',
        message: `Tu ne peux refuser qu’une seule fois dans toute la partie. ${killerPseudo} devra retenter son coup, et recevra une nouvelle mission si une autre est disponible.`,
        confirmLabel: 'Refuser ma mort',
        cancelLabel: 'Annuler',
        action: () => refuseDeath({ code: room.code, victimUid: uid }),
        timeoutMessage: REFUSE_DEATH_TIMEOUT_MESSAGE,
        lateErrorPrefix: "Ton refus n’a pas pu être enregistré : ",
        lateClaimGoneMessage: 'Le kill a été annulé avant que ton refus arrive : tu es toujours en jeu, et ton refus n’a pas été utilisé.',
        // h1 : un refus réussi retire le bandeau, et ce bouton avec.
        returnFocusSelector: null,
      })
    )
  }

  const cancelBtn = container.querySelector('#cancel-kill-btn')
  if (cancelBtn) {
    const targetPseudo = target?.pseudo ?? 'Ta cible'
    cancelBtn.addEventListener('click', () =>
      runDialogAction({
        container,
        key: MY_CLAIM_DIALOG,
        title: 'Retirer ton accusation ?',
        message: `${targetPseudo} ne sera plus accusé·e. Tu pourras redéclarer ce kill plus tard.`,
        confirmLabel: 'Retirer mon accusation',
        cancelLabel: 'Garder',
        action: () => cancelKill({ code: room.code, killerUid: uid }),
        timeoutMessage: CANCEL_KILL_TIMEOUT_MESSAGE,
        lateErrorPrefix: "Ton annulation n’a pas pu être enregistrée : ",
        lateClaimGoneMessage: 'L’accusation n’existait plus quand ton annulation est arrivée (ta cible avait répondu, ou tu l’avais déjà retirée ailleurs) : rien n’a changé.',
        // Jamais #declare-kill-btn : il déclare sans confirmation, et un
        // Entrée réflexe juste après avoir retiré l'accusation la relancerait
        // aussitôt. Ordre du document : une accusation contre moi apparue
        // pendant la boîte passe d'abord (la prise de focus de roomScreen.js
        // sur #confirm-kill-btn a échoué derrière la modale), sinon mon bouton
        // d'annulation recréé après « Garder », sinon le h1.
        returnFocusSelector: '#confirm-kill-btn, #cancel-kill-btn',
      })
    )
  }
}
