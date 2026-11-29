// Formes BPMN de draw.io : lecture et écriture.
//
// draw.io a sa propre palette BPMN 2.0 (Sidebar-BPMN.js de github.com/jgraph/drawio). Ses
// formes se reconnaissent à leur style : shape=mxgraph.bpmn.event (outline = sorte
// d'événement, symbol = déclencheur), shape=mxgraph.bpmn.gateway2 (gwType, ou un contour
// d'événement pour les passerelles d'événements), shape=mxgraph.bpmn.task2 (taskMarker,
// bpmnShapeType, isLoop*), shape=mxgraph.bpmn.data2, shape=datastore, des swimlane pour les
// pools et les couloirs. Seuls ces noms de styles sont lus ou écrits ici : aucun dessin de
// draw.io n'est repris, bpmn-js dessine les éléments obtenus avec ses propres symboles.
//
// Lecture : un fichier qui contient au moins une de ces formes est lu comme un diagramme
// BPMN (pools, couloirs, sous-processus déployés, événements attachés, flux de message,
// données). Écriture : chaque élément BPMN reçoit le style de la forme draw.io équivalente.

import { cellText, routeEdge, parseStyle } from './drawio.js'
import { escapeHtml as esc } from '../html-escape.js'

const round = (n) => Math.round(n)

// ── Lecture d'un style ─────────────────────────────────────────────────────────────────────

export function isBpmnStyle(style) {
  return /(^|;)\s*shape=mxgraph\.bpmn\./i.test(String(style || ''))
}

// Déclencheur d'un événement : définitions BPMN (plusieurs pour « multiple »).
const SYMBOL_DEFS = {
  message: ['message'], timer: ['timer'], escalation: ['escalation'], error: ['error'],
  compensation: ['compensate'], conditional: ['conditional'], link: ['link'], signal: ['signal'],
  cancel: ['cancel'], terminate: ['terminate'],
  multiple: ['message', 'signal'], star: ['message', 'signal'], parallelMultiple: ['message', 'signal'],
}

const TASK_MARKER = {
  abstract: 'task', service: 'serviceTask', send: 'sendTask', receive: 'receiveTask', user: 'userTask',
  manual: 'manualTask', businessRule: 'businessRuleTask', script: 'scriptTask',
}

// Description BPMN d'une cellule draw.io, ou null si ce n'est pas une forme BPMN.
// { tag, defs, parallelMultiple, interrupting, boundary, cancelActivity, loop, sequential,
//   compensation, collapsed, triggeredByEvent, instantiate, gatewayType, collection }
export function bpmnInfo(style) {
  const st = parseStyle(style)
  const shape = String(st.shape || '').toLowerCase()
  const symbol = st.symbol || ''
  const outline = st.outline || ''
  if (shape === 'mxgraph.bpmn.event' || (shape === 'mxgraph.bpmn.shape' && !/gw$/i.test(symbol) && st.perimeter !== 'rhombusPerimeter')) {
    const defs = SYMBOL_DEFS[symbol] || []
    const info = { defs, parallelMultiple: symbol === 'parallelMultiple' }
    if (outline === 'end') return { ...info, tag: 'endEvent' }
    if (outline === 'catching') return { ...info, tag: 'intermediateCatchEvent' }
    if (outline === 'throwing') return { ...info, tag: 'intermediateThrowEvent' }
    if (outline === 'boundInt' || outline === 'boundNonint') return { ...info, tag: 'boundaryEvent', cancelActivity: outline === 'boundInt' }
    return { ...info, tag: 'startEvent', interrupting: outline !== 'eventNonint' }
  }
  if (shape === 'mxgraph.bpmn.gateway2' || shape === 'mxgraph.bpmn.shape') {
    const gw = (st.gwType || symbol).toLowerCase()
    if (/parallel/.test(gw) && !/multiple/.test(gw)) return { tag: 'parallelGateway' }
    if (/complex/.test(gw)) return { tag: 'complexGateway' }
    if (/inclusive/.test(gw) || (outline === 'end' && symbol === 'general')) return { tag: 'inclusiveGateway' }
    if (/exclusive/.test(gw) || ((!outline || outline === 'none') && (!symbol || symbol === 'none'))) return { tag: 'exclusiveGateway' }
    // Contour d'événement dans le losange : passerelle basée sur les événements. Contour
    // simple (début) : elle démarre le processus, en parallèle pour « parallèle multiple ».
    const instantiate = outline === 'standard'
    return { tag: 'eventBasedGateway', instantiate, gatewayType: instantiate && symbol === 'parallelMultiple' ? 'Parallel' : instantiate ? 'Exclusive' : null }
  }
  if (/^mxgraph\.bpmn\.task2?$/.test(shape)) {
    const loop = st.isLoopStandard === '1' ? 'standard' : st.isLoopMultiParallel === '1' ? 'multi' : st.isLoopMultiSeq === '1' ? 'multi' : null
    const common = { loop, sequential: st.isLoopMultiSeq === '1', compensation: st.isLoopComp === '1', collapsed: st.isLoopSub === '1' }
    const kind = st.bpmnShapeType
    if (kind === 'call') return { ...common, tag: 'callActivity' }
    if (kind === 'transaction') return { ...common, tag: 'transaction' }
    if (st.isAdHoc === '1') return { ...common, tag: 'adHocSubProcess' }
    if (kind === 'subprocess') {
      const triggeredByEvent = ['eventInt', 'eventNonint'].includes(outline) || (!!symbol && symbol !== 'none')
      return { ...common, tag: 'subProcess', triggeredByEvent }
    }
    // Tâche « réduite » (marqueur +) : un sous-processus réduit.
    if (common.collapsed && (!st.taskMarker || st.taskMarker === 'abstract')) return { ...common, tag: 'subProcess' }
    return { ...common, tag: TASK_MARKER[st.taskMarker] || 'task' }
  }
  if (shape === 'mxgraph.bpmn.data2' || shape === 'mxgraph.bpmn.data') return { tag: 'dataObjectReference', collection: st.isCollection === '1' }
  if (shape === 'datastore') return { tag: 'dataStoreReference' }
  if (/^mxgraph\.bpmn\.conversation/.test(shape)) return { tag: 'conversation' }
  return null
}

