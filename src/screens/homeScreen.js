import { getPlayerUid } from '../identity/identity.js'
import { createRoom, joinRoom, MAX_PSEUDO_LENGTH } from '../data/index.js'
import { ROOM_CODE_LENGTH } from '../game/lobby.js'
import { navigate } from '../router.js'
import { errorMessageFor } from '../errors/errorMessages.js'
import { recaptchaNoticeHtml } from './recaptchaNotice.js'

// Reformulations propres à l'accueil, pour un joueur qui tape un pseudo ou
// un code, prioritaires sur le message de la couche de données. Les erreurs
// du SDK (échec de signInAnonymously hors ligne, etc.) sont traduites par
// errorMessageFor lui-même (voir errors/errorMessages.js).
const HOME_ERROR_MESSAGES = {
  PSEUDO_REQUIRED: 'Choisis un pseudo pour jouer.',
  PSEUDO_TOO_LONG: `Ton pseudo ne peut pas dépasser ${MAX_PSEUDO_LENGTH} caractères.`,
  // Un seul message pour un code faux et une partie déjà lancée : les règles
  // ne laissent pas un non-membre faire la différence (voir joinRoom).
  ROOM_UNAVAILABLE: 'Code invalide, partie déjà lancée ou expirée. Vérifie le code auprès de la personne qui a créé la partie.',
}

// `required` laisse passer un champ fait d'espaces, que les handlers
// rejettent après trim : sans message, le bouton ne faisait rien.
const CODE_REQUIRED_MESSAGE = 'Entre le code de la partie.'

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
        <p class="masthead-rules"><a href="#/regles">Comment jouer</a></p>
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
            <span>Code de la partie <span class="label-hint">(${ROOM_CODE_LENGTH} caractères)</span></span>
            <span class="room-code-tag">
              <span class="hole" aria-hidden="true"></span>
              <input name="code" class="code-input" required autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" maxlength="${ROOM_CODE_LENGTH}" aria-describedby="join-error" />
            </span>
          </label>
          <button type="submit">Rejoindre</button>
          <p id="join-error" class="error-line" role="alert"></p>
        </form>
      </div>
      <p class="fine-print home-legal-link"><a href="#/mentions">Mentions légales et confidentialité</a></p>
      ${recaptchaNoticeHtml()}
    </section>
  `

  // Un seul pseudo à taper : il se recopie d'un formulaire à l'autre, pour
  // qui hésite entre créer et rejoindre ou s'est trompé de carte.
  const pseudoInputs = container.querySelectorAll('input[name="pseudo"]')
  for (const input of pseudoInputs) {
    input.addEventListener('input', () => {
      for (const other of pseudoInputs) if (other !== input) other.value = input.value
    })
  }

  container.querySelector('#create-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    const form = event.target
    resetFormError(form)
    const pseudo = form.elements.pseudo.value.trim()
    if (!pseudo) return showFormError(form, HOME_ERROR_MESSAGES.PSEUDO_REQUIRED, 'pseudo', { focus: true })

    const done = setBusy(form, 'Création…')
    try {
      const uid = await getPlayerUid()
      const { code } = await createRoom({ uid, pseudo })
      navigate(`/room/${code}`)
    } catch (err) {
      done()
      showFormError(form, errorMessageFor(err, HOME_ERROR_MESSAGES), FIELD_BY_ERROR_CODE[err.code])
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

    const done = setBusy(form, 'Connexion…')
    try {
      const uid = await getPlayerUid()
      await joinRoom({ uid, pseudo, code })
      navigate(`/room/${code}`)
    } catch (err) {
      done()
      showFormError(form, errorMessageFor(err, HOME_ERROR_MESSAGES), FIELD_BY_ERROR_CODE[err.code])
    }
  })
}

// Bouton occupé pendant l'envoi : désactivé (pas de double envoi), libellé
// qui dit ce qui se passe, aria-busy. L'attente peut durer : réseau lent, ou
// jusqu'à 5 s quand reCAPTCHA ne répond pas (firebase/appCheck.js). Rend la
// fonction qui rétablit le bouton, appelée sur erreur seulement : en cas de
// succès, l'écran est remplacé. Le bouton occupe toute la largeur de sa
// carte, donc le libellé plus court ne décale rien. Désactiver le bouton qui
// a le focus le fait tomber sur body : il lui est rendu au rétablissement,
// pour qu'un joueur au clavier reprenne là où il était.
function setBusy(form, busyLabel) {
  const button = form.querySelector('button[type="submit"]')
  const label = button.textContent
  button.disabled = true
  button.setAttribute('aria-busy', 'true')
  button.textContent = busyLabel
  return () => {
    button.disabled = false
    button.removeAttribute('aria-busy')
    button.textContent = label
    if (!document.activeElement || document.activeElement === document.body) button.focus()
  }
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
