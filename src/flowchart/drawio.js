// Logigrammes au format draw.io (.drawio) : lecture et écriture.
//
// Le format est le XML de mxGraph : <mxfile> contient des pages <diagram>, chacune avec un
// <mxGraphModel> (en clair, ou compressé : deflate brut, puis base64, après un encodage
// d'URL). Chaque forme est un <mxCell vertex="1"> dont le style nomme la forme (par exemple
// shape=mxgraph.flowchart.decision ou rhombus), chaque flèche un <mxCell edge="1"> avec sa
// source et sa cible. Les noms de formes viennent de la palette « Flowchart » de draw.io
// (github.com/jgraph/drawio, Sidebar-Flowchart.js) : seuls ces noms sont lus ou écrits ici,
// aucune de leurs images n'est reprise.
//
// Lecture : chaque forme devient l'élément BPMN qui porte la forme du logigramme
// (./shapes.js), aux positions du fichier. Écriture : le diagramme BPMN ouvert, formes du
// logigramme ou éléments BPMN, avec les styles draw.io les plus proches.
//
// Le module tourne aussi sous Node (tests) : pas de DOMParser, un petit lecteur XML suffit.

import { SHAPES } from './shapes.js'
import { isBpmnStyle, bpmnCellsToBpmn, drawioBpmnStyle, drawioFlowStyle } from './drawio-bpmn.js'
import { escapeHtml as esc } from '../html-escape.js'

// ── Lecteur XML minimal (éléments, attributs, texte) ────────────────────────────────────────

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: '\u00a0' }
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

// Arbre { name, attrs, children, text } du document.
export function parseXml(xml) {
  const root = { name: '#root', attrs: {}, children: [], text: '' }
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g
  let m
  while ((m = re.exec(xml))) {
    const top = stack[stack.length - 1]
    if (m[1] !== undefined) top.text += m[1]
    else if (m[2]) {
      if (stack.length > 1) stack.pop()
    } else if (m[3]) {
      const attrs = {}
      const ar = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g
      let a
      while ((a = ar.exec(m[4] || ''))) attrs[a[1]] = decodeEntities(a[3] ?? a[4] ?? '')
      const node = { name: m[3], attrs, children: [], text: '' }
      top.children.push(node)
      if (!m[5]) stack.push(node)
    } else if (m[6] !== undefined) top.text += decodeEntities(m[6])
  }
  return root
}

const find = (node, name) => node.children.find((c) => c.name === name)
const findAll = (node, name, out = []) => {
  for (const c of node.children) {
    if (c.name === name) out.push(c)
    findAll(c, name, out)
  }
  return out
}

// ── Décompression d'une page ───────────────────────────────────────────────────────────────

function base64ToBytes(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  }
  return Uint8Array.from(globalThis.Buffer.from(b64, 'base64'))
}

// Plafond de la page décompressée : un petit fichier piégé (« bombe de décompression »)
// pourrait sinon remplir la mémoire de l'onglet. Une vraie page draw.io reste loin en dessous.
export const MAX_INFLATED_BYTES = 32 * 1024 * 1024

async function inflateRaw(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_INFLATED_BYTES) {
      await reader.cancel()
      throw new Error('too-large')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}

// Le <mxGraphModel> de la première page, et le nombre de pages.
async function readModel(text) {
  const doc = parseXml(text)
  const direct = findAll(doc, 'mxGraphModel')[0]
  const file = findAll(doc, 'mxfile')[0]
  const pages = file ? file.children.filter((c) => c.name === 'diagram') : []
  if (pages.length) {
    const page = pages[0]
    const inner = find(page, 'mxGraphModel')
    if (inner) return { model: inner, pages: pages.length, title: page.attrs.name || '' }
    const data = page.text.trim()
    if (!data) throw new Error('empty-page')
    let xml
    try {
      xml = decodeURIComponent(new TextDecoder().decode(await inflateRaw(base64ToBytes(data))))
    } catch (err) {
      throw new Error(err.message === 'too-large' ? 'too-large' : 'compressed-unreadable', { cause: err })
    }
    const model = findAll(parseXml(xml), 'mxGraphModel')[0]
    if (!model) throw new Error('no-model')
    return { model, pages: pages.length, title: page.attrs.name || '' }
  }
  if (direct) return { model: direct, pages: 1, title: '' }
  throw new Error('not-drawio')
}

