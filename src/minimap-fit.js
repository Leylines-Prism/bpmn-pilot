// Mini-carte centrée sur la vue en cours.
// diagram-js-minimap cadre la mini-carte sur le diagramme et la zone visible, mais la cale en
// haut à gauche dès que le diagramme est plus petit que la zone visible : à l'ouverture, le
// rectangle de la vue apparaissait décalé dans un coin. Ici, la mini-carte est centrée sur le
// centre de la vue, avec assez de champ pour montrer toute la vue et tout le diagramme.
// Le cadre est recentré à l'ouverture, au chargement d'un diagramme, au redimensionnement et
// à chaque changement de zoom, puis gardé tant que la vue et le diagramme y tiennent.
// La bibliothèque lit canvas.viewbox() dans _update : pendant cet appel seulement, inner et
// outer valent le cadre voulu, et le rectangle de la vue garde les vraies coordonnées.

export function centeredBox(viewbox) {
  const inner = viewbox.inner || viewbox
  const cx = viewbox.x + viewbox.width / 2
  const cy = viewbox.y + viewbox.height / 2
  const hx = Math.max(viewbox.width / 2, cx - inner.x, inner.x + inner.width - cx)
  const hy = Math.max(viewbox.height / 2, cy - inner.y, inner.y + inner.height - cy)
  return { x: cx - hx, y: cy - hy, width: 2 * hx, height: 2 * hy }
}

function contains(outer, box) {
  return box.x >= outer.x && box.y >= outer.y
    && box.x + box.width <= outer.x + outer.width
    && box.y + box.height <= outer.y + outer.height
}

function union(a, b) {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x, y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  }
}

export default function MinimapFit(minimap, canvas, eventBus) {
  const update = minimap._update
  if (typeof update !== 'function') return
  // Cadre gardé entre deux mises à jour : la mini-carte ne bouge pas à chaque défilement, et
  // le glisser du rectangle de la vue (qui convertit la souris avec ce cadre) reste stable.
  let frame = null
  let scale = null
  const recenter = () => { frame = null }
  eventBus.on(['import.done', 'canvas.resized'], recenter)
  const open = minimap.open
  minimap.open = function () {
    recenter()
    return open.apply(this, arguments)
  }

  function frameFor(viewbox) {
    const view = { x: viewbox.x, y: viewbox.y, width: viewbox.width, height: viewbox.height }
    const inner = viewbox.inner
    const dragging = frame && minimap._state?.isDragging
    // Un changement de zoom recentre la mini-carte sur la nouvelle vue.
    const zoomed = !dragging && scale !== null && Math.abs(viewbox.scale - scale) > 1e-6
    scale = viewbox.scale
    const fits = frame && !zoomed && contains(frame, view) && contains(frame, inner)
    if (fits) return frame
    if (dragging) frame = union(frame, union(view, inner))
    else frame = centeredBox(viewbox)
    return frame
  }

  minimap._update = function () {
    const own = Object.prototype.hasOwnProperty.call(canvas, 'viewbox')
    const real = canvas.viewbox
    canvas.viewbox = function () {
      if (arguments.length) return real.apply(canvas, arguments)
      const viewbox = real.call(canvas)
      if (!viewbox || !viewbox.inner || !(viewbox.width > 0) || !(viewbox.height > 0)) return viewbox
      const box = frameFor(viewbox)
      return { ...viewbox, inner: { ...box }, outer: { ...box } }
    }
    try {
      return update.apply(this, arguments)
    } finally {
      if (own) canvas.viewbox = real
      else delete canvas.viewbox
    }
  }
}
MinimapFit.$inject = ['minimap', 'canvas', 'eventBus']

export const MinimapFitModule = {
  __init__: ['minimapFit'],
  minimapFit: ['type', MinimapFit],
}
