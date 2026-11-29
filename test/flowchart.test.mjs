// Mode Logigramme : formes (src/flowchart/shapes.js), profil de palette, import et export
// Mermaid avec les formes, lecture et écriture draw.io (src/flowchart/drawio.js), images PNG
// et SVG qui portent le diagramme (src/embedded-diagram.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { BpmnModdle } from 'bpmn-moddle'
import { SHAPES, SHAPE_IDS, shapeFits, typeForShape, shapeOfBo, shapeGeometry, fitFlowchartShapes } from '../src/flowchart/shapes.js'
import { FLOWCHART_SHAPES } from '../src/ai/tools.js'
import { keepEntry, PROFILES } from '../src/palette-profiles.js'
import { importMermaid, mermaidToDiagram } from '../src/mermaid-import.js'
import { bpmnToMermaid } from '../src/mermaid-export.js'
import { drawioToBpmn, bpmnToDrawio, classify, cellText, looksLikeDrawio, parseXml, routeEdge } from '../src/flowchart/drawio.js'
import { embedInPng, extractFromPng, embedInSvg, extractFromSvg } from '../src/embedded-diagram.js'
import { crc32 } from '../src/zip-write.js'

const extension = JSON.parse(readFileSync(new URL('../src/bpmn-pilot-moddle.json', import.meta.url)))
const moddle = new BpmnModdle({ bpmnpilot: extension })
const read = async (xml) => {
  const { rootElement, warnings } = await moddle.fromXML(xml)
  assert.deepEqual(warnings.map((w) => w.message), [], 'valid BPMN')
  return rootElement
}
const flowElements = (defs) => defs.rootElements.filter((e) => e.$type === 'bpmn:Process').flatMap((p) => [...(p.flowElements || []), ...(p.artifacts || [])])
const FR = (en, fr) => fr

test('the AI tools list the same flowchart shapes as the editor', () => {
  assert.deepEqual(FLOWCHART_SHAPES, SHAPE_IDS)
})

test('each shape has an outline and a text box inside its bounds', () => {
  for (const id of SHAPE_IDS) {
    const { width, height } = SHAPES[id]
    const geo = shapeGeometry(id, width, height)
    assert.match(geo.path, /^M[\d.,\sMLHVQTAZ-]+$/, id)
    assert.ok(geo.text.x >= 0 && geo.text.y >= 0 && geo.text.x + geo.text.width <= width + 0.01 && geo.text.y + geo.text.height <= height + 0.01, id)
  }
})

test('a shape keeps a fitting BPMN type and replaces one that does not fit', () => {
  assert.ok(shapeFits('document', 'bpmn:UserTask'))
  assert.ok(shapeFits('terminator', 'bpmn:EndEvent'))
  assert.ok(!shapeFits('decision', 'bpmn:Task'))
  assert.equal(typeForShape('decision', 'bpmn:Task'), 'bpmn:ExclusiveGateway')
  assert.equal(typeForShape('decision', 'bpmn:InclusiveGateway'), 'bpmn:InclusiveGateway')
  assert.equal(typeForShape('terminator', 'bpmn:EndEvent'), 'bpmn:EndEvent')
  assert.equal(typeForShape('io', 'bpmn:StartEvent'), 'bpmn:Task')
})

test('a shape that does not fit its element is ignored', async () => {
  const defs = await read(`<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmnpilot="${extension.uri}" id="D" targetNamespace="http://example.com">
  <bpmn:process id="P"><bpmn:task id="T" bpmnpilot:shape="document" /><bpmn:task id="U" bpmnpilot:shape="decision" /><bpmn:task id="V" bpmnpilot:shape="bogus" /></bpmn:process>
</bpmn:definitions>`)
  const [t, u, v] = flowElements(defs)
  assert.equal(shapeOfBo(t), 'document')
  assert.equal(shapeOfBo(u), null)
  assert.equal(shapeOfBo(v), null)
})

test('the Flowchart profile offers only the flowchart shapes, lanes and the tools', () => {
  assert.ok(PROFILES.includes('flowchart'))
  for (const id of ['fc-create.decision', 'hand-tool', 'global-connect-tool', 'create.participant-expanded']) assert.ok(keepEntry('flowchart', 'palette', id), id)
  for (const id of ['create.task', 'create.start-event', 'create.data-object', 'create']) assert.ok(!keepEntry('flowchart', 'palette', id), id)
  for (const id of ['fc-append.process', 'replace', 'connect', 'delete']) assert.ok(keepEntry('flowchart', 'context-pad', id), id)
  for (const id of ['append.append-task', 'append.gateway', 'append']) assert.ok(!keepEntry('flowchart', 'context-pad', id), id)
  assert.ok(keepEntry('flowchart', 'menu', 'fc-decision'))
  assert.ok(!keepEntry('flowchart', 'menu', 'replace-with-user-task'))
  // Les entrées du logigramme n'apparaissent dans aucun autre profil.
  for (const p of ['essential', 'full', 'camunda8']) assert.ok(!keepEntry(p, 'palette', 'fc-create.process'), p)
})

