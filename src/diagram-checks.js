// Rapport de contrôle d'un diagramme : compteurs d'éléments et sept contrôles.
//
//   xml         le document se lit (XML bien formé)
//   metamodel   chaque élément et attribut existe dans le métamodèle BPMN 2.0 (bpmn-moddle)
//   references  les références se résolvent, les identifiants sont uniques, et chaque
//               liaison reste dans sa portée (flux de séquence dans son processus,
//               flux de messages entre deux pools, événement de bordure à côté de sa tâche)
//   di          chaque élément est dessiné (BPMNShape avec Bounds, BPMNEdge avec 2 points au moins)
//   reimport    bpmn-js réimporte le document sans avertissement
//   lint        aucune erreur des règles bpmnlint
//   readability le dessin se lit : pas de formes qui se chevauchent (erreur) ; en
//               avertissements, les étiquettes posées sur une forme ou sur une autre
//               étiquette, les flux qui traversent une étiquette, ceux qui passent sous
//               une forme qui n'est ni leur source ni leur cible, deux flux superposés,
//               un tronçon en biais, deux flux qui partent ou arrivent au même point
//               d'une forme, un flux de séquence vers la gauche qui ne revient pas en
//               arrière, une étiquette coupée par le bord d'un pool, d'un couloir ou
//               d'un sous-processus déplié, une étiquette traversée par son propre flux,
//               et un niveau de plus de 50 éléments
//
// checkXml() ne dépend de rien : l'appelant fournit le moddle (avec ses extensions),
// et, s'il les a, de quoi réimporter dans bpmn-js et lancer bpmnlint. Le rapport sert
// au chat intégré (autocorrection, ligne sous la réponse) et à l'outil validate_diagram.
// checkDiagram(modeler) est la version pour l'éditeur ouvert.

import { intersects, PAD } from './overlap.js'

export const CHECK_IDS = ['xml', 'metamodel', 'references', 'di', 'reimport', 'lint', 'readability']
const MAX_PROBLEMS = 20

// Préfixes des espaces de noms BPMN : un attribut inconnu ailleurs est une extension, permise.
const BPMN_PREFIXES = new Set(['', 'bpmn', 'bpmn2', 'semantic', 'model', 'bpmndi', 'dc', 'di'])

const firstLine = (message) => String(message || '').split('\n')[0]
const nestedError = (message) => String(message || '').match(/nested error: (.*)/)?.[1]

// Éléments qui doivent avoir une forme ou un tracé.
const DRAWN_TYPES = [
  'bpmn:FlowNode',
  'bpmn:SequenceFlow',
  'bpmn:DataObjectReference',
  'bpmn:DataStoreReference',
  'bpmn:Participant',
  'bpmn:Lane',
  'bpmn:MessageFlow',
  'bpmn:TextAnnotation',
  'bpmn:Association',
  'bpmn:Group',
]
const EDGE_TYPES = ['bpmn:SequenceFlow', 'bpmn:MessageFlow', 'bpmn:Association', 'bpmn:DataInputAssociation', 'bpmn:DataOutputAssociation']

const isA = (el, type) => !!el?.$instanceOf?.(type)
const isAny = (el, types) => types.some((t) => isA(el, t))

// Parcourt le modèle : appelle visit(élément, conteneur) pour chaque élément du contenu.
function walk(definitions, visit) {
  const container = (owner) => {
    for (const el of owner.flowElements || []) {
      visit(el, owner)
      if (el.flowElements) container(el)
      for (const set of el.laneSets || []) lanes(set, el)
      for (const a of el.artifacts || []) visit(a, el)
    }
  }
  const lanes = (set, owner) => {
    for (const lane of set.lanes || []) {
      visit(lane, owner)
      if (lane.childLaneSet) lanes(lane.childLaneSet, owner)
    }
  }
  for (const root of definitions.rootElements || []) {
    if (isA(root, 'bpmn:Process')) {
      container(root)
      for (const set of root.laneSets || []) lanes(set, root)
      for (const a of root.artifacts || []) visit(a, root)
    } else if (isA(root, 'bpmn:Collaboration')) {
      for (const p of root.participants || []) visit(p, root)
      for (const f of root.messageFlows || []) visit(f, root)
      for (const a of root.artifacts || []) visit(a, root)
    }
  }
}

