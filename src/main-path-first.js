// Avant la mise en page automatique : bpmn-auto-layout prolonge en ligne droite le premier flux
// sortant d'une passerelle (le flux par défaut, sinon le premier dans l'ordre du fichier) et
// descend les autres. Un rejet ou une fin négative modélisés en premier partaient donc tout droit
// et repoussaient le chemin principal en dessous. On remet en tête, pour chaque passerelle qui
// sépare des flux, celui qui mène au plus grand nombre d'éléments : le chemin principal reste sur
// la ligne et les branches courtes (rejet, abandon) passent dessous. Seul l'ordre des flux dans
// le fichier change, pas le modèle.

const isGateway = (el) => typeof el?.$instanceOf === 'function' && el.$instanceOf('bpmn:Gateway')
const isFlow = (el) => el?.$type === 'bpmn:SequenceFlow'

// Éléments atteignables depuis start sans repasser par la passerelle (count), et retour possible
// à la passerelle (loops : boucle de reprise, qui ne doit pas passer devant). next : flux sortants
// de chaque élément, relevés sur les flux eux-mêmes (un fichier peut omettre les listes outgoing).
function reachable(start, gateway, next) {
  const seen = new Set([gateway])
  const stack = [start]
  let count = 0
  let loops = false
  while (stack.length) {
    const node = stack.pop()
    if (node === gateway) loops = true
    if (!node || seen.has(node)) continue
    seen.add(node)
    count++
    for (const flow of next.get(node) || []) stack.push(flow.targetRef)
  }
  return { count, loops }
}

function reorderContainer(container) {
  const elements = container.flowElements
  if (!elements?.length) return 0
  let changed = 0
  // Positions des flux de chaque passerelle qui sépare, dans l'ordre du fichier.
  const bySource = new Map()
  const next = new Map()
  for (const el of elements) {
    if (!isFlow(el)) continue
    if (!next.has(el.sourceRef)) next.set(el.sourceRef, [])
    next.get(el.sourceRef).push(el)
  }
  elements.forEach((el, index) => {
    if (!isFlow(el) || !isGateway(el.sourceRef)) return
    if (!bySource.has(el.sourceRef)) bySource.set(el.sourceRef, [])
    bySource.get(el.sourceRef).push(index)
  })
  for (const [gateway, slots] of bySource) {
    if (slots.length < 2 || gateway.default) continue
    const flows = slots.map((i) => elements[i])
    const sorted = flows
      .map((flow, order) => ({ flow, order, ...reachable(flow.targetRef, gateway, next) }))
      .sort((a, b) => a.loops - b.loops || b.count - a.count || a.order - b.order)
      .map((x) => x.flow)
    if (sorted.every((flow, i) => flow === flows[i])) continue
    slots.forEach((slot, i) => { elements[slot] = sorted[i] })
    // bpmn-auto-layout lit aussi l'ordre de la liste outgoing de la passerelle.
    const outgoing = gateway.outgoing
    if (outgoing?.length === sorted.length && sorted.every((f) => outgoing.includes(f))) outgoing.splice(0, outgoing.length, ...sorted)
    changed++
  }
  for (const el of elements) if (el.flowElements) changed += reorderContainer(el)
  return changed
}

// Réordonne sur place les flux des processus et sous-processus d'un bpmn:Definitions.
// Renvoie le nombre de passerelles dont l'ordre a changé.
export function orderMainPathFirst(definitions) {
  let changed = 0
  for (const root of definitions?.rootElements || []) {
    if (root.$type === 'bpmn:Process') changed += reorderContainer(root)
  }
  return changed
}
