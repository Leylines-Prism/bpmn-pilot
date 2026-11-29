// Critique de la demande, rapport de contrôle et autocorrection (src/ai/assist.js), dans la boucle.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as z from 'zod'
import { createToolSet, rewindTurn, runAnthropicTurn, runOpenAITurn } from '../src/ai/chat-loop.js'
import { CRITIQUE_SYSTEM, critiqueContext, parseCritique, wantsCritique } from '../src/ai/assist.js'

const toolSet = createToolSet(z)
const LONG = 'A customer orders online, the shop checks the stock, then ships the parcel or cancels the order. '.repeat(3)

function fakeClient(steps) {
  const requests = []
  return {
    requests,
    async stream(body) {
      requests.push(structuredClone(body))
      const step = steps.shift()
      if (!step) throw new Error('no more steps')
      return { content: step.content || '', toolCalls: step.toolCalls || [], finishReason: step.toolCalls ? 'tool_calls' : 'stop' }
    },
  }
}
const draw = { toolCalls: [{ id: 'c1', name: 'add_shapes', arguments: '{"shapes":[{"type":"Task","name":"Ship"}]}' }] }
const fail = (n) => ({ errors: n, checks: [{ check: 'xml', ok: true }, { check: 'lint', ok: n === 0, problems: Array.from({ length: n }, (_, i) => ({ id: `T${i}`, message: 'missing label' })) }] })

// Éditeur factice : chaque validate_diagram rend le rapport suivant de la liste.
function fakeEditor(reports) {
  const calls = []
  return {
    calls,
    executeTool: async (name, args) => {
      calls.push(name === 'set_diagram_xml' ? `${name}:${args.xml}` : name)
      if (name === 'validate_diagram') return reports.shift()
      if (name === 'get_diagram_xml') return '<xml snapshot/>'
      return { ok: true }
    },
  }
}

test('short instructions are not reviewed, descriptions and attachments are', () => {
  assert.equal(wantsCritique('Make the task red'), false)
  assert.equal(wantsCritique(LONG), true)
  assert.equal(wantsCritique('See file', [{ kind: 'pdf' }]), true)
})

test('the critique reply is read even with text around the JSON, and cleaned', () => {
  const issues = parseCritique('Here: {"issues":[{"severity":"blocking","quote":"ships","question":"Who ships?"},{"severity":"weird","question":"Q2"},{"quote":"no question"}]} done')
  assert.deepEqual(issues, [
    { severity: 'blocking', quote: 'ships', question: 'Who ships?' },
    { severity: 'minor', quote: '', question: 'Q2' },
  ])
  assert.equal(parseCritique('no json'), null)
  assert.equal(parseCritique('{"other":1}'), null)
})

test('with the critique on, a first call without tools reviews the request, then the drawing gets the points', async () => {
  const events = []
  const client = fakeClient([{ content: '{"issues":[{"severity":"major","quote":"ships","question":"Who ships the parcel?"}]}' }, { content: 'Drawn.' }])
  const conv = { messages: [] }
  const editor = fakeEditor([])
  await runOpenAITurn({ client, model: 'm', conv, text: LONG, toolSet, executeTool: editor.executeTool, emit: (e) => events.push(e), log: () => {}, assist: { critique: true, autocorrect: true } })
  assert.equal(client.requests[0].tools, undefined)
  assert.equal(client.requests[0].messages[0].content, CRITIQUE_SYSTEM)
  const critique = events.find((e) => e.type === 'critique')
  assert.equal(critique.issues[0].question, 'Who ships the parcel?')
  const sent = client.requests[1].messages.at(-1).content
  assert.match(sent, /Who ships the parcel\?/)
  assert.match(sent, /assumptions/)
  // La critique a lu le diagramme ouvert ; rien n'a été dessiné : pas de contrôle.
  assert.deepEqual(editor.calls, ['get_shapes'])
})

test('the critique knows the open diagram and the earlier conversation, and gives an assumption per point', async () => {
  const client = fakeClient([
    { content: '{"issues":[{"severity":"blocking","quote":"","question":"Who approves?","assumption":"The manager approves."}]}' },
    { content: 'Drawn.' },
  ])
  const conv = { messages: [{ role: 'user', content: 'Draw the leave request.' }, { role: 'assistant', content: 'Drawn with 4 tasks.' }] }
  const shapes = { shapes: [{ id: 'T1', type: 'bpmn:UserTask', name: 'Approve leave' }], connections: [{ id: 'F1' }] }
  const executeTool = async (name) => (name === 'get_shapes' ? shapes : {})
  const events = []
  await runOpenAITurn({ client, model: 'm', conv, text: LONG, toolSet, executeTool, emit: (e) => events.push(e), log: () => {}, assist: { critique: true } })
  const system = client.requests[0].messages[0].content
  assert.ok(system.startsWith(CRITIQUE_SYSTEM))
  assert.match(system, /UserTask: Approve leave/)
  assert.match(system, /User: Draw the leave request\./)
  assert.match(system, /Co-pilot: Drawn with 4 tasks\./)
  assert.equal(events.find((e) => e.type === 'critique').issues[0].assumption, 'The manager approves.')
  // Le dessin reçoit l'hypothèse, et la consigne de ne pas répéter la liste.
  const sent = client.requests[1].messages.at(-1).content
  assert.match(sent, /Assumption: The manager approves\./)
  assert.match(sent, /Do not list the points or the assumptions again/)
})

