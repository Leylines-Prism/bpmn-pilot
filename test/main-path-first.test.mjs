// Mise en page : chemin principal tout droit, branches courtes dessous (src/main-path-first.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BpmnModdle } from 'bpmn-moddle'
import { orderMainPathFirst } from '../src/main-path-first.js'

const flows = (process) => process.flowElements.filter((e) => e.$type === 'bpmn:SequenceFlow').map((f) => f.id)

async function load(body) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" id="D" targetNamespace="x">
  <process id="P">${body}</process>
</definitions>`
  const { rootElement } = await new BpmnModdle().fromXML(xml)
  return rootElement
}

test('the branch leading to the most elements comes first', async () => {
  const defs = await load(`
    <startEvent id="S"/><exclusiveGateway id="G"/>
    <task id="Reject"/><endEvent id="E1"/>
    <task id="A"/><task id="B"/><endEvent id="E2"/>
    <sequenceFlow id="f0" sourceRef="S" targetRef="G"/>
    <sequenceFlow id="no" sourceRef="G" targetRef="Reject"/>
    <sequenceFlow id="yes" sourceRef="G" targetRef="A"/>
    <sequenceFlow id="f1" sourceRef="Reject" targetRef="E1"/>
    <sequenceFlow id="f2" sourceRef="A" targetRef="B"/>
    <sequenceFlow id="f3" sourceRef="B" targetRef="E2"/>`)
  assert.equal(orderMainPathFirst(defs), 1)
  assert.deepEqual(flows(defs.rootElements[0]), ['f0', 'yes', 'no', 'f1', 'f2', 'f3'])
})

test('a loop back and a default flow are left alone, ties keep their order', async () => {
  const defs = await load(`
    <task id="Fix"/><exclusiveGateway id="G"/><endEvent id="E"/>
    <exclusiveGateway id="D" default="d2"/><task id="X"/><task id="Y"/><task id="Z"/>
    <exclusiveGateway id="T"/><endEvent id="T1"/><endEvent id="T2"/>
    <sequenceFlow id="f0" sourceRef="Fix" targetRef="G"/>
    <sequenceFlow id="ok" sourceRef="G" targetRef="E"/>
    <sequenceFlow id="back" sourceRef="G" targetRef="Fix"/>
    <sequenceFlow id="d1" sourceRef="D" targetRef="X"/>
    <sequenceFlow id="d2" sourceRef="D" targetRef="Y"/>
    <sequenceFlow id="f1" sourceRef="X" targetRef="Z"/>
    <sequenceFlow id="t1" sourceRef="T" targetRef="T1"/>
    <sequenceFlow id="t2" sourceRef="T" targetRef="T2"/>`)
  assert.equal(orderMainPathFirst(defs), 0)
  assert.deepEqual(flows(defs.rootElements[0]), ['f0', 'ok', 'back', 'd1', 'd2', 'f1', 't1', 't2'])
})

test('sub-processes are reordered too', async () => {
  const defs = await load(`
    <subProcess id="SP">
      <exclusiveGateway id="G"/><endEvent id="E1"/><task id="A"/><endEvent id="E2"/>
      <sequenceFlow id="short" sourceRef="G" targetRef="E1"/>
      <sequenceFlow id="long" sourceRef="G" targetRef="A"/>
      <sequenceFlow id="f" sourceRef="A" targetRef="E2"/>
    </subProcess>`)
  assert.equal(orderMainPathFirst(defs), 1)
  assert.deepEqual(flows(defs.rootElements[0].flowElements[0]), ['long', 'short', 'f'])
})
