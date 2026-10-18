// Échappement de toute valeur dynamique insérée dans un gabarit innerHTML
// (pseudos, textes de mission, code de room, uid en attribut). Un seul
// module pour tous les écrans, et les guillemets compris : l'ancienne
// version par fichier (textContent puis innerHTML) laissait passer " et ',
// sans danger tant qu'aucune valeur libre n'allait dans un attribut, mais
// sans garantie pour la suivante.
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ENTITIES[char])
}