function countElements(definitions) {
  const counts = { pools: 0, lanes: 0, activities: 0, gateways: 0, events: 0, sequenceFlows: 0, messageFlows: 0, dataObjects: 0, annotations: 0 }
  if (!definitions) return counts
  walk(definitions, (el) => {
    if (isA(el, 'bpmn:Participant')) counts.pools++
    else if (isA(el, 'bpmn:Lane')) counts.lanes++
    else if (isA(el, 'bpmn:Activity')) counts.activities++
    else if (isA(el, 'bpmn:Gateway')) counts.gateways++
    else if (isA(el, 'bpmn:Event')) counts.events++
    else if (isA(el, 'bpmn:SequenceFlow')) counts.sequenceFlows++
    else if (isA(el, 'bpmn:MessageFlow')) counts.messageFlows++
    else if (isAny(el, ['bpmn:DataObjectReference', 'bpmn:DataStoreReference'])) counts.dataObjects++
    else if (isA(el, 'bpmn:TextAnnotation')) counts.annotations++
  })
  return counts
}

// Références et portées, sur le modèle lu.
function scopeProblems(definitions) {
  const problems = []
  const add = (el, message) => problems.push({ id: el?.id, message })
  const containerOf = new Map()
  walk(definitions, (el, owner) => containerOf.set(el, owner))

  // Pool d'un élément : le participant lui-même, ou celui dont le processus contient l'élément.
  const participants = []
  for (const root of definitions.rootElements || []) {
    if (isA(root, 'bpmn:Collaboration')) participants.push(...(root.participants || []))
  }
  const processOf = (el) => {
    let c = containerOf.get(el)
    while (c && !isA(c, 'bpmn:Process')) c = containerOf.get(c)
    return c
  }
  const poolOf = (el) => (isA(el, 'bpmn:Participant') ? el : participants.find((p) => p.processRef && p.processRef === processOf(el)))

  walk(definitions, (el, owner) => {
    if (isA(el, 'bpmn:SequenceFlow')) {
      if (!el.sourceRef || !el.targetRef) return add(el, `sequence flow ${el.id} has no ${el.sourceRef ? 'target' : 'source'}`)
      for (const end of [el.sourceRef, el.targetRef]) {
        if (containerOf.get(end) !== owner) add(el, `sequence flow ${el.id} connects ${end.id}, which is outside its process or subprocess: use a message flow between pools`)
      }
    } else if (isA(el, 'bpmn:MessageFlow')) {
      if (!el.sourceRef || !el.targetRef) return add(el, `message flow ${el.id} has no ${el.sourceRef ? 'target' : 'source'}`)
      const a = poolOf(el.sourceRef)
      const b = poolOf(el.targetRef)
      if (!a || !b) add(el, `message flow ${el.id} must connect elements of two pools`)
      else if (a === b) add(el, `message flow ${el.id} stays inside pool ${a.id}: use a sequence flow`)
    } else if (isA(el, 'bpmn:BoundaryEvent')) {
      if (!el.attachedToRef) add(el, `boundary event ${el.id} is attached to nothing`)
      else if (containerOf.get(el.attachedToRef) !== owner) add(el, `boundary event ${el.id} is not in the same process as ${el.attachedToRef.id}`)
    } else if (isA(el, 'bpmn:Lane')) {
      for (const node of el.flowNodeRef || []) {
        if (processOf(node) !== processOf(el)) add(el, `lane ${el.id} lists ${node.id}, which belongs to another process`)
      }
    }
    if (el.default && el.default.sourceRef !== el) add(el, `default flow ${el.default.id} of ${el.id} does not start from it`)
  })
  return problems
}

