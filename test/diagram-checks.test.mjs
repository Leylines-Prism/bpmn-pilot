// Rapport de contrôle (src/diagram-checks.js) : compteurs et contrôles sur des documents écrits à la main.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BpmnModdle } from 'bpmn-moddle'
import { checkXml, problemCount } from '../src/diagram-checks.js'

const NS = `xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:x="http://example.com/x"`
const shape = (id, x = 100) => `<bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"><dc:Bounds x="${x}" y="100" width="100" height="80" /></bpmndi:BPMNShape>`
const edge = (id) => `<bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}"><di:waypoint x="1" y="1" /><di:waypoint x="2" y="2" /></bpmndi:BPMNEdge>`
const doc = (semantic, di, plane = 'P') =>
  `<?xml version="1.0" encoding="UTF-8"?><bpmn:definitions ${NS} id="Defs" targetNamespace="http://example.com">${semantic}<bpmndi:BPMNDiagram id="D"><bpmndi:BPMNPlane id="PL" bpmnElement="${plane}">${di}</bpmndi:BPMNPlane></bpmndi:BPMNDiagram></bpmn:definitions>`

const SIMPLE = doc(
  `<bpmn:process id="P"><bpmn:startEvent id="S" name="Start" x:extra="1" /><bpmn:task id="T" name="Do" /><bpmn:endEvent id="E" name="End" /><bpmn:sequenceFlow id="F1" sourceRef="S" targetRef="T" /><bpmn:sequenceFlow id="F2" sourceRef="T" targetRef="E" /></bpmn:process>`,
  shape('S') + shape('T', 200) + shape('E', 300) + edge('F1') + edge('F2'),
)

const moddle = BpmnModdle()
const byId = (report) => Object.fromEntries(report.checks.map((c) => [c.id, c]))

test('a clean diagram passes every check that can run, and is counted', async () => {
  const report = await checkXml(SIMPLE, { moddle })
  assert.deepEqual(report.failed, [])
  assert.equal(report.total, 5) // réimport et bpmnlint ne tournent pas sans éditeur
  assert.equal(byId(report).reimport.skipped, true)
  assert.equal(report.counts.activities, 1)
  assert.equal(report.counts.events, 2)
  assert.equal(report.counts.sequenceFlows, 2)
  assert.equal(problemCount(report), 0)
})

test('malformed XML fails the first check and skips the others', async () => {
  const report = await checkXml('<bpmn:definitions><a></b>', { moddle })
  assert.deepEqual(report.failed, ['xml'])
  assert.equal(report.total, 1)
})

test('unknown BPMN elements and attributes fail the metamodel check, extensions do not', async () => {
  const xml = SIMPLE.replace('<bpmn:task id="T" name="Do" />', '<bpmn:task id="T" name="Do" colour="red" /><bpmn:taskk id="Q" />')
  const report = await checkXml(xml, { moddle })
  const metamodel = byId(report).metamodel
  assert.equal(metamodel.ok, false)
  assert.equal(metamodel.problems.length, 2)
  assert.ok(metamodel.problems.some((p) => /colour/.test(p.message)))
  assert.ok(metamodel.problems.some((p) => /Taskk/.test(p.message)))
  assert.ok(!metamodel.problems.some((p) => /x:extra/.test(p.message)))
})

test('unresolved references and duplicate ids fail the references check', async () => {
  const xml = SIMPLE.replace('targetRef="E"', 'targetRef="Nowhere"').replace('<bpmn:endEvent id="E" name="End" />', '<bpmn:endEvent id="E" name="End" /><bpmn:task id="T" />')
  const report = await checkXml(xml, { moddle })
  const refs = byId(report).references
  assert.equal(refs.ok, false)
  assert.ok(refs.problems.some((p) => /unresolved reference <Nowhere>/.test(p.message)))
  assert.ok(refs.problems.some((p) => /duplicate ID <T>/.test(p.message)))
})

