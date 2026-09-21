// Point de swap unique : le jour où Firebase est branché, remplacer cet
// export par `export * from './roomsRepository.firebase.js'` — logique de
// jeu et UI n'importent jamais une implémentation directement, uniquement
// ce module.
export * from './roomsRepository.local.js'