export function looksLikeDrawio(text) {
  return /<mxfile[\s>]|<mxGraphModel[\s>]/.test(String(text).slice(0, 4000))
}

// ── Styles ─────────────────────────────────────────────────────────────────────────────────

export function parseStyle(style) {
  const out = { _names: [] }
  for (const part of String(style || '').split(';')) {
    if (!part) continue
    const i = part.indexOf('=')
    if (i < 0) out._names.push(part.trim())
    else out[part.slice(0, i).trim()] = part.slice(i + 1).trim()
  }
  return out
}

// Forme du logigramme d'une cellule draw.io, ou un autre rôle : lane, label, text, group.
export function classify(style) {
  const st = parseStyle(style)
  const names = [...st._names, st.shape || ''].map((n) => n.toLowerCase())
  const has = (re) => names.some((n) => re.test(n))
  if (has(/^swimlane$/) || has(/^(mxgraph\.bpmn\.)?(pool|lane|swimlane)$/)) return 'lane'
  if (has(/^edgelabel$/)) return 'label'
  if (has(/^group$/)) return 'group'
  if (has(/^text$/) || has(/flowchart\.annotation/)) return 'text'
  if (has(/flowchart\.(terminator|start_1|start_2)|^ellipse$|^doubleellipse$/)) return 'terminator'
  if (st.rounded === '1' && Number(st.arcSize) >= 40) return 'terminator'
  if (has(/^rhombus$|flowchart\.decision/)) return 'decision'
  if (has(/^parallelogram$|flowchart\.data$/)) return 'io'
  if (has(/^document2?$|flowchart\.(document|document2|multi-document)|^multi-?document$/)) return 'document'
  if (has(/^cylinder\d?$|^datastore$|flowchart\.(database|stored_data|direct_data)/)) return 'database'
  if (has(/^manualinput$|flowchart\.manual_input/)) return 'manual-input'
  if (has(/^hexagon$|flowchart\.preparation/)) return 'preparation'
  if (has(/^process$|flowchart\.predefined_process/)) return 'subroutine'
  return 'process'
}

// Texte d'une cellule : HTML de draw.io (html=1) ramené à du texte, lignes gardées.
export function cellText(value, html) {
  let s = String(value ?? '')
  if (html) {
    s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li)>/gi, '\n')
    // Balises retirées jusqu'à ce qu'il n'en reste plus (« <scr<b>ipt> » n'en laisse pas une).
    // Le texte obtenu n'est jamais injecté en HTML : il est échappé à l'écriture du BPMN.
    for (let prev = ''; prev !== s;) { prev = s; s = s.replace(/<[^>]*>/g, '') }
    s = decodeEntities(s)
  }
  return s.replace(/\u00a0/g, ' ').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}

// ── Lecture : draw.io vers BPMN ────────────────────────────────────────────────────────────

const round = (n) => Math.round(n)

// Point de sortie et d'arrivée d'une flèche entre deux cadres, en angles droits.
export function routeEdge(a, b) {
  const ac = { x: a.x + a.width / 2, y: a.y + a.height / 2 }
  const bc = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  const ox = [Math.max(a.x, b.x), Math.min(a.x + a.width, b.x + b.width)]
  const oy = [Math.max(a.y, b.y), Math.min(a.y + a.height, b.y + b.height)]
  const clamp = (v, [lo, hi]) => Math.min(Math.max(v, lo), hi)
  if (ox[1] - ox[0] >= 10 && (b.y >= a.y + a.height || b.y + b.height <= a.y)) {
    const x = ox[0] <= ac.x && ac.x <= ox[1] ? ac.x : clamp(bc.x, ox)
    const down = bc.y > ac.y
    return [{ x, y: down ? a.y + a.height : a.y }, { x, y: down ? b.y : b.y + b.height }]
  }
  if (oy[1] - oy[0] >= 10 && (b.x >= a.x + a.width || b.x + b.width <= a.x)) {
    const y = oy[0] <= ac.y && ac.y <= oy[1] ? ac.y : clamp(bc.y, oy)
    const right = bc.x > ac.x
    return [{ x: right ? a.x + a.width : a.x, y }, { x: right ? b.x : b.x + b.width, y }]
  }
  const right = bc.x > ac.x
  const down = bc.y > ac.y
  return [
    { x: right ? a.x + a.width : a.x, y: ac.y },
    { x: bc.x, y: ac.y },
    { x: bc.x, y: down ? b.y : b.y + b.height },
  ]
}

