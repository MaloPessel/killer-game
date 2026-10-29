// Signal de connexion (subscribeToConnection, sur .info/connected), qui
// alimente le bandeau « connexion perdue » de roomScreen.js.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createPlayer, closeAll, seedLobbyRoom } from './harness.mjs'

let H, P2, P3
before(async () => {
  H = await createPlayer('H')
  P2 = await createPlayer('P2')
  P3 = await createPlayer('P3')
})
after(closeAll)

function nextValue(states, expected, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const poll = setInterval(() => {
      if (states.at(-1) === expected) {
        clearInterval(poll)
        resolve()
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(poll)
        reject(new Error(`connexion jamais passée à ${expected} (${JSON.stringify(states)})`))
      }
    }, 20)
  })
}

test('subscribeToConnection suit la perte et le retour du réseau', async () => {
  await seedLobbyRoom([H, P2, P3]) // une room écoutée : la connexion est ouverte
  const states = []
  const stop = H.repo.subscribeToConnection((connected) => states.push(connected))
  await nextValue(states, true)
  H.offline()
  await nextValue(states, false)
  H.online()
  await nextValue(states, true)
  stop()
  const count = states.length
  H.offline()
  H.online()
  await new Promise((resolve) => setTimeout(resolve, 500))
  assert.equal(states.length, count, 'plus aucun appel après le désabonnement')
})
