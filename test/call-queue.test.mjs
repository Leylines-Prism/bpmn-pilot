import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { EditorBridge } from '../mcp/bridge.js'

const WebSocket = createRequire(new URL('../mcp/package.json', import.meta.url))('ws')
const ORIGIN = 'http://editor:8080'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// Onglet factice lent : chaque appel dure `delay` ms, et on note si deux appels se chevauchent.
async function setup(delay) {
  const bridge = new EditorBridge({ allowedOrigins: [ORIGIN], log: () => {} })
  const server = createServer()
  server.on('upgrade', (req, socket, head) => bridge.handleUpgrade(req, socket, head))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/bridge`, { origin: ORIGIN })
  const state = { running: 0, maxRunning: 0, order: [] }
  ws.on('message', async (raw) => {
    const msg = JSON.parse(raw.toString())
    if (msg.type !== 'call') return
    state.running++
    state.maxRunning = Math.max(state.maxRunning, state.running)
    state.order.push(msg.tool)
    await wait(delay)
    state.running--
    ws.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, data: { tool: msg.tool } }))
  })
  await new Promise((r) => ws.on('open', r))
  ws.send(JSON.stringify({ type: 'hello', title: 't' }))
  await wait(50)
  return { bridge, state, close: async () => { ws.close(); await new Promise((r) => server.close(r)) } }
}

test('calls to one editor tab run one at a time, in order of arrival', async () => {
  const s = await setup(40)
  const results = await Promise.all(['a', 'b', 'c', 'd'].map((tool) => s.bridge.call(tool, {})))
  assert.deepEqual(results.map((r) => r.tool), ['a', 'b', 'c', 'd'])
  assert.deepEqual(s.state.order, ['a', 'b', 'c', 'd'])
  assert.equal(s.state.maxRunning, 1, 'no overlap')
  await s.close()
})

test('a failed call does not block the ones behind it', async () => {
  const s = await setup(10)
  const bad = s.bridge.call('x', {}, { tabId: 'nope' })
  await assert.rejects(bad, /no longer connected/)
  assert.deepEqual(await s.bridge.call('y', {}), { tool: 'y' })
  await s.close()
})
