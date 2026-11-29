// Déplacement et zoom au doigt, sur téléphone et tablette.
// bpmn-js ne réagit qu'à la souris : sur un écran tactile, le canevas restait figé et
// la minicarte aussi. Ce module ne lit que les pointeurs de type « touch » : la souris,
// le stylet et le pavé tactile gardent le comportement de bpmn-js.
//   Un doigt qui glisse déplace le canevas, sur le fond comme sur une forme.
//   Deux doigts zooment par pincement, autour du point entre les doigts, et déplacent.
//   Un appui bref reste un clic : il sélectionne une forme, comme avant. Le navigateur
//   n'envoie pas de clic après un glissé.
//   Dans la minicarte, le doigt mène le cadre de vue, comme la souris.
// L'édition au doigt (poser, déplacer, relier des formes) n'est pas prise en charge.

// Mêmes bornes que le zoom de bpmn-js (molette et Ctrl++/−).
const MIN = 0.2
const MAX = 4
// En dessous de ce déplacement, en pixels, un doigt posé reste un appui, pas un glissé.
const SLOP = 8

const clamp = (v) => Math.min(MAX, Math.max(MIN, v))

export function setupTouchNavigation(modeler) {
  const canvas = modeler.get('canvas')
  const container = canvas.getContainer()
  // Le navigateur ne doit ni faire défiler ni zoomer la page sous les doigts.
  container.style.touchAction = 'none'

  const touches = new Map()
  let gesture = null

  const local = (e) => {
    const r = container.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const pair = () => {
    const [a, b] = [...touches.values()]
    return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) || 1 }
  }

  function start() {
    if (touches.size === 1) {
      const p = [...touches.values()][0]
      gesture = { type: 'pan', from: p, last: p, moving: false }
    } else if (touches.size === 2) {
      const { mid, dist } = pair()
      gesture = { type: 'pinch', mid, dist, zoom: canvas.zoom() }
    } else {
      gesture = null
    }
  }

  container.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || inMinimap(e.target) || inScrollingPalette(e.target)) return
    touches.set(e.pointerId, local(e))
    start()
  }, true)

  container.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch' || !touches.has(e.pointerId) || !gesture) return
    touches.set(e.pointerId, local(e))
    if (gesture.type === 'pan') {
      const p = touches.get(e.pointerId)
      if (!gesture.moving && Math.hypot(p.x - gesture.from.x, p.y - gesture.from.y) < SLOP) return
      gesture.moving = true
      canvas.scroll({ dx: p.x - gesture.last.x, dy: p.y - gesture.last.y })
      gesture.last = p
    } else if (gesture.type === 'pinch' && touches.size === 2) {
      const { mid, dist } = pair()
      canvas.zoom(clamp(gesture.zoom * dist / gesture.dist), mid)
      canvas.scroll({ dx: mid.x - gesture.mid.x, dy: mid.y - gesture.mid.y })
      gesture.mid = mid
    }
    e.preventDefault()
  }, true)

  const end = (e) => {
    if (e.pointerType !== 'touch' || !touches.has(e.pointerId)) return
    const moved = gesture && (gesture.type === 'pinch' || gesture.moving)
    touches.delete(e.pointerId)
    // Le doigt qui reste après un pincement reprend un déplacement, sans saut.
    start()
    if (gesture && moved) gesture.moving = true
  }
  container.addEventListener('pointerup', end, true)
  container.addEventListener('pointercancel', end, true)

  setupMinimapTouch(container)
}

const inMinimap = (el) => !!el?.closest?.('.djs-minimap')
// Palette limitée en hauteur (src/palette-fit.js) : le doigt la fait défiler, pas le canevas.
const inScrollingPalette = (el) => !!el?.closest?.('.djs-palette.bpmn-pilot-palette-scroll')

// La minicarte écoute mousedown, puis mousemove et mouseup sur le document. Un doigt
// n'envoie ces événements qu'après un appui bref, jamais pendant un glissé : on les
// rejoue à partir des événements de pointeur, pour reprendre toute sa logique.
function setupMinimapTouch(container) {
  const minimap = container.querySelector('.djs-minimap')
  if (!minimap) return
  minimap.style.touchAction = 'none'
  let active = null

  const mouse = (type, target, e) => target.dispatchEvent(new MouseEvent(type, {
    bubbles: true, cancelable: true, view: window, button: 0, buttons: type === 'mouseup' ? 0 : 1,
    clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY
  }))

  minimap.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || active !== null || e.target.closest('.toggle')) return
    active = e.pointerId
    mouse('mousedown', e.target, e)
    e.preventDefault()
  })
  document.addEventListener('pointermove', (e) => {
    if (e.pointerId !== active) return
    mouse('mousemove', document, e)
    e.preventDefault()
  })
  const end = (e) => {
    if (e.pointerId !== active) return
    active = null
    mouse('mouseup', document, e)
  }
  document.addEventListener('pointerup', end)
  document.addEventListener('pointercancel', end)
}
