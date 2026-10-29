// Nouvelle tentative de scripts/purge-rooms.mjs (scripts/retry.mjs) : les
// erreurs réseau passagères sont réessayées, les vraies erreurs non.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withRetry, isTransientNetworkError } from '../../scripts/retry.mjs'

const noSleep = async () => {}

// Messages réels de la CLI 15.34 (firebase-debug.log, mesurés sur staging).
const FETCH_FAILED = 'Error: Failed to make request to https://killer-game-staging-default-rtdb.europe-west1.firebasedatabase.app/rooms.json?shallow=true'
const INDEX_MISSING = 'Error: Index not defined, add ".indexOn": "createdAt", for path "/rooms", to the rules'

function scripted(results) {
  let calls = 0
  return { attempt: async () => results[calls++], count: () => calls }
}

test('échec réseau ponctuel : réessayé, puis réussi', async () => {
  const run = scripted([{ ok: false, message: FETCH_FAILED }, { ok: true, value: 'ok' }])
  const retries = []
  const result = await withRetry(run.attempt, { sleep: noSleep, onRetry: (_, n) => retries.push(n) })
  assert.deepEqual(result, { ok: true, value: 'ok' })
  assert.equal(run.count(), 2)
  assert.deepEqual(retries, [2])
})

test('échec réseau qui dure : 3 essais, puis abandon avec le dernier message', async () => {
  const run = scripted([1, 2, 3, 4].map(() => ({ ok: false, message: FETCH_FAILED })))
  const result = await withRetry(run.attempt, { sleep: noSleep })
  assert.equal(result.ok, false)
  assert.equal(run.count(), 3)
})

test('vraie erreur (index manquant) : pas de nouvelle tentative', async () => {
  const run = scripted([{ ok: false, message: INDEX_MISSING }, { ok: true }])
  const result = await withRetry(run.attempt, { sleep: noSleep })
  assert.equal(result.ok, false)
  assert.equal(run.count(), 1)
})

test('erreurs reconnues comme passagères', () => {
  for (const message of [FETCH_FAILED, 'AggregateError [ETIMEDOUT]', 'read ECONNRESET', 'getaddrinfo EAI_AGAIN', 'Timeout reached making request to …', 'TypeError: fetch failed ECONNREFUSED']) {
    assert.ok(isTransientNetworkError(message), message)
  }
  for (const message of [INDEX_MISSING, 'Permission denied', '401 Unauthorized', '']) {
    assert.ok(!isTransientNetworkError(message), message)
  }
})
