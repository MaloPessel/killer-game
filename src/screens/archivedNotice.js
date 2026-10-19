import { ROOM_RETENTION_DAYS } from '../game/retention.js'

// Room gelée, 30 jours après sa création (game/retention.js) : le lobby, la
// partie en cours et l'écran de mort l'annoncent avec la même carte, le
// talon arraché de l'écran de mort (rien à faire ici, donc pas de ruban sur
// la carte), suivie du seul geste encore possible, le retour à l'accueil.
// L'écran de fin, lui, reste tel quel : il n'y a plus rien à y faire de
// toute façon, et il reste consultable jusqu'à la purge.
const DAYS = `${ROOM_RETENTION_DAYS} jours`

export const ARCHIVED_TITLE = 'Partie archivée'
// Le titre reçoit le focus au gel : il renvoie à la carte, pour qu'un
// lecteur d'écran dise pourquoi, pas seulement « Partie archivée ».
export const ARCHIVED_TITLE_ATTRS = 'aria-describedby="archived-notice"'

const ARCHIVED_MESSAGES = {
  lobby: `Ce lobby a été créé il y a plus de ${DAYS} : il est figé. Plus personne ne peut le rejoindre ni lancer la partie, et il sera bientôt supprimé. Pour jouer, crée une nouvelle partie.`,
  game: `Cette partie a été créée il y a plus de ${DAYS} : elle est figée et s’arrête là, sans gagnant. Plus aucune élimination n’est possible, et elle sera bientôt supprimée.`,
  dead: `Tu as été éliminé, et la partie a été créée il y a plus de ${DAYS} : elle est figée et s’arrête là, sans gagnant. Elle sera bientôt supprimée.`,
}

/** `kind` : 'lobby', 'game' ou 'dead'. */
export function archivedNoticeHtml(kind) {
  return `
    <div class="paper-lift archived-lift">
      <div id="archived-notice" class="stub-card">
        <p>${ARCHIVED_MESSAGES[kind]}</p>
      </div>
    </div>
    <a class="cta-link" href="#/">Retour à l’accueil</a>
  `
}