test('after an automatic layout, flowchart shapes get their size back and flows stay attached', async () => {
  const defs = await read(`<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:bpmnpilot="${extension.uri}" id="D" targetNamespace="http://example.com">
  <bpmn:process id="P">
    <bpmn:startEvent id="S" bpmnpilot:shape="terminator" />
    <bpmn:exclusiveGateway id="G" bpmnpilot:shape="decision" />
    <bpmn:sequenceFlow id="F" sourceRef="S" targetRef="G" />
  </bpmn:process>
  <bpmndi:BPMNDiagram id="DI"><bpmndi:BPMNPlane id="PL" bpmnElement="P">
    <bpmndi:BPMNShape id="S_di" bpmnElement="S"><dc:Bounds x="100" y="102" width="36" height="36" /></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="G_di" bpmnElement="G"><dc:Bounds x="250" y="95" width="50" height="50" /></bpmndi:BPMNShape>
    <bpmndi:BPMNEdge id="F_di" bpmnElement="F"><di:waypoint x="136" y="120" /><di:waypoint x="250" y="120" /></bpmndi:BPMNEdge>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`)
  assert.equal(fitFlowchartShapes(defs), 2)
  const plane = defs.diagrams[0].plane.planeElement
  const s = plane.find((d) => d.id === 'S_di').bounds
  const g = plane.find((d) => d.id === 'G_di').bounds
  assert.deepEqual([s.x, s.y, s.width, s.height], [68, 95, 100, 50])
  assert.deepEqual([g.x, g.y, g.width, g.height], [225, 80, 100, 80])
  const [a, b] = plane.find((d) => d.id === 'F_di').waypoint
  assert.deepEqual([a.x, a.y, b.x, b.y], [168, 120, 225, 120])
})

const ORDER = `flowchart TD
  A([Start]) --> B[Take the order]
  B --> C{In stock?}
  C -->|Yes| D[/Enter the order/]
  C -->|No| E[(ERP)]
  E --> F@{ shape: manual-input, label: "Customer entry" }
  F --> G{{Prepare}}
  D --> H@{ shape: doc, label: "Invoice" }
  H --> I[[Ship]]
  G --> I
  I --> J([End])
  N@{ shape: text, label: "Free text" }`

test('Mermaid in Flowchart mode: each Mermaid shape becomes a flowchart shape in the flow', async () => {
  const r = importMermaid(ORDER, { flowchart: true })
  assert.deepEqual(r.errors, [])
  const defs = await read(r.xml)
  const shapeOf = (name) => shapeOfBo(flowElements(defs).find((e) => e.name === name))
  assert.equal(shapeOf('Start'), 'terminator')
  assert.equal(shapeOf('End'), 'terminator')
  assert.equal(shapeOf('Take the order'), 'process')
  assert.equal(shapeOf('In stock?'), 'decision')
  assert.equal(shapeOf('Enter the order'), 'io')
  assert.equal(shapeOf('ERP'), 'database')
  assert.equal(shapeOf('Customer entry'), 'manual-input')
  assert.equal(shapeOf('Prepare'), 'preparation')
  assert.equal(shapeOf('Invoice'), 'document')
  assert.equal(shapeOf('Ship'), 'subroutine')
  assert.equal(shapeOfBo(flowElements(defs).find((e) => e.text === 'Free text')), 'text')
  // Documents et base de données restent dans le flux, et aucune passerelle de jonction n'est ajoutée.
  assert.equal(r.counts.data, 0)
  assert.equal(flowElements(defs).filter((e) => e.$type === 'bpmn:ExclusiveGateway').length, 1)
  assert.equal(flowElements(defs).find((e) => e.name === 'Ship').incoming.length, 2)
})