// Partie graphique : ce qui est dessiné, et comment.
function diProblems(definitions) {
  const problems = []
  const drawn = new Set()
  const diagrams = definitions.diagrams || []
  if (!diagrams.length) return [{ message: 'the document has no BPMNDiagram' }]
  for (const diagram of diagrams) {
    const plane = diagram.plane
    if (!plane?.bpmnElement) {
      problems.push({ id: diagram.id, message: `diagram ${diagram.id} has no plane for a process or collaboration` })
      continue
    }
    drawn.add(plane.bpmnElement)
    for (const di of plane.planeElement || []) {
      const el = di.bpmnElement
      if (!el) {
        problems.push({ id: di.id, message: `${di.$type.replace('bpmndi:', '')} ${di.id} draws no element` })
        continue
      }
      if (drawn.has(el)) problems.push({ id: el.id, message: `${el.id} is drawn twice` })
      drawn.add(el)
      if (isA(di, 'bpmndi:BPMNShape') && !di.bounds) problems.push({ id: el.id, message: `shape of ${el.id} has no Bounds` })
      if (isA(di, 'bpmndi:BPMNEdge') && (di.waypoint || []).length < 2) problems.push({ id: el.id, message: `connection ${el.id} has fewer than 2 waypoints` })
      if (isA(di, 'bpmndi:BPMNShape') && isAny(el, EDGE_TYPES)) problems.push({ id: el.id, message: `${el.id} is a connection drawn as a shape` })
      if (isA(di, 'bpmndi:BPMNEdge') && !isAny(el, EDGE_TYPES)) problems.push({ id: el.id, message: `${el.id} is a shape drawn as a connection` })
    }
  }
  const missing = []
  walk(definitions, (el) => {
    if (isAny(el, DRAWN_TYPES) && !drawn.has(el)) missing.push(el)
  })
  for (const el of missing) problems.push({ id: el.id, message: `${el.$type.replace('bpmn:', '')} ${el.id}${el.name ? ` "${el.name}"` : ''} is not drawn (no BPMNShape or BPMNEdge)` })
  return problems
}

// ── Lisibilité, d'après les positions du dessin (DI) ──
// Formes qui contiennent d'autres formes : elles ne « chevauchent » pas leur contenu.
const CONTAINER_TYPES = ['bpmn:Participant', 'bpmn:Lane', 'bpmn:Group']

const boxOf = (b) => b && { x: b.x, y: b.y, w: b.width, h: b.height }

// Un segment [p, q] traverse-t-il le rectangle (réduit de PAD) ? Découpage de Liang-Barsky.
function segmentCrosses(p, q, r) {
  const x0 = r.x + PAD
  const y0 = r.y + PAD
  const x1 = r.x + r.w - PAD
  const y1 = r.y + r.h - PAD
  if (x1 <= x0 || y1 <= y0) return false
  const dx = q.x - p.x
  const dy = q.y - p.y
  let t0 = 0
  let t1 = 1
  for (const [pk, qk] of [[-dx, p.x - x0], [dx, x1 - p.x], [-dy, p.y - y0], [dy, y1 - p.y]]) {
    if (pk === 0) {
      if (qk < 0) return false
    } else {
      const t = qk / pk
      if (pk < 0) t0 = Math.max(t0, t)
      else t1 = Math.min(t1, t)
      if (t0 > t1) return false
    }
  }
  return true
}

