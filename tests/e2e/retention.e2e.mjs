// Rétention (lot 6) : une room passe ses 30 jours sous les yeux des joueurs.
// Sans aucune donnée qui change, le lobby, la partie et l'écran de mort
// passent d'eux-mêmes en « Partie archivée » (minuteur de roomScreen.js),
// sans plus aucun geste, focus sur le titre, boîte ouverte refermée. Un
// nouveau venu reçoit le message unique « … ou expirée ».
import { start, player, createRoom, joinRoom, admin, check, finish, SHOTS } from './harness.mjs'
import { ROOM_RETENTION_MS } from '../../src/game/retention.js'

// La room atteindra ses 30 jours dans `ms` millisecondes.
const expireIn = (code, ms) => admin('PUT', `rooms/${code}/createdAt`, Date.now() - ROOM_RETENTION_MS + ms)

const waitArchived = (page) =>
  page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Partie archivée', null, { timeout: 15000 })

const facts = (page) =>
  page.evaluate(() => {
    const h1 = document.querySelector('#app h1')
    const has = (selector) => Boolean(document.querySelector(selector))
    return {
      focused: document.activeElement === h1,
      title: document.title,
      notice: document.querySelector('#archived-notice')?.textContent.trim() ?? null,
      homeLink: has('#app a.cta-link[href="#/"]'),
      dialogOpen: has('dialog[open]'),
      buttons: [...document.querySelectorAll('#app button')].map((b) => b.id || b.textContent.trim()),
      forms: [...document.querySelectorAll('#app form')].map((f) => f.id),
      roomCode: has('.room-code-share'),
      targetCard: has('#target-card'),
      describedBy: h1?.getAttribute('aria-describedby') ?? null,
      // La carte précède la liste des joueurs (lobby) : lue avant, visible sans défiler.
      noticeFirst: (() => {
        const notice = document.querySelector('#archived-notice')
        const list = document.querySelector('#player-list')
        return Boolean(notice && list && notice.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)
      })(),
      missionsText: [...document.querySelectorAll('#lobby p')].map((p) => p.textContent.trim()).find((t) => /mission personnalisée/.test(t)) ?? null,
    }
  })