test('Mermaid in Flowchart mode: a loop back to a decision adds no merge gateway', () => {
  const text = 'flowchart LR\n  A([Start]) --> D{In stock?}\n  D -->|Yes| E([End])\n  D -->|No| F[Order]\n  F --> D'
  const fc = importMermaid(text, { flowchart: true })
  assert.equal((fc.xml.match(/<bpmn:exclusiveGateway /g) || []).length, 1)
  const bpmn = importMermaid(text)
  assert.equal((bpmn.xml.match(/<bpmn:exclusiveGateway /g) || []).length, 2)
})

test('Mermaid without Flowchart mode keeps the BPMN conversion', () => {
  const r = importMermaid(ORDER)
  assert.doesNotMatch(r.xml, /bpmnpilot:shape/)
  assert.ok(r.counts.data >= 2)
})

test('the laid out Mermaid flowchart has the flowchart sizes, and exports back to the same Mermaid shapes', async () => {
  const laid = await mermaidToDiagram(ORDER, { flowchart: true })
  assert.deepEqual(laid.errors, [])
  const defs = await read(laid.xml)
  const di = defs.diagrams[0].plane.planeElement
  const boundsOf = (name) => di.find((d) => d.bpmnElement?.name === name).bounds
  assert.deepEqual([boundsOf('Start').width, boundsOf('Start').height], [100, 50])
  assert.deepEqual([boundsOf('In stock?').width, boundsOf('In stock?').height], [100, 80])
  const text = bpmnToMermaid(defs)
  for (const piece of ['(["Start"])', '{"In stock?"}', '[/"Enter the order"/]', '[("ERP")]', 'shape: manual-input', '{{"Prepare"}}', 'shape: doc', '[["Ship"]]']) assert.ok(text.includes(piece), piece)
  const back = importMermaid(text, { flowchart: true })
  assert.deepEqual(back.errors, [])
  assert.equal((back.xml.match(/bpmnpilot:shape=/g) || []).length, (laid.xml.match(/bpmnpilot:shape=/g) || []).length)
})

// ── draw.io ──

const MODEL = `<mxGraphModel><root>
<mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="lane1" value="Sales" style="swimlane;horizontal=0;startSize=30;html=1;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="900" height="160" as="geometry"/></mxCell>
<mxCell id="lane2" value="Workshop" style="swimlane;horizontal=0;startSize=30;html=1;" vertex="1" parent="1"><mxGeometry x="0" y="160" width="900" height="160" as="geometry"/></mxCell>
<mxCell id="2" value="Start" style="strokeWidth=2;html=1;shape=mxgraph.flowchart.terminator;whiteSpace=wrap;" vertex="1" parent="lane1"><mxGeometry x="50" y="50" width="100" height="60" as="geometry"/></mxCell>
<mxCell id="3" value="Take&lt;br&gt;the request" style="rounded=1;whiteSpace=wrap;html=1;arcSize=14;" vertex="1" parent="lane1"><mxGeometry x="200" y="40" width="120" height="80" as="geometry"/></mxCell>
<mxCell id="4" value="Quote &amp;amp; price?" style="html=1;shape=mxgraph.flowchart.decision;whiteSpace=wrap;" vertex="1" parent="lane1"><mxGeometry x="380" y="30" width="100" height="100" as="geometry"/></mxCell>
<UserObject label="Quote" id="5"><mxCell style="html=1;shape=mxgraph.flowchart.document2;whiteSpace=wrap;" vertex="1" parent="lane1"><mxGeometry x="560" y="50" width="100" height="60" as="geometry"/></mxCell></UserObject>
<mxCell id="6" value="Build" style="shape=process;whiteSpace=wrap;html=1;" vertex="1" parent="lane2"><mxGeometry x="380" y="50" width="120" height="60" as="geometry"/></mxCell>
<mxCell id="7" value="Stock" style="html=1;shape=mxgraph.flowchart.database;" vertex="1" parent="lane2"><mxGeometry x="580" y="40" width="60" height="80" as="geometry"/></mxCell>
<mxCell id="8" value="End" style="ellipse;whiteSpace=wrap;html=1;" vertex="1" parent="lane2"><mxGeometry x="740" y="50" width="100" height="60" as="geometry"/></mxCell>
<mxCell id="e1" edge="1" parent="1" source="2" target="3" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e2" edge="1" parent="1" source="3" target="4" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e3" value="Yes" edge="1" parent="1" source="4" target="5" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e4" edge="1" parent="1" source="4" target="6" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="l4" value="No" style="edgeLabel;html=1;" vertex="1" connectable="0" parent="e4"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e5" edge="1" parent="1" source="6" target="7" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e6" edge="1" parent="1" source="7" target="8" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e7" edge="1" parent="1" source="5" target="8" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e8" edge="1" parent="1" source="5" style="html=1;"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel>`