// Flux dont le tracé compte pour la lisibilité : les associations (annotations, données)
// se tracent en ligne droite, en biais si besoin, et restent hors de ces contrôles.
const FLOW_TYPES = ['bpmn:SequenceFlow', 'bpmn:MessageFlow']
const GATEWAY = 'bpmn:Gateway'
// Au-delà, un niveau se lit mal : règle G7 des « Seven Process Modeling Guidelines »
// (Mendling, Reijers, van der Aalst, 2010), décomposer un modèle de plus de 50 éléments.
export const MAX_LEVEL_ELEMENTS = 50
const SAME_POINT = 3 // px : deux extrémités plus proches que ça partent du même point
const MIN_STACK = 8 // px : longueur commune à partir de laquelle deux flux se confondent
const ALIGNED = 1.5 // px : deux tronçons à moins de ça l'un de l'autre sont superposés

const near = (p, q, d = SAME_POINT) => Math.abs(p.x - q.x) <= d && Math.abs(p.y - q.y) <= d
const isVertical = (p, q) => Math.abs(p.x - q.x) <= ALIGNED
const isHorizontal = (p, q) => Math.abs(p.y - q.y) <= ALIGNED

// Longueur commune de deux tronçons superposés (même verticale ou même horizontale), sinon 0.
function stackedLength(p1, q1, p2, q2) {
  const span = (a, b, c, d) => Math.min(Math.max(a, b), Math.max(c, d)) - Math.max(Math.min(a, b), Math.min(c, d))
  if (isVertical(p1, q1) && isVertical(p2, q2) && Math.abs(p1.x - p2.x) <= ALIGNED) return span(p1.y, q1.y, p2.y, q2.y)
  if (isHorizontal(p1, q1) && isHorizontal(p2, q2) && Math.abs(p1.y - p2.y) <= ALIGNED) return span(p1.x, q1.x, p2.x, q2.x)
  return 0
}

// Le temps se lit de gauche à droite : un flux de séquence qui arrive nettement à gauche de
// son départ n'est permis que pour revenir en arrière, c'est-à-dire quand sa cible mène de
// nouveau à sa source (boucle). Un événement de bordure compte comme sa tâche.
const LEFTWARD = 20 // px
function leftwardWarnings(flows, warnings) {
  const next = new Map()
  const link = (a, b) => {
    if (!a || !b) return
    if (!next.has(a)) next.set(a, new Set())
    next.get(a).add(b)
  }
  for (const e of flows) {
    link(e.el.sourceRef, e.el.targetRef)
    for (const end of [e.el.sourceRef, e.el.targetRef]) if (end?.attachedToRef) link(end.attachedToRef, end)
  }
  const reaches = (from, to) => {
    const seen = new Set([from])
    const todo = [from]
    while (todo.length) {
      const el = todo.pop()
      if (el === to) return true
      for (const n of next.get(el) || []) if (!seen.has(n)) seen.add(n), todo.push(n)
    }
    return false
  }
  for (const e of flows) {
    const [p, q] = [e.points[0], e.points.at(-1)]
    if (q.x >= p.x - LEFTWARD) continue
    if (reaches(e.el.targetRef, e.el.sourceRef)) continue
    warnings.push({ id: e.el.id, message: `${named(e.el)} flows leftward without looping back: keep the reading direction from left to right` })
  }
}

