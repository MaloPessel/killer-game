// Missions personnalisées avec le vrai module : seul leur auteur les modifie
// ou les supprime, pendant le lobby ; l'hôte n'a aucun rôle de modération,
// mais l'expulsion d'un joueur supprime ses missions, comme son départ.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createPlayer, closeAll, seedLobbyRoom, serverRoom, outcome } from './harness.mjs'

let H, P2, P3
before(async () => {
  H = await createPlayer('H')
  P2 = await createPlayer('P2')
  P3 = await createPlayer('P3')
})
after(closeAll)

async function lobbyWithMissionOf(author, text = 'Faire rire ta cible.') {
  const code = await seedLobbyRoom([H, P2, P3])
  await author.repo.addCustomMission({ uid: author.uid, code, text })
  await Promise.all([H, P2, P3].map((p) => p.waitFor(code, (r) => Object.keys(r.customMissions).length === 1)))
  return { code, missionId: `${author.uid}_0` }
}

test('l’auteur modifie sa mission (texte nettoyé), le reste ne bouge pas', async () => {
  const { code, missionId } = await lobbyWithMissionOf(P2)
  const before = (await serverRoom(code)).customMissions[missionId]
  assert.equal(await outcome(P2.repo.updateCustomMission({ uid: P2.uid, code, missionId, text: '  Nouveau texte.  ' })), 'ok')
  const afterEdit = (await serverRoom(code)).customMissions[missionId]
  assert.equal(afterEdit.text, 'Nouveau texte.')
  assert.equal(afterEdit.authorUid, P2.uid)
  assert.equal(afterEdit.createdAt, before.createdAt)
})

test('même validation qu’à l’ajout', async () => {
  const { code, missionId } = await lobbyWithMissionOf(P2)
  assert.equal(await outcome(P2.repo.updateCustomMission({ uid: P2.uid, code, missionId, text: '   ' })), 'MISSION_TEXT_REQUIRED')
  assert.equal(await outcome(P2.repo.updateCustomMission({ uid: P2.uid, code, missionId, text: 'x'.repeat(201) })), 'MISSION_TEXT_TOO_LONG')
})

test('ni l’hôte ni un autre joueur ne modifient ou ne suppriment la mission', async () => {
  const { code, missionId } = await lobbyWithMissionOf(P2)
  for (const other of [H, P3]) {
    assert.equal(await outcome(other.repo.updateCustomMission({ uid: other.uid, code, missionId, text: 'Détournée' })), 'NOT_AUTHOR')
    assert.equal(await outcome(other.repo.deleteCustomMission({ uid: other.uid, code, missionId })), 'NOT_AUTHOR')
  }
  assert.equal((await serverRoom(code)).customMissions[missionId].text, 'Faire rire ta cible.')
})

test('l’auteur supprime sa mission ; une seconde suppression ne fait rien', async () => {
  const { code, missionId } = await lobbyWithMissionOf(P2)
  assert.equal(await outcome(P2.repo.deleteCustomMission({ uid: P2.uid, code, missionId })), 'ok')
  assert.equal((await serverRoom(code)).customMissions, undefined)
  await P2.waitFor(code, (r) => !r.customMissions[missionId])
  assert.equal(await outcome(P2.repo.deleteCustomMission({ uid: P2.uid, code, missionId })), 'ok')
})

test('plus de modification ni de suppression une fois la partie lancée', async () => {
  const { code, missionId } = await lobbyWithMissionOf(P2)
  await H.repo.startGame({ uid: H.uid, code, missionMode: 'both' })
  await P2.waitFor(code, (r) => r.status === 'playing')
  assert.equal(await outcome(P2.repo.updateCustomMission({ uid: P2.uid, code, missionId, text: 'Trop tard' })), 'ROOM_NOT_IN_LOBBY')
  assert.equal(await outcome(P2.repo.deleteCustomMission({ uid: P2.uid, code, missionId })), 'ROOM_NOT_IN_LOBBY')
})

test('l’expulsion supprime les missions du joueur expulsé, comme son départ', async () => {
  const kicked = await lobbyWithMissionOf(P2)
  await P2.repo.addCustomMission({ uid: P2.uid, code: kicked.code, text: 'Deuxième mission.' })
  await H.waitFor(kicked.code, (r) => Object.keys(r.customMissions).length === 2)
  assert.equal(await outcome(H.repo.kickPlayer({ uid: H.uid, code: kicked.code, playerUid: P2.uid })), 'ok')
  const afterKick = await serverRoom(kicked.code)
  assert.equal(afterKick.customMissions, undefined, 'missions de l’expulsé supprimées')
  assert.equal(afterKick.kicked?.[P2.uid], true)

  const left = await lobbyWithMissionOf(P3)
  assert.equal(await outcome(P3.repo.leaveRoom({ uid: P3.uid, code: left.code })), 'ok')
  assert.equal((await serverRoom(left.code)).customMissions, undefined, 'missions du joueur parti supprimées')
})