test('the context of the critique leaves out the notes of the editor', () => {
  const text = critiqueContext({ messages: [{ role: 'user', content: 'Change the color\n\n[A review of this request, shown to the user, found: x]' }] })
  assert.match(text, /User: Change the color/)
  assert.doesNotMatch(text, /A review of this request/)
  assert.equal(critiqueContext({}), '')
})

test('with the critique off, no extra call is made', async () => {
  const client = fakeClient([{ content: 'Drawn.' }])
  await runOpenAITurn({ client, model: 'm', conv: { messages: [] }, text: LONG, toolSet, executeTool: async () => ({}), emit: () => {}, log: () => {}, assist: { critique: false } })
  assert.equal(client.requests.length, 1)
  assert.ok(client.requests[0].tools)
})

test('after a drawing, the report is sent; with autocorrect off, no correction round', async () => {
  const events = []
  const client = fakeClient([draw, { content: 'Done.' }])
  const editor = fakeEditor([fail(2)])
  await runOpenAITurn({ client, model: 'm', conv: { messages: [] }, text: 'draw', toolSet, executeTool: editor.executeTool, emit: (e) => events.push(e), log: () => {}, assist: {} })
  const report = events.find((e) => e.type === 'report')
  assert.equal(report.report.errors, 2)
  assert.deepEqual(report.corrections, { asked: 0, kept: 0 })
  assert.equal(client.requests.length, 2)
})

test('a failing check goes back to the model, and a correction that helps is kept', async () => {
  const events = []
  const client = fakeClient([draw, { content: 'Done.' }, draw, { content: 'Fixed the labels.' }])
  const editor = fakeEditor([fail(2), fail(0)])
  const conv = { messages: [] }
  await runOpenAITurn({ client, model: 'm', conv, text: 'draw', toolSet, executeTool: editor.executeTool, emit: (e) => events.push(e), log: () => {}, assist: { autocorrect: true } })
  const correction = client.requests[2].messages.at(-1)
  assert.equal(correction.role, 'user')
  assert.match(correction.content, /2 problem\(s\) to fix/)
  assert.match(correction.content, /T0: missing label/)
  const report = events.find((e) => e.type === 'report')
  assert.deepEqual(report.corrections, { asked: 1, kept: 1 })
  assert.equal(report.report.errors, 0)
  assert.ok(!editor.calls.some((c) => c.startsWith('set_diagram_xml')))
})

test('a correction that does not help is undone, reported as not kept, and noted for the next message', async () => {
  const events = []
  const client = fakeClient([draw, { content: 'Done.' }, draw, { content: 'Tried.' }, { content: 'next' }])
  const editor = fakeEditor([fail(1), fail(3)])
  const conv = { messages: [] }
  await runOpenAITurn({ client, model: 'm', conv, text: 'draw', toolSet, executeTool: editor.executeTool, emit: (e) => events.push(e), log: () => {}, assist: { autocorrect: true } })
  assert.ok(editor.calls.includes('set_diagram_xml:<xml snapshot/>'))
  const report = events.find((e) => e.type === 'report')
  assert.deepEqual(report.corrections, { asked: 1, kept: 0 })
  assert.equal(report.report.errors, 1) // le rapport d'avant la correction annulée
  await runOpenAITurn({ client, model: 'm', conv, text: 'hello', toolSet, executeTool: editor.executeTool, emit: () => {}, log: () => {} })
  assert.match(client.requests.at(-1).messages.at(-1).content, /was undone[\s\S]*hello/)
})

test('two correction rounds at most', async () => {
  const events = []
  const client = fakeClient([draw, { content: 'a' }, draw, { content: 'b' }, draw, { content: 'c' }])
  const editor = fakeEditor([fail(3), fail(2), fail(1)])
  await runOpenAITurn({ client, model: 'm', conv: { messages: [] }, text: 'draw', toolSet, executeTool: editor.executeTool, emit: (e) => events.push(e), log: () => {}, assist: { autocorrect: true } })
  assert.deepEqual(events.find((e) => e.type === 'report').corrections, { asked: 2, kept: 2 })
  assert.equal(client.requests.length, 6)
})

