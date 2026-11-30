// Jetons renvoyés par les fournisseurs, pour le total du Co-pilote IA (chat-loop.js, openai-compat.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as z from 'zod'
import { anthropicUsage, createToolSet, runOpenAITurn } from '../src/ai/chat-loop.js'
import { OpenAICompatClient, readUsage } from '../src/ai/openai-compat.js'

const toolSet = createToolSet(z)

// Réponse SSE factice, à partir d'une liste de morceaux JSON.
const sse = (chunks) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', { status: 200 })

test('Anthropic usage adds the cached input', () => {
  assert.deepEqual(anthropicUsage({ input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 }), { input: 1110, output: 5, cached: 1000 })
  assert.deepEqual(anthropicUsage({ input_tokens: 3, output_tokens: 2 }), { input: 3, output: 2, cached: 0 })
  assert.equal(anthropicUsage(undefined), null)
})

test('OpenAI and Ollama usage formats are read', () => {
  assert.deepEqual(readUsage({ usage: { prompt_tokens: 7, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } } }), { input: 7, output: 3, cached: 4 })
  assert.deepEqual(readUsage({ prompt_eval_count: 9, eval_count: 2 }), { input: 9, output: 2, cached: 0 })
  assert.equal(readUsage({ choices: [] }), null)
  assert.equal(readUsage({ usage: null }), null)
})

test('the stream asks for usage and reads it from the last chunk', async () => {
  const bodies = []
  const client = new OpenAICompatClient({
    baseUrl: 'https://api.example.com/v1',
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(init.body))
      return sse([{ choices: [{ delta: { content: 'Hi' } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 1 } }])
    },
  })
  const result = await client.stream({ model: 'm', messages: [] })
  assert.equal(result.content, 'Hi')
  assert.deepEqual(result.usage, { input: 12, output: 1, cached: 0 })
  assert.deepEqual(bodies[0].stream_options, { include_usage: true })
})

test('a server that refuses stream_options gets the request again without it', async () => {
  const bodies = []
  const client = new OpenAICompatClient({
    baseUrl: 'https://strict.example.com/v1',
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body)
      bodies.push(body)
      if (body.stream_options) return new Response(JSON.stringify({ detail: [{ loc: ['body', 'stream_options'], msg: 'Extra inputs are not permitted' }] }), { status: 422 })
      return sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }])
    },
  })
  const result = await client.stream({ model: 'm', messages: [] })
  assert.equal(result.content, 'ok')
  assert.equal(result.usage, null)
  // Une seule tentative refusée : la suivante part directement sans le champ.
  await client.stream({ model: 'm', messages: [] })
  assert.deepEqual(bodies.map((b) => !!b.stream_options), [true, false, false])
})

test('Mistral is not sent stream_options', async () => {
  let body
  const client = new OpenAICompatClient({ baseUrl: 'https://api.mistral.ai/v1', fetch: async (_u, init) => ((body = JSON.parse(init.body)), sse([{ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2, completion_tokens: 1 } }])) })
  const result = await client.stream({ model: 'm', messages: [] })
  assert.equal(body.stream_options, undefined)
  assert.deepEqual(result.usage, { input: 2, output: 1, cached: 0 })
})

test('each model call of a turn emits its usage, or says it is missing', async () => {
  const steps = [
    { toolCalls: [{ id: 'c1', name: 'get_shapes', arguments: '{}' }], usage: { input: 100, output: 20, cached: 0 } },
    { content: 'done', usage: null },
  ]
  const client = { async stream() { const s = steps.shift(); return { content: s.content || '', toolCalls: s.toolCalls || [], finishReason: s.toolCalls ? 'tool_calls' : 'stop', usage: s.usage } } }
  const events = []
  await runOpenAITurn({ client, model: 'm', conv: { messages: [] }, text: 'draw', toolSet, executeTool: async () => ({ shapes: [] }), emit: (e) => events.push(e), log: () => {} })
  assert.deepEqual(events.filter((e) => e.type === 'usage'), [{ type: 'usage', input: 100, output: 20, cached: 0 }, { type: 'usage', missing: true }])
})
