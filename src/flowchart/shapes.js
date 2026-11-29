// Formes du logigramme (profil de palette « Logigramme »).
//
// Chaque forme reste un élément BPMN ordinaire, marqué par l'attribut bpmnpilot:shape : le
// fichier reste du BPMN valide, et un autre outil BPMN l'affiche comme l'élément d'origine
// (tâche, événement, passerelle, annotation). BPMN Pilot le dessine avec la forme du
// logigramme, d'après les symboles de la norme ISO 5807 (organigrammes de données et de
// programmes), redessinés ici.
//
// Ce module ne dépend ni de bpmn-js ni du navigateur : les conversions (Mermaid, draw.io)
// et les tests sous Node s'en servent aussi.

// type : type BPMN créé par la palette. accepts : types BPMN sur lesquels la forme a un
// sens (une autre forme de la même famille se pose par simple changement d'attribut).
export const SHAPES = {
  terminator: { type: 'bpmn:StartEvent', accepts: ['bpmn:StartEvent', 'bpmn:EndEvent', 'bpmn:IntermediateThrowEvent', 'bpmn:IntermediateCatchEvent'], width: 100, height: 50, en: 'Start / end', fr: 'Début / fin' },
  process: { type: 'bpmn:Task', accepts: ['activity'], width: 100, height: 80, en: 'Step', fr: 'Étape' },
  decision: { type: 'bpmn:ExclusiveGateway', accepts: ['gateway'], width: 100, height: 80, en: 'Decision', fr: 'Décision' },
  io: { type: 'bpmn:Task', accepts: ['activity'], width: 100, height: 80, en: 'Input / output', fr: 'Entrée / sortie' },
  document: { type: 'bpmn:Task', accepts: ['activity'], width: 100, height: 80, en: 'Document', fr: 'Document' },
  database: { type: 'bpmn:Task', accepts: ['activity'], width: 100, height: 80, en: 'Database', fr: 'Base de données' },
  'manual-input': { type: 'bpmn:Task', accepts: ['activity'], width: 100, height: 80, en: 'Manual input', fr: 'Saisie manuelle' },
  preparation: { type: 'bpmn:Task', accepts: ['activity'], width: 100, height: 80, en: 'Preparation', fr: 'Préparation' },
  subroutine: { type: 'bpmn:CallActivity', accepts: ['activity'], width: 100, height: 80, en: 'Subroutine', fr: 'Sous-programme' },
  text: { type: 'bpmn:TextAnnotation', accepts: ['bpmn:TextAnnotation'], width: 120, height: 40, en: 'Free text', fr: 'Texte libre' },
}

export const SHAPE_IDS = Object.keys(SHAPES)

const ACTIVITIES = ['bpmn:Task', 'bpmn:UserTask', 'bpmn:ServiceTask', 'bpmn:ScriptTask', 'bpmn:ManualTask', 'bpmn:SendTask',
  'bpmn:ReceiveTask', 'bpmn:BusinessRuleTask', 'bpmn:CallActivity', 'bpmn:SubProcess', 'bpmn:Transaction', 'bpmn:AdHocSubProcess']
const GATEWAYS = ['bpmn:ExclusiveGateway', 'bpmn:InclusiveGateway', 'bpmn:ParallelGateway', 'bpmn:ComplexGateway', 'bpmn:EventBasedGateway']

// La forme peut-elle se poser sur un élément de ce type ?
export function shapeFits(shape, type) {
  const def = SHAPES[shape]
  if (!def) return false
  return def.accepts.some((a) => (a === 'activity' ? ACTIVITIES.includes(type) : a === 'gateway' ? GATEWAYS.includes(type) : a === type))
}

// Type BPMN à donner à un élément pour porter cette forme : le sien s'il convient, sinon
// celui de la forme. Un début ou une fin gardent leur rôle.
export function typeForShape(shape, type) {
  return shapeFits(shape, type) ? type : SHAPES[shape].type
}

// Forme portée par un objet métier bpmn-js ou bpmn-moddle, ou null.
export function shapeOfBo(bo) {
  if (!bo) return null
  const value = typeof bo.get === 'function' ? bo.get('bpmnpilot:shape') : bo.$attrs?.['bpmnpilot:shape']
  return SHAPES[value] && shapeFits(value, bo.$type) ? value : null
}

// Un événement ou une passerelle en forme de logigramme porte son texte à l'intérieur :
// son libellé externe de bpmn-js est masqué.
export const HIDES_EXTERNAL_LABEL = (shape) => shape === 'terminator' || shape === 'decision'

const r = (n) => Math.round(n * 100) / 100

