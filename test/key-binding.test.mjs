// Clés API du navigateur liées à l'origine de leur adresse (src/ai-settings.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'

function memoryStorage() {
  const data = new Map()
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    clear: () => data.clear(),
  }
}
globalThis.localStorage = memoryStorage()
globalThis.sessionStorage = memoryStorage()

const { bindKey, connectionFor, endpointOrigin, forgetKeys, keyMismatch, loadSettings, saveSettings, userModels } = await import('../src/ai-settings.js')

const reset = () => {
  localStorage.clear()
  sessionStorage.clear()
}

test('endpointOrigin normalizes the scheme, host case and default port', () => {
  assert.equal(endpointOrigin('https://API.OpenAI.com:443/v1/'), 'https://api.openai.com')
  assert.equal(endpointOrigin('http://localhost:11434/v1'), 'http://localhost:11434')
  assert.equal(endpointOrigin('ftp://example.com'), '')
  assert.equal(endpointOrigin('not a url'), '')
})

test('a saved key is stored with the origin of its address', () => {
  reset()
  const s = loadSettings()
  s.providers.openai.apiKey = 'sk-test'
  saveSettings(s)
  assert.deepEqual(JSON.parse(sessionStorage.getItem('bpmn-editor-ai-keys')), { openai: { key: 'sk-test', origin: 'https://api.openai.com' } })
  assert.equal(localStorage.getItem('bpmn-editor-ai-keys'), null)
  const again = loadSettings()
  assert.equal(again.providers.openai.apiKey, 'sk-test')
  assert.equal(again.providers.openai.keyOrigin, 'https://api.openai.com')
})

test('a key saved before the binding is tied to the saved address', () => {
  reset()
  localStorage.setItem('bpmn-editor-ai-settings', JSON.stringify({ providers: { compat: { baseUrl: 'https://llm.example.com/v1' } } }))
  sessionStorage.setItem('bpmn-editor-ai-keys', JSON.stringify({ compat: 'old-key' }))
  const s = loadSettings()
  assert.equal(s.providers.compat.apiKey, 'old-key')
  assert.equal(s.providers.compat.keyOrigin, 'https://llm.example.com')
})

test('a changed address is a mismatch, a changed path is not', () => {
  reset()
  const s = loadSettings()
  s.providers.openai.apiKey = 'sk-test'
  bindKey('openai', s)
  s.providers.openai.baseUrl = 'https://api.openai.com/v2'
  assert.equal(keyMismatch('openai', s), null)
  s.providers.openai.baseUrl = 'https://evil.example.com/v1'
  assert.deepEqual(keyMismatch('openai', s), { from: 'https://api.openai.com', to: 'https://evil.example.com' })
  s.providers.openai.baseUrl = 'http://api.openai.com/v1'
  assert.ok(keyMismatch('openai', s), 'https to http is another origin')
})

test('connectionFor withholds a key tied to another address', () => {
  reset()
  const s = loadSettings()
  s.active = 'openai'
  const p = s.providers.openai
  p.apiKey = 'sk-test'
  p.verified = true
  p.models = [{ id: 'gpt-x', label: 'GPT X', on: true }]
  bindKey('openai', s)
  const [model] = userModels(s)
  assert.equal(connectionFor(model, s).apiKey, 'sk-test')
  p.baseUrl = 'https://evil.example.com/v1'
  const conn = connectionFor(model, s)
  assert.equal(conn.apiKey, null)
  assert.deepEqual(conn.keyMismatch, { from: 'https://api.openai.com', to: 'https://evil.example.com' })
})

test('a key typed without an address binds at its first use, and forgetting unbinds', () => {
  reset()
  const s = loadSettings()
  s.providers.compat.apiKey = 'k'
  bindKey('compat', s)
  assert.equal(s.providers.compat.keyOrigin, null)
  s.providers.compat.baseUrl = 'http://localhost:4000/v1'
  bindKey('compat', s)
  assert.equal(s.providers.compat.keyOrigin, 'http://localhost:4000')
  forgetKeys(s)
  assert.equal(s.providers.compat.keyOrigin, null)
  assert.equal(s.providers.compat.apiKey, '')
})

test('remembered keys go to localStorage only', () => {
  reset()
  const s = loadSettings()
  s.remember = true
  s.providers.anthropic.apiKey = 'sk-ant'
  saveSettings(s)
  assert.equal(sessionStorage.getItem('bpmn-editor-ai-keys'), null)
  assert.equal(JSON.parse(localStorage.getItem('bpmn-editor-ai-keys')).anthropic.origin, 'https://api.anthropic.com')
})