// Tracés des flux d'un plan : contrôles repris des règles de connecteurs de diagram-design
// (MIT, cathrynlavery/diagram-design), adaptés au BPMN. Une passerelle qui sépare ou réunit
// des flux à partir d'un même point est l'usage de bpmn-js : elle n'est pas signalée.
function flowRouteWarnings(edges, shapes, warnings) {
  const flows = edges.filter((e) => isAny(e.el, FLOW_TYPES))
  leftwardWarnings(flows.filter((e) => isA(e.el, 'bpmn:SequenceFlow')), warnings)
  // Un événement de bordure se dessine sur le bord de sa tâche : un flux qui en part peut
  // frôler la tâche sans passer dessous.
  const ends = (e) => {
    const set = new Set([e.el.sourceRef, e.el.targetRef])
    for (const el of [e.el.sourceRef, e.el.targetRef]) if (el?.attachedToRef) set.add(el.attachedToRef)
    return set
  }
  for (const e of flows) {
    const pts = e.points
    for (let k = 1; k < pts.length; k++) {
      const [p, q] = [pts[k - 1], pts[k]]
      if (!isVertical(p, q) && !isHorizontal(p, q)) {
        warnings.push({ id: e.el.id, message: `${named(e.el)} has a slanted segment: use right angles` })
        break
      }
    }
    const skip = ends(e)
    for (const s of shapes) {
      if (skip.has(s.el)) continue
      if (pts.slice(1).some((q, k) => segmentCrosses(pts[k], q, s.box))) {
        warnings.push({ id: e.el.id, message: `${named(e.el)} passes under ${named(s.el)}, which is not one of its ends: route it around` })
      }
    }
  }
  for (let i = 0; i < flows.length; i++) {
    for (let j = i + 1; j < flows.length; j++) {
      const a = flows[i]
      const b = flows[j]
      const [a0, a1, b0, b1] = [a.points[0], a.points.at(-1), b.points[0], b.points.at(-1)]
      const fork = a.el.sourceRef && a.el.sourceRef === b.el.sourceRef && near(a0, b0)
      const join = a.el.targetRef && a.el.targetRef === b.el.targetRef && near(a1, b1)
      if ((fork && isA(a.el.sourceRef, GATEWAY)) || (join && isA(a.el.targetRef, GATEWAY))) continue
      if (fork || join) {
        const shape = fork ? a.el.sourceRef : a.el.targetRef
        warnings.push({ id: a.el.id, message: `${named(a.el)} and ${named(b.el)} ${fork ? 'leave' : 'reach'} ${named(shape)} at the same point: give each its own` })
        continue
      }
      let stacked = 0
      for (let k = 1; k < a.points.length && stacked < MIN_STACK; k++) {
        for (let m = 1; m < b.points.length && stacked < MIN_STACK; m++) {
          stacked = Math.max(stacked, stackedLength(a.points[k - 1], a.points[k], b.points[m - 1], b.points[m]))
        }
      }
      if (stacked >= MIN_STACK) warnings.push({ id: a.el.id, message: `${named(a.el)} and ${named(b.el)} run on top of each other: offset one of them` })
    }
  }
}

// b tient dans a, à PAD près.
const contains = (a, b) => b.x >= a.x - PAD && b.y >= a.y - PAD && b.x + b.w <= a.x + a.w + PAD && b.y + b.h <= a.y + a.h + PAD

const named = (el) => (el?.name ? `${el.id} "${String(el.name).replace(/\s+/g, ' ').trim()}"` : el?.id)