test('rewindTurn brings the history back to before the last message', async () => {
  const client = fakeClient([{ content: 'one' }, { content: 'two' }])
  const conv = { messages: [] }
  await runOpenAITurn({ client, model: 'm', conv, text: 'first', toolSet, executeTool: async () => ({}), emit: () => {}, log: () => {} })
  const afterFirst = conv.messages
  await runOpenAITurn({ client, model: 'm', conv, text: 'second', toolSet, executeTool: async () => ({}), emit: () => {}, log: () => {} })
  assert.equal(rewindTurn(conv), true)
  assert.deepEqual(conv.messages, afterFirst)
  assert.equal(rewindTurn(conv), false)
})

// ── Format Anthropic ────────────────────────────────────────────────────────


// Client factice du SDK : create() pour la critique, stream() pour la boucle.
function fakeAnthropic(steps, critique = '{"issues":[]}') {
  const requests = []
  const creates = []
  return {
    requests,
    creates,
    beta: {
      messages: {
        async create(body) {
          creates.push(structuredClone(body))
          return { content: [{ type: 'text', text: critique }] }
        },
        stream(body) {
          requests.push(structuredClone(body))
          const step = steps.shift()
          return {
            on() {},
            async finalMessage() {
              if (!step) throw new Error('no more steps')
              if (step.tool) return { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${requests.length}`, name: step.tool, input: step.input || {} }] }
              return { stop_reason: 'end_turn', content: [{ type: 'text', text: step.text }] }
            },
          }
        },
      },
    },
  }
}
const aDraw = { tool: 'add_shapes', input: { shapes: [{ type: 'Task', name: 'Ship' }] } }

test('Anthropic: critique by create() without tools, then the drawing with the points', async () => {
  const events = []
  const client = fakeAnthropic([{ text: 'Done.' }], '{"issues":[{"severity":"blocking","quote":"","question":"Who pays?"}]}')
  await runAnthropicTurn({ client, model: 'claude-sonnet-5-5', conv: { messages: [] }, text: LONG, toolSet, executeTool: async () => ({}), emit: (e) => events.push(e), log: () => {}, assist: { critique: true } })
  assert.equal(client.creates.length, 1)
  assert.equal(client.creates[0].tools, undefined)
  assert.equal(client.creates[0].system, CRITIQUE_SYSTEM)
  assert.match(JSON.stringify(client.requests[0].messages.at(-1).content), /Who pays\?/)
  assert.equal(events.find((e) => e.type === 'critique').issues.length, 1)
})

test('Anthropic: an unreadable critique does not stop the drawing', async () => {
  const events = []
  const client = fakeAnthropic([{ text: 'Done.' }], 'Sorry, I cannot.')
  await runAnthropicTurn({ client, model: 'claude-haiku-5-5', conv: { messages: [] }, text: LONG, toolSet, executeTool: async () => ({}), emit: (e) => events.push(e), log: () => {}, assist: { critique: true } })
  const critique = events.find((e) => e.type === 'critique')
  assert.equal(critique.failed, 'unreadable')
  assert.equal(client.requests.length, 1)
  assert.doesNotMatch(JSON.stringify(client.requests[0].messages), /open points/)
})

test('Anthropic: correction round is a user message after the final answer, and is kept', async () => {
  const events = []
  const client = fakeAnthropic([aDraw, { text: 'Done.' }, aDraw, { text: 'Fixed.' }])
  const editor = fakeEditor([fail(1), fail(0)])
  const conv = { messages: [] }
  await runAnthropicTurn({ client, model: 'claude-sonnet-5-5', conv, text: 'draw', toolSet, executeTool: editor.executeTool, emit: (e) => events.push(e), log: () => {}, assist: { autocorrect: true } })
  const roles = client.requests[2].messages.map((m) => m.role)
  // utilisateur, assistant (outil), utilisateur (résultat), assistant (fin), utilisateur (correction)
  assert.deepEqual(roles, ['user', 'assistant', 'user', 'assistant', 'user'])
  assert.deepEqual(events.find((e) => e.type === 'report').corrections, { asked: 1, kept: 1 })
  // L'historique reste valide pour le message suivant : il finit par une réponse de l'assistant.
  assert.equal(conv.messages.at(-1).role, 'assistant')
})

test('Anthropic: a failing tool does not trigger the check', async () => {
  const events = []
  const client = fakeAnthropic([aDraw, { text: 'Could not.' }])
  await runAnthropicTurn({
    client, model: 'claude-sonnet-5-5', conv: { messages: [] }, text: 'draw', toolSet,
    executeTool: async () => { throw new Error('boom') },
    emit: (e) => events.push(e), log: () => {}, assist: { autocorrect: true },
  })
  assert.equal(events.some((e) => e.type === 'report'), false)
})

test('a check that cannot run ends the turn quietly', async () => {
  const events = []
  const client = fakeClient([draw, { content: 'Done.' }])
  await runOpenAITurn({
    client, model: 'm', conv: { messages: [] }, text: 'draw', toolSet,
    executeTool: async (name) => { if (name === 'validate_diagram') throw new Error('no linting'); return {} },
    emit: (e) => events.push(e), log: () => {}, assist: { autocorrect: true },
  })
  assert.equal(events.some((e) => e.type === 'report'), false)
  assert.equal(client.requests.length, 2)
})

test('an abort during the critique stops the turn and leaves the history unchanged', async () => {
  const controller = new AbortController()
  const conv = { messages: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'ok' }] }
  const before = structuredClone(conv.messages)
  const client = {
    async stream(body, { signal }) {
      controller.abort()
      const err = new Error('aborted')
      if (signal?.aborted) throw err
      return { content: '', toolCalls: [] }
    },
  }
  await assert.rejects(runOpenAITurn({ client, model: 'm', conv, text: LONG, toolSet, executeTool: async () => ({}), emit: () => {}, log: () => {}, signal: controller.signal, assist: { critique: true } }))
  assert.deepEqual(conv.messages, before)
})

test('a failed critique call is reported as such, and the drawing still runs', async () => {
  const events = []
  let calls = 0
  const client = {
    async stream(body) {
      calls++
      if (!body.tools) throw new Error('Connection error.')
      return { content: 'Drawn.', toolCalls: [], finishReason: 'stop' }
    },
  }
  await runOpenAITurn({ client, model: 'm', conv: { messages: [] }, text: LONG, toolSet, executeTool: async () => ({}), emit: (e) => events.push(e), log: () => {}, assist: { critique: true } })
  assert.equal(events.find((e) => e.type === 'critique').failed, 'error')
  assert.equal(calls, 2)
})

// Relecture du dessin par rapport à la demande.
import { parseReview, diagramOutline, runReview, reviewNote } from '../src/ai/assist.js'

test('the review reply is read, with unknown kinds folded into missing', () => {
  const list = parseReview('ok {"differences":[{"kind":"lane","quote":"the manager","detail":"Approve is in the Employee lane"},{"kind":"odd","detail":"x"},{"detail":""}]}')
  assert.equal(list.length, 2)
  assert.equal(list[0].kind, 'lane')
  assert.equal(list[1].kind, 'missing')
  assert.equal(parseReview('no json'), null)
  assert.deepEqual(parseReview('{"differences":[]}'), [])
})

test('the outline names shapes with their lane, and flows by names', () => {
  const outline = diagramOutline({
    shapes: [
      { id: 'L1', type: 'bpmn:Lane', name: 'Manager' },
      { id: 'T1', type: 'bpmn:UserTask', name: 'Approve', lane: 'L1' },
      { id: 'E1', type: 'bpmn:EndEvent', eventDefinition: 'bpmn:ErrorEventDefinition' },
    ],
    connections: [{ id: 'F1', type: 'bpmn:SequenceFlow', source: 'T1', target: 'E1', name: 'rejected' }],
  })
  assert.match(outline, /T1 \[UserTask\] "Approve" in lane "Manager"/)
  assert.match(outline, /E1 \[EndEvent, Error\] \(no name\)/)
  assert.match(outline, /"Approve" -> E1 \[SequenceFlow\] "rejected"/)
})

test('the review runs only when asked, after a change, on a long request, and leaves a note', async () => {
  const long = 'x'.repeat(250)
  const events = []
  let calls = 0
  const call = async (system, user) => {
    calls++
    assert.match(user, /REQUEST \(word for word\):\nx{250}/)
    return '{"differences":[{"kind":"missing","quote":"","detail":"No end for a refusal"}]}'
  }
  const executeTool = async () => ({ shapes: [], connections: [] })
  const base = { text: long, executeTool, call, emit: (e) => events.push(e) }
  await runReview({ ...base, assist: {}, touched: true, conv: {} })
  await runReview({ ...base, assist: { review: true }, touched: false, conv: {} })
  await runReview({ ...base, assist: { review: true }, touched: true, text: 'short', conv: {} })
  assert.equal(calls, 0)
  const conv = {}
  await runReview({ ...base, assist: { review: true }, touched: true, conv })
  assert.equal(calls, 1)
  assert.equal(events.at(-1).type, 'review')
  assert.equal(events.at(-1).differences.length, 1)
  assert.equal(conv.pendingNote, reviewNote(events.at(-1).differences))
})

test('a failed review call is reported, not thrown', async () => {
  const events = []
  await runReview({
    assist: { review: true }, touched: true, text: 'y'.repeat(300), conv: {},
    executeTool: async () => ({ shapes: [] }), call: async () => { throw new Error('down') },
    emit: (e) => events.push(e), log: () => {},
  })
  assert.deepEqual(events.at(-1), { type: 'review', differences: [], failed: 'error' })
})