// Formes génériques d'un fichier BPMN : ellipse, rectangle et losange deviennent l'élément
// BPMN le plus proche. Les autres formes de logigramme (document, base de données…) gardent
// leur forme, posée sur une tâche comme dans le mode Logigramme.
const GENERIC = { terminator: 'event', process: 'task', decision: 'exclusiveGateway' }
const KEPT_FLOWCHART = { io: 'task', document: 'task', database: 'task', 'manual-input': 'task', preparation: 'task', subroutine: 'callActivity' }

const ACTIVITY = ['task', 'serviceTask', 'sendTask', 'receiveTask', 'userTask', 'manualTask', 'businessRuleTask', 'scriptTask', 'callActivity', 'subProcess', 'transaction', 'adHocSubProcess']
const CONTAINER = ['subProcess', 'transaction', 'adHocSubProcess']
const GATEWAY = ['exclusiveGateway', 'parallelGateway', 'inclusiveGateway', 'complexGateway', 'eventBasedGateway']
const DATA = ['dataObjectReference', 'dataStoreReference']
const PREFIX = {
  startEvent: 'StartEvent', endEvent: 'EndEvent', intermediateCatchEvent: 'Event', intermediateThrowEvent: 'Event', boundaryEvent: 'Event',
  dataObjectReference: 'DataObjectReference', dataStoreReference: 'DataStoreReference', textAnnotation: 'TextAnnotation',
}
const prefixOf = (tag) => PREFIX[tag] || (ACTIVITY.includes(tag) ? 'Activity' : GATEWAY.includes(tag) ? 'Gateway' : 'Element')

// ── Lecture : cellules draw.io vers BPMN ───────────────────────────────────────────────────