function readabilityProblems(definitions) {
  const errors = []
  const warnings = []
  for (const diagram of definitions.diagrams || []) {
    const shapes = []
    const labels = []
    const edges = []
    const containers = []
    for (const di of diagram.plane?.planeElement || []) {
      const el = di.bpmnElement
      if (!el) continue
      if (isA(di, 'bpmndi:BPMNShape') && di.bounds) {
        const expanded = isA(el, 'bpmn:SubProcess') && di.isExpanded
        if (!isAny(el, CONTAINER_TYPES) && !expanded) shapes.push({ el, box: boxOf(di.bounds) })
        else if (!isA(el, 'bpmn:Group')) containers.push({ el, box: boxOf(di.bounds) })
      } else if (isA(di, 'bpmndi:BPMNEdge') && (di.waypoint || []).length >= 2) {
        edges.push({ el, points: di.waypoint })
      }
      const label = di.label?.bounds
      if (label && String(el.name || '').trim() && label.width > 0 && label.height > 0) labels.push({ el, box: boxOf(label) })
    }

    // Formes qui se chevauchent. Un événement de bordure chevauche sa tâche par définition.
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        const a = shapes[i]
        const b = shapes[j]
        if (a.el.attachedToRef === b.el || b.el.attachedToRef === a.el) continue
        if (intersects(a.box, b.box)) errors.push({ id: a.el.id, message: `${named(a.el)} and ${named(b.el)} overlap: move one of them` })
      }
    }
    for (const l of labels) {
      for (const s of shapes) {
        if (s.el === l.el) continue
        if (intersects(l.box, s.box)) warnings.push({ id: l.el.id, message: `the label of ${named(l.el)} lies on ${named(s.el)}` })
      }
    }
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        if (intersects(labels[i].box, labels[j].box)) warnings.push({ id: labels[i].el.id, message: `the labels of ${named(labels[i].el)} and ${named(labels[j].el)} overlap` })
      }
    }
    // Étiquette à cheval sur le bord d'un pool, d'un couloir ou d'un sous-processus déplié :
    // le trait la coupe. Celle du conteneur lui-même est dans son bandeau.
    for (const l of labels) {
      for (const c of containers) {
        if (c.el === l.el || !intersects(l.box, c.box) || contains(c.box, l.box)) continue
        warnings.push({ id: l.el.id, message: `the label of ${named(l.el)} is cut by the border of ${named(c.el)}: move it inside or outside` })
        break
      }
    }
    flowRouteWarnings(edges, shapes, warnings)
    const nodes = (diagram.plane?.planeElement || []).filter((di) => isA(di.bpmnElement, 'bpmn:FlowNode')).length
    if (nodes > MAX_LEVEL_ELEMENTS) {
      warnings.push({ id: diagram.plane.bpmnElement?.id, message: `this level shows ${nodes} tasks, events and gateways: above ${MAX_LEVEL_ELEMENTS} a diagram reads poorly; group steps into collapsed subprocesses` })
    }
    for (const e of edges) {
      for (const l of labels) {
        const points = e.points
        for (let k = 1; k < points.length; k++) {
          if (segmentCrosses(points[k - 1], points[k], l.box)) {
            warnings.push({ id: e.el.id, message: l.el === e.el
              ? `${named(e.el)} runs through its own label: move the label beside the line`
              : `${named(e.el)} crosses the label of ${named(l.el)}` })
            break
          }
        }
      }
    }
  }
  return { errors, warnings }
}

const result = (id, problems, extra = {}) => ({ id, ok: problems.length === 0, problems: problems.slice(0, MAX_PROBLEMS), ...(problems.length > MAX_PROBLEMS ? { more: problems.length - MAX_PROBLEMS } : {}), ...extra })
const skipped = (id, reason) => ({ id, ok: true, skipped: true, problems: [], reason })