test('flows that leave their scope fail the references check', async () => {
  const xml = doc(
    `<bpmn:collaboration id="C"><bpmn:participant id="A" processRef="PA" /><bpmn:participant id="B" processRef="PB" />` +
      `<bpmn:messageFlow id="M1" sourceRef="TA" targetRef="TA2" /><bpmn:messageFlow id="M2" sourceRef="TA" targetRef="TB" /></bpmn:collaboration>` +
      `<bpmn:process id="PA"><bpmn:task id="TA" /><bpmn:task id="TA2" /><bpmn:sequenceFlow id="X" sourceRef="TA" targetRef="TB" /></bpmn:process>` +
      `<bpmn:process id="PB"><bpmn:task id="TB" /></bpmn:process>`,
    ['A', 'B', 'TA', 'TA2', 'TB'].map((id) => shape(id)).join('') + ['M1', 'M2', 'X'].map(edge).join(''),
    'C',
  )
  const report = await checkXml(xml, { moddle })
  const messages = byId(report).references.problems.map((p) => p.message)
  assert.ok(messages.some((m) => /message flow M1 stays inside pool A/.test(m)))
  assert.ok(messages.some((m) => /sequence flow X connects TB/.test(m)))
  assert.ok(!messages.some((m) => /M2/.test(m)))
  assert.equal(report.counts.pools, 2)
  assert.equal(report.counts.messageFlows, 2)
  assert.equal(byId(report).di.ok, true)
})

test('elements without a shape or with a broken edge fail the DI check', async () => {
  const xml = SIMPLE.replace(shape('T', 200), '').replace(edge('F2'), '<bpmndi:BPMNEdge id="F2_di" bpmnElement="F2"><di:waypoint x="1" y="1" /></bpmndi:BPMNEdge>')
  const report = await checkXml(xml, { moddle })
  const di = byId(report).di
  assert.equal(di.ok, false)
  assert.ok(di.problems.some((p) => p.id === 'T' && /not drawn/.test(p.message)))
  assert.ok(di.problems.some((p) => p.id === 'F2' && /2 waypoints/.test(p.message)))
})

test('reimport and lint results are used when given', async () => {
  const report = await checkXml(SIMPLE, {
    moddle,
    reimport: async () => ({ warnings: [{ message: 'element <T> referenced by <F1> not yet drawn' }] }),
    lint: async () => ({
      'label-required': [{ id: 'T', category: 'error', message: 'Element is missing label/name' }],
      'no-implicit-end': [{ id: 'S', category: 'warn', message: 'warning only' }],
    }),
  })
  assert.deepEqual(report.failed, ['reimport', 'lint'])
  assert.equal(report.total, 7)
  assert.equal(report.lint.errors, 1)
  assert.equal(report.lint.warnings, 1)
  assert.equal(byId(report).lint.problems.length, 1)
  assert.equal(problemCount(report), 2)
})

// Lisibilité : formes qui se chevauchent (erreur), étiquettes et flux (avertissements).
const box = (id, x, y, w = 100, h = 80, label = '') =>
  `<bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"><dc:Bounds x="${x}" y="${y}" width="${w}" height="${h}" />${label}</bpmndi:BPMNShape>`
const labelAt = (x, y, w = 60, h = 14) => `<bpmndi:BPMNLabel><dc:Bounds x="${x}" y="${y}" width="${w}" height="${h}" /></bpmndi:BPMNLabel>`
const path = (id, points, label = '') =>
  `<bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}">${points.map(([x, y]) => `<di:waypoint x="${x}" y="${y}" />`).join('')}${label}</bpmndi:BPMNEdge>`

