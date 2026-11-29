// Validation Camunda d'un export (src/camunda-check.js), avec les règles de camunda-compat.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BpmnModdle } from 'bpmn-moddle'
import { Linter } from 'bpmnlint'
import zeebe from 'zeebe-bpmn-moddle/resources/zeebe.json' with { type: 'json' }
import camunda from 'camunda-bpmn-moddle/resources/camunda.json' with { type: 'json' }
import pilot from '../src/bpmn-pilot-moddle.json' with { type: 'json' }
import * as packed8 from '../src/packed-camunda8-lint.js'
import * as packed7 from '../src/packed-camunda7-lint.js'
import { toCamunda } from '../src/export-camunda.js'
import { checkCamunda, classifyCamunda } from '../src/camunda-check.js'

const NS = `xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI"`
const doc = (body) => `<?xml version="1.0" encoding="UTF-8"?><bpmn:definitions ${NS} id="D" targetNamespace="http://example.com"><bpmn:process id="P">${body}</bpmn:process></bpmn:definitions>`

const editor = BpmnModdle({ bpmnpilot: pilot, zeebe })
const exported = async (body, target) => (await toCamunda(editor, doc(body), target)).xml
const c8 = (xml) => checkCamunda(xml, 8, { moddle: BpmnModdle({ zeebe }), packed: packed8, Linter })
const c7 = (xml) => checkCamunda(xml, 7, { moddle: BpmnModdle({ camunda }), packed: packed7, Linter })

const SIMPLE = `<bpmn:startEvent id="S" name="Order received"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
<bpmn:userTask id="T" name="Check the order"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:userTask>
<bpmn:endEvent id="E" name="Order checked"><bpmn:incoming>F2</bpmn:incoming></bpmn:endEvent>
<bpmn:sequenceFlow id="F1" sourceRef="S" targetRef="T" /><bpmn:sequenceFlow id="F2" sourceRef="T" targetRef="E" />`

test('a simple process exported for Camunda 8 is ready', async () => {
  const r = await c8(await exported(SIMPLE, 8))
  assert.equal(r.version, '8.10')
  assert.equal(r.ok, true)
  assert.deepEqual(r.unsupported, [])
  assert.deepEqual(r.todo, [])
})

test('a service task without a job type is a setting to complete, not an unsupported element', async () => {
  const body = SIMPLE.replace('<bpmn:userTask id="T" name="Check the order">', '<bpmn:serviceTask id="T" name="Check the order">').replace('</bpmn:userTask>', '</bpmn:serviceTask>')
  const r = await c8(await exported(body, 8))
  assert.equal(r.ok, true)
  assert.equal(r.ready, false)
  assert.ok(r.todo.some((i) => i.id === 'T' && i.name === 'Check the order'), JSON.stringify(r.todo))
})

test('an element Camunda 8 does not run is reported as unsupported', async () => {
  const body = SIMPLE.replace('<bpmn:userTask id="T" name="Check the order">', '<bpmn:complexGateway id="T" name="Check the order">').replace('</bpmn:userTask>', '</bpmn:complexGateway>')
  const r = await c8(await exported(body, 8))
  assert.equal(r.ok, false)
  assert.ok(r.unsupported.some((i) => i.id === 'T'), JSON.stringify(r.unsupported))
})

test('Camunda 7: the history time to live written by the export passes', async () => {
  const r = await c7(await exported(SIMPLE, 7))
  assert.equal(r.version, '7.24')
  assert.equal(r.ok, true)
  assert.deepEqual(r.notes, [])
})

test('reports are sorted by level and type', () => {
  const r = classifyCamunda({
    'camunda-compat/element-type': [{ id: 'A', message: 'not supported', category: 'error', data: { type: 'camunda.elementTypeNotAllowed' } }],
    'camunda-compat/implementation': [{ id: 'B', message: 'must have <zeebe:TaskDefinition>', category: 'error', data: { type: 'camunda.extensionElementRequired' } }],
    'camunda-compat/feel': [{ id: 'C', message: 'deprecated', category: 'warn' }],
  }, new Map([['B', 'Pay']]))
  assert.deepEqual(r.counts, { unsupported: 1, todo: 1, notes: 1 })
  assert.equal(r.todo[0].name, 'Pay')
  assert.equal(r.todo[0].rule, 'implementation')
})

test('generated ids are listed for renaming, readable ones are not', async () => {
  const { generatedIdNotes } = await import('../src/camunda-check.js')
  const read = async (xml) => (await editor.fromXML(xml, 'bpmn:Definitions')).rootElement
  const readable = await read(doc(SIMPLE).replace('id="P"', 'id="OrderCheckProcess"'))
  assert.deepEqual(generatedIdNotes(readable), [])
  const generated = await read(doc(SIMPLE.replace('id="T"', 'id="Activity_0x1y2z3"').replace(/"T"/g, '"Activity_0x1y2z3"')).replace('id="P"', 'id="Process_1"'))
  const notes = generatedIdNotes(generated)
  assert.equal(notes.length, 2)
  assert.match(notes[0].message, /process id Process_1 is generated/)
  assert.match(notes[1].message, /Activity_0x1y2z3/)
})
