// Note d'un diagramme dessiné par le Co-pilote, au regard d'un cas de evals/cases.json.
// shapes : le résultat de get_shapes. expect : ce que tout diagramme juste doit contenir.
// Renvoie { passed, checks: [{ what, ok, detail }] }. Aucune dépendance : node seul.

const fold = (text) => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const matches = (name, pattern) => fold(pattern).split('|').some((k) => fold(name).includes(k))
const type = (t) => String(t || '').replace(/^bpmn:/, '')
const ACTIVITY = /Task$|^SubProcess$|^CallActivity$|^Transaction$|^AdHocSubProcess$/

// Un flux de séquence qui revient en arrière : un cycle dans le graphe des flux.
function hasCycle(connections) {
  const next = new Map()
  for (const c of connections) {
    if (type(c.type) !== 'SequenceFlow') continue
    if (!next.has(c.source)) next.set(c.source, [])
    next.get(c.source).push(c.target)
  }
  const state = new Map()
  const visit = (id) => {
    state.set(id, 1)
    for (const n of next.get(id) || []) {
      if (state.get(n) === 1) return true
      if (!state.has(n) && visit(n)) return true
    }
    state.set(id, 2)
    return false
  }
  return [...next.keys()].some((id) => !state.has(id) && visit(id))
}

export function scoreDiagram(shapes, expect) {
  const list = shapes?.shapes || []
  const connections = shapes?.connections || []
  const of = (re) => list.filter((s) => re.test(type(s.type)))
  const checks = []
  const atLeast = (what, count, min) => checks.push({ what, ok: count >= min, detail: `${count} (at least ${min})` })

  if (expect.pools) atLeast('pools', of(/^Participant$/).length, expect.pools)
  if (expect.messageFlows) atLeast('message flows', connections.filter((c) => type(c.type) === 'MessageFlow').length, expect.messageFlows)
  if (expect.gateways) atLeast('gateways', of(/Gateway$/).length, expect.gateways)
  if (expect.parallelGateways) atLeast('parallel gateways', of(/^ParallelGateway$/).length, expect.parallelGateways)
  if (expect.endEvents) atLeast('end events', of(/^EndEvent$/).length, expect.endEvents)
  if (expect.timers) atLeast('timer events', list.filter((s) => /Timer/.test(s.eventDefinition || '')).length, expect.timers)
  if (expect.loops) checks.push({ what: 'loop back', ok: hasCycle(connections), detail: hasCycle(connections) ? 'found' : 'none' })
  const lanes = of(/^Lane$/)
  for (const pattern of expect.lanes || []) {
    const hit = lanes.find((l) => matches(l.name, pattern))
    checks.push({ what: `lane ${pattern}`, ok: !!hit, detail: hit ? hit.name : `lanes: ${lanes.map((l) => l.name).join(', ') || 'none'}` })
  }
  const activities = of(ACTIVITY)
  for (const pattern of expect.tasks || []) {
    const hit = activities.find((a) => matches(a.name, pattern))
    checks.push({ what: `activity ${pattern}`, ok: !!hit, detail: hit ? hit.name : 'missing' })
  }
  return { passed: checks.every((c) => c.ok), checks }
}
