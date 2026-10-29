// Partie (lot 3 de la sortie publique) : refus, annulation, confirmation en
// une seule écriture (passage direct à l'écran de mort), confirmation hors
// ligne rejetée tardivement, fin de partie et résumé.
import { start, player, createRoom, joinRoom, confirmDialog, admin, waitForServer, check, finish, SHOTS } from './harness.mjs'

try {
  await start()
  const players = []
  for (const name of ['Camille', 'Dominique', 'Sacha', 'Alex']) players.push(await player(name))
  const [host] = players
  const code = await createRoom(host)
  for (const p of players.slice(1)) await joinRoom(p, code)
  await host.page.waitForFunction(() => document.querySelectorAll('#player-list li').length === 4)
  await host.page.click('#start-btn')
  for (const p of players) await p.page.waitForSelector('#target-card')

  // Chaîne réelle tirée par startGame.
  const room = await admin('GET', `rooms/${code}`)
  const byUid = {}
  for (const [uid, entry] of Object.entries(room.players)) {
    const p = players.find((candidate) => candidate.name === entry.pseudo)
    p.uid = uid
    byUid[uid] = p
  }
  const targetOf = async (p) => byUid[(await admin('GET', `private/${code}/${p.uid}`))?.targetUid]
  const A = host
  const B = await targetOf(A)

  // Refus.
  const missionBefore = (await admin('GET', `private/${code}/${A.uid}`)).missionId
  await A.page.click('#declare-kill-btn')
  await B.page.click('#refuse-death-btn')
  await confirmDialog(B.page)
  await A.page.waitForSelector('#refusal-notice')
  const missionAfter = (await admin('GET', `private/${code}/${A.uid}`)).missionId
  check('refus : avis côté tueur, mission changée', missionAfter !== missionBefore, `${missionBefore} → ${missionAfter}`)

  // Annulation.
  await A.page.click('#declare-kill-btn')
  await B.page.waitForSelector('#pending-claim-banner')
  await A.page.click('#cancel-kill-btn')
  await confirmDialog(A.page)
  await B.page.waitForFunction(() => !document.querySelector('#pending-claim-banner'))
  check('annulation : bandeau retiré chez la victime', true)

  // Confirmation : écran de mort directement.
  await A.page.click('#declare-kill-btn')
  await B.page.waitForSelector('#confirm-kill-btn')
  await B.page.evaluate(() => {
    window.__titles = []
    new MutationObserver(() => {
      const h1 = document.querySelector('#app h1')?.textContent
      if (h1 && window.__titles.at(-1) !== h1) window.__titles.push(h1)
    }).observe(document.querySelector('#app'), { childList: true, subtree: true })
  })
  await B.page.click('#confirm-kill-btn')
  await confirmDialog(B.page)
  await B.page.waitForSelector('#dead')
  await waitForServer(`rooms/${code}/players/${B.uid}/alive`, (alive) => alive === false)
  const titles = await B.page.evaluate(() => window.__titles)
  check('confirmation : écran de mort sans rendu intermédiaire', !titles.slice(0, -1).some((t) => /chasse/i.test(t)), titles.join(' → '))
  // C'est la victime elle-même qui confirme sa mort, pas sa cible.
  const deadText = (await B.page.locator('#dead .stub-card').textContent()).trim()
  check('écran de mort : « Tu as confirmé ton élimination », cible et mission passées au tueur', deadText.startsWith('Tu as confirmé ton élimination') && deadText.includes('passées à ton tueur'), deadText)
  const C = await targetOf(A)
  check('confirmation : le tueur hérite de la cible', Boolean(C) && C !== B, C?.name)
  check('confirmation : journal écrit', (await admin('GET', `rooms/${code}/kills/${B.uid}`))?.killerUid === A.uid)

  // Confirmation hors ligne, annulée côté serveur entre-temps.
  await A.page.click('#declare-kill-btn')
  await C.page.waitForSelector('#confirm-kill-btn')
  await C.context.setOffline(true)
  await C.page.click('#confirm-kill-btn')
  await confirmDialog(C.page)
  await C.page.waitForSelector('#dead', { timeout: 5000 }).catch(() => {})
  const optimisticDead = await C.page.locator('#dead').count()
  await A.page.click('#cancel-kill-btn')
  await confirmDialog(A.page)
  await A.page.waitForFunction(() => !document.querySelector('#cancel-kill-btn'))
  await C.context.setOffline(false)
  await C.page.waitForSelector('#game-error:not(:empty)', { timeout: 20000 })
  const lateText = await C.page.locator('#game-error').textContent()
  check('hors ligne : rendu optimiste de la mort', optimisticDead === 1)
  check('hors ligne : retour en jeu, message clair', /annulé avant que ta confirmation arrive.*toujours en jeu/.test(lateText), lateText)
  const tone = await C.page.evaluate(() => {
    const line = document.querySelector('#game-error')
    // Témoin placé dans le même parent : la couleur du texte courant à cet
    // endroit précis, quelle que soit la carte ou la section qui l'entoure.
    const probe = document.createElement('p')
    line.parentElement.append(probe)
    const bodyColor = getComputedStyle(probe).color
    probe.remove()
    return { line: getComputedStyle(line).color, body: bodyColor }
  })
  check('hors ligne : message neutre, couleur du texte et non rouge d’alerte', tone.line === tone.body, JSON.stringify(tone))
  const cRoom = await admin('GET', `rooms/${code}`)
  check('hors ligne : vivant côté serveur, aucun journal', cRoom.players[C.uid].alive === true && !cRoom.kills?.[C.uid])
  await C.page.screenshot({ path: `${SHOTS}/game-late-rejection-390.png`, fullPage: true })

  // Fin de partie : A élimine les deux derniers.
  for (let i = 0; i < 2; i++) {
    const victim = await targetOf(A)
    await A.page.waitForSelector('#declare-kill-btn:not([disabled])')
    await A.page.click('#declare-kill-btn')
    await victim.page.waitForSelector('#confirm-kill-btn')
    await victim.page.click('#confirm-kill-btn')
    await confirmDialog(victim.page)
    await victim.page.waitForSelector(i === 0 ? '#dead' : '#finished')
    // L'écran de mort est rendu avant l'accusé du serveur : on attend la mort
    // côté serveur avant de lire la cible suivante.
    await waitForServer(`rooms/${code}/players/${victim.uid}/alive`, (alive) => alive === false)
  }
  for (const p of players) await p.page.waitForSelector('#finished', { timeout: 10000 })
  const final = await admin('GET', `rooms/${code}`)
  check('fin : partie terminée, A gagnant, 3 lignes de journal', final.status === 'finished' && final.winnerUid === A.uid && Object.keys(final.kills).length === 3)
  check('fin : résumé affiché', (await A.page.locator('#kill-log-list li').count()) === 3)
  await finish()
} catch (err) {
  await finish(err)
}
