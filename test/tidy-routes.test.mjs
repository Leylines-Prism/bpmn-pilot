import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { layoutProcess } from 'bpmn-auto-layout'
import { BpmnModdle } from 'bpmn-moddle'

import { tidyRoutes } from '../src/tidy-routes.js'

const source = readFileSync(new URL('./fixtures/conges-sans-di.bpmn', import.meta.url), 'utf8')

function edgePoints(defs, id) {
  return defs.diagrams[0].plane.planeElement.find((d) => d.bpmnElement?.id === id).waypoint.map((p) => ({ x: p.x, y: p.y }))
}

// Deux segments alignés qui se recouvrent sur plus de 3 px.
function shareSegment(a, b) {
  for (let i = 1; i < a.length; i++) {
    for (let j = 1; j < b.length; j++) {
      const [p, q, r, s] = [a[i - 1], a[i], b[j - 1], b[j]]
      if (p.x === q.x && r.x === s.x && p.x === r.x) {
        if (Math.min(Math.max(p.y, q.y), Math.max(r.y, s.y)) - Math.max(Math.min(p.y, q.y), Math.min(r.y, s.y)) > 3) return true
      }
      if (p.y === q.y && r.y === s.y && p.y === r.y) {
        if (Math.min(Math.max(p.x, q.x), Math.max(r.x, s.x)) - Math.max(Math.min(p.x, q.x), Math.min(r.x, s.x)) > 3) return true
      }
    }
  }
  return false
}

test('after tidy up, a loop back no longer runs along another flow', async () => {
  const { xml } = await layoutProcess(source)
  const moddle = new BpmnModdle()
  const { rootElement: before } = await moddle.fromXML(xml)
  const others = ['F3', 'F9', 'F2']
  assert.ok(others.some((id) => shareSegment(edgePoints(before, 'F10'), edgePoints(before, id))), 'the raw layout has the overlap')
  const result = tidyRoutes(before)
  assert.ok(result.rerouted >= 1)
  const loop = edgePoints(before, 'F10')
  for (const id of ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F11', 'F12']) assert.ok(!shareSegment(loop, edgePoints(before, id)), `loop along ${id}`)
  // Toujours orthogonal, et relié à ses deux formes.
  for (let i = 1; i < loop.length; i++) assert.ok(loop[i].x === loop[i - 1].x || loop[i].y === loop[i - 1].y)
  const { xml: out } = await moddle.toXML(before)
  const { warnings } = await moddle.fromXML(out)
  assert.deepEqual(warnings, [])
})

test('a diagram without loops is left as laid out', async () => {
  const plain = readFileSync(new URL('../public/examples/exemple-commandes.bpmn', import.meta.url), 'utf8')
  const { xml } = await layoutProcess(plain)
  const { rootElement } = await new BpmnModdle().fromXML(xml)
  assert.equal(tidyRoutes(rootElement).rerouted, 0)
})