// cells : Map id → cellule lue par drawio.js. classify : rôle d'une cellule (lane, text…).
// Rend { xml, counts, warnings, errors, mode: 'bpmn' }.
export function bpmnCellsToBpmn(cells, { name = 'Process', T = (en) => en, classify }) {
  const warnings = []
  const abs = (cell, depth = 0) => {
    const g = cell.geo || { x: 0, y: 0, width: 0, height: 0 }
    const parent = cells.get(cell.parent)
    if (!parent || !parent.vertex || depth > 50) return { x: g.x, y: g.y, width: g.width, height: g.height }
    const p = abs(parent, depth + 1)
    return { x: p.x + g.x, y: p.y + g.y, width: g.width, height: g.height }
  }
  const ancestors = function* (cell) {
    let c = cells.get(cell.parent)
    for (let i = 0; c && i < 60; i++, c = cells.get(c.parent)) yield c
  }

  // Formes.
  const nodes = []
  const byCell = new Map()
  const swimlanes = []
  let skipped = 0
  for (const cell of cells.values()) {
    if (!cell.vertex) continue
    let info = bpmnInfo(cell.style)
    const role = info ? 'bpmn' : classify(cell.style)
    if (role === 'label' || role === 'group') continue
    if (role === 'lane') { swimlanes.push(cell); continue }
    if (info?.tag === 'conversation') { skipped++; continue }
    const box = abs(cell)
    if (!box.width || !box.height) continue
    if (!info) {
      info = role === 'text' ? { tag: 'textAnnotation' }
        : KEPT_FLOWCHART[role] ? { tag: KEPT_FLOWCHART[role], flowchart: role }
          : { tag: GENERIC[role] || 'task', generic: true }
    }
    const node = { cell, info, tag: info.tag, label: cellText(cell.value, cell.html), box }
    nodes.push(node)
    byCell.set(cell.id, node)
  }
  if (skipped) warnings.push(T(`${skipped} conversation shape(s) left out (not part of a process diagram).`, `${skipped} forme(s) de conversation laissée(s) de côté (hors d'un diagramme de processus).`))

  // Flèches.
  const edgeLabels = new Map()
  for (const cell of cells.values()) {
    if (!cell.vertex || classify(cell.style) !== 'label') continue
    const text = cellText(cell.value, cell.html)
    if (text) edgeLabels.set(cell.parent, [edgeLabels.get(cell.parent), text].filter(Boolean).join(' '))
  }
  const edges = []
  let dropped = 0
  for (const cell of cells.values()) {
    if (!cell.edge) continue
    let a = byCell.get(cell.source)
    let b = byCell.get(cell.target)
    if (!a || !b || a === b) { dropped++; continue }
    const st = parseStyle(cell.style)
    if (st.endArrow === 'none' && st.startArrow && !['none', 'oval', 'diamondThin', 'dash'].includes(st.startArrow)) [a, b] = [b, a]
    const label = [cellText(cell.value, cell.html), edgeLabels.get(cell.id)].filter(Boolean).join(' ')
    const message = st.dashed === '1' && st.startArrow === 'oval'
    // Points de passage : relatifs au parent de la flèche (un pool, par exemple).
    const holder = cells.get(cell.parent)
    const off = holder?.vertex ? abs(holder) : { x: 0, y: 0 }
    const points = (cell.points || []).map((p) => ({ x: p.x + off.x, y: p.y + off.y }))
    edges.push({ a, b, label, message, conditional: st.startArrow === 'diamondThin', isDefault: st.startArrow === 'dash', points })
  }
  if (dropped) warnings.push(T(`${dropped} arrow(s) not attached to two shapes left out.`, `${dropped} flèche(s) non reliée(s) à deux formes laissée(s) de côté.`))
  if (!nodes.some((n) => n.tag !== 'textAnnotation')) {
    return { xml: '', counts: null, warnings, errors: [T('The draw.io page has no shape to convert.', 'La page draw.io n\'a aucune forme à convertir.')], mode: 'bpmn' }
  }

  // Formes génériques d'ellipse : début sans flèche entrante, fin sans sortante, sinon
  // événement intermédiaire.
  for (const n of nodes) {
    if (n.tag !== 'event') continue
    const ins = edges.some((e) => e.b === n && !e.message)
    const outs = edges.some((e) => e.a === n && !e.message)
    n.tag = !ins ? 'startEvent' : !outs ? 'endEvent' : 'intermediateThrowEvent'
    n.info = { ...n.info, tag: n.tag, defs: [] }
  }

  // Événements attachés : la cellule parente (draw.io range l'événement dans sa tâche), sinon
  // l'activité dont le bord porte le centre de l'événement.
  const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
  const inside = (p, b, m = 0) => p.x >= b.x - m && p.x <= b.x + b.width + m && p.y >= b.y - m && p.y <= b.y + b.height + m
  for (const n of nodes) {
    if (n.tag !== 'boundaryEvent') continue
    const parent = byCell.get(n.cell.parent)
    let host = parent && ACTIVITY.includes(parent.tag) ? parent : null
    if (!host) {
      const c = center(n.box)
      host = nodes.find((h) => ACTIVITY.includes(h.tag) && inside(c, h.box, 4) && !inside(c, { x: h.box.x + 8, y: h.box.y + 8, width: h.box.width - 16, height: h.box.height - 16 }))
    }
    if (host) n.host = host
    else {
      n.tag = 'intermediateCatchEvent'
      warnings.push(T('An attached event is on no activity: it becomes an intermediate event.', 'Un événement attaché n\'est posé sur aucune activité : il devient un événement intermédiaire.'))
    }
  }

  // Pools : couloirs du haut (sans couloir parent). Couloirs : leurs couloirs enfants. Des
  // couloirs sans pool forment un pool à eux tous, comme dans les logigrammes.
  const isLane = (c) => swimlanes.includes(c)
  const tops = swimlanes.filter((c) => ![...ancestors(c)].some(isLane))
  let pools = tops.map((c) => ({ cell: c, label: cellText(c.value, c.html), box: abs(c), horizontal: parseStyle(c.style).horizontal === '0', lanes: swimlanes.filter((l) => l !== c && [...ancestors(l)].includes(c)) }))
  // Couloirs isolés côte à côte, sans pool : un pool synthétique, s'ils sont plusieurs et
  // qu'aucun n'a de couloir enfant.
  if (pools.length > 1 && pools.every((p) => !p.lanes.length) && !edges.some((e) => e.message)) {
    const boxes = pools.map((p) => p.box)
    const x0 = Math.min(...boxes.map((b) => b.x)) - 30
    const y0 = Math.min(...boxes.map((b) => b.y))
    const x1 = Math.max(...boxes.map((b) => b.x + b.width))
    const y1 = Math.max(...boxes.map((b) => b.y + b.height))
    pools = [{ cell: null, label: name, box: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, horizontal: true, lanes: tops, synthetic: true }]
  }
  const poolOf = (n) => pools.find((p) => (p.cell && [...ancestors(n.cell)].includes(p.cell)) || (p.synthetic && [...ancestors(n.cell)].some((c) => p.lanes.includes(c))))
  // Couloir le plus profond qui contient la forme (le premier rencontré en remontant).
  const laneOf = (n, pool) => {
    const start = n.tag === 'boundaryEvent' && n.host ? n.host : n
    for (const c of ancestors(start.cell)) if (pool.lanes.includes(c)) return c
    return null
  }
  const flowish = nodes.filter((n) => n.tag !== 'textAnnotation')
  if (pools.length && flowish.some((n) => !poolOf(n) && !DATA.includes(n.tag))) {
    warnings.push(T('Some shapes are outside the pools: the pools are left out.', 'Certaines formes sont hors des pools : les pools sont laissés de côté.'))
    pools = []
  }

  // Portée de chaque forme : le sous-processus déployé qui la contient, sinon le processus
  // de son pool.
  const scopeOf = new Map()
  for (const n of nodes) {
    let scope = null
    for (const c of ancestors(n.cell)) {
      const owner = byCell.get(c.id)
      if (owner && CONTAINER.includes(owner.tag) && owner !== n) { scope = owner; break }
    }
    if (!scope && n.tag !== 'boundaryEvent') {
      // Sous-processus déployé dessiné par-dessus sans lien de parenté : la boîte compte.
      const c = center(n.box)
      const boxes = nodes.filter((s) => CONTAINER.includes(s.tag) && s !== n && !s.info.collapsed && inside(c, s.box) && s.box.width * s.box.height > n.box.width * n.box.height)
      scope = boxes.sort((x, y) => x.box.width * x.box.height - y.box.width * y.box.height)[0] || null
    }
    if (n.tag === 'boundaryEvent' && n.host) scope = scopeOf.get(n.host) ?? null
    scopeOf.set(n, scope)
  }
  // Un sous-processus qui contient des formes est déployé.
  for (const s of nodes) if (CONTAINER.includes(s.tag) && [...scopeOf.values()].includes(s)) s.expanded = true
  for (const s of nodes) if (CONTAINER.includes(s.tag) && !s.expanded) s.expanded = !s.info.collapsed
  // Un événement attaché suit la portée de son hôte, calculée après lui dans la boucle.
  for (const n of nodes) if (n.tag === 'boundaryEvent' && n.host) scopeOf.set(n, scopeOf.get(n.host))

  // Identifiants.
  const count = {}
  for (const n of nodes) {
    const prefix = prefixOf(n.tag)
    count[prefix] = (count[prefix] || 0) + 1
    n.uid = `${prefix}_${count[prefix]}`
  }

  // Processus : un par pool, ou un seul.
  const processes = pools.length ? pools.map((p, i) => ({ id: `Process_${i + 1}`, pool: p, participant: `Participant_${i + 1}` })) : [{ id: 'Process_1', pool: null }]
  const processOf = (n) => {
    if (!pools.length) return processes[0]
    let p = poolOf(n)
    if (!p && n.tag === 'boundaryEvent' && n.host) p = poolOf(n.host)
    if (!p) {
      // Donnée ou note hors des pools : le pool le plus proche.
      const c = center(n.box)
      const dist = (b) => Math.hypot(Math.max(b.x - c.x, 0, c.x - b.x - b.width), Math.max(b.y - c.y, 0, c.y - b.y - b.height))
      p = [...pools].sort((x, y) => dist(x.box) - dist(y.box))[0]
    }
    return processes[pools.indexOf(p)]
  }
  for (const n of nodes) n.process = processOf(n)

  // Flèches : flux de séquence dans une même portée, flux de message entre pools,
  // associations de données et de notes.
  const sequence = []
  const messages = []
  const dataIn = []
  const dataOut = []
  const notes = []
  let invalid = 0
  for (const e of edges) {
    const { a, b } = e
    if (a.tag === 'textAnnotation' || b.tag === 'textAnnotation') { notes.push(e); continue }
    if (DATA.includes(a.tag) && ACTIVITY.includes(b.tag)) { dataIn.push(e); continue }
    if (ACTIVITY.includes(a.tag) && DATA.includes(b.tag)) { dataOut.push(e); continue }
    if (DATA.includes(a.tag) || DATA.includes(b.tag)) { invalid++; continue }
    if (pools.length > 1 && a.process !== b.process) { messages.push(e); continue }
    if (scopeOf.get(a) !== scopeOf.get(b) || a.process !== b.process) { invalid++; continue }
    sequence.push(e)
  }
  if (invalid) warnings.push(T(`${invalid} arrow(s) that BPMN does not allow there left out.`, `${invalid} flèche(s) que BPMN n'admet pas à cet endroit laissée(s) de côté.`))
  if (edges.some((e) => e.message) && pools.length < 2) warnings.push(T('Message flows between shapes of the same pool become sequence flows.', 'Les flux de message entre formes d\'un même pool deviennent des flux de séquence.'))
  sequence.forEach((e, i) => { e.uid = `Flow_${i + 1}` })
  messages.forEach((e, i) => { e.uid = `MessageFlow_${i + 1}` })
  notes.forEach((e, i) => { e.uid = `Association_${i + 1}` })
  dataIn.forEach((e, i) => { e.uid = `DataInputAssociation_${i + 1}` })
  dataOut.forEach((e, i) => { e.uid = `DataOutputAssociation_${i + 1}` })

  // Sémantique.
  let dataObjects = 0
  let properties = 0
  const element = (n, indent) => {
    const P = ' '.repeat(indent)
    const tag = n.tag
    const attrs = [`id="${n.uid}"`]
    if (n.label && tag !== 'textAnnotation') attrs.push(`name="${esc(n.label)}"`)
    if (n.info.flowchart) attrs.push(`bpmnpilot:shape="${n.info.flowchart}"`)
    const body = []
    if (tag === 'textAnnotation') {
      body.push(`${P}  <bpmn:text>${esc(n.label)}</bpmn:text>`)
      return `${P}<bpmn:textAnnotation ${attrs.join(' ')}>\n${body.join('\n')}\n${P}</bpmn:textAnnotation>`
    }
    if (tag === 'dataObjectReference') {
      const id = `DataObject_${++dataObjects}`
      attrs.push(`dataObjectRef="${id}"`)
      return `${P}<bpmn:dataObject id="${id}"${n.info.collection ? ' isCollection="true"' : ''} />\n${P}<bpmn:dataObjectReference ${attrs.join(' ')} />`
    }
    if (tag === 'dataStoreReference') return `${P}<bpmn:dataStoreReference ${attrs.join(' ')} />`
    if (tag === 'startEvent' && n.info.interrupting === false) attrs.push('isInterrupting="false"')
    if (tag === 'boundaryEvent') {
      attrs.push(`attachedToRef="${n.host.uid}"`)
      if (n.info.cancelActivity === false) attrs.push('cancelActivity="false"')
    }
    if (n.info.parallelMultiple && ['startEvent', 'intermediateCatchEvent', 'boundaryEvent'].includes(tag)) attrs.push('parallelMultiple="true"')
    if (tag === 'eventBasedGateway' && n.info.instantiate) attrs.push('instantiate="true"', `eventGatewayType="${n.info.gatewayType}"`)
    if (n.info.compensation) attrs.push('isForCompensation="true"')
    if (n.info.triggeredByEvent) attrs.push('triggeredByEvent="true"')
    const dflt = sequence.find((e) => e.a === n && e.isDefault)
    if (dflt && (GATEWAY.includes(tag) || ACTIVITY.includes(tag))) attrs.push(`default="${dflt.uid}"`)
    for (const e of sequence) if (e.b === n) body.push(`${P}  <bpmn:incoming>${e.uid}</bpmn:incoming>`)
    for (const e of sequence) if (e.a === n) body.push(`${P}  <bpmn:outgoing>${e.uid}</bpmn:outgoing>`)
    if (ACTIVITY.includes(tag)) {
      const ins = dataIn.filter((e) => e.b === n)
      if (ins.length) {
        const prop = `Property_${++properties}`
        body.push(`${P}  <bpmn:property id="${prop}" name="__targetRef_placeholder" />`)
        for (const e of ins) body.push(`${P}  <bpmn:dataInputAssociation id="${e.uid}">\n${P}    <bpmn:sourceRef>${e.a.uid}</bpmn:sourceRef>\n${P}    <bpmn:targetRef>${prop}</bpmn:targetRef>\n${P}  </bpmn:dataInputAssociation>`)
      }
      for (const e of dataOut.filter((x) => x.a === n)) body.push(`${P}  <bpmn:dataOutputAssociation id="${e.uid}">\n${P}    <bpmn:targetRef>${e.b.uid}</bpmn:targetRef>\n${P}  </bpmn:dataOutputAssociation>`)
      if (n.info.loop === 'standard') body.push(`${P}  <bpmn:standardLoopCharacteristics />`)
      if (n.info.loop === 'multi') body.push(`${P}  <bpmn:multiInstanceLoopCharacteristics${n.info.sequential ? ' isSequential="true"' : ''} />`)
    }
    if (CONTAINER.includes(tag)) body.push(...scopeBody(n, indent + 2))
    for (const def of n.info.defs || []) body.push(`${P}  <bpmn:${def}EventDefinition id="${n.uid}_${def}" />`)
    return body.length ? `${P}<bpmn:${tag} ${attrs.join(' ')}>\n${body.join('\n')}\n${P}</bpmn:${tag}>` : `${P}<bpmn:${tag} ${attrs.join(' ')} />`
  }
  const flowXml = (e, P) => {
    const cond = e.conditional ? `\n${P}  <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression" />\n${P}</bpmn:sequenceFlow>` : null
    const open = `${P}<bpmn:sequenceFlow id="${e.uid}"${e.label ? ` name="${esc(e.label)}"` : ''} sourceRef="${e.a.uid}" targetRef="${e.b.uid}"`
    return cond ? `${open}>${cond}` : `${open} />`
  }
  const scopeBody = (scope, indent, process = null) => {
    const P = ' '.repeat(indent)
    const inScope = (n) => scopeOf.get(n) === scope && (scope || n.process === process)
    const own = nodes.filter((n) => inScope(n) && n.tag !== 'textAnnotation')
    const lines = own.map((n) => element(n, indent))
    for (const e of sequence) if (inScope(e.a)) lines.push(flowXml(e, P))
    for (const n of nodes.filter((x) => inScope(x) && x.tag === 'textAnnotation')) lines.push(element(n, indent))
    for (const e of notes) {
      const note = e.a.tag === 'textAnnotation' ? e.a : e.b
      const other = note === e.a ? e.b : e.a
      if (other.tag !== 'textAnnotation' && inScope(note)) lines.push(`${P}<bpmn:association id="${e.uid}" sourceRef="${other.uid}" targetRef="${note.uid}" />`)
    }
    return lines
  }

  let laneIds = 1
  const laneSetXml = (proc) => {
    const pool = proc.pool
    if (!pool?.lanes.length) return ''
    const P = '    '
    const write = (lanes, indent) => lanes.map((l) => {
      const Q = ' '.repeat(indent)
      const children = pool.lanes.filter((c) => c.parent === l.id)
      // Nœuds du flux seulement : ni notes ni données (ce ne sont pas des FlowNode).
      const refs = nodes.filter((n) => n.process === proc && !scopeOf.get(n) && laneOf(n, pool) === l && n.tag !== 'textAnnotation' && !DATA.includes(n.tag))
      l.uid = l.uid || `Lane_${laneIds++}`
      const label = cellText(l.value, l.html)
      const inner = children.length ? [`${Q}  <bpmn:childLaneSet id="LaneSet_${l.uid}">`, ...write(children, indent + 4), `${Q}  </bpmn:childLaneSet>`] : refs.map((n) => `${Q}  <bpmn:flowNodeRef>${n.uid}</bpmn:flowNodeRef>`)
      return [`${Q}<bpmn:lane id="${l.uid}"${label ? ` name="${esc(label)}"` : ''}>`, ...inner, `${Q}</bpmn:lane>`].join('\n')
    })
    const first = pool.synthetic ? pool.lanes : pool.lanes.filter((l) => l.parent === pool.cell.id)
    return [`${P}<bpmn:laneSet id="LaneSet_${proc.id}">`, ...write(first, 6), `${P}</bpmn:laneSet>`].join('\n')
  }

  const processXml = processes.map((proc) => {
    const lanes = laneSetXml(proc)
    const body = [lanes, ...scopeBody(null, 4, proc)].filter(Boolean).join('\n')
    const named = !pools.length ? ` name="${esc(name)}"` : ''
    return `  <bpmn:process id="${proc.id}"${named} isExecutable="false">\n${body}\n  </bpmn:process>`
  })
  const collaboration = pools.length
    ? `  <bpmn:collaboration id="Collaboration_1">\n${processes.map((p) => `    <bpmn:participant id="${p.participant}" name="${esc(p.pool.label || (pools.length === 1 ? name : ''))}" processRef="${p.id}" />`).join('\n')}\n${messages.map((e) => `    <bpmn:messageFlow id="${e.uid}"${e.label ? ` name="${esc(e.label)}"` : ''} sourceRef="${e.a.uid}" targetRef="${e.b.uid}" />`).join('\n')}${messages.length ? '\n' : ''}  </bpmn:collaboration>\n`
    : ''

  // Partie graphique.
  const di = []
  const bounds = (b) => `<dc:Bounds x="${round(b.x)}" y="${round(b.y)}" width="${round(b.width)}" height="${round(b.height)}" />`
  for (const proc of processes) {
    const pool = proc.pool
    if (!pool) continue
    di.push(`      <bpmndi:BPMNShape id="${proc.participant}_di" bpmnElement="${proc.participant}" isHorizontal="${pool.horizontal}">${bounds(pool.box)}</bpmndi:BPMNShape>`)
    for (const l of pool.lanes) {
      const b = abs(l)
      const box = pool.synthetic ? { x: pool.box.x + 30, y: b.y, width: pool.box.width - 30, height: b.height } : b
      di.push(`      <bpmndi:BPMNShape id="${l.uid}_di" bpmnElement="${l.uid}" isHorizontal="${pool.horizontal}">${bounds(box)}</bpmndi:BPMNShape>`)
    }
  }
  // Conteneurs d'abord, puis le reste, événements attachés en dernier (dessinés par-dessus).
  const order = (n) => (CONTAINER.includes(n.tag) ? 0 : n.tag === 'boundaryEvent' ? 2 : 1)
  for (const n of [...nodes].sort((x, y) => order(x) - order(y))) {
    const extra = CONTAINER.includes(n.tag) ? ` isExpanded="${!!n.expanded}"` : ''
    di.push(`      <bpmndi:BPMNShape id="${n.uid}_di" bpmnElement="${n.uid}"${extra}>${bounds(n.box)}</bpmndi:BPMNShape>`)
  }
  // Point d'attache sur le bord d'une forme, face à un point de passage ; en angle droit, avec
  // un coude si le point n'est ni au-dessus, ni à côté de la forme.
  const attach = (box, p) => {
    if (p.x >= box.x && p.x <= box.x + box.width) return [{ x: p.x, y: p.y < box.y ? box.y : box.y + box.height }]
    if (p.y >= box.y && p.y <= box.y + box.height) return [{ x: p.x < box.x ? box.x : box.x + box.width, y: p.y }]
    const c = center(box)
    return [{ x: c.x, y: p.y }, { x: c.x, y: p.y < box.y ? box.y : box.y + box.height }]
  }
  const waypoints = (e) => {
    let pts = routeEdge(e.a.box, e.b.box)
    if (e.points.length) {
      const first = e.points[0]
      const last = e.points[e.points.length - 1]
      pts = [...attach(e.a.box, first).reverse(), ...e.points, ...attach(e.b.box, last)]
    }
    return pts.map((p) => `<di:waypoint x="${round(p.x)}" y="${round(p.y)}" />`).join('')
  }
  for (const e of [...sequence, ...messages, ...dataIn, ...dataOut]) di.push(`      <bpmndi:BPMNEdge id="${e.uid}_di" bpmnElement="${e.uid}">${waypoints(e)}</bpmndi:BPMNEdge>`)
  for (const e of notes) {
    const note = e.a.tag === 'textAnnotation' ? e.a : e.b
    const other = note === e.a ? e.b : e.a
    if (other.tag === 'textAnnotation') continue
    const pts = routeEdge(other.box, note.box)
    di.push(`      <bpmndi:BPMNEdge id="${e.uid}_di" bpmnElement="${e.uid}">${[pts[0], pts[pts.length - 1]].map((p) => `<di:waypoint x="${round(p.x)}" y="${round(p.y)}" />`).join('')}</bpmndi:BPMNEdge>`)
  }

  const planeRef = pools.length ? 'Collaboration_1' : 'Process_1'
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:bpmnpilot="https://bpmn.leylines.fr/schema/bpmn-pilot/1.0" id="Definitions_1" targetNamespace="http://bpmn.io/schema/bpmn">
${collaboration}${processXml.join('\n')}
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="${planeRef}">
${di.join('\n')}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
`
  const counts = {
    shapes: nodes.filter((n) => n.tag !== 'textAnnotation').length,
    events: nodes.filter((n) => /Event$/.test(n.tag)).length,
    gateways: nodes.filter((n) => GATEWAY.includes(n.tag)).length,
    activities: nodes.filter((n) => ACTIVITY.includes(n.tag)).length,
    texts: nodes.filter((n) => n.tag === 'textAnnotation').length,
    arrows: sequence.length + messages.length,
    pools: pools.length,
    lanes: pools.reduce((s, p) => s + p.lanes.length, 0),
  }
  return { xml, counts, warnings, errors: [], mode: 'bpmn' }
}

// ── Écriture : éléments BPMN vers les formes BPMN de draw.io ───────────────────────────────

const is = (el, type) => !!el?.$instanceOf?.(type)

// Styles de base de la palette BPMN 2.0 de draw.io.
const EVENT = 'shape=mxgraph.bpmn.event;html=1;verticalLabelPosition=bottom;labelBackgroundColor=#ffffff;verticalAlign=top;align=center;perimeter=ellipsePerimeter;outlineConnect=0;aspect=fixed;'
const GATEWAY_BASE = 'shape=mxgraph.bpmn.gateway2;html=1;verticalLabelPosition=bottom;labelBackgroundColor=#ffffff;verticalAlign=top;align=center;perimeter=rhombusPerimeter;outlineConnect=0;'
const TASK = 'shape=mxgraph.bpmn.task2;whiteSpace=wrap;rectStyle=rounded;size=10;html=1;'
const DATA_BASE = 'labelPosition=center;verticalLabelPosition=bottom;align=center;verticalAlign=top;html=1;'

const DEF_SYMBOL = {
  'bpmn:MessageEventDefinition': 'message', 'bpmn:TimerEventDefinition': 'timer', 'bpmn:EscalationEventDefinition': 'escalation',
  'bpmn:ErrorEventDefinition': 'error', 'bpmn:CompensateEventDefinition': 'compensation', 'bpmn:ConditionalEventDefinition': 'conditional',
  'bpmn:LinkEventDefinition': 'link', 'bpmn:SignalEventDefinition': 'signal', 'bpmn:CancelEventDefinition': 'cancel',
  'bpmn:TerminateEventDefinition': 'terminate',
}
const MARKER = {
  'bpmn:ServiceTask': 'service', 'bpmn:SendTask': 'send', 'bpmn:ReceiveTask': 'receive', 'bpmn:UserTask': 'user',
  'bpmn:ManualTask': 'manual', 'bpmn:BusinessRuleTask': 'businessRule', 'bpmn:ScriptTask': 'script',
}

function eventSymbol(el, endNone) {
  const defs = el.eventDefinitions || []
  if (defs.length > 1) return el.parallelMultiple ? 'parallelMultiple' : 'multiple'
  if (defs.length === 1) return DEF_SYMBOL[defs[0].$type] || 'general'
  return endNone ? 'terminate2' : 'general'
}

function loopStyle(el) {
  const loop = el.loopCharacteristics
  let s = ''
  if (is(loop, 'bpmn:StandardLoopCharacteristics')) s += 'isLoopStandard=1;'
  else if (is(loop, 'bpmn:MultiInstanceLoopCharacteristics')) s += loop.isSequential ? 'isLoopMultiSeq=1;' : 'isLoopMultiParallel=1;'
  if (el.isForCompensation) s += 'isLoopComp=1;'
  return s
}

// Style draw.io d'un élément BPMN, ou null si drawio.js garde son style générique.
// di : forme graphique (pour isExpanded).
export function drawioBpmnStyle(el, di) {
  if (is(el, 'bpmn:BoundaryEvent')) return `${EVENT}outline=${el.cancelActivity === false ? 'boundNonint' : 'boundInt'};symbol=${eventSymbol(el)};`
  if (is(el, 'bpmn:StartEvent')) {
    const inSub = el.$parent?.triggeredByEvent
    const outline = el.isInterrupting === false ? 'eventNonint' : inSub ? 'eventInt' : 'standard'
    return `${EVENT}outline=${outline};symbol=${eventSymbol(el)};`
  }
  if (is(el, 'bpmn:EndEvent')) return `${EVENT}outline=end;symbol=${eventSymbol(el, true)};`
  if (is(el, 'bpmn:IntermediateCatchEvent')) return `${EVENT}outline=catching;symbol=${eventSymbol(el)};`
  if (is(el, 'bpmn:IntermediateThrowEvent')) return `${EVENT}outline=throwing;symbol=${eventSymbol(el)};`
  if (is(el, 'bpmn:ExclusiveGateway')) return `${GATEWAY_BASE}outline=none;symbol=none;gwType=exclusive;`
  if (is(el, 'bpmn:ParallelGateway')) return `${GATEWAY_BASE}outline=none;symbol=none;gwType=parallel;`
  if (is(el, 'bpmn:InclusiveGateway')) return `${GATEWAY_BASE}outline=end;symbol=general;`
  if (is(el, 'bpmn:ComplexGateway')) return `${GATEWAY_BASE}outline=none;symbol=none;gwType=complex;`
  if (is(el, 'bpmn:EventBasedGateway')) {
    if (el.instantiate) return `${GATEWAY_BASE}outline=standard;symbol=${el.eventGatewayType === 'Parallel' ? 'parallelMultiple' : 'multiple'};`
    return `${GATEWAY_BASE}outline=catching;symbol=multiple;`
  }
  if (is(el, 'bpmn:SubProcess')) {
    const collapsed = di && di.isExpanded === false ? 'isLoopSub=1;' : ''
    const top = collapsed ? '' : 'verticalAlign=top;align=left;spacingLeft=5;'
    const kind = is(el, 'bpmn:Transaction') ? 'bpmnShapeType=transaction;' : is(el, 'bpmn:AdHocSubProcess') ? 'isAdHoc=1;' : 'bpmnShapeType=subprocess;'
    const event = el.triggeredByEvent ? 'outline=eventInt;symbol=general;' : ''
    return `${TASK}container=1;expand=0;collapsible=0;taskMarker=abstract;${kind}${event}${collapsed}${loopStyle(el)}${top}`
  }
  if (is(el, 'bpmn:CallActivity')) return `${TASK}container=1;expand=0;collapsible=0;bpmnShapeType=call;${loopStyle(el)}`
  if (is(el, 'bpmn:Task')) {
    const marker = Object.entries(MARKER).find(([type]) => is(el, type))?.[1] || 'abstract'
    return `${TASK}container=1;expand=0;collapsible=0;taskMarker=${marker};${loopStyle(el)}`
  }
  if (is(el, 'bpmn:DataObjectReference')) return `shape=mxgraph.bpmn.data2;size=15;${DATA_BASE}${el.dataObjectRef?.isCollection ? 'bpmnTransferType=none;isCollection=1;' : ''}`
  if (is(el, 'bpmn:DataStoreReference')) return `shape=datastore;${DATA_BASE}`
  return null
}

// Style draw.io d'une flèche BPMN (palette BPMN 2.0 de draw.io).
export function drawioFlowStyle(el) {
  const SEQ = 'edgeStyle=elbowEdgeStyle;html=1;endArrow=blockThin;endFill=1;'
  if (is(el, 'bpmn:MessageFlow')) return 'dashed=1;dashPattern=8 4;endArrow=blockThin;endFill=1;startArrow=oval;startFill=0;endSize=6;startSize=4;html=1;'
  if (is(el, 'bpmn:Association')) return 'edgeStyle=elbowEdgeStyle;html=1;endFill=0;startFill=0;dashed=1;dashPattern=1 4;endArrow=none;startArrow=none;'
  if (is(el, 'bpmn:DataInputAssociation') || is(el, 'bpmn:DataOutputAssociation')) return 'edgeStyle=elbowEdgeStyle;html=1;endFill=0;startFill=0;endSize=6;startSize=6;dashed=1;dashPattern=1 4;endArrow=openThin;startArrow=none;'
  if (is(el, 'bpmn:SequenceFlow')) {
    if (el.sourceRef?.default === el) return `${SEQ}startArrow=dash;startFill=0;endSize=6;startSize=6;`
    if (el.conditionExpression && !is(el.sourceRef, 'bpmn:Gateway')) return `${SEQ}startArrow=diamondThin;startFill=0;endSize=6;startSize=10;`
    return SEQ
  }
  return null
}