// moddle : instance de bpmn-moddle (celle de l'éditeur, avec ses extensions).
// reimport(xml) : renvoie { warnings } d'un import dans bpmn-js, ou null si indisponible.
// lint(definitions) : renvoie les résultats de bpmnlint ({ règle: [rapports] }), ou null.
export async function checkXml(xml, { moddle, reimport = null, lint = null }) {
  const checks = []
  let definitions
  let warnings
  try {
    ;({ rootElement: definitions, warnings = [] } = await moddle.fromXML(xml, 'bpmn:Definitions'))
    checks.push(result('xml', []))
  } catch (err) {
    checks.push(result('xml', [{ message: nestedError(err.message) ? `${nestedError(err.message)} (${firstLine(err.message)})` : firstLine(err.message) }]))
    for (const id of CHECK_IDS.slice(1)) checks.push(skipped(id, 'xml'))
    return summarize(checks, countElements(null), null)
  }

  const metamodel = []
  const references = []
  for (const w of warnings) {
    const message = firstLine(w.message)
    const nested = nestedError(w.message)
    if (/^unresolved reference/.test(message)) references.push({ id: w.element?.id, message: `${message}${w.element?.id ? ` in ${w.element.id}` : ''}` })
    else if (nested && /duplicate ID/.test(nested)) references.push({ message: nested })
    else if (/^unknown attribute <([^>]*)>/.test(message)) {
      const name = message.match(/<([^>]*)>/)[1]
      const prefix = name.includes(':') ? name.split(':')[0] : ''
      if (BPMN_PREFIXES.has(prefix)) metamodel.push({ id: w.element?.id, message: `${message}${w.element?.id ? ` on ${w.element.id}` : ''}` })
    } else metamodel.push({ message: nested ? `${nested} (${message.replace(/ detected$/, '')})` : message })
  }
  checks.push(result('metamodel', metamodel))
  checks.push(result('references', [...references, ...scopeProblems(definitions)]))
  checks.push(result('di', diProblems(definitions)))

  if (reimport) {
    try {
      const out = await reimport(xml)
      // Les avertissements de lecture sont déjà comptés plus haut : seuls restent ceux de l'import.
      const seen = new Set(warnings.map((w) => firstLine(w.message)))
      const own = (out?.warnings || []).filter((w) => !seen.has(firstLine(w.message)))
      checks.push(out ? result('reimport', own.map((w) => ({ id: w.element?.id, message: firstLine(w.message) }))) : skipped('reimport', 'unavailable'))
    } catch (err) {
      checks.push(result('reimport', [{ message: firstLine(err.message) }]))
    }
  } else checks.push(skipped('reimport', 'unavailable'))

  let lintSummary = null
  if (lint) {
    const results = await lint(definitions)
    if (results) {
      const issues = []
      for (const [rule, reports] of Object.entries(results)) {
        for (const report of reports) issues.push({ id: report.id, category: report.category, rule, message: report.message })
      }
      const count = (...cats) => issues.filter((i) => cats.includes(i.category)).length
      lintSummary = { errors: count('error', 'rule-error'), warnings: count('warn'), infos: count('info'), issues }
      checks.push(result('lint', issues.filter((i) => i.category === 'error' || i.category === 'rule-error').map(({ id, rule, message }) => ({ id, rule, message }))))
    } else checks.push(skipped('lint', 'unavailable'))
  } else checks.push(skipped('lint', 'unavailable'))

  const readability = readabilityProblems(definitions)
  checks.push(result('readability', readability.errors, readability.warnings.length
    ? { warnings: readability.warnings.slice(0, MAX_PROBLEMS), ...(readability.warnings.length > MAX_PROBLEMS ? { moreWarnings: readability.warnings.length - MAX_PROBLEMS } : {}) }
    : {}))

  return summarize(checks, countElements(definitions), lintSummary)
}

function summarize(checks, counts, lint) {
  const run = checks.filter((c) => !c.skipped)
  return { counts, checks, passed: run.filter((c) => c.ok).length, total: run.length, failed: run.filter((c) => !c.ok).map((c) => c.id), lint }
}

// Nombre de problèmes bloquants : ce que l'autocorrection cherche à faire baisser.
export const problemCount = (report) => report.checks.reduce((n, c) => n + (c.ok ? 0 : c.problems.length + (c.more || 0)), 0)

// Version pour l'éditeur ouvert : le moddle de bpmn-js, un réimport dans un visualiseur
// caché, et bpmnlint tel que réglé dans l'éditeur.
let viewer = null
export async function checkDiagram(modeler) {
  const { xml } = await modeler.saveXML({ format: true })
  const linting = modeler.get('linting', false)
  return checkXml(xml, {
    moddle: modeler.get('moddle'),
    reimport: async (doc) => {
      if (!viewer) {
        const { default: Viewer } = await import('bpmn-js/lib/Viewer')
        const container = document.createElement('div')
        container.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;visibility:hidden'
        document.body.append(container)
        viewer = new Viewer({ container, moddleExtensions: modeler._moddleExtensions })
      }
      return viewer.importXML(doc)
    },
    lint: linting ? () => linting.lint() : null,
  })
}
