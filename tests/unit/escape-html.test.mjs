// escapeHtml (src/screens/escapeHtml.js), partagé par tous les écrans.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { escapeHtml } from '../../src/screens/escapeHtml.js'

test('échappe les cinq caractères dangereux, guillemets compris', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('x')">&`), '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;')
})

test('ne double-échappe pas, et laisse le reste intact (accents, apostrophe typographique, espaces insécables)', () => {
  assert.equal(escapeHtml('Camille l’intrépide !'), 'Camille l’intrépide !')
  assert.equal(escapeHtml('&amp;'), '&amp;amp;')
})

test('valeurs absentes ou non textuelles', () => {
  assert.equal(escapeHtml(undefined), '')
  assert.equal(escapeHtml(null), '')
  assert.equal(escapeHtml(42), '42')
})