async function checkOrder(xml) {
  const defs = await read(xml)
  const els = flowElements(defs)
  const byName = (n) => els.find((e) => e.name === n)
  assert.equal(byName('Start').$type, 'bpmn:StartEvent')
  assert.equal(byName('End').$type, 'bpmn:EndEvent')
  assert.equal(byName('Take\nthe request').$type, 'bpmn:Task')
  assert.equal(byName('Quote & price?').$type, 'bpmn:ExclusiveGateway')
  assert.equal(shapeOfBo(byName('Quote')), 'document')
  assert.equal(shapeOfBo(byName('Build')), 'subroutine')
  assert.equal(shapeOfBo(byName('Stock')), 'database')
  const flows = els.filter((e) => e.$type === 'bpmn:SequenceFlow')
  assert.equal(flows.length, 7)
  assert.deepEqual(flows.map((f) => f.name).filter(Boolean).sort(), ['No', 'Yes'])
  const lanes = defs.rootElements.find((e) => e.$type === 'bpmn:Process').laneSets[0].lanes
  assert.deepEqual(lanes.map((l) => l.name), ['Sales', 'Workshop'])
  assert.ok(lanes[1].flowNodeRef.includes(byName('Build')))
  return defs
}

test('a draw.io file opens as a flowchart: shapes, texts, arrows, labels and swimlanes', async () => {
  const r = await drawioToBpmn(`<mxfile><diagram name="Page-1">${MODEL}</diagram><diagram name="Page-2"></diagram></mxfile>`, { name: 'Order', T: FR })
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.counts, { shapes: 7, decisions: 1, texts: 0, arrows: 7, lanes: 2 })
  assert.ok(r.warnings.some((w) => /2 pages/.test(w)))
  assert.ok(r.warnings.some((w) => /1 flèche/.test(w)))
  const defs = await checkOrder(r.xml)
  // Positions du fichier : la forme d'un couloir garde sa place absolue.
  const build = defs.diagrams[0].plane.planeElement.find((d) => d.bpmnElement?.name === 'Build').bounds
  assert.deepEqual([build.x, build.y, build.width, build.height], [380, 210, 120, 60])
})

test('a compressed draw.io page is read too', async () => {
  const data = deflateRawSync(Buffer.from(encodeURIComponent(MODEL))).toString('base64')
  const r = await drawioToBpmn(`<mxfile host="app"><diagram id="x" name="Page-1">${data}</diagram></mxfile>`)
  assert.deepEqual(r.errors, [])
  await checkOrder(r.xml)
})

test('draw.io: what cannot be read says so', async () => {
  assert.match((await drawioToBpmn('<definitions/>', { T: FR })).errors[0], /pas un fichier draw\.io/)
  assert.match((await drawioToBpmn('<mxfile><diagram>!!!notbase64</diagram></mxfile>', { T: FR })).errors[0], /illisible/)
  assert.match((await drawioToBpmn('<mxGraphModel><root><mxCell id="0"/></root></mxGraphModel>', { T: FR })).errors[0], /aucune forme/)
})

test('draw.io cell text: nested tags leave no tag behind', () => {
  assert.ok(!cellText('<scr<b>ipt>alert(1)</script>Go', true).includes('<'))
  assert.ok(!cellText('<<b>script>x', true).includes('<'))
  assert.equal(cellText('a<br>b', true), 'a\nb')
})

test('draw.io styles map to the flowchart shapes', () => {
  const cases = {
    'shape=mxgraph.flowchart.terminator;': 'terminator', 'ellipse;whiteSpace=wrap;': 'terminator', 'rounded=1;arcSize=50;': 'terminator',
    'rhombus;html=1;': 'decision', 'shape=parallelogram;perimeter=parallelogramPerimeter;': 'io', 'shape=document;': 'document',
    'shape=cylinder3;': 'database', 'shape=manualInput;': 'manual-input', 'shape=hexagon;': 'preparation', 'shape=process;': 'subroutine',
    'text;html=1;': 'text', 'swimlane;horizontal=0;': 'lane', 'edgeLabel;html=1;': 'label', 'rounded=1;whiteSpace=wrap;': 'process', '': 'process',
  }
  for (const [style, shape] of Object.entries(cases)) assert.equal(classify(style), shape, style)
  assert.equal(cellText('<div>One&nbsp;<b>two</b></div><div>three &amp; four</div>', true), 'One two\nthree & four')
  assert.ok(looksLikeDrawio('<?xml version="1.0"?><mxfile host="x">'))
  assert.ok(!looksLikeDrawio('<bpmn:definitions>'))
  assert.equal(parseXml('<a x="1 &amp; 2"><b/>t&lt;</a>').children[0].attrs.x, '1 & 2')
})

