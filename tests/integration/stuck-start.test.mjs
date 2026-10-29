// Lancement interrompu entre la phase 1 ('lobby' → 'starting') et la phase 2
// (attributions + 'playing') : l'hôte ferme son onglet ou perd le réseau
// juste après la phase 1. L'état laissé est une room en 'starting', sans
// aucune attribution (la phase 2 est une seule écriture, tout ou rien).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { ref, set } from 'firebase/database'
import { createPlayer, closeAll, seedLobbyRoom, serverRoom, admin, outcome } from './harness.mjs'

let H, P2, P3, S
before(async () => {
  H = await createPlayer('H')
  P2 = await createPlayer('P2')
  P3 = await createPlayer('P3')
  S = await createPlayer('S')
})
after(closeAll)

async function interruptedStart() {
  const code = await seedLobbyRoom([H, P2, P3])
  await admin('PUT', `rooms/${code}/status`, 'starting')
  await Promise.all([H, P2, P3].map((p) => p.waitFor(code, (r) => r.status === 'starting')))
  return code
}

// Constat fait avant le lot 4, avec les règles d'alors : startGame refusé,
// inscriptions fermées, ET aucun retour possible en 'lobby' (écriture
// rejetée) : la room était bloquée pour de bon. Depuis le lot 4, l'hôte peut
// rouvrir le lobby (test suivant) ; tant qu'il ne le fait pas, le reste du
// constat tient toujours.
test('tant que l’hôte ne rouvre pas le lobby, la room reste figée en starting', async () => {
  const code = await interruptedStart()
  assert.equal(await outcome(H.repo.startGame({ uid: H.uid, code })), 'ROOM_NOT_IN_LOBBY')
  assert.equal(await outcome(S.repo.joinRoom({ uid: S.uid, pseudo: 'S', code })), 'ROOM_UNAVAILABLE')
  // Aucun autre joueur ne peut débloquer la room à la place de l'hôte.
  await assert.rejects(set(ref(P2.db, `rooms/${code}/status`), 'lobby'), /permission/i)
  assert.equal((await serverRoom(code)).status, 'starting')
})

test('sortie : l’hôte rouvre le lobby, puis relance normalement', async () => {
  const code = await interruptedStart()
  // Seul l'hôte peut rouvrir.
  assert.equal(await outcome(P2.repo.reopenLobby({ uid: P2.uid, code })), 'NOT_HOST')
  assert.equal(await outcome(H.repo.reopenLobby({ uid: H.uid, code })), 'ok')
  assert.equal((await serverRoom(code)).status, 'lobby')
  // Le lobby est vraiment rouvert : on peut de nouveau rejoindre…
  assert.equal(await outcome(S.repo.joinRoom({ uid: S.uid, pseudo: 'S', code })), 'ok')
  // … et l'hôte relance (son listener a vu le retour en 'lobby').
  await H.waitFor(code, (r) => r.status === 'lobby' && Object.keys(r.players).length === 4)
  assert.equal(await outcome(H.repo.startGame({ uid: H.uid, code })), 'ok')
  const room = await serverRoom(code)
  assert.equal(room.status, 'playing')
  assert.equal(Object.keys(room.players).length, 4)
})

test('rouvrir une partie déjà lancée est refusé, sans rien toucher', async () => {
  const code = await seedLobbyRoom([H, P2, P3])
  await H.repo.startGame({ uid: H.uid, code })
  await H.waitFor(code, (r) => r.status === 'playing')
  assert.equal(await outcome(H.repo.reopenLobby({ uid: H.uid, code })), 'ROOM_ALREADY_STARTED')
  assert.equal((await serverRoom(code)).status, 'playing')
})

test('phase 2 rejetée : startGame rend la room au lobby au lieu de la laisser en starting', async () => {
  // Compteur faussé (4 annoncés, 3 présents) : la phase 2 attribue 3 joueurs,
  // et la règle de status exige assignedCount === playerCount.
  const code = await seedLobbyRoom([H, P2, P3])
  await admin('PUT', `rooms/${code}/playerCount`, 4)
  await H.waitFor(code, (r) => r.playerCount === 4)
  assert.equal(await outcome(H.repo.startGame({ uid: H.uid, code })), 'START_FAILED')
  const room = await serverRoom(code)
  assert.equal(room.status, 'lobby', 'revenue au lobby')
  assert.equal(room.assignedCount, undefined)
  assert.equal(await admin('GET', `private/${code}`), null, 'aucune attribution écrite')
})