// Contour de la forme, en coordonnées locales (0, 0 en haut à gauche), et zone du texte.
// extra : traits de détail dessinés sans remplissage (barres, haut du cylindre).
export function shapeGeometry(shape, w, h) {
  switch (shape) {
    case 'terminator': {
      const k = Math.min(h / 2, w / 2)
      return {
        path: `M${r(k)},0H${r(w - k)}A${r(k)},${r(k)} 0 0 1 ${r(w - k)},${r(h)}H${r(k)}A${r(k)},${r(k)} 0 0 1 ${r(k)},0Z`,
        text: { x: k * 0.6, y: 0, width: w - k * 1.2, height: h },
      }
    }
    case 'decision':
      return {
        path: `M${r(w / 2)},0L${r(w)},${r(h / 2)}L${r(w / 2)},${r(h)}L0,${r(h / 2)}Z`,
        text: { x: w * 0.12, y: h * 0.2, width: w * 0.76, height: h * 0.6 },
      }
    case 'io': {
      const s = Math.min(w * 0.2, h * 0.5)
      return {
        path: `M${r(s)},0H${r(w)}L${r(w - s)},${r(h)}H0Z`,
        text: { x: s * 0.6, y: 0, width: w - s * 1.2, height: h },
      }
    }
    case 'document': {
      const d = h * 0.1
      return {
        path: `M0,0H${r(w)}V${r(h - d)}Q${r(w * 0.75)},${r(h - 3 * d)} ${r(w / 2)},${r(h - d)}T0,${r(h - d)}Z`,
        text: { x: 0, y: 0, width: w, height: h - 2 * d },
      }
    }
    case 'database': {
      const e = Math.min(h * 0.15, 12)
      const a = w / 2
      return {
        path: `M0,${r(e)}A${r(a)},${r(e)} 0 0 1 ${r(w)},${r(e)}V${r(h - e)}A${r(a)},${r(e)} 0 0 1 0,${r(h - e)}Z`,
        extra: [`M0,${r(e)}A${r(a)},${r(e)} 0 0 0 ${r(w)},${r(e)}`],
        text: { x: 0, y: 2 * e, width: w, height: h - 3 * e },
      }
    }
    case 'manual-input': {
      const t = h * 0.3
      return {
        path: `M0,${r(t)}L${r(w)},0V${r(h)}H0Z`,
        text: { x: 0, y: t * 0.6, width: w, height: h - t * 0.6 },
      }
    }
    case 'preparation': {
      const s = Math.min(w * 0.18, h * 0.5)
      return {
        path: `M${r(s)},0H${r(w - s)}L${r(w)},${r(h / 2)}L${r(w - s)},${r(h)}H${r(s)}L0,${r(h / 2)}Z`,
        text: { x: s * 0.7, y: 0, width: w - s * 1.4, height: h },
      }
    }
    case 'subroutine': {
      const s = Math.min(10, w * 0.1)
      return {
        path: `M0,0H${r(w)}V${r(h)}H0Z`,
        extra: [`M${r(s)},0V${r(h)}`, `M${r(w - s)},0V${r(h)}`],
        text: { x: s, y: 0, width: w - 2 * s, height: h },
      }
    }
    case 'text':
      return { path: `M0,0H${r(w)}V${r(h)}H0Z`, text: { x: 0, y: 0, width: w, height: h }, invisible: true }
    case 'process':
    default: {
      const k = Math.min(6, w / 4, h / 4)
      return {
        path: `M${r(k)},0H${r(w - k)}Q${r(w)},0 ${r(w)},${r(k)}V${r(h - k)}Q${r(w)},${r(h)} ${r(w - k)},${r(h)}H${r(k)}Q0,${r(h)} 0,${r(h - k)}V${r(k)}Q0,0 ${r(k)},0Z`,
        text: { x: 0, y: 0, width: w, height: h },
      }
    }
  }
}

// Après une mise en page automatique (bpmn-auto-layout donne leur taille BPMN aux
// événements et aux passerelles), on rend aux formes de logigramme leur taille, au même
// centre, et on recolle au nouveau bord les bouts des flux qui touchaient l'ancien. Agit
// sur les définitions lues par bpmn-moddle, avant l'import dans l'éditeur.
export function fitFlowchartShapes(definitions) {
  const edges = []
  const resized = new Map()
  for (const diagram of definitions.diagrams || []) {
    for (const di of diagram.plane?.planeElement || []) {
      if (di.$type === 'bpmndi:BPMNEdge') { edges.push(di); continue }
      if (di.$type !== 'bpmndi:BPMNShape' || !di.bounds) continue
      const shape = shapeOfBo(di.bpmnElement)
      if (!shape || shape === 'text') continue
      const def = SHAPES[shape]
      const b = di.bounds
      if (b.width === def.width && b.height === def.height) continue
      const old = { x: b.x, y: b.y, width: b.width, height: b.height }
      const cx = b.x + b.width / 2
      const cy = b.y + b.height / 2
      b.x = cx - def.width / 2
      b.y = cy - def.height / 2
      b.width = def.width
      b.height = def.height
      resized.set(di.bpmnElement, { old, now: { x: b.x, y: b.y, width: b.width, height: b.height } })
      // Libellé externe (masqué) ramené au centre, pour ne pas élargir le cadre du diagramme.
      if (di.label?.bounds) Object.assign(di.label.bounds, { x: cx - 10, y: cy - 7, width: 20, height: 14 })
    }
  }
  const eq = (a, b) => Math.abs(a - b) < 0.5
  const snap = (p, box) => {
    const { old, now } = box
    if (eq(p.x, old.x)) p.x = now.x
    else if (eq(p.x, old.x + old.width)) p.x = now.x + now.width
    if (eq(p.y, old.y)) p.y = now.y
    else if (eq(p.y, old.y + old.height)) p.y = now.y + now.height
  }
  for (const edge of edges) {
    const flow = edge.bpmnElement
    const points = edge.waypoint || []
    if (points.length < 2) continue
    const source = resized.get(flow?.sourceRef)
    const target = resized.get(flow?.targetRef)
    if (source) snap(points[0], source)
    if (target) snap(points[points.length - 1], target)
  }
  return resized.size
}
