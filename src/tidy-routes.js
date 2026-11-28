// Retouches après le rangement automatique (bpmn-auto-layout), sur le DI, avant le rechargement :
// - une boucle de retour (flux qui repart vers la gauche) qui longe un autre flux, coupe une forme
//   ou partage son point d'attache est retracée par le chemin le plus dégagé ;
// - le libellé d'une passerelle ou d'un événement posé sur un flux est déplacé à côté.
// Aucune forme ne bouge. Tout se fait sur le modèle, hors historique, comme le rangement.

const CONTAINERS = new Set(['bpmn:Participant', 'bpmn:Lane', 'bpmn:SubProcess', 'bpmn:Transaction', 'bpmn:AdHocSubProcess'])
const EPS = 1.5

const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })
const pt = (x, y) => ({ x: Math.round(x), y: Math.round(y) })

function segments(points) {
  const out = []
  for (let i = 1; i < points.length; i++) out.push([points[i - 1], points[i]])
  return out
}

const vertical = ([a, b]) => Math.abs(a.x - b.x) < EPS
const horizontal = ([a, b]) => Math.abs(a.y - b.y) < EPS

// Longueur commune de deux segments alignés (même verticale ou même horizontale).
function overlap(s, o) {
  if (vertical(s) && vertical(o) && Math.abs(s[0].x - o[0].x) < 4) {
    const [a1, a2] = [Math.min(s[0].y, s[1].y), Math.max(s[0].y, s[1].y)]
    const [b1, b2] = [Math.min(o[0].y, o[1].y), Math.max(o[0].y, o[1].y)]
    return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1))
  }
  if (horizontal(s) && horizontal(o) && Math.abs(s[0].y - o[0].y) < 4) {
    const [a1, a2] = [Math.min(s[0].x, s[1].x), Math.max(s[0].x, s[1].x)]
    const [b1, b2] = [Math.min(o[0].x, o[1].x), Math.max(o[0].x, o[1].x)]
    return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1))
  }
  return 0
}

// Croisement franc d'un segment vertical et d'un horizontal (hors extrémités).
function crosses(s, o) {
  const [v, h] = vertical(s) && horizontal(o) ? [s, o] : vertical(o) && horizontal(s) ? [o, s] : [null, null]
  if (!v) return false
  const x = v[0].x
  const y = h[0].y
  const inside = (val, a, b) => val > Math.min(a, b) + EPS && val < Math.max(a, b) - EPS
  return inside(x, h[0].x, h[1].x) && inside(y, v[0].y, v[1].y)
}

// Un segment traverse-t-il le rectangle (réduit de 2 px) ?
function hitsRect(s, r) {
  const x1 = r.x + 2, x2 = r.x + r.width - 2, y1 = r.y + 2, y2 = r.y + r.height - 2
  const [a, b] = s
  if (vertical(s)) return a.x > x1 && a.x < x2 && Math.max(a.y, b.y) > y1 && Math.min(a.y, b.y) < y2
  if (horizontal(s)) return a.y > y1 && a.y < y2 && Math.max(a.x, b.x) > x1 && Math.min(a.x, b.x) < x2
  return false
}

function rectsOverlap(a, b) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

function length(points) {
  return segments(points).reduce((sum, [a, b]) => sum + Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 0)
}

// Note d'un tracé : chevauchements de flux, formes traversées, points d'attache partagés,
// puis croisements et longueur. Plus bas, c'est mieux.
function score(points, edge, ctx) {
  let total = length(points) / 1000
  const segs = segments(points)
  for (const other of ctx.edges) {
    if (other === edge) continue
    for (const s of segs) {
      for (const o of segments(other.points)) {
        if (overlap(s, o) > 3) total += 100
        else if (crosses(s, o)) total += 1
      }
    }
    // Même point d'attache sur la même forme : deux flèches qui se confondent.
    for (const end of [points[0], points[points.length - 1]]) {
      for (const p of [other.points[0], other.points[other.points.length - 1]]) {
        if (Math.abs(end.x - p.x) < 3 && Math.abs(end.y - p.y) < 3) total += 50
      }
    }
  }
  for (const [id, rect] of ctx.nodes) {
    if (id === edge.source || id === edge.target) continue
    if (segs.some((s) => hitsRect(s, rect))) total += 60
  }
  // La boucle ne traverse pas sa propre source ou sa cible.
  const own = [ctx.nodes.get(edge.source), ctx.nodes.get(edge.target)].filter(Boolean)
  for (const rect of own) if (segs.slice(1, -1).some((s) => hitsRect(s, rect))) total += 60
  return total
}

function candidates(s, t, pool) {
  const sc = center(s)
  const tc = center(t)
  const top = (b) => pt(center(b).x, b.y)
  const bottom = (b) => pt(center(b).x, b.y + b.height)
  const left = (b) => pt(b.x, center(b).y)
  const right = (b) => pt(b.x + b.width, center(b).y)
  const minY = pool ? pool.y + 12 : -Infinity
  const maxY = pool ? pool.y + pool.height - 12 : Infinity
  const out = []
  // Par la gauche de la source, puis droit sur la cible par le haut ou par le bas.
  if (tc.x < s.x - 10 && Math.abs(tc.y - sc.y) > t.height / 2 + 10) {
    out.push([left(s), pt(tc.x, sc.y), tc.y > sc.y ? top(t) : bottom(t)])
  }
  // Par la gauche de la source, puis la droite de la cible.
  if (t.x + t.width < s.x - 30) {
    const xm = (t.x + t.width + s.x) / 2
    out.push([left(s), pt(xm, sc.y), pt(xm, tc.y), right(t)])
  }
  // En U par-dessus, ou par-dessous, à plusieurs hauteurs.
  for (const gap of [25, 45, 65]) {
    const yUp = Math.max(minY, Math.min(s.y, t.y) - gap)
    const yDown = Math.min(maxY, Math.max(s.y + s.height, t.y + t.height) + gap)
    out.push([top(s), pt(sc.x, yUp), pt(tc.x, yUp), top(t)])
    out.push([bottom(s), pt(sc.x, yDown), pt(tc.x, yDown), bottom(t)])
  }
  return out
}

