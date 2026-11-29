// Les formes du logigramme se redimensionnent, toutes et dans tous les sens.
// bpmn-js ne laisse redimensionner que les sous-processus déployés, les bassins, les couloirs,
// les groupes et les annotations (en largeur seulement) : une étape, une décision ou un début
// de logigramme gardait sa taille de création. Le dessin (./renderer.js) suit déjà la taille
// de l'élément, et le texte se recoupe dans la forme. Les éléments BPMN ordinaires gardent
// les règles de bpmn-js.

import RuleProvider from 'diagram-js/lib/features/rules/RuleProvider.js'
import { flowchartShape as shapeOf } from './renderer.js'

// Forme du logigramme d'un élément, jamais de son libellé.
const flowchartShape = (element) => (element && element.type !== 'label' ? shapeOf(element) : null)

// Taille minimale, assez pour lire la forme et un mot.
const MIN = { decision: { width: 60, height: 40 }, text: { width: 50, height: 20 } }
const DEFAULT_MIN = { width: 40, height: 30 }
const minOf = (shape) => MIN[shape] || DEFAULT_MIN

export default function FlowchartResize(eventBus) {
  RuleProvider.call(this, eventBus)
  // Après ResizeBehavior de bpmn-js (1500), qui pose ses propres minimums.
  eventBus.on('resize.start', 1400, (event) => {
    const shape = flowchartShape(event.context?.shape)
    if (shape) event.context.minDimensions = minOf(shape)
  })
}
FlowchartResize.prototype = Object.create(RuleProvider.prototype)
FlowchartResize.$inject = ['eventBus']
FlowchartResize.prototype.init = function () {
  // Avant BpmnRules (1000).
  this.addRule('shape.resize', 1500, ({ shape, newBounds }) => {
    const kind = flowchartShape(shape)
    if (!kind) return undefined
    if (!newBounds) return true
    const min = minOf(kind)
    return newBounds.width >= min.width && newBounds.height >= min.height
  })
}

export const FlowchartResizeModule = {
  __init__: ['flowchartResize'],
  flowchartResize: ['type', FlowchartResize],
}
