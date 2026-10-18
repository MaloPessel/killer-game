import { getPlayerUid } from '../identity/identity.js'
import { createRoom, joinRoom, MAX_PSEUDO_LENGTH } from '../data/index.js'
import { ROOM_CODE_LENGTH } from '../game/lobby.js'
import { navigate } from '../router.js'
import { errorMessageFor } from '../errors/errorMessages.js'

// Reformulations propres à l'accueil, pour un joueur qui tape un pseudo ou
// un code, prioritaires sur le message de la couche de données. Les erreurs
// du SDK (échec de signInAnonymously hors ligne, etc.) sont traduites par
// errorMessageFor lui-même (voir errors/errorMessages.js).
const HOME_ERROR_MESSAGES = {
  PSEUDO_REQUIRED: 'Choisis un pseudo pour jouer.',
  PSEUDO_TOO_LONG: `Ton pseudo ne peut pas dépasser ${MAX_PSEUDO_LENGTH} caractères.`,
  // Un seul message pour un code faux et une partie déjà lancée : les règles
  // ne laissent pas un non-membre faire la différence (voir joinRoom).
  ROOM_UNAVAILABLE: 'Code invalide ou partie déjà lancée. Vérifie le code auprès de la personne qui a créé la partie.',
}

// `required` laisse passer un champ fait d'espaces, que les handlers
// rejettent après trim : sans message, le bouton ne faisait rien.
const CODE_REQUIRED_MESSAGE = 'Entre le code de la room.'

// Champ en cause pour chaque code d'erreur, marqué aria-invalid. Les autres
// erreurs (réseau, partie déjà commencée) ne visent aucun champ.
const FIELD_BY_ERROR_CODE = {
  PSEUDO_REQUIRED: 'pseudo',
  PSEUDO_TOO_LONG: 'pseudo',
  ROOM_UNAVAILABLE: 'code',
  ROOM_FULL: 'code',
}

export function renderHomeScreen(container) {
  // Une ligne d'erreur par formulaire, dans sa carte : sur mobile les deux
  // cartes s'empilent, et une ligne commune sous les deux affichait l'erreur
  // de « Créer une partie » sous le formulaire pour rejoindre, souvent hors
  // de l'écran avec le clavier ouvert.
  container.innerHTML = `
    <section id="home">
      <div class="masthead">
        <h1 tabindex="-1">Le jeu du Killer</h1>
        <p class="tagline">Chaque joueur reçoit une cible et une mission en secret. On ne l’élimine que si elle confirme elle-même sa mort — personne ne peut mentir à ta place.</p>
      </div>

      <div class="forms paper-lift">
        <form id="create-form" novalidate>
          <h2>Créer une partie</h2>
          <label>
            Pseudo
            <input name="pseudo" required autocomplete="off" maxlength="${MAX_PSEUDO_LENGTH}" aria-describedby="create-error" />
          </label>
          <button type="submit">Créer une partie</button>
          <p id="create-error" class="error-line" role="alert"></p>
        </form>

        <form id="join-form" novalidate>
          <h2>Rejoindre une partie</h2>
          <label>
            Pseudo
            <input name="pseudo" required autocomplete="off" maxlength="${MAX_PSEUDO_LENGTH}" aria-describedby="join-error" />
          </label>
          <label>
            Code de la room
            <span class="room-code-tag">
              <span class="hole" aria-hidden="true"></span>
              <input name="code" class="code-input" required autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="${ROOM_CODE_LENGTH}" aria-describedby="join-error" />
            </span>
          </label>
          <button type="submit">Rejoindre</button>
          <p id="join-error" class="error-line" role="alert"></p>
        </form>
      </div>
    </section>
  `

  container.querySelector('#create-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const form = event.target
    resetFormError(form)
    const pseudo = form.elements.pseudo.value.trim()
    if (!pseudo) return showFormError(form, HOME_ERROR_MESSAGES.PSEUDO_REQUIRED, 'pseudo', { focus: true })

    const submitBtn = form.querySelector('button[type="submit"]')
    submitBtn.disabled = true
    try {
      const uid = await getPlayerUid()
      const { code } = await createRoom({ uid, pseudo })
      navigate(`/room/${code}`)
    } catch (err) {
      showFormError(form, errorMessageFor(err, HOME_ERROR_MESSAGES), FIELD_BY_ERROR_CODE[err.code])
      submitBtn.disabled = false
    }
  })

  container.querySelector('#join-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const form = event.target
    resetFormError(form)
    const pseudo = form.elements.pseudo.value.trim()
    const code = form.elements.code.value.trim().toUpperCase()
    if (!pseudo) return showFormError(form, HOME_ERROR_MESSAGES.PSEUDO_REQUIRED, 'pseudo', { focus: true })
    if (!code) return showFormError(form, CODE_REQUIRED_MESSAGE, 'code', { focus: true })

    const submitBtn = form.querySelector('button[type="submit"]')
    submitBtn.disabled = true
    try {
      const uid = await getPlayerUid()
      await joinRoom({ uid, pseudo, code })
      navigate(`/room/${code}`)
    } catch (err) {
      showFormError(form, errorMessageFor(err, HOME_ERROR_MESSAGES), FIELD_BY_ERROR_CODE[err.code])
      submitBtn.disabled = false
    }
  })
}

function resetFormError(form) {
  form.querySelector('.error-line').textContent = ''
  for (const input of form.querySelectorAll('[aria-invalid]')) input.removeAttribute('aria-invalid')
}

// `fieldName` : champ en cause, marqué aria-invalid et focus (validation
// locale seulement : une erreur serveur laisse le focus sur le bouton).
function showFormError(form, message, fieldName, { focus = false } = {}) {
  form.querySelector('.error-line').textContent = message
  const field = fieldName && form.elements[fieldName]
  if (!field) return
  field.setAttribute('aria-invalid', 'true')
  if (focus) field.focus()
}
