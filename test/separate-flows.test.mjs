// Deux flux de messages tracés par l'IA sur la même voie entre deux pools (connect_shapes) :
// le second est décalé sur une voie libre voisine, sans toucher à leurs points d'accroche.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { separateOverlappingFlows } from '../src/separate-flows.js'

test('message flows sharing a lane between two pools are pulled apart', () => {
  const edges = [
    // « Contrat » : sous la tâche, à gauche sur la voie y = 245, puis vers le pool du bas.
    { id: 'Contrat', source: 'Signer', target: 'Recevoir', movable: true, points: [{ x: 810, y: 178 }, { x: 810, y: 245 }, { x: 68, y: 245 }, { x: 68, y: 400 }] },
    // « Inventaire » : même voie, sur une partie du trajet.
    { id: 'Inventaire', source: 'Envoyer', target: 'Analyser', movable: true, points: [{ x: 983, y: 178 }, { x: 983, y: 245 }, { x: 385, y: 245 }, { x: 385, y: 400 }] },
  ]
  const changed = separateOverlappingFlows(edges, [])
  assert.equal(changed.length, 1)
  const [a, b] = edges.map((e) => e.points)
  const lane = (pts) => pts.find((p, i) => i > 0 && i < pts.length - 1 && pts[i + 1] && Math.abs(p.y - pts[i + 1].y) < 1).y
  assert.notEqual(lane(a), lane(b))
  for (const e of edges) {
    assert.deepEqual(e.points[0].y, 178, 'start point kept')
    assert.deepEqual(e.points.at(-1).y, 400, 'end point kept')
  }
})

test('a message flow label lying on another flow moves next to its own line', async () => {
  const { placeFlowLabels } = await import('../src/separate-flows.js')
  const a = { id: 'A', points: [{ x: 500, y: 100 }, { x: 500, y: 250 }, { x: 100, y: 250 }, { x: 100, y: 400 }], label: { x: 280, y: 236, width: 60, height: 14 } }
  const b = { id: 'B', points: [{ x: 700, y: 100 }, { x: 700, y: 240 }, { x: 200, y: 240 }, { x: 200, y: 400 }], label: { x: 420, y: 226, width: 60, height: 14 } }
  const lines = [a, b].map(({ id, points }) => ({ id, points }))
  const moved = placeFlowLabels([a, b], lines, [])
  assert.ok(moved.length >= 1)
  const box = (id) => ({ ...[a, b].find((f) => f.id === id).label, ...moved.find((m) => m.id === id) })
  for (const id of ['A', 'B']) {
    const r = box(id)
    for (const l of lines.filter((l) => l.id !== id)) {
      for (let k = 0; k < l.points.length - 1; k++) {
        const p = l.points[k], q = l.points[k + 1]
        const crosses = Math.min(p.x, q.x) <= r.x + r.width && Math.max(p.x, q.x) >= r.x && Math.min(p.y, q.y) <= r.y + r.height && Math.max(p.y, q.y) >= r.y
        assert.ok(!crosses, `label ${id} crosses ${l.id}`)
      }
    }
  }
})
