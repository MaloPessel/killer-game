import { MAX_PLAYERS, MAX_CUSTOM_MISSIONS_PER_PLAYER, ROOM_CODE_LENGTH, isRoutableRoomCode } from '../game/lobby.js'
import { MIN_PLAYERS_TO_START } from '../data/index.js'
import { ROOM_RETENTION_DAYS } from '../game/retention.js'
import { DECLARE_KILL_LABEL } from './gameView.js'

// Écran « Comment jouer » (#/regles, lot 7), ouvert depuis l'accueil et le
// lobby. Depuis le lobby, le lien porte le code de la room
// (#/regles?room=CODE) : le retour mène alors à la room plutôt qu'à
// l'accueil, « Retour à la partie », puisque la partie a pu être lancée
// pendant la lecture.
//
// L'encadré « Joue sans danger » vient juste après l'introduction : c'est la
// seule carte de la page, pour qu'on ne puisse pas le manquer. Le même
// avertissement figure sur la page mentions (legalPage.js), comme le prévoit
// le plan du lot 7.
//
// Les nombres (joueurs, missions, jours) viennent des constantes du jeu :
// le texte ne peut pas diverger de ce que l'app applique.

export function renderRulesPage(container, { roomCode = null } = {}) {
  const fromRoom = roomCode && isRoutableRoomCode(roomCode) ? roomCode : null
  const back = fromRoom
    ? `<a class="cta-link" href="#/room/${encodeURIComponent(fromRoom)}">Retour à la partie</a>`
    : '<a class="cta-link" href="#/">Retour à l’accueil</a>'

  container.innerHTML = `
    <section id="rules">
      <h1 tabindex="-1">Comment jouer</h1>
      <p class="rules-intro">Chaque joueur reçoit en secret une cible, un autre joueur, et une mission à accomplir sur elle, dans la vraie vie. Quand tu élimines ta cible, tu hérites de sa cible et de sa mission. Le dernier joueur en jeu gagne.</p>

      <div class="paper-lift">
        <section id="safety-card" class="safety-card" aria-labelledby="safety-heading">
          <h2 id="safety-heading">Joue sans danger</h2>
          <p>Les missions se jouent dans le monde réel, et chacun reste responsable de ses actes.</p>
          <ul class="reading-list">
            <li>Ne te mets jamais en danger, ni personne d’autre (circulation, hauteur, objets dangereux…).</li>
            <li>N’entre jamais dans un lieu privé sans y être invité.</li>
            <li>Aucun contact physique avec quelqu’un qui n’y a pas consenti.</li>
          </ul>
          <p><strong>Si une mission l’exige, ne la fais pas.</strong></p>
          <p>Les missions personnalisées sont écrites par les joueurs&nbsp;: personne ne les relit, pas même l’hôte, et l’éditeur du site n’en est pas responsable. Écris des missions que tout le monde peut faire sans risque.</p>
        </section>
      </div>

      <section class="reading-group">
        <h2 id="rules-setup-heading">Préparer la partie</h2>
        <ol class="reading-list">
          <li>Un joueur crée la partie et partage son code de ${ROOM_CODE_LENGTH}&nbsp;caractères&nbsp;: il en devient l’hôte.</li>
          <li>Les autres la rejoignent avec ce code et un pseudo. Il faut au moins ${MIN_PLAYERS_TO_START}&nbsp;joueurs, et ${MAX_PLAYERS} au plus.</li>
          <li>Pendant l’attente, chacun peut écrire jusqu’à ${MAX_CUSTOM_MISSIONS_PER_PLAYER}&nbsp;missions personnalisées. Tu ne vois et ne modifies que les tiennes&nbsp;; des autres, tu ne vois que le nombre.</li>
          <li>L’hôte choisit les missions de la partie (liste fixe, missions personnalisées, ou les deux), puis la lance. Personne ne peut plus la rejoindre ensuite.</li>
        </ol>
        <p>Avant le lancement, l’hôte peut retirer un joueur, qui ne pourra plus revenir dans cette partie.</p>
      </section>

      <section class="reading-group">
        <h2 id="rules-kill-heading">Éliminer ta cible</h2>
        <ul class="reading-list">
          <li>Accomplis ta mission sur ta cible, puis appuie sur «&nbsp;${DECLARE_KILL_LABEL}&nbsp;».</li>
          <li>Ta cible doit confirmer elle-même son élimination&nbsp;: personne ne peut être éliminé à sa place.</li>
          <li>Une fois l’élimination confirmée, tu hérites de sa cible et de sa mission, et la chasse continue.</li>
          <li>Tu t’es trompé&nbsp;? Tant que ta cible n’a pas répondu, tu peux annuler ton accusation.</li>
        </ul>
      </section>

      <section class="reading-group">
        <h2 id="rules-refusal-heading">Le refus unique</h2>
        <p>Une fois par partie, tu peux refuser une élimination que tu contestes, par exemple une mission mal faite. Ton tueur garde sa cible, reçoit une nouvelle mission si une autre est disponible, et peut retenter&nbsp;: cette fois, tu ne pourras plus refuser.</p>
      </section>

      <section class="reading-group">
        <h2 id="rules-end-heading">Fin de partie</h2>
        <p>La partie se termine quand il ne reste qu’un joueur&nbsp;: il gagne, et tout le monde voit le récapitulatif des éliminations.</p>
        <p>Une partie est archivée ${ROOM_RETENTION_DAYS}&nbsp;jours après sa création&nbsp;: plus aucune élimination n’est possible, puis elle est supprimée.</p>
      </section>

      <section class="reading-group">
        <h2 id="rules-host-heading">L’hôte, arbitre de la partie</h2>
        <p>C’est l’appareil de l’hôte qui tire les cibles et les missions au lancement&nbsp;: techniquement, il pourrait les connaître. Choisissez un hôte en qui le groupe a confiance.</p>
      </section>

      ${back}
    </section>
  `
}

