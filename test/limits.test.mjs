// Limites du serveur (mcp/limits.js) : débit et conversations simultanées du chat, quotas de
// « Mes diagrammes » et des exports. Les derniers tests lancent le vrai serveur avec des limites
// basses et vérifient les réponses 429 et 507.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConcurrencyGate, LIMIT_DEFAULTS, QuotaError, RateLimiter, assertRoom, dirSize, quotaMessage, readLimits } from '../mcp/limits.js'

const MB = 1024 * 1024

test('limits fall back to their defaults, 0 turns one off', () => {
  const d = readLimits({})
  assert.equal(d.chatConcurrent, LIMIT_DEFAULTS.CHAT_MAX_CONCURRENT)
  assert.equal(d.chatRate, LIMIT_DEFAULTS.CHAT_RATE_LIMIT)
  assert.equal(d.diagramsMaxCount, LIMIT_DEFAULTS.DIAGRAMS_MAX_COUNT)
  assert.equal(d.storageMaxBytes, LIMIT_DEFAULTS.STORAGE_MAX_MB * MB)
  assert.equal(d.exportsMaxBytes, LIMIT_DEFAULTS.EXPORTS_MAX_MB * MB)
  assert.deepEqual(d.warnings, [])
  const off = readLimits({ CHAT_MAX_CONCURRENT: '0', CHAT_RATE_LIMIT: '0', DIAGRAMS_MAX_COUNT: '0', STORAGE_MAX_MB: '0', EXPORTS_MAX_MB: ' 0 ' })
  assert.deepEqual([off.chatConcurrent, off.chatRate, off.diagramsMaxCount, off.storageMaxBytes, off.exportsMaxBytes], [0, 0, 0, 0, 0])
})

test('an unreadable limit keeps its default and says so', () => {
  const l = readLimits({ CHAT_RATE_LIMIT: '-5', STORAGE_MAX_MB: '1e3' })
  assert.equal(l.chatRate, LIMIT_DEFAULTS.CHAT_RATE_LIMIT)
  assert.equal(l.storageMaxBytes, LIMIT_DEFAULTS.STORAGE_MAX_MB * MB)
  assert.equal(l.warnings.length, 2)
})

test('the rate limiter counts per address over a sliding minute', () => {
  let now = 0
  const r = new RateLimiter(3, { now: () => now })
  assert.equal(r.take('a'), 0)
  assert.equal(r.take('a'), 0)
  assert.equal(r.take('a'), 0)
  assert.equal(r.take('a'), 60, 'the fourth request waits for the first to leave the window')
  assert.equal(r.take('b'), 0, 'another address has its own count')
  now = 30_000
  assert.equal(r.take('a'), 30)
  now = 60_001
  assert.equal(r.take('a'), 0)
  assert.equal(new RateLimiter(0).take('a'), 0, '0 means no limit')
})

test('the concurrency gate frees a place once, even if released twice', () => {
  const g = new ConcurrencyGate(2)
  const one = g.enter()
  const two = g.enter()
  assert.ok(one && two)
  assert.equal(g.enter(), null)
  one()
  one()
  assert.equal(g.active, 1)
  assert.ok(g.enter())
  assert.equal(g.enter(), null)
  const open = new ConcurrencyGate(0)
  for (let i = 0; i < 50; i++) assert.ok(open.enter())
})