test('overlapping shapes fail the readability check, touching ones do not', async () => {
  const semantic = `<bpmn:process id="P"><bpmn:task id="A" name="One" /><bpmn:task id="B" name="Two" /><bpmn:task id="C" name="Three" /></bpmn:process>`
  const report = await checkXml(doc(semantic, box('A', 100, 100) + box('B', 150, 120) + box('C', 250, 100)), { moddle })
  const r = byId(report).readability
  assert.equal(r.ok, false)
  assert.equal(r.problems.length, 1)
  assert.match(r.problems[0].message, /A "One" and B "Two" overlap/)
  assert.ok(report.failed.includes('readability'))
})

test('a boundary event on its task, and shapes inside an expanded subprocess, are not overlaps', async () => {
  const semantic = `<bpmn:process id="P"><bpmn:subProcess id="SP" name="Sub"><bpmn:task id="A" name="One" /></bpmn:subProcess>` +
    `<bpmn:boundaryEvent id="BE" attachedToRef="SP" /></bpmn:process>`
  const di = `<bpmndi:BPMNShape id="SP_di" bpmnElement="SP" isExpanded="true"><dc:Bounds x="0" y="0" width="400" height="200" /></bpmndi:BPMNShape>` +
    box('A', 50, 50) + box('BE', 380, 180, 36, 36)
  const r = byId(await checkXml(doc(semantic, di), { moddle })).readability
  assert.equal(r.ok, true)
  assert.equal(r.warnings, undefined)
})

test('labels on shapes or on each other, and flows through labels, are warnings only', async () => {
  const semantic = `<bpmn:process id="P"><bpmn:exclusiveGateway id="G" name="Approved?" /><bpmn:task id="T" name="Pay" />` +
    `<bpmn:endEvent id="E" name="Done" /><bpmn:task id="U" name="Ship" />` +
    `<bpmn:sequenceFlow id="F" name="yes" sourceRef="G" targetRef="T" /><bpmn:sequenceFlow id="F2" sourceRef="T" targetRef="U" /></bpmn:process>`
  const di = box('G', 100, 100, 50, 50, labelAt(210, 110)) + // étiquette sur la tâche T
    box('T', 200, 100) + box('E', 500, 100, 36, 36, labelAt(490, 300)) + box('U', 700, 100) +
    path('F', [[150, 125], [200, 125]], labelAt(495, 305)) + // étiquette sur celle de E
    path('F2', [[300, 140], [520, 140], [520, 310], [700, 310]]) // traverse les étiquettes
  const report = await checkXml(doc(semantic, di), { moddle })
  const r = byId(report).readability
  assert.equal(r.ok, true)
  assert.ok(r.warnings.some((w) => /label of G "Approved\?" lies on T "Pay"/.test(w.message)))
  assert.ok(r.warnings.some((w) => /labels of E "Done" and F "yes" overlap/.test(w.message)))
  assert.ok(r.warnings.some((w) => /F2 crosses the label of E "Done"/.test(w.message)))
  assert.equal(problemCount(report), 0)
})

