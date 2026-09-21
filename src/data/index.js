// Point de swap unique : Firebase est branché, `roomsRepository.local.js`
// reste dans le repo comme référence/fallback mais n'est plus l'implémentation
// active. Logique de jeu et UI n'importent jamais une implémentation
// directement, uniquement ce module.
export * from './roomsRepository.firebase.js'
