// Nettoyage du XML BPMN envoyé par un modèle (src/ai/repair-xml.js), avant set_diagram_xml.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BpmnModdle } from 'bpmn-moddle'
import { repairBpmnXml } from '../src/ai/repair-xml.js'

const moddle = new BpmnModdle()
const DOC = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="http://example.com">
  <bpmn:process id="P"><bpmn:task id="T" name="Pay" /></bpmn:process>
</bpmn:definitions>`

test('a clean document comes back unchanged', () => {
  assert.deepEqual(repairBpmnXml(DOC), { xml: DOC, repairs: [] })
  assert.deepEqual(repairBpmnXml(`  ${DOC}\n\n`), { xml: `  ${DOC}\n\n`, repairs: [] })
})

test('text and code fences around the document are removed, the XML declaration is kept', async () => {
  const r = repairBpmnXml('Here is the diagram:\n```xml\n' + DOC + '\n```\nTell me if you want changes.')
  assert.deepEqual(r, { xml: DOC, repairs: ['text around the XML removed'] })
  const { warnings } = await moddle.fromXML(r.xml)
  assert.deepEqual(warnings, [])
})

test('a repeated closing tag, which the parser rejects, is removed', async () => {
  const bad = `${DOC}</bpmn:definitions>`
  await assert.rejects(moddle.fromXML(bad))
  const r = repairBpmnXml(bad)
  assert.equal(r.xml, DOC)
  await moddle.fromXML(r.xml)
})

test('a document without the prefix or the declaration is read too', () => {
  const plain = DOC.replace(/bpmn:definitions/g, 'definitions').replace(/^<\?xml[^>]*>\n/, '')
  assert.deepEqual(repairBpmnXml('```\n' + plain + '\n```'), { xml: plain, repairs: ['text around the XML removed'] })
})

test('text that is not BPMN is left as it was', () => {
  assert.deepEqual(repairBpmnXml('not xml at all'), { xml: 'not xml at all', repairs: [] })
})