// Flux vers l'avant : tracés en L ou en Z, en sortant et en entrant par le côté le plus direct.
function forwardCandidates(s, t) {
  const sc = center(s)
  const tc = center(t)
  const down = tc.y > sc.y
  const sv = pt(sc.x, down ? s.y + s.height : s.y)
  const tv = pt(tc.x, down ? t.y : t.y + t.height)
  const sh = pt(s.x + s.width, sc.y)
  const th = pt(t.x, tc.y)
  const ym = Math.round(((down ? s.y + s.height : s.y) + (down ? t.y : t.y + t.height)) / 2)
  const xm = Math.round((s.x + s.width + t.x) / 2)
  return [
    [sv, pt(sc.x, tc.y), th],
    [sh, pt(tc.x, sc.y), tv],
    [sv, pt(sc.x, ym), pt(tc.x, ym), tv],
    [sh, pt(xm, sc.y), pt(xm, tc.y), th],
  ]
}

// Un autre flux, sans source ni cible commune, longe-t-il celui-ci ? (Les faisceaux qui partent
// d'une même passerelle ou arrivent à une même fusion sont l'usage : on n'y touche pas.)
function runsAlongStranger(edge, edges) {
  return edges.some((o) => o !== edge && o.source !== edge.source && o.target !== edge.target &&
    segments(edge.points).some((sg) => segments(o.points).some((og) => overlap(sg, og) > 3)))
}

function poolOf(bounds, pools) {
  return pools.find((p) => rectsOverlap(p, bounds)) || null
}

export function tidyRoutes(definitions) {
  const plane = definitions.diagrams?.[0]?.plane
  if (!plane) return { rerouted: 0, labels: 0 }
  const nodes = new Map()
  const labelled = []
  const pools = []
  const edges = []
  for (const di of plane.planeElement || []) {
    const bo = di.bpmnElement
    if (!bo) continue
    if (di.$type === 'bpmndi:BPMNShape' && di.bounds) {
      if (bo.$type === 'bpmn:Participant') pools.push(di.bounds)
      if (CONTAINERS.has(bo.$type) && di.isExpanded !== false) continue
      nodes.set(bo.id, di.bounds)
      if (di.label?.bounds && (/Gateway$/.test(bo.$type) || /Event$/.test(bo.$type))) labelled.push(di)
    } else if (di.$type === 'bpmndi:BPMNEdge' && di.waypoint?.length >= 2) {
      edges.push({ di, id: bo.id, type: bo.$type, source: bo.sourceRef?.id, target: bo.targetRef?.id, points: di.waypoint.map((w) => pt(w.x, w.y)) })
    }
  }
  const ctx = { nodes, edges }
  let rerouted = 0
  for (const edge of edges) {
    if (edge.type !== 'bpmn:SequenceFlow') continue
    const s = nodes.get(edge.source)
    const t = nodes.get(edge.target)
    if (!s || !t) continue
    const backward = center(t).x < center(s).x - 1
    if (!backward && !(center(t).x > s.x + s.width && runsAlongStranger(edge, edges))) continue
    const current = score(edge.points, edge, ctx)
    if (current < 1) continue
    let best = null
    for (const points of backward ? candidates(s, t, poolOf(s, pools)) : forwardCandidates(s, t)) {
      const value = score(points, edge, ctx)
      if (!best || value < best.value) best = { points, value }
    }
    if (best && best.value < current - 0.5) {
      edge.points = best.points
      edge.di.waypoint = best.points.map((p) => edge.di.$model.create('dc:Point', p))
      rerouted++
    }
  }
  // Libellés posés sur un flux : on essaie au-dessus, au-dessous, puis en diagonale.
  let labels = 0
  const allSegs = edges.flatMap((e) => segments(e.points))
  const placed = labelled.map((di) => di.label.bounds)
  for (const di of labelled) {
    const lb = di.label.bounds
    const rect = { x: lb.x, y: lb.y, width: lb.width, height: lb.height }
    const hit = (r) => allSegs.some((s) => hitsRect(s, { x: r.x - 3, y: r.y - 3, width: r.width + 6, height: r.height + 6 })) ||
      [...nodes.values()].some((n) => n !== di.bounds && rectsOverlap(n, r)) ||
      placed.some((p) => p !== lb && rectsOverlap(p, r))
    if (!hit(rect)) continue
    const b = di.bounds
    const cx = b.x + b.width / 2
    const options = [
      { x: cx - rect.width / 2, y: b.y - rect.height - 6 },
      { x: cx - rect.width / 2, y: b.y + b.height + 6 },
      { x: b.x + b.width + 4, y: b.y - rect.height - 2 },
      { x: b.x - rect.width - 4, y: b.y - rect.height - 2 },
      { x: b.x + b.width + 4, y: b.y + b.height + 2 },
      { x: b.x - rect.width - 4, y: b.y + b.height + 2 },
    ].map((o) => ({ ...rect, x: Math.round(o.x), y: Math.round(o.y) }))
    const free = options.find((o) => !hit(o))
    if (free) {
      lb.x = free.x
      lb.y = free.y
      labels++
    }
  }
  return { rerouted, labels }
}
