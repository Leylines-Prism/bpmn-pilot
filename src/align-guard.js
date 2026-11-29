// Garde-fous du menu « Aligner les éléments » (sélection multiple).
//
// bpmn-js aligne et répartit sans regarder où finissent les formes. Trois cas
// abîment le diagramme :
// - deux couloirs alignés en haut, au milieu ou en bas se superposent et laissent
//   un trou dans leur participant ;
// - une forme alignée sur une forme d'un autre participant ou hors de son
//   sous-processus en sort : son conteneur s'agrandit pour la suivre et vient
//   recouvrir le voisin ;
// - des formes posées en rangée et alignées sur l'autre axe s'empilent les unes
//   sur les autres, et la répartition ne sait plus les séparer.
//
// Les couloirs sont donc retirés de l'alignement, comme bpmn-js le fait déjà pour
// la répartition. Chaque option du menu est essayée à blanc, sur des copies des
// formes, avec le code même de bpmn-js : celles qui feraient sortir une forme de
// son conteneur, ou qui empileraient des formes, restent visibles mais grisées,
// avec la raison dans l'infobulle.

import RuleProvider from 'diagram-js/lib/features/rules/RuleProvider.js'
import AlignElementsHandler from 'diagram-js/lib/features/modeling/cmd/AlignElementsHandler.js'
import DistributeElementsHandler from 'diagram-js/lib/features/modeling/cmd/DistributeElementsHandler.js'
import { getParents } from 'diagram-js/lib/util/Elements.js'
import { is } from 'bpmn-js/lib/util/ModelUtil.js'
import { T } from './i18n/lang.js'
import { intersects } from './overlap.js'

const ALIGNMENTS = ['left', 'center', 'right', 'top', 'middle', 'bottom']
const SORTING = {
  left: (e) => e.x,
  center: (e) => e.x + e.width / 2,
  right: (e) => e.x + e.width,
  top: (e) => e.y,
  middle: (e) => e.y + e.height / 2,
  bottom: (e) => e.y + e.height,
}
// Bandeau du nom d'un participant ou d'un couloir.
const HEADER = 30

// Formes que l'on peut aligner : comme bpmn-js, sans les couloirs.
export function alignable(elements) {
  const shapes = elements.filter((e) => !(e.waypoints || e.host || e.labelTarget || is(e, 'bpmn:Lane')))
  return getParents(shapes)
}

// Comme isHorizontal et isExpanded de bpmn-js, lus sur la DI de la forme.
const isHorizontal = (shape) => shape.di?.isHorizontal !== false
const isExpanded = (shape) => !!shape.di?.isExpanded

// Zone utile du conteneur de la forme, ou null si elle peut aller où elle veut.
function innerBox(parent) {
  if (!parent || parent.waypoints) return null
  if (is(parent, 'bpmn:Participant')) {
    const box = { x: parent.x, y: parent.y, width: parent.width, height: parent.height }
    if (isHorizontal(parent)) { box.x += HEADER; box.width -= HEADER } else { box.y += HEADER; box.height -= HEADER }
    return box
  }
  if (is(parent, 'bpmn:SubProcess') && isExpanded(parent)) return { x: parent.x, y: parent.y, width: parent.width, height: parent.height }
  return null
}

const inside = (b, box) => b.x >= box.x && b.y >= box.y && b.x + b.width <= box.x + box.width && b.y + b.height <= box.y + box.height
// Même règle que le contrôle de lisibilité (« les formes se chevauchent ») : un contact ou un
// pixel de débord ne compte pas, un groupe encadre les formes sans les chevaucher.
const box = (s) => ({ x: s.x, y: s.y, w: s.width, h: s.height })
const isGroup = (s) => is(s.original || s, 'bpmn:Group')
const meet = (a, b) => !isGroup(a) && !isGroup(b) && intersects(box(a), box(b))

// Exécute le traitement de bpmn-js sur des copies : rien ne bouge dans le diagramme.
function dryRun(shapes, run) {
  const copies = new Map(shapes.map((s) => [s, { x: s.x, y: s.y, width: s.width, height: s.height, parent: s.parent, original: s }]))
  const fakeModeling = {
    moveElements(elements, delta) {
      for (const e of elements) { e.x += delta.x || 0; e.y += delta.y || 0 }
    },
  }
  run(fakeModeling, (s) => copies.get(s))
  return [...copies.values()]
}