const BPMN_TAG = {
  'bpmn:StartEvent': 'startEvent', 'bpmn:EndEvent': 'endEvent', 'bpmn:Task': 'task', 'bpmn:CallActivity': 'callActivity',
  'bpmn:ExclusiveGateway': 'exclusiveGateway', 'bpmn:TextAnnotation': 'textAnnotation', 'bpmn:IntermediateThrowEvent': 'intermediateThrowEvent',
}
const PREFIX = { startEvent: 'StartEvent', endEvent: 'EndEvent', task: 'Activity', callActivity: 'Activity', exclusiveGateway: 'Gateway', textAnnotation: 'TextAnnotation', intermediateThrowEvent: 'Event' }

// Rend { xml, counts, warnings, errors, mode }. xml : BPMN avec sa partie graphique. mode :
// 'bpmn' si le fichier utilise la palette BPMN de draw.io, sinon 'flowchart'.
export async function drawioToBpmn(text, { name = 'Process', T = (en) => en } = {}) {
  const warnings = []
  let read
  try {
    read = await readModel(text)
  } catch (err) {
    const why = {
      'not-drawio': T('This is not a draw.io file.', 'Ce n\'est pas un fichier draw.io.'),
      'compressed-unreadable': T('The compressed page of the draw.io file could not be read.', 'La page compressée du fichier draw.io est illisible.'),
      'too-large': T('The compressed page of the draw.io file is too large once unpacked.', 'La page compressée du fichier draw.io est trop grande une fois décompressée.'),
    }[err.message] || T('The draw.io file could not be read.', 'Le fichier draw.io est illisible.')
    return { xml: '', counts: null, warnings, errors: [why] }
  }
  if (read.pages > 1) warnings.push(T(`The file has ${read.pages} pages: only the first one is opened.`, `Le fichier a ${read.pages} pages : seule la première est ouverte.`))

  const root = find(read.model, 'root') || read.model
  // Cellules, dépliées des <UserObject> et <object> qui portent le libellé.
  const cells = new Map()
  for (const node of root.children) {
    let cell = node
    let label
    if (node.name === 'UserObject' || node.name === 'object') {
      cell = find(node, 'mxCell')
      if (!cell) continue
      label = node.attrs.label
      cell = { ...cell, attrs: { ...cell.attrs, id: node.attrs.id, value: label ?? cell.attrs.value } }
    }
    if (cell.name !== 'mxCell' || !cell.attrs.id) continue
    const geo = find(cell, 'mxGeometry')
    const pointArray = geo ? geo.children.find((c) => c.name === 'Array' && c.attrs.as === 'points') : null
    const points = pointArray ? pointArray.children.filter((c) => c.name === 'mxPoint').map((c) => ({ x: +c.attrs.x || 0, y: +c.attrs.y || 0 })) : []
    cells.set(cell.attrs.id, {
      id: cell.attrs.id,
      parent: cell.attrs.parent,
      vertex: cell.attrs.vertex === '1',
      edge: cell.attrs.edge === '1',
      source: cell.attrs.source,
      target: cell.attrs.target,
      style: cell.attrs.style || '',
      html: /(^|;)html=1/.test(cell.attrs.style || ''),
      value: cell.attrs.value ?? '',
      geo: geo ? { x: +geo.attrs.x || 0, y: +geo.attrs.y || 0, width: +geo.attrs.width || 0, height: +geo.attrs.height || 0, relative: geo.attrs.relative === '1' } : null,
      points,
    })
  }

  // Une forme de la palette BPMN de draw.io : tout le fichier est lu comme un diagramme BPMN
  // (vrais éléments BPMN, sans formes de logigramme).
  if ([...cells.values()].some((c) => c.vertex && isBpmnStyle(c.style))) {
    const r = bpmnCellsToBpmn(cells, { name, T, classify })
    return { ...r, warnings: [...warnings, ...r.warnings] }
  }

  // Positions absolues : une forme placée dans un conteneur a des coordonnées relatives.
  const abs = (cell, depth = 0) => {
    const g = cell.geo || { x: 0, y: 0, width: 0, height: 0 }
    const parent = cells.get(cell.parent)
    if (!parent || !parent.vertex || depth > 50) return { x: g.x, y: g.y, width: g.width, height: g.height }
    const p = abs(parent, depth + 1)
    return { x: p.x + g.x, y: p.y + g.y, width: g.width, height: g.height }
  }

  const nodes = []
  const byCell = new Map()
  const laneCells = []
  for (const cell of cells.values()) {
    if (!cell.vertex) continue
    const role = classify(cell.style)
    if (role === 'label' || role === 'group') continue
    if (role === 'lane') { laneCells.push(cell); continue }
    const box = abs(cell)
    if (!box.width || !box.height) continue
    const node = { cell, shape: role, label: cellText(cell.value, cell.html), box }
    nodes.push(node)
    byCell.set(cell.id, node)
  }
  // Libellés de flèches posés à part (style edgeLabel) : rattachés à leur flèche.
  const edgeLabels = new Map()
  for (const cell of cells.values()) {
    if (!cell.vertex || classify(cell.style) !== 'label') continue
    const text = cellText(cell.value, cell.html)
    if (text) edgeLabels.set(cell.parent, [edgeLabels.get(cell.parent), text].filter(Boolean).join(' '))
  }

  const flows = []
  const assoc = []
  let dropped = 0
  for (const cell of cells.values()) {
    if (!cell.edge) continue
    const a = byCell.get(cell.source)
    const b = byCell.get(cell.target)
    if (!a || !b || a === b) { dropped++; continue }
    const label = [cellText(cell.value, cell.html), edgeLabels.get(cell.id)].filter(Boolean).join(' ')
    if (a.shape === 'text' || b.shape === 'text') { assoc.push({ a, b }); continue }
    // Flèche dessinée à l'envers (endArrow=none;startArrow=…) : remise dans le sens lu.
    const st = parseStyle(cell.style)
    const reversed = st.endArrow === 'none' && st.startArrow && st.startArrow !== 'none'
    flows.push(reversed ? { from: b, to: a, label } : { from: a, to: b, label })
  }
  if (dropped) warnings.push(T(`${dropped} arrow(s) not attached to two shapes left out.`, `${dropped} flèche(s) non reliée(s) à deux formes laissée(s) de côté.`))
  if (!nodes.some((n) => n.shape !== 'text')) {
    return { xml: '', counts: null, warnings, errors: [T('The draw.io page has no shape to convert.', 'La page draw.io n\'a aucune forme à convertir.')] }
  }

  // Type BPMN de chaque forme. Un terminateur sans flèche entrante est un début, sans
  // sortante une fin ; au milieu du flux, une étape.
  const ins = (n) => flows.filter((f) => f.to === n).length
  const outs = (n) => flows.filter((f) => f.from === n).length
  for (const n of nodes) {
    if (n.shape === 'terminator') {
      if (!ins(n)) n.type = 'bpmn:StartEvent'
      else if (!outs(n)) n.type = 'bpmn:EndEvent'
      else { n.type = 'bpmn:Task'; n.shape = 'process' }
    } else n.type = SHAPES[n.shape].type
  }

  // Couloirs : le couloir le plus profond qui contient chaque forme. S'il reste des formes
  // hors de tout couloir, on garde les positions sans couloirs.
  const laneOf = new Map()
  for (const n of nodes) {
    let c = cells.get(n.cell.parent)
    while (c && !laneCells.includes(c)) c = cells.get(c.parent)
    if (c) laneOf.set(n, c)
  }
  const flowNodes = nodes.filter((n) => n.shape !== 'text')
  let lanes = [...new Set(flowNodes.map((n) => laneOf.get(n)).filter(Boolean))]
  if (lanes.length && flowNodes.some((n) => !laneOf.has(n))) {
    warnings.push(T('Some shapes are outside the swimlanes: the swimlanes are left out.', 'Certaines formes sont hors des couloirs : les couloirs sont laissés de côté.'))
    lanes = []
  }

  // Identifiants BPMN.
  const count = {}
  for (const n of nodes) {
    const tag = BPMN_TAG[n.type]
    const prefix = PREFIX[tag]
    count[prefix] = (count[prefix] || 0) + 1
    n.uid = `${prefix}_${count[prefix]}`
    n.tag = tag
  }
  flows.forEach((f, i) => { f.uid = `Flow_${i + 1}` })

  const P = '    '
  const sem = []
  for (const n of nodes.filter((x) => x.shape !== 'text')) {
    const body = [
      ...flows.filter((f) => f.to === n).map((f) => `${P}  <bpmn:incoming>${f.uid}</bpmn:incoming>`),
      ...flows.filter((f) => f.from === n).map((f) => `${P}  <bpmn:outgoing>${f.uid}</bpmn:outgoing>`),
    ]
    const open = `${P}<bpmn:${n.tag} id="${n.uid}"${n.label ? ` name="${esc(n.label)}"` : ''} bpmnpilot:shape="${n.shape}"`
    sem.push(body.length ? `${open}>\n${body.join('\n')}\n${P}</bpmn:${n.tag}>` : `${open} />`)
  }
  for (const f of flows) sem.push(`${P}<bpmn:sequenceFlow id="${f.uid}"${f.label ? ` name="${esc(f.label)}"` : ''} sourceRef="${f.from.uid}" targetRef="${f.to.uid}" />`)
  for (const n of nodes.filter((x) => x.shape === 'text')) {
    sem.push(`${P}<bpmn:textAnnotation id="${n.uid}" bpmnpilot:shape="text">\n${P}  <bpmn:text>${esc(n.label)}</bpmn:text>\n${P}</bpmn:textAnnotation>`)
  }
  assoc.forEach((x, i) => {
    const note = x.a.shape === 'text' ? x.a : x.b
    const other = note === x.a ? x.b : x.a
    if (other.shape === 'text') return
    x.uid = `Association_${i + 1}`
    x.note = note
    x.other = other
    sem.push(`${P}<bpmn:association id="${x.uid}" sourceRef="${other.uid}" targetRef="${note.uid}" />`)
  })

  // Partie graphique.
  const di = []
  const bounds = (b) => `<dc:Bounds x="${round(b.x)}" y="${round(b.y)}" width="${round(b.width)}" height="${round(b.height)}" />`
  let laneSet = ''
  let collaboration = ''
  const planeRef = lanes.length ? 'Collaboration_1' : 'Process_1'
  if (lanes.length) {
    const boxes = lanes.map((l) => abs(l))
    const x0 = Math.min(...boxes.map((b) => b.x)) - 30
    const y0 = Math.min(...boxes.map((b) => b.y))
    const x1 = Math.max(...boxes.map((b) => b.x + b.width))
    const y1 = Math.max(...boxes.map((b) => b.y + b.height))
    collaboration = `  <bpmn:collaboration id="Collaboration_1">\n    <bpmn:participant id="Participant_1" name="${esc(name)}" processRef="Process_1" />\n  </bpmn:collaboration>\n`
    laneSet = [`${P}<bpmn:laneSet id="LaneSet_1">`, ...lanes.map((l, i) => {
      const refs = flowNodes.filter((n) => laneOf.get(n) === l).map((n) => `${P}    <bpmn:flowNodeRef>${n.uid}</bpmn:flowNodeRef>`)
      return [`${P}  <bpmn:lane id="Lane_${i + 1}"${cellText(l.value, l.html) ? ` name="${esc(cellText(l.value, l.html))}"` : ''}>`, ...refs, `${P}  </bpmn:lane>`].join('\n')
    }), `${P}</bpmn:laneSet>`].join('\n')
    di.push(`      <bpmndi:BPMNShape id="Participant_1_di" bpmnElement="Participant_1" isHorizontal="true">${bounds({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 })}</bpmndi:BPMNShape>`)
    lanes.forEach((l, i) => {
      const b = boxes[i]
      di.push(`      <bpmndi:BPMNShape id="Lane_${i + 1}_di" bpmnElement="Lane_${i + 1}" isHorizontal="true">${bounds({ x: x0 + 30, y: b.y, width: x1 - x0 - 30, height: b.height })}</bpmndi:BPMNShape>`)
    })
  }
  for (const n of nodes) di.push(`      <bpmndi:BPMNShape id="${n.uid}_di" bpmnElement="${n.uid}">${bounds(n.box)}</bpmndi:BPMNShape>`)
  for (const f of flows) {
    const pts = routeEdge(f.from.box, f.to.box)
    di.push(`      <bpmndi:BPMNEdge id="${f.uid}_di" bpmnElement="${f.uid}">${pts.map((p) => `<di:waypoint x="${round(p.x)}" y="${round(p.y)}" />`).join('')}</bpmndi:BPMNEdge>`)
  }
  for (const x of assoc) {
    if (!x.uid) continue
    const pts = routeEdge(x.other.box, x.note.box)
    di.push(`      <bpmndi:BPMNEdge id="${x.uid}_di" bpmnElement="${x.uid}">${[pts[0], pts[pts.length - 1]].map((p) => `<di:waypoint x="${round(p.x)}" y="${round(p.y)}" />`).join('')}</bpmndi:BPMNEdge>`)
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI" xmlns:bpmnpilot="https://bpmn.leylines.fr/schema/bpmn-pilot/1.0" id="Definitions_1" targetNamespace="http://bpmn.io/schema/bpmn">
${collaboration}  <bpmn:process id="Process_1"${lanes.length ? '' : ` name="${esc(name)}"`} isExecutable="false">
${[laneSet, ...sem].filter(Boolean).join('\n')}
  </bpmn:process>
  <bpmndi:BPMNDiagram id="BPMNDiagram_1">
    <bpmndi:BPMNPlane id="BPMNPlane_1" bpmnElement="${planeRef}">
${di.join('\n')}
    </bpmndi:BPMNPlane>
  </bpmndi:BPMNDiagram>
</bpmn:definitions>
`
  const counts = {
    shapes: nodes.filter((n) => n.shape !== 'text').length,
    decisions: nodes.filter((n) => n.shape === 'decision').length,
    texts: nodes.filter((n) => n.shape === 'text').length,
    arrows: flows.length,
    lanes: lanes.length,
  }
  return { xml, counts, warnings, errors: [], mode: 'flowchart' }
}

// ── Écriture : BPMN vers draw.io ───────────────────────────────────────────────────────────

const is = (el, type) => !!el?.$instanceOf?.(type)

const BASE = 'whiteSpace=wrap;html=1;'
const FLOWCHART_STYLE = {
  terminator: 'rounded=1;arcSize=50;',
  process: 'rounded=1;arcSize=10;',
  decision: 'rhombus;',
  io: 'shape=parallelogram;perimeter=parallelogramPerimeter;fixedSize=1;',
  document: 'shape=document;boundedLbl=1;size=0.2;',
  database: 'shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=12;',
  'manual-input': 'shape=manualInput;size=20;',
  preparation: 'shape=hexagon;perimeter=hexagonPerimeter2;fixedSize=1;size=18;',
  subroutine: 'shape=process;backgroundOutline=1;size=0.1;',
  text: 'text;strokeColor=none;fillColor=none;',
}
const BELOW = 'labelPosition=center;verticalLabelPosition=bottom;align=center;verticalAlign=top;'

function bpmnStyle(el, fc) {
  if (fc) return FLOWCHART_STYLE[fc]
  if (is(el, 'bpmn:EndEvent')) return `ellipse;aspect=fixed;strokeWidth=3;${BELOW}`
  if (is(el, 'bpmn:Event')) return `ellipse;aspect=fixed;${BELOW}`
  if (is(el, 'bpmn:Gateway')) return `rhombus;${BELOW}`
  if (is(el, 'bpmn:SubProcess')) return 'rounded=1;arcSize=6;verticalAlign=top;'
  if (is(el, 'bpmn:Activity')) return 'rounded=1;arcSize=10;'
  if (is(el, 'bpmn:DataStoreReference')) return `shape=cylinder3;boundedLbl=1;backgroundOutline=1;size=10;${BELOW}`
  if (is(el, 'bpmn:DataObjectReference')) return `shape=note;size=12;${BELOW}`
  if (is(el, 'bpmn:TextAnnotation')) return 'shape=partialRectangle;right=0;top=0;bottom=0;fillColor=none;align=left;spacingLeft=6;'
  if (is(el, 'bpmn:Group')) return 'rounded=1;arcSize=4;dashed=1;dashPattern=8 4 1 4;fillColor=none;verticalAlign=top;'
  if (is(el, 'bpmn:Participant') || is(el, 'bpmn:Lane')) return 'swimlane;horizontal=0;startSize=30;'
  return 'rounded=1;arcSize=10;'
}

const colorStyle = (di) => {
  const fill = di.get?.('color:background-color') || di.get?.('bioc:fill')
  const stroke = di.get?.('color:border-color') || di.get?.('bioc:stroke')
  const font = di.label?.get?.('color:color')
  return `${fill ? `fillColor=${fill};` : ''}${stroke ? `strokeColor=${stroke};` : ''}${font ? `fontColor=${font};` : ''}`
}

const htmlValue = (s) => esc(String(s ?? '').split('\n').map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')).join('<br>'))

// definitions : racine moddle (modeler.getDefinitions()). Rend le texte du fichier .drawio.
export function bpmnToDrawio(definitions, { name = 'Process', shapeOf = () => null } = {}) {
  const cells = ['        <mxCell id="0" />', '        <mxCell id="1" parent="0" />']
  const ids = new Map()
  let next = 2
  const idOf = (el) => {
    if (!ids.has(el)) ids.set(el, `c${next++}`)
    return ids.get(el)
  }
  const diagram = (definitions.diagrams || [])[0]
  const planeElements = diagram?.plane?.planeElement || []
  const shapes = planeElements.filter((d) => d.$type === 'bpmndi:BPMNShape' && d.bounds && d.bpmnElement)
  const edges = planeElements.filter((d) => d.$type === 'bpmndi:BPMNEdge' && d.bpmnElement)
  // Ordre : couloirs et participants au fond, puis sous-processus et groupes, puis le reste.
  const rank = (d) => (is(d.bpmnElement, 'bpmn:Participant') ? 0 : is(d.bpmnElement, 'bpmn:Lane') ? 1 : is(d.bpmnElement, 'bpmn:SubProcess') || is(d.bpmnElement, 'bpmn:Group') ? 2 : 3)
  // Conteneurs : une forme d'un couloir est l'enfant de ce couloir dans draw.io (coordonnées
  // relatives), un couloir celui de son participant, pour qu'ils se déplacent ensemble.
  const boundsOf = new Map(shapes.map((d) => [d.bpmnElement, d.bounds]))
  const container = new Map()
  for (const d of shapes) {
    const el = d.bpmnElement
    if (!is(el, 'bpmn:Participant')) continue
    const walk = (set, owner) => {
      for (const lane of set?.lanes || []) {
        if (boundsOf.has(lane)) container.set(lane, owner)
        const inner = boundsOf.has(lane) ? lane : owner
        for (const node of lane.flowNodeRef || []) container.set(node, inner)
        walk(lane.childLaneSet, inner)
      }
    }
    for (const node of el.processRef?.flowElements || []) if (!container.has(node)) container.set(node, el)
    for (const art of el.processRef?.artifacts || []) container.set(art, el)
    for (const set of el.processRef?.laneSets || []) walk(set, el)
    // Contenu d'un sous-processus déployé : dans le même couloir que lui.
    const nest = (parent) => {
      for (const child of [...(parent.flowElements || []), ...(parent.artifacts || [])]) {
        if (!container.has(child) && container.has(parent)) container.set(child, container.get(parent))
        if (child.flowElements) nest(child)
      }
    }
    for (const node of el.processRef?.flowElements || []) if (node.flowElements) nest(node)
  }
  for (const d of [...shapes].sort((a, b) => rank(a) - rank(b))) {
    const el = d.bpmnElement
    const fc = shapeOf(el)
    const text = is(el, 'bpmn:TextAnnotation') ? el.text : is(el, 'bpmn:Group') ? el.categoryValueRef?.value : el.name
    const b = d.bounds
    const owner = container.get(el)
    const ob = owner && ids.has(owner) ? boundsOf.get(owner) : null
    const parent = ob ? ids.get(owner) : '1'
    const x = ob ? b.x - ob.x : b.x
    const y = ob ? b.y - ob.y : b.y
    // Élément BPMN : la forme équivalente de la palette BPMN de draw.io. Forme de logigramme
    // ou élément sans équivalent : le style générique.
    const style = (!fc && drawioBpmnStyle(el, d)) || `${bpmnStyle(el, fc)}${BASE}`
    cells.push(`        <mxCell id="${idOf(el)}" value="${htmlValue(text)}" style="${style}${colorStyle(d)}" vertex="1" parent="${parent}">\n          <mxGeometry x="${round(x)}" y="${round(y)}" width="${round(b.width)}" height="${round(b.height)}" as="geometry" />\n        </mxCell>`)
  }
  for (const d of edges) {
    const el = d.bpmnElement
    // Associations de données : l'activité est le parent de l'association.
    const source = is(el, 'bpmn:DataInputAssociation') ? el.sourceRef?.[0] : is(el, 'bpmn:DataOutputAssociation') ? el.$parent : el.sourceRef
    const target = is(el, 'bpmn:DataInputAssociation') ? el.$parent : el.targetRef
    if (!ids.has(source) || !ids.has(target)) continue
    // Flèche entre deux formes de logigramme : le style simple d'un logigramme.
    const flowchartEdge = shapeOf(source) && shapeOf(target)
    const style = (!flowchartEdge && drawioFlowStyle(el)) || (is(el, 'bpmn:MessageFlow')
      ? 'edgeStyle=orthogonalEdgeStyle;rounded=0;dashed=1;endArrow=open;endFill=0;startArrow=oval;startFill=0;'
      : is(el, 'bpmn:Association')
        ? 'rounded=0;dashed=1;dashPattern=1 3;endArrow=none;'
        : is(el, 'bpmn:DataInputAssociation') || is(el, 'bpmn:DataOutputAssociation')
          ? 'rounded=0;dashed=1;dashPattern=1 3;endArrow=open;endFill=0;'
          : 'edgeStyle=orthogonalEdgeStyle;rounded=0;endArrow=block;endFill=1;')
    const points = (d.waypoint || []).slice(1, -1)
    const pts = points.length ? `\n            <Array as="points">${points.map((p) => `<mxPoint x="${round(p.x)}" y="${round(p.y)}" />`).join('')}</Array>` : ''
    cells.push(`        <mxCell id="${idOf(el)}" value="${htmlValue(el.name)}" style="${style.includes('html=1;') ? style : `${style}html=1;`}${colorStyle(d)}" edge="1" parent="1" source="${ids.get(source)}" target="${ids.get(target)}">\n          <mxGeometry relative="1" as="geometry">${pts}\n          </mxGeometry>\n        </mxCell>`)
  }
  return `<mxfile>
  <diagram id="bpmn-pilot" name="${esc(name)}">
    <mxGraphModel grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" math="0" shadow="0">
      <root>
${cells.join('\n')}
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>
`
}
