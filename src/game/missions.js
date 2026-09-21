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

export function pickRandomMissionId() {
  return MISSIONS[Math.floor(Math.random() * MISSIONS.length)].id
}
