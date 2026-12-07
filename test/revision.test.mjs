import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trackRevision } from '../src/revision.js'

function fakeModeler() {
  const handlers = {}
  const eventBus = { on: (name, fn) => (handlers[name] ??= []).push(fn), fire: (name) => (handlers[name] || []).forEach((fn) => fn()) }
  return { modeler: { get: () => eventBus }, eventBus }
}

test('the revision goes up on every command and on every reload', () => {
  const { modeler, eventBus } = fakeModeler()
  const rev = trackRevision(modeler)
  assert.equal(rev.value, 0)
  eventBus.fire('commandStack.changed')
  eventBus.fire('commandStack.changed')
  eventBus.fire('import.done')
  assert.equal(rev.value, 3)
})

test('check accepts no baseRevision and the current one, and refuses a stale one with a clear message', () => {
  const { modeler, eventBus } = fakeModeler()
  const rev = trackRevision(modeler)
  eventBus.fire('commandStack.changed')
  assert.doesNotThrow(() => rev.check(undefined))
  assert.doesNotThrow(() => rev.check(1))
  eventBus.fire('import.done')
  assert.throws(() => rev.check(1), /Stale revision.*revision 1 \(now 2\).*Nothing was modified.*get_shapes/)
})

test('only the tools that write take baseRevision', async () => {
  const { createRequire } = await import('node:module')
  const { buildMcpServer } = await import('../mcp/mcp-server.js')
  const { buildTools } = await import('../src/ai/tools.js')
  const { buildPrompts } = await import('../src/ai/prompts.js')
  const require = createRequire(new URL('../mcp/package.json', import.meta.url))
  const { Client } = await import(require.resolve('@modelcontextprotocol/sdk/client/index.js'))
  const { InMemoryTransport } = await import(require.resolve('@modelcontextprotocol/sdk/inMemory.js'))
  const z = await import(require.resolve('zod/v4'))
  const server = buildMcpServer({ bridge: { noteMcpCall() {}, call: async () => ({}) }, tools: buildTools(z), prompts: buildPrompts(z), version: '0', log: () => {} })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 't', version: '0' })
  await Promise.all([server.connect(a), client.connect(b)])
  const { tools } = await client.listTools()
  await client.close()
  const withIt = (name) => 'baseRevision' in (tools.find((t) => t.name === name).inputSchema.properties || {})
  assert.equal(withIt('get_shapes'), false)
  assert.equal(withIt('add_shapes'), true)
  assert.equal(withIt('remove_elements'), true)
})