test('a label cut by a pool or lane border, or crossed by its own flow, is a warning', async () => {
  const semantic = `<bpmn:collaboration id="C"><bpmn:participant id="PA" name="Shop" processRef="P" /></bpmn:collaboration>` +
    `<bpmn:process id="P"><bpmn:laneSet id="LS"><bpmn:lane id="L1" name="Desk"><bpmn:flowNodeRef>T</bpmn:flowNodeRef></bpmn:lane>` +
    `<bpmn:lane id="L2" name="Store"><bpmn:flowNodeRef>E</bpmn:flowNodeRef><bpmn:flowNodeRef>S</bpmn:flowNodeRef></bpmn:lane></bpmn:laneSet>` +
    `<bpmn:startEvent id="S" name="Begin" /><bpmn:task id="T" name="Pay" /><bpmn:endEvent id="E" name="Done" />` +
    `<bpmn:sequenceFlow id="F" name="paid" sourceRef="T" targetRef="E" /></bpmn:process>`
  const di = `<bpmndi:BPMNShape id="PA_di" bpmnElement="PA" isHorizontal="true"><dc:Bounds x="0" y="0" width="800" height="400" /></bpmndi:BPMNShape>` +
    `<bpmndi:BPMNShape id="L1_di" bpmnElement="L1" isHorizontal="true"><dc:Bounds x="30" y="0" width="770" height="200" /></bpmndi:BPMNShape>` +
    `<bpmndi:BPMNShape id="L2_di" bpmnElement="L2" isHorizontal="true"><dc:Bounds x="30" y="200" width="770" height="200" /></bpmndi:BPMNShape>` +
    box('S', 100, 300, 36, 36, labelAt(90, 340)) + // étiquette dans son couloir : rien
    box('T', 200, 60) + box('E', 600, 260, 36, 36, labelAt(590, 192)) + // coupée par le bord L1/L2
    path('F', [[300, 100], [500, 100], [500, 278], [600, 278]], labelAt(470, 150)) // traversée par son flux
  const r = byId(await checkXml(doc(semantic, di, 'C'), { moddle })).readability
  assert.equal(r.ok, true)
  assert.ok(r.warnings.some((w) => /label of E "Done" is cut by the border of L1 "Desk"/.test(w.message)))
  assert.ok(r.warnings.some((w) => /F "paid" runs through its own label/.test(w.message)))
  assert.ok(!r.warnings.some((w) => /label of S "Begin"/.test(w.message)))
})

// Tracés des flux (règles de connecteurs reprises de diagram-design) et taille d'un niveau.
test('a flow under another shape, a slanted segment, stacked flows and a shared point are warnings', async () => {
  const semantic = `<bpmn:process id="P"><bpmn:task id="A" name="One" /><bpmn:task id="B" name="Two" /><bpmn:task id="C" name="Three" />` +
    `<bpmn:task id="Q" name="Four" /><bpmn:endEvent id="E" name="Done" />` +
    `<bpmn:sequenceFlow id="F1" sourceRef="A" targetRef="C" /><bpmn:sequenceFlow id="F2" sourceRef="B" targetRef="Q" />` +
    `<bpmn:sequenceFlow id="F3" sourceRef="C" targetRef="E" /><bpmn:sequenceFlow id="F4" sourceRef="Q" targetRef="E" /></bpmn:process>`
  const di = box('A', 0, 0) + box('B', 200, 0) + box('C', 400, 0) + box('Q', 400, 300) + box('E', 700, 200, 36, 36) +
    path('F1', [[100, 40], [400, 40]]) + // passe sous B
    path('F2', [[300, 80], [400, 300]]) + // en biais
    path('F3', [[500, 40], [600, 40], [600, 218], [700, 218]]) +
    path('F4', [[500, 340], [600, 340], [600, 218], [700, 218]]) // arrive au même point que F3
  const r = byId(await checkXml(doc(semantic, di), { moddle })).readability
  assert.equal(r.ok, true)
  const has = (re) => r.warnings.some((w) => re.test(w.message))
  assert.ok(has(/F1 passes under B "Two"/))
  assert.ok(has(/F2 has a slanted segment/))
  assert.ok(has(/F3 and F4 reach E "Done" at the same point/))
})

test('flows split or joined by a gateway from one point, and parallel flows apart, are not warned', async () => {
  const semantic = `<bpmn:process id="P"><bpmn:exclusiveGateway id="G" /><bpmn:task id="A" name="One" /><bpmn:task id="B" name="Two" />` +
    `<bpmn:task id="C" name="Three" /><bpmn:task id="Q" name="Four" />` +
    `<bpmn:sequenceFlow id="F1" sourceRef="G" targetRef="A" /><bpmn:sequenceFlow id="F2" sourceRef="G" targetRef="B" />` +
    `<bpmn:sequenceFlow id="F3" sourceRef="C" targetRef="Q" /><bpmn:sequenceFlow id="F4" sourceRef="A" targetRef="B" /></bpmn:process>`
  const di = box('G', 0, 100, 50, 50) + box('A', 200, 0) + box('B', 200, 200) + box('C', 0, 400) + box('Q', 400, 400) +
    path('F1', [[25, 100], [25, 40], [200, 40]]) + path('F2', [[25, 150], [25, 240], [200, 240]]) +
    path('F3', [[100, 440], [400, 440]]) + path('F4', [[250, 80], [250, 200]])
  const r = byId(await checkXml(doc(semantic, di), { moddle })).readability
  assert.equal(r.warnings, undefined)
})

