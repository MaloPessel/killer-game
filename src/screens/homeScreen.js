import { getPlayerUid } from '../identity/identity.js'
import { createRoom, joinRoom, MAX_PSEUDO_LENGTH } from '../data/index.js'
import { navigate } from '../router.js'

// Messages affichés par code d'erreur plutôt que err.message brut : les
// erreurs de la couche de données sont déjà en français, mais un échec de
// signInAnonymously (hors ligne, quota...) ou du SDK remonterait un message
// technique en anglais (« Firebase: Error (auth/network-request-failed). »).
const ERROR_MESSAGES = {
  PSEUDO_REQUIRED: 'Choisis un pseudo pour jouer.',
  PSEUDO_TOO_LONG: `Ton pseudo ne peut pas dépasser ${MAX_PSEUDO_LENGTH} caractères.`,
  ROOM_NOT_FOUND: 'Aucune partie avec ce code. Vérifie-le auprès de la personne qui l’a créée.',
  ROOM_ALREADY_STARTED: 'Cette partie a déjà commencé, tu ne peux plus la rejoindre.',
  'auth/network-request-failed': 'Connexion impossible. Vérifie ta connexion internet, puis réessaie.',
}

const FALLBACK_ERROR_MESSAGE = 'Quelque chose s’est mal passé. Vérifie ta connexion, puis réessaie.'

function errorMessageFor(err) {
  return ERROR_MESSAGES[err?.code] ?? FALLBACK_ERROR_MESSAGE
}

export function renderHomeScreen(container) {
  container.innerHTML = `
    <section id="home">
      <div class="masthead">
        <h1 tabindex="-1">Le jeu du Killer</h1>
        <p class="tagline">Chaque joueur reçoit une cible et une mission en secret. On ne l'élimine que si elle confirme elle-même sa mort — personne ne peut mentir à ta place.</p>
      </div>

      <div class="forms paper-lift">
        <form id="create-form">
          <h2>Créer une partie</h2>
          <label>
            Pseudo
            <input name="pseudo" required autocomplete="off" maxlength="${MAX_PSEUDO_LENGTH}" />
          </label>
          <button type="submit">Créer une partie</button>
        </form>

        <form id="join-form">
          <h2>Rejoindre une partie</h2>
          <label>
            Pseudo
            <input name="pseudo" required autocomplete="off" maxlength="${MAX_PSEUDO_LENGTH}" />
          </label>
          <label>
            Code de la room
            <span class="room-code-tag">
              <span class="hole" aria-hidden="true"></span>
              <input name="code" class="code-input" required autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="4" />
            </span>
          </label>
          <button type="submit">Rejoindre</button>
        </form>
      </div>

      <p id="home-error" role="alert"></p>
    </section>
  `

  const errorEl = container.querySelector('#home-error')

  container.querySelector('#create-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    errorEl.textContent = ''
    const pseudo = event.target.pseudo.value.trim()
    if (!pseudo) return

    const submitBtn = event.target.querySelector('button[type="submit"]')
    submitBtn.disabled = true
    try {
      const uid = await getPlayerUid()
      const { code } = await createRoom({ uid, pseudo })
      navigate(`/room/${code}`)
    } catch (err) {
      console.error(err)
      errorEl.textContent = errorMessageFor(err)
      submitBtn.disabled = false
    }
  })

  container.querySelector('#join-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    errorEl.textContent = ''
    const pseudo = event.target.pseudo.value.trim()
    const code = event.target.code.value.trim().toUpperCase()
    if (!pseudo || !code) return

    const submitBtn = event.target.querySelector('button[type="submit"]')
    submitBtn.disabled = true
    try {
      const uid = await getPlayerUid()
      await joinRoom({ uid, pseudo, code })
      navigate(`/room/${code}`)
    } catch (err) {
      console.error(err)
      errorEl.textContent = errorMessageFor(err)
      submitBtn.disabled = false
    }
  })
}