try {
  await start()

  // --- Lobby ---------------------------------------------------------------
  const lobbyPlayers = []
  for (const name of ['Camille', 'Dominique', 'Sacha']) lobbyPlayers.push(await player(name))
  const [host, guest] = lobbyPlayers
  const lobbyCode = await createRoom(host)
  for (const p of lobbyPlayers.slice(1)) await joinRoom(p, lobbyCode)
  await host.page.waitForFunction(() => document.querySelectorAll('#player-list li').length === 3)
  // Un brouillon de mission en cours : il ne doit pas rester sur un lobby gelé.
  await guest.page.fill('#mission-text', 'Faire rire ta cible.')

  await expireIn(lobbyCode, 4000)
  for (const p of [host, guest]) {
    await waitArchived(p.page)
    const f = await facts(p.page)
    check(`lobby, ${p.name} : archivé de lui-même, focus sur le titre`, f.focused && f.title.startsWith('Partie archivée'), JSON.stringify(f))
    check(`lobby, ${p.name} : plus aucun geste, ni code à partager`, f.buttons.length === 0 && f.forms.length === 0 && !f.roomCode, JSON.stringify(f))
    check(`lobby, ${p.name} : carte « figé » et retour à l’accueil`, /il est figé/.test(f.notice ?? '') && f.homeLink, JSON.stringify(f))
    check(`lobby, ${p.name} : carte sous le titre, avant les joueurs, et liée au titre`, f.noticeFirst && f.describedBy === 'archived-notice', JSON.stringify(f))
    check(`lobby, ${p.name} : plus de « pour l’instant » sur les missions`, f.missionsText === 'Aucune mission personnalisée n’a été ajoutée.', f.missionsText)
  }
  await host.page.screenshot({ path: `${SHOTS}/archived-lobby-390.png`, fullPage: true })

  const late = await player('Alex')
  await joinRoom(late, lobbyCode, { expectLobby: false })
  await late.page.waitForFunction(() => document.querySelector('#join-error')?.textContent.trim().length > 0)
  const joinError = await late.page.locator('#join-error').textContent()
  check('nouveau venu : « partie déjà lancée ou expirée »', /expirée/.test(joinError), joinError)

  // --- Partie en cours -----------------------------------------------------
  const players = []
  for (const name of ['Lou', 'Noa', 'Eden', 'Rami']) players.push(await player(name))
  const [A] = players
  const code = await createRoom(A)
  for (const p of players.slice(1)) await joinRoom(p, code)
  await A.page.waitForFunction(() => document.querySelectorAll('#player-list li').length === 4)
  await A.page.click('#start-btn')
  for (const p of players) await p.page.waitForSelector('#target-card')

  const room = await admin('GET', `rooms/${code}`)
  const byUid = {}
  for (const [uid, entry] of Object.entries(room.players)) {
    const p = players.find((candidate) => candidate.name === entry.pseudo)
    p.uid = uid
    byUid[uid] = p
  }
  const targetOf = async (p) => byUid[(await admin('GET', `private/${code}/${p.uid}`))?.targetUid]

  // B meurt (écran de mort), puis A accuse C, qui garde la boîte ouverte.
  const B = await targetOf(A)
  await A.page.click('#declare-kill-btn')
  await B.page.waitForSelector('#confirm-kill-btn')
  await B.page.click('#confirm-kill-btn')
  await B.page.locator('dialog.confirm-dialog[open] .confirm-dialog-confirm').click()
  await B.page.waitForSelector('#dead')
  const C = await targetOf(A)
  await A.page.waitForSelector('#declare-kill-btn:not([disabled])')
  await A.page.click('#declare-kill-btn')
  await C.page.waitForSelector('#confirm-kill-btn')
  await C.page.click('#confirm-kill-btn')
  await C.page.waitForSelector('dialog.confirm-dialog[open]')

  await expireIn(code, 4000)
  for (const p of [A, C]) {
    await waitArchived(p.page)
    const f = await facts(p.page)
    check(`partie, ${p.name} : archivée d’elle-même, focus sur le titre lié à la carte`, f.focused && f.title.startsWith('Partie archivée') && f.describedBy === 'archived-notice', JSON.stringify(f))
    check(`partie, ${p.name} : plus aucun geste, boîte refermée`, f.buttons.length === 0 && !f.dialogOpen, JSON.stringify(f))
    check(`partie, ${p.name} : cible et mission toujours lisibles, carte « sans gagnant »`, f.targetCard && /sans gagnant/.test(f.notice ?? '') && f.homeLink, JSON.stringify(f))
  }
  await C.page.screenshot({ path: `${SHOTS}/archived-game-390.png`, fullPage: true })

  await waitArchived(B.page)
  const dead = await facts(B.page)
  check('mort : titre « Partie archivée », focus dessus, lié à la carte', dead.focused && dead.title.startsWith('Partie archivée') && dead.describedBy === 'archived-notice', JSON.stringify(dead))
  check('mort : « éliminé » et « figée » au lieu d’« attends la fin », retour à l’accueil', /^Tu as été éliminé/.test(dead.notice ?? '') && /figée/.test(dead.notice ?? '') && !/Attends la fin/.test(dead.notice ?? '') && dead.homeLink, JSON.stringify(dead))
  await B.page.screenshot({ path: `${SHOTS}/archived-dead-390.png`, fullPage: true })

  // Rien n'a bougé côté serveur : l'accusation reste en attente, gelée.
  const after = await admin('GET', `rooms/${code}`)
  check('serveur : accusation toujours en attente, C vivant', after.claims?.[C.uid]?.status === 'pending' && after.players[C.uid].alive === true)
} catch (error) {
  await finish(error)
}
await finish()