test('storage quotas count sub-folders and allow replacing a file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bpmn-quota-'))
  try {
    writeFileSync(join(dir, 'a.bpmn'), Buffer.alloc(600))
    mkdirSync(join(dir, '.versions', 'x'), { recursive: true })
    writeFileSync(join(dir, '.versions', 'x', 'v1.bpmn'), Buffer.alloc(300))
    assert.equal(await dirSize(dir), 900)
    assert.equal(await dirSize(join(dir, 'missing')), 0)
    await assertRoom({ dir, maxBytes: 1000, kind: 'storage', adding: 100 })
    await assert.rejects(assertRoom({ dir, maxBytes: 1000, kind: 'storage', adding: 101 }), (err) => err instanceof QuotaError && err.kind === 'storage')
    await assertRoom({ dir, maxBytes: 1000, kind: 'storage', adding: 700, replacing: 600 })
    await assertRoom({ dir, maxBytes: 0, kind: 'storage', adding: 10 * MB })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('quota messages name the variable to change, in both languages', () => {
  assert.match(quotaMessage(new QuotaError('count', 500), 'en'), /500 diagrams.*DIAGRAMS_MAX_COUNT/)
  assert.match(quotaMessage(new QuotaError('count', 500), 'fr'), /500 diagrammes.*DIAGRAMS_MAX_COUNT/)
  assert.match(quotaMessage(new QuotaError('storage', 1024 * MB), 'en'), /1024 MB \(STORAGE_MAX_MB\)/)
  assert.match(quotaMessage(new QuotaError('exports', 2 * MB), 'fr'), /2 Mo \(EXPORTS_MAX_MB\)/)
})

// ── Serveur réel ──

const ORIGIN = 'http://localhost:5173'

async function startServer(env) {
  const data = mkdtempSync(join(tmpdir(), 'bpmn-limits-'))
  const port = 20000 + Math.floor(Math.random() * 20000)
  const child = spawn(process.execPath, [fileURLToPath(new URL('../mcp/server.js', import.meta.url))], {
    env: {
      PATH: process.env.PATH,
      MCP_PORT: String(port),
      MCP_HOST: '127.0.0.1',
      DIAGRAMS_DIR: join(data, 'diagrams'),
      EXPORTS_DIR: join(data, 'exports'),
      BPMN_EDITOR_ORIGINS: ORIGIN,
      ...env,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let logs = ''
  child.stderr.on('data', (b) => { logs += b })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) break
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  return {
    base,
    logs: () => logs,
    stop() {
      child.kill()
      rmSync(data, { recursive: true, force: true })
    },
  }
}

test('the server answers 429 past CHAT_RATE_LIMIT on /chat/models', async () => {
  const server = await startServer({ CHAT_RATE_LIMIT: '2' })
  try {
    const call = () => fetch(`${server.base}/chat/models`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}' })
    assert.notEqual((await call()).status, 429)
    assert.notEqual((await call()).status, 429)
    const third = await call()
    assert.equal(third.status, 429)
    assert.ok(Number(third.headers.get('retry-after')) > 0)
    assert.match((await third.json()).error, /Too many requests/)
    assert.match(server.logs(), /Limites : 4 conversation\(s\) à la fois, 2\/min/)
  } finally {
    server.stop()
  }
})

test('the server refuses a diagram past DIAGRAMS_MAX_COUNT with 507, but still saves over an existing one', async () => {
  const server = await startServer({ DIAGRAMS_MAX_COUNT: '1' })
  try {
    const put = (id) => fetch(`${server.base}/diagrams/${id}?name=${id}`, { method: 'PUT', headers: { Origin: ORIGIN, 'Content-Type': 'application/xml' }, body: '<definitions/>' })
    assert.equal((await put('first')).status, 200)
    assert.equal((await put('first')).status, 200, 'saving the same diagram again is allowed')
    const second = await put('second')
    assert.equal(second.status, 507)
    assert.match((await second.json()).error, /DIAGRAMS_MAX_COUNT/)
  } finally {
    server.stop()
  }
})

test('behind a trusted proxy, each client address has its own count', async () => {
  const server = await startServer({ CHAT_RATE_LIMIT: '1', TRUST_PROXY: 'loopback' })
  try {
    const call = (ip) => fetch(`${server.base}/chat/models`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: '{}' })
    assert.notEqual((await call('203.0.113.1')).status, 429)
    assert.notEqual((await call('203.0.113.2')).status, 429)
    assert.equal((await call('203.0.113.1')).status, 429)
  } finally {
    server.stop()
  }
})

test('without TRUST_PROXY, a forged X-Forwarded-For does not escape the limit', async () => {
  const server = await startServer({ CHAT_RATE_LIMIT: '1' })
  try {
    const call = (ip) => fetch(`${server.base}/chat/models`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: '{}' })
    assert.notEqual((await call('203.0.113.1')).status, 429)
    assert.equal((await call('203.0.113.2')).status, 429)
  } finally {
    server.stop()
  }
})
