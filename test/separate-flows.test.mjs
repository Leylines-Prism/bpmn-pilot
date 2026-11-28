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