// Raison de griser une option, ou null si elle est sans danger.
export function alignProblem(before, after) {
  for (const c of after) {
    const box = innerBox(c.parent)
    if (box && inside(c.original, box) && !inside(c, box)) {
      return T('an element would leave its pool or sub-process', 'un élément sortirait de son participant ou de son sous-processus')
    }
  }
  for (let i = 0; i < after.length; i++) {
    for (let j = i + 1; j < after.length; j++) {
      if (meet(after[i], after[j]) && !meet(before[i], before[j])) {
        return T('elements would be stacked on top of each other', 'des éléments seraient empilés les uns sur les autres')
      }
    }
  }
  return null
}

export function simulateAlign(alignElements, shapes, type) {
  const sorted = [...shapes].sort((a, b) => SORTING[type](a) - SORTING[type](b))
  const alignment = alignElements._alignmentPosition(type, sorted)
  const after = dryRun(sorted, (modeling, copy) => {
    AlignElementsHandler.prototype.preExecute.call({ _modeling: modeling }, { elements: sorted.map(copy), alignment })
  })
  return { before: sorted, after }
}

export function simulateDistribute(distributeElements, shapes, orientation) {
  distributeElements._setOrientation(orientation)
  const filtered = distributeElements._filterElements(shapes)
  const groups = distributeElements._createGroups(filtered)
  const flat = groups.flatMap((g) => g.elements)
  if (groups.length <= 2) return { before: flat, after: dryRun(flat, () => {}) }
  const after = dryRun(flat, (modeling, copy) => {
    const copiedGroups = groups.map((g) => ({ elements: g.elements.map(copy), range: { ...g.range } }))
    DistributeElementsHandler.prototype.preExecute.call({ _modeling: modeling }, {
      groups: copiedGroups, axis: distributeElements._axis, dimension: distributeElements._dimension,
    })
  })
  return { before: flat, after }
}

function AlignLaneRule(eventBus) {
  RuleProvider.call(this, eventBus)
}
AlignLaneRule.prototype = Object.create(RuleProvider.prototype)
AlignLaneRule.$inject = ['eventBus']
AlignLaneRule.prototype.init = function () {
  // Priorité plus haute que la règle de bpmn-js, qui garde les couloirs.
  this.addRule('elements.align', 1500, ({ elements }) => {
    const shapes = alignable(elements)
    return shapes.length < 2 ? false : shapes
  })
}

function AlignGuardMenu(popupMenu, alignElements, distributeElements) {
  this._align = alignElements
  this._distribute = distributeElements
  // Après les fournisseurs de bpmn-js (priorité 1000), pour retoucher leurs entrées.
  popupMenu.registerProvider('align-elements', 500, this)
}
AlignGuardMenu.$inject = ['popupMenu', 'alignElements', 'distributeElements']

AlignGuardMenu.prototype.getPopupMenuEntries = function (target) {
  return (entries) => {
    const shapes = alignable(target)
    const result = { ...entries }
    for (const [id, entry] of Object.entries(entries)) {
      let check = null
      try {
        const align = /^align-elements-(\w+)$/.exec(id)
        const distribute = /^distribute-elements-(horizontal|vertical)$/.exec(id)
        if (align && ALIGNMENTS.includes(align[1])) check = simulateAlign(this._align, shapes, align[1])
        else if (distribute) check = simulateDistribute(this._distribute, target, distribute[1])
      } catch {
        check = null
      }
      const reason = check && alignProblem(check.before, check.after)
      if (reason) result[id] = { ...entry, disabled: true, title: `${entry.title} (${T('unavailable: ', 'indisponible : ')}${reason})` }
    }
    return result
  }
}

export const AlignGuardModule = {
  __init__: ['alignLaneRule', 'alignGuardMenu'],
  alignLaneRule: ['type', AlignLaneRule],
  alignGuardMenu: ['type', AlignGuardMenu],
}
