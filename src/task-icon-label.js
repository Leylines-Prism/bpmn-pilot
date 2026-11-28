// Tâches à icône (utilisateur, service, manuelle…) : un libellé de trois lignes ou plus remonte
// jusqu'à l'icône du coin haut gauche et la chevauche. On redessine alors le texte plus bas,
// sous l'icône. Les libellés courts ne bougent pas.
import { is } from 'bpmn-js/lib/util/ModelUtil'

const ICON_TASKS = ['bpmn:UserTask', 'bpmn:ServiceTask', 'bpmn:ManualTask', 'bpmn:SendTask', 'bpmn:ReceiveTask', 'bpmn:ScriptTask', 'bpmn:BusinessRuleTask']
// Bas de l'icône, depuis le haut de la tâche (les icônes de bpmn-js tiennent dans 5 à 25 px).
const ICON_BOTTOM = 25
const PADDING = 7

export function hasTaskIcon(element) {
  return !element.labelTarget && ICON_TASKS.some((type) => is(element, type))
}

// Haut de la première ligne : sa ligne de base moins la hauteur des capitales.
function firstLineTop(text) {
  const line = text.querySelector('tspan')
  if (!line) return Infinity
  const size = parseFloat(text.getAttribute('font-size') || text.style?.fontSize) || 12
  return parseFloat(line.getAttribute('y')) - size * 0.8
}

function TaskIconLabel(eventBus, textRenderer) {
  let task = null
  const createText = textRenderer.createText.bind(textRenderer)
  textRenderer.createText = (label, options = {}) => {
    const box = options.box
    const target = task
    if (!target || !box || box.width !== target.width || box.height !== target.height) return createText(label, options)
    task = null
    const text = createText(label, options)
    const top = firstLineTop(text)
    if (top >= ICON_BOTTOM) return text
    // « middle » ignore la marge du haut : on aligne en haut, sous l'icône, sans sortir de la
    // tâche par le bas (un texte très long garde un léger chevauchement plutôt que de déborder).
    const height = box.height - 2 * top
    const start = Math.max(top, Math.min(ICON_BOTTOM, box.height - height - 4))
    return createText(label, { ...options, align: 'center-top', padding: { top: start, left: PADDING, right: PADDING, bottom: 0 } })
  }
  // Avant tout dessin (y compris celui du style de texte, priorité 1500) : retient la tâche.
  eventBus.on('render.shape', 1600, (event, context) => {
    task = hasTaskIcon(context.element) ? context.element : null
  })
}
TaskIconLabel.$inject = ['eventBus', 'textRenderer']

export const TaskIconLabelModule = {
  __init__: ['taskIconLabel'],
  taskIconLabel: ['type', TaskIconLabel],
}
