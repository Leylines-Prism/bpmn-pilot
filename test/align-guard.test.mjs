import { test } from 'node:test'
import assert from 'node:assert/strict'
import AlignElements from 'diagram-js/lib/features/align-elements/AlignElements.js'

import { alignable, alignProblem, simulateAlign } from '../src/align-guard.js'

const align = new AlignElements({}, {}, {})

// Forme minimale au sens de bpmn-js : type, géométrie, parent, DI.
function shape(type, x, y, width, height, extra = {}) {
  const bo = { $type: type, $instanceOf: (t) => t === type || (t === 'bpmn:FlowNode' && type !== 'bpmn:Lane' && type !== 'bpmn:Participant') }
  return { type, x, y, width, height, businessObject: bo, di: { isHorizontal: true, isExpanded: extra.expanded, $instanceOf: () => false }, ...extra }
}

const reason = (shapes, type) => {
  const { before, after } = simulateAlign(align, shapes, type)
  return alignProblem(before, after)
}

test('a row aligned on the other axis would stack its elements', () => {
  const row = [shape('bpmn:StartEvent', 150, 202, 36, 36), shape('bpmn:Task', 240, 180, 100, 80), shape('bpmn:EndEvent', 400, 202, 36, 36)]
  for (const type of ['left', 'center', 'right']) assert.match(reason(row, type), /stacked/)
  for (const type of ['top', 'middle', 'bottom']) assert.equal(reason(row, type), null)
})

test('elements already overlapping do not block an option', () => {
  const pair = [shape('bpmn:Task', 100, 100, 100, 80), shape('bpmn:Task', 150, 130, 100, 80)]
  assert.equal(reason(pair, 'left'), null)
})

test('an element pulled out of its pool blocks the option', () => {
  const pool = shape('bpmn:Participant', 100, 80, 700, 300)
  const other = shape('bpmn:Participant', 160, 460, 500, 160)
  const inPool = shape('bpmn:Task', 200, 110, 100, 80, { parent: pool })
  const inOther = shape('bpmn:Task', 450, 500, 100, 80, { parent: other })
  assert.match(reason([inPool, inOther], 'top'), /pool/)
  assert.equal(reason([inPool, inOther], 'left'), null)
})

test('an element pulled out of its expanded sub-process blocks the option', () => {
  const sub = shape('bpmn:SubProcess', 100, 100, 350, 200, { expanded: true })
  sub.di.isExpanded = true
  const child = shape('bpmn:Task', 250, 158, 100, 80, { parent: sub })
  const outside = shape('bpmn:Task', 560, 380, 100, 80)
  assert.match(reason([child, outside], 'bottom'), /sub-process/)
})

test('lanes are left out of the alignment', () => {
  const pool = shape('bpmn:Participant', 100, 80, 700, 300)
  const lanes = [shape('bpmn:Lane', 130, 80, 670, 150, { parent: pool }), shape('bpmn:Lane', 130, 230, 670, 150, { parent: pool })]
  assert.equal(alignable(lanes).length, 0)
  const task = shape('bpmn:Task', 200, 110, 100, 80, { parent: pool })
  assert.deepEqual(alignable([...lanes, task, { waypoints: [] }]), [task])
})