test('arrows between draw.io shapes are drawn at right angles, from edge to edge', () => {
  const a = { x: 0, y: 0, width: 100, height: 50 }
  assert.deepEqual(routeEdge(a, { x: 200, y: 0, width: 100, height: 50 }), [{ x: 100, y: 25 }, { x: 200, y: 25 }])
  assert.deepEqual(routeEdge(a, { x: 0, y: 150, width: 100, height: 50 }), [{ x: 50, y: 50 }, { x: 50, y: 150 }])
  assert.deepEqual(routeEdge(a, { x: 300, y: 300, width: 100, height: 50 }), [{ x: 100, y: 25 }, { x: 350, y: 25 }, { x: 350, y: 300 }])
})

test('the diagram exported to draw.io reopens the same, swimlanes included', async () => {
  const first = await drawioToBpmn(MODEL)
  const defs = await read(first.xml)
  const drawio = bpmnToDrawio(defs, { shapeOf: shapeOfBo, name: 'Order' })
  assert.match(drawio, /^<mxfile>/)
  assert.match(drawio, /style="rhombus;/)
  assert.match(drawio, /shape=cylinder3;/)
  // Les formes d'un couloir y sont ses enfants, en coordonnées relatives.
  assert.match(drawio, /value="Build" style="shape=process;[^"]*" vertex="1" parent="c\d+">\s*<mxGeometry x="380" y="50"/)
  const again = await drawioToBpmn(drawio)
  assert.deepEqual(again.errors, [])
  assert.deepEqual(again.counts, first.counts)
  await checkOrder(again.xml)
})

test('a BPMN diagram without flowchart shapes exports to draw.io with the nearest styles', async () => {
  const defs = await read(`<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" id="D" targetNamespace="http://example.com">
  <bpmn:process id="P"><bpmn:startEvent id="S" /><bpmn:userTask id="T" name="Check &lt;all&gt;" /><bpmn:sequenceFlow id="F" sourceRef="S" targetRef="T" /></bpmn:process>
  <bpmndi:BPMNDiagram id="DI"><bpmndi:BPMNPlane id="PL" bpmnElement="P">
    <bpmndi:BPMNShape id="S_di" bpmnElement="S"><dc:Bounds x="100" y="102" width="36" height="36" /></bpmndi:BPMNShape>
    <bpmndi:BPMNShape id="T_di" bpmnElement="T"><dc:Bounds x="200" y="80" width="100" height="80" /></bpmndi:BPMNShape>
    <bpmndi:BPMNEdge id="F_di" bpmnElement="F"><di:waypoint x="136" y="120" /><di:waypoint x="200" y="120" /></bpmndi:BPMNEdge>
  </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
</bpmn:definitions>`)
  const drawio = bpmnToDrawio(defs, { shapeOf: shapeOfBo })
  assert.match(drawio, /style="ellipse;aspect=fixed;/)
  assert.match(drawio, /value="Check &amp;lt;all&amp;gt;"/)
  assert.match(drawio, /edge="1" parent="1" source="c2" target="c3"/)
})

// ── Images qui portent le diagramme ──

function tinyPng() {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'latin1')
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
    return out
  }
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0))]))
}

const XML = '<?xml version="1.0"?><bpmn:definitions name="Été & co &lt;x&gt;"/>'

test('a PNG export carries the diagram, read back unchanged; a plain PNG has none', () => {
  const png = tinyPng()
  const out = embedInPng(png, XML)
  assert.equal(extractFromPng(out), XML)
  assert.equal(extractFromPng(png), null)
  // Le bloc est placé avant IEND, et le PNG se termine toujours par IEND.
  assert.equal(Buffer.from(out.subarray(out.length - 8, out.length - 4)).toString('latin1'), 'IEND')
  assert.equal(extractFromPng(new Uint8Array([1, 2, 3])), null)
})

test('an SVG export carries the diagram in its metadata', () => {
  const svg = '<?xml version="1.0"?>\n<!DOCTYPE svg>\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect/></svg>'
  const out = embedInSvg(svg, XML)
  assert.match(out, /<svg [^>]*><metadata><bpmnpilot:diagram /)
  assert.equal(extractFromSvg(out), XML)
  assert.equal(extractFromSvg(svg), null)
})
