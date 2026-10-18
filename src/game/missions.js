/**
 * Catalogue statique de missions. Contenu provisoire — l'utilisateur n'a pas
 * fourni de missions réelles, à remplacer/enrichir librement plus tard.
 *
 * Les ids sont recopiés dans database.rules.json (private/$uid/missionId
 * n'accepte qu'une mission existante) : ajouter ou renommer une mission ici
 * impose de mettre la règle à jour, sans quoi le lancement d'une partie qui
 * la tire est rejeté. tests/rules/game-flow.test.mjs le vérifie pour chaque id.
 */
export const MISSIONS = [
  { id: 'compliment', text: 'Faire un compliment sincère à ta cible sans qu’elle se doute de rien.' },
  { id: 'selfie', text: 'Prendre un selfie avec ta cible en arrière-plan.' },
  { id: 'handshake', text: 'Serrer la main de ta cible.' },
  { id: 'borrow', text: 'Emprunter un objet à ta cible et le lui rendre.' },
  { id: 'song', text: 'Faire écouter une chanson à ta cible sans expliquer pourquoi.' },
  { id: 'question', text: 'Poser une question absurde à ta cible et obtenir une réponse.' },
]

export function pickRandomMissionId(pool = MISSIONS) {
  return pool[Math.floor(Math.random() * pool.length)].id
}

// Une mission personnalisée ne doit jamais être assignée à son propre auteur
// (il la connaît déjà, aucune surprise) ni à la cible de son auteur (l'auteur
// la reconnaîtrait immédiatement en la recevant après le kill). Les missions
// de la liste fixe n'ont pas d'`authorUid` et ne sont donc jamais concernées
// par ce filtre. Si le filtre viderait le pool (petit groupe, peu de missions
// personnalisées), on retombe sur le pool complet pour ce joueur précis
// plutôt que de bloquer la partie.
export function poolExcludingAuthors(missionPool, excludedAuthorUids) {
  const eligible = missionPool.filter((mission) => !excludedAuthorUids.includes(mission.authorUid))
  return eligible.length > 0 ? eligible : missionPool
}

/**
 * Tire une mission de remplacement pour un tueur dont le kill vient d'être
 * refusé : jamais `currentMissionId` (la mission « loupée ») quand une
 * alternative existe, et si possible jamais une mission écrite par l'un des
 * `excludedAuthorUids` (même invariant que buildInitialAssignments).
 *
 * Dégradation par étapes, parce qu'un refus ne doit jamais échouer faute de
 * missions (réaliste en mode 'custom' avec peu de missions soumises) :
 * 1. auteurs exclus ET ancienne mission exclue ;
 * 2. sinon, ancienne mission exclue seulement ;
 * 3. sinon (pool réduit à l'ancienne mission, ou vide), `currentMissionId`
 *    est renvoyé tel quel : le tueur garde sa mission.
 *
 * Aucune unicité entre joueurs : l'assignation initiale n'en garantit pas
 * non plus, et le client qui tire ne peut de toute façon pas lire les
 * missions des autres joueurs (private/ verrouillé en lecture au
 * propriétaire). Appelée par les deux dépôts, pour que le tirage lui-même
 * ne soit jamais dupliqué.
 */
export function pickReplacementMissionId(pool, { currentMissionId, excludedAuthorUids = [] }) {
  const withoutCurrent = pool.filter((mission) => mission.id !== currentMissionId)
  // Étapes 1 et 2 : poolExcludingAuthors retombe déjà sur withoutCurrent
  // quand l'exclusion des auteurs le viderait.
  return withoutCurrent.length > 0
    ? pickRandomMissionId(poolExcludingAuthors(withoutCurrent, excludedAuthorUids))
    : currentMissionId
}

/**
 * Résout le texte d'une mission à partir de son id : catalogue fixe d'abord,
 * puis les missions personnalisées de la room, avec l'id brut en dernier
 * recours. Un missionId peut avoir été hérité via la chaîne de kills
 * (claims.js) par un joueur qui n'a pas lui-même soumis la mission, donc les
 * deux pools doivent toujours être vérifiés, jamais seulement celui du
 * joueur courant.
 */
export function resolveMissionText(missionId, customMissions = {}) {
  return MISSIONS.find((mission) => mission.id === missionId)?.text ?? customMissions[missionId]?.text ?? missionId
}

/**
 * Résout le pool de missions à utiliser pour une partie selon le mode
 * choisi par l'hôte : la liste fixe, les missions personnalisées de la
 * room, ou les deux combinées.
 */
export function resolveMissionPool(mode, customMissions = []) {
  if (mode === 'fixed') return MISSIONS
  if (mode === 'custom') return customMissions
  if (mode === 'both') return [...MISSIONS, ...customMissions]

  const error = new Error(`Mode de mission inconnu : ${mode}`)
  error.code = 'UNKNOWN_MISSION_MODE'
  throw error
}

/**
 * Pool de missions d'une partie déjà lancée, d'après le `missionMode`
 * persisté par startGame. Une room lancée avant que ce champ existe n'en a
 * pas : on devine alors le mode d'après l'appartenance de `hintMissionId`
 * (la mission du claim refusé, tirée dans le vrai pool de la partie) —
 * catalogue fixe → 'fixed', mission perso → 'custom'. Sans indice
 * exploitable, on retombe sur 'both' si la room a des missions
 * personnalisées (le pool le plus large qui les contienne), 'fixed' sinon.
 * Ne concerne que les rooms lancées avant le changement.
 */
export function resolveRoomMissionPool(room, hintMissionId) {
  const customMissions = Object.values(room.customMissions ?? {})
  const mode = room.missionMode ?? guessLegacyMissionMode(room, customMissions, hintMissionId)
  return resolveMissionPool(mode, customMissions)
}

function guessLegacyMissionMode(room, customMissions, hintMissionId) {
  if (MISSIONS.some((mission) => mission.id === hintMissionId)) return 'fixed'
  if (hintMissionId != null && room.customMissions?.[hintMissionId]) return 'custom'
  return customMissions.length > 0 ? 'both' : 'fixed'
}
