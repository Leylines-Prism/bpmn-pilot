// Le menu contextuel (pad) reste dans le canevas.
// diagram-js le pose toujours à droite de la sélection. Quand la sélection touche le bord droit
// (tout sélectionné après Ajuster, élément collé au panneau Processus), le pad sortait du
// canevas et ses entrées passaient sous le panneau, hors d'atteinte. Ici, s'il ne tient pas à
// droite, il passe à gauche de la sélection ; s'il ne tient pas non plus, il se cale contre le
// bord droit, par-dessus la sélection.

const EDGE = 8 // écart minimal entre le pad et le bord du canevas

export default function ContextPadFit(contextPad, canvas) {
  const original = contextPad._getPosition.bind(contextPad)
  contextPad._getPosition = function (target) {
    const position = original(target)
    const html = contextPad._current?.html
    if (!html || !('left' in position)) return position
    const container = canvas.getContainer()
    const width = html.offsetWidth
    const room = container.clientWidth - EDGE
    if (!width || position.left + width <= room) return position
    // Côté gauche de la sélection, avec le même écart que diagram-js à droite (8 px à 100 %).
    const isConnection = !Array.isArray(target) && !!target.waypoints
    const bounds = isConnection ? null : contextPad._getTargetBounds(target)
    const leftSide = bounds ? bounds.left - container.getBoundingClientRect().left - 8 * canvas.zoom() - width : -1
    return { ...position, left: leftSide >= EDGE ? leftSide : Math.max(EDGE, room - width) }
  }
}
ContextPadFit.$inject = ['contextPad', 'canvas']

export const ContextPadFitModule = {
  __init__: ['contextPadFit'],
  contextPadFit: ['type', ContextPadFit],
}
