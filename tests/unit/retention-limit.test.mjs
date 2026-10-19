// Rétention (lot 6) : la limite de game/retention.js et celle, écrite en
// dur, de database.rules.json ne doivent jamais diverger.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ROOM_RETENTION_MS, isRoomExpired, roomExpiresAt, roomExpiredError } from '../../src/game/retention.js'

const rules = readFileSync(new URL('../../database.rules.json', import.meta.url), 'utf8')

const FREEZE = /root\.child\('rooms\/'\+\$code\+'\/createdAt'\)\.val\(\) > now - (\d+)\s*$/

// Chaque règle .write sous rooms/$code et private/$code, avec son chemin.
function writeRules(node, path, out = []) {
  for (const [key, value] of Object.entries(node)) {
    if (key === '.write') out.push([path, value])
    else if (value && typeof value === 'object') writeRules(value, `${path}/${key}`, out)
  }
  return out
}

test('chaque écriture d’une room ou de son private/ est gelée à la limite du client', () => {
  const tree = JSON.parse(rules).rules
  // La création (rooms/$code/.write) en est exclue : elle exige !data.exists().
  const writes = [
    ...writeRules(tree.rooms.$code, 'rooms/$code').filter(([path]) => path !== 'rooms/$code'),
    ...writeRules(tree.private, 'private'),
  ]
  assert.ok(writes.length >= 15, `${writes.length} règles .write trouvées`)
  for (const [path, rule] of writes) {
    const match = rule.match(FREEZE)
    assert.ok(match, `${path} : pas de clause de gel en fin de règle`)
    assert.equal(Number(match[1]), ROOM_RETENTION_MS, path)
  }
})

test('gelée à 30 jours pile, ouverte juste avant ; sans createdAt, gelée', () => {
  const room = { createdAt: 1_000_000 }
  assert.equal(roomExpiresAt(room), 1_000_000 + ROOM_RETENTION_MS)
  assert.equal(isRoomExpired(room, 1_000_000 + ROOM_RETENTION_MS - 1), false)
  assert.equal(isRoomExpired(room, 1_000_000 + ROOM_RETENTION_MS), true)
  assert.equal(isRoomExpired({}, 0), true)
})

test('l’erreur dit la vraie raison, en français', () => {
  const err = roomExpiredError()
  assert.equal(err.code, 'ROOM_EXPIRED')
  assert.match(err.message, /plus de 30 jours/)
})