test('two flows drawn on the same line are stacked', async () => {
  const semantic = `<bpmn:process id="P"><bpmn:task id="A" name="One" /><bpmn:task id="B" name="Two" /><bpmn:task id="C" name="Three" /><bpmn:task id="Q" name="Four" />` +
    `<bpmn:sequenceFlow id="F1" sourceRef="A" targetRef="C" /><bpmn:sequenceFlow id="F2" sourceRef="B" targetRef="Q" /></bpmn:process>`
  const di = box('A', 0, 0) + box('B', 0, 300) + box('C', 400, 0) + box('Q', 400, 300) +
    path('F1', [[100, 40], [200, 40], [200, 160], [300, 160], [300, 40], [400, 40]]) +
    path('F2', [[100, 340], [200, 340], [200, 160], [300, 160], [300, 340], [400, 340]])
  const r = byId(await checkXml(doc(semantic, di), { moddle })).readability
  assert.ok(r.warnings.some((w) => /F1 and F2 run on top of each other/.test(w.message)))
})

test('a level with more than 50 tasks, events and gateways is a warning', async () => {
  const tasks = (n) => Array.from({ length: n }, (_, i) => `<bpmn:task id="T${i}" name="Step ${i}" />`).join('')
  const shapes = (n) => Array.from({ length: n }, (_, i) => box(`T${i}`, (i % 10) * 150, Math.floor(i / 10) * 120)).join('')
  const at = async (n) => byId(await checkXml(doc(`<bpmn:process id="P">${tasks(n)}</bpmn:process>`, shapes(n)), { moddle })).readability
  assert.equal((await at(50)).warnings, undefined)
  const r = await at(51)
  assert.ok(r.warnings.some((w) => /this level shows 51 tasks, events and gateways: above 50/.test(w.message)))
})

// Sens de lecture : un flux vers la gauche n'est permis que pour revenir en arrière.
test('a leftward flow is a warning unless it loops back', async () => {
  const semantic = `<bpmn:process id="P"><bpmn:task id="A" name="Fill in" /><bpmn:exclusiveGateway id="G" name="Complete?" />` +
    `<bpmn:task id="B" name="Ship" /><bpmn:endEvent id="E" name="Request rejected" />` +
    `<bpmn:sequenceFlow id="F1" sourceRef="A" targetRef="G" /><bpmn:sequenceFlow id="F2" name="No" sourceRef="G" targetRef="A" />` +
    `<bpmn:sequenceFlow id="F3" name="Yes" sourceRef="G" targetRef="B" /><bpmn:sequenceFlow id="F4" sourceRef="B" targetRef="E" /></bpmn:process>`
  const di = box('A', 200, 100) + box('G', 400, 115, 50, 50) + box('B', 600, 100) + box('E', 100, 300, 36, 36) +
    path('F1', [[300, 140], [400, 140]]) +
    path('F2', [[425, 165], [425, 220], [250, 220], [250, 180]]) + // revient à A : boucle permise
    path('F3', [[450, 140], [600, 140]]) +
    path('F4', [[650, 180], [650, 318], [136, 318]]) // fin négative tracée vers la gauche
  const r = byId(await checkXml(doc(semantic, di), { moddle })).readability
  assert.equal(r.ok, true)
  const leftward = r.warnings.filter((w) => /flows leftward/.test(w.message)).map((w) => w.id)
  assert.deepEqual(leftward, ['F4'])
})
