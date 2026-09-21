import { getPlayerUid } from '../identity/identity.js'
import { createRoom, joinRoom } from '../data/index.js'
import { navigate } from '../router.js'

export function renderHomeScreen(container) {
  container.innerHTML = `
    <section id="home">
      <h1>Le jeu du Killer</h1>

      <form id="create-form">
        <h2>Créer une partie</h2>
        <label>
          Pseudo
          <input name="pseudo" required autocomplete="off" />
        </label>
        <button type="submit">Créer une partie</button>
      </form>

      <form id="join-form">
        <h2>Rejoindre une partie</h2>
        <label>
          Pseudo
          <input name="pseudo" required autocomplete="off" />
        </label>
        <label>
          Code de la room
          <input name="code" required autocomplete="off" maxlength="4" style="text-transform: uppercase" />
        </label>
        <button type="submit">Rejoindre</button>
      </form>

      <p id="home-error" role="alert"></p>
    </section>
  `

  const errorEl = container.querySelector('#home-error')

  container.querySelector('#create-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    errorEl.textContent = ''
    const pseudo = event.target.pseudo.value.trim()
    if (!pseudo) return

    try {
      const uid = await getPlayerUid()
      const { code } = await createRoom({ uid, pseudo })
      navigate(`/room/${code}`)
    } catch (err) {
      errorEl.textContent = err.message
    }
  })

  container.querySelector('#join-form').addEventListener('submit', async (event) => {
    event.preventDefault()
    errorEl.textContent = ''
    const pseudo = event.target.pseudo.value.trim()
    const code = event.target.code.value.trim().toUpperCase()
    if (!pseudo || !code) return

    try {
      const uid = await getPlayerUid()
      await joinRoom({ uid, pseudo, code })
      navigate(`/room/${code}`)
    } catch (err) {
      errorEl.textContent = err.message
    }
  })
}
