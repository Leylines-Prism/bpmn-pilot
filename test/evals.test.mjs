// Cas d'évaluation du Co-pilote (evals/cases.json) et leur note (evals/score.mjs).
// Les cas se rejouent avec un vrai modèle par scripts/eval-copilot.mjs ; ici, sans modèle,
// on vérifie les cas eux-mêmes et la note, sur des diagrammes écrits à la main.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { scoreDiagram } from '../evals/score.mjs'

const { cases } = JSON.parse(readFileSync(new URL('../evals/cases.json', import.meta.url), 'utf8'))
const KEYS = ['pools', 'messageFlows', 'gateways', 'parallelGateways', 'endEvents', 'timers', 'loops', 'lanes', 'tasks']

test('ten cases, unique ids, each with a request and known expectations', () => {
  assert.equal(cases.length, 10)
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length)
  for (const c of cases) {
    assert.ok(c.request.length > 80, c.id)
    assert.ok(Object.keys(c.expect).length > 0, c.id)
    for (const k of Object.keys(c.expect)) assert.ok(KEYS.includes(k), `${c.id}: ${k}`)
  }
})

const shape = (id, type, name, extra = {}) => ({ id, type: `bpmn:${type}`, name, ...extra })
const flow = (source, target, type = 'SequenceFlow') => ({ id: `${source}-${target}`, type: `bpmn:${type}`, source, target })

test('a diagram that has what the request asks passes, accents and case ignored', () => {
  const achat = cases.find((c) => c.id === 'achat-fr')
  const shapes = {
    shapes: [
      shape('L1', 'Lane', 'Employé'), shape('L2', 'Lane', 'Responsable'), shape('L3', 'Lane', 'Achats'), shape('L4', 'Lane', 'Comptabilité'),
      shape('S', 'StartEvent', 'Besoin identifié'), shape('T1', 'UserTask', 'Saisir la demande'), shape('G', 'ExclusiveGateway', 'Demande acceptée ?'),
      shape('T2', 'Task', 'Commander au fournisseur'), shape('T3', 'Task', 'Payer la facture'), shape('E1', 'EndEvent', 'Facture payée'), shape('E2', 'EndEvent', 'Employé prévenu'),
    ],
    connections: [flow('S', 'T1'), flow('T1', 'G'), flow('G', 'T2'), flow('T2', 'T3'), flow('T3', 'E1'), flow('G', 'E2')],
  }
  const r = scoreDiagram(shapes, achat.expect)
  assert.equal(r.passed, true, JSON.stringify(r.checks.filter((c) => !c.ok)))
})

test('what is missing is named, and a loop back is detected', () => {
  const loop = cases.find((c) => c.id === 'review-loop-fr')
  const straight = {
    shapes: [shape('T1', 'Task', 'Rédiger l\'article'), shape('T2', 'Task', 'Relire l\'article'), shape('T4', 'Task', 'Publier')],
    connections: [flow('T1', 'T2'), flow('T2', 'T4')],
  }
  const r = scoreDiagram(straight, loop.expect)
  assert.equal(r.passed, false)
  const failed = r.checks.filter((c) => !c.ok).map((c) => c.what)
  assert.deepEqual(failed.sort(), ['activity corrig|correction', 'gateways', 'loop back'].sort())
  straight.shapes.push(shape('G', 'ExclusiveGateway', 'Corrections ?'), shape('T3', 'Task', 'Corriger l\'article'))
  straight.connections.push(flow('T2', 'G'), flow('G', 'T3'), flow('T3', 'T2'))
  assert.equal(scoreDiagram(straight, loop.expect).passed, true)
})
