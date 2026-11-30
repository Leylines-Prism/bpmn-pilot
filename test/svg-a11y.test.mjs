// SVG exporté accessible (src/svg-a11y.js) : role, titre et description en tête du SVG.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accessibleSvg, describeLevel } from '../src/svg-a11y.js'
import { embedInSvg, extractFromSvg } from '../src/embedded-diagram.js'

const SVG = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><g/></svg>'

test('the title comes first, before the embedded diagram, and the svg names it', () => {
  const out = accessibleSvg(embedInSvg(SVG, '<bpmn:definitions/>'), { title: 'Order <handling>', desc: 'BPMN process diagram with 2 tasks.' })
  assert.match(out, /<svg [^>]*role="img" aria-labelledby="bpmn-pilot-title bpmn-pilot-desc"[^>]*><title id="bpmn-pilot-title">Order &lt;handling&gt;<\/title><desc id="bpmn-pilot-desc">BPMN process diagram with 2 tasks\.<\/desc><metadata>/)
  assert.equal(extractFromSvg(out), '<bpmn:definitions/>')
  assert.equal((accessibleSvg(out, { title: 'A', desc: 'B' }).match(/role="img"/g) || []).length, 1)
})

test('the description counts tasks, gateways and events, and pools when there are several', () => {
  assert.equal(describeLevel({ activities: 3, gateways: 1, events: 2, pools: 0 }), 'BPMN process diagram with 3 tasks, 1 gateway and 2 events.')
  assert.equal(describeLevel({ activities: 1, gateways: 0, events: 2, pools: 2 }), 'BPMN diagram of 2 pools, with 1 task, 0 gateways and 2 events.')
})
