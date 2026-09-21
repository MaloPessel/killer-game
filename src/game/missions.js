/**
 * Catalogue statique de missions. Contenu provisoire — l'utilisateur n'a pas
 * fourni de missions réelles, à remplacer/enrichir librement plus tard.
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

/**
 * Résout le pool de missions à utiliser pour une partie selon le mode
 * choisi par l'hôte : la liste fixe, les missions personnalisées de la
 * room, ou les deux combinées.
 */
export function resolveMissionPool(mode, customMissions = []) {
  if (mode === 'fixed') return MISSIONS
  if (mode === 'custom') return customMissions
  if (mode === 'both') return [...MISSIONS, ...customMissions]

  const error = new Error(`Mode de mission inconnu : ${mode}`)
  error.code = 'UNKNOWN_MISSION_MODE'
  throw error
}
