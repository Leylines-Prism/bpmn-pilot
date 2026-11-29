import { test } from 'node:test'
import assert from 'node:assert/strict'
import { supports } from '../src/ai/attachments.js'

const PROVIDERS = [
  { format: 'anthropic', providerId: 'anthropic' },
  { format: 'openai', providerId: 'openai' },
  { format: 'openai', providerId: 'mistral' },
  { format: 'openai', providerId: 'xai' },
  { format: 'openai', providerId: 'ollama' },
  { format: 'openai', providerId: 'compat' },
]

test('a text file can be attached with every provider: its text goes into the message', () => {
  for (const p of PROVIDERS) assert.equal(supports(p, 'text'), true, `${p.providerId} refuses text files`)
})

test('images go to every provider, PDF files only to those that read them', () => {
  for (const p of PROVIDERS) assert.equal(supports(p, 'image'), true, p.providerId)
  const readsPdf = PROVIDERS.filter((p) => supports(p, 'pdf')).map((p) => p.providerId)
  assert.deepEqual(readsPdf, ['anthropic', 'openai', 'mistral'])
})
