// La palette ne passe jamais sous les boutons du coin bas gauche du canevas (Votre avis,
// Confidentialité, version).
// diagram-js passe la palette sur deux colonnes d'après une estimation (46 px par entrée,
// marges de son thème par défaut) et la hauteur du canevas entier. Ici, la décision se prend
// sur la hauteur réelle de la palette en une colonne et sur la place libre entre son haut et
// le coin bas gauche. Si même deux colonnes ne tiennent pas (fenêtre très basse), la palette
// est limitée à cette place et défile.

const GAP = 10 // écart minimal entre le bas de la palette et les boutons du coin
const SCROLL_CLS = 'bpmn-pilot-palette-scroll'

export default function PaletteFit(palette, canvas, eventBus) {
  const container = canvas.getContainer()

  // Place libre sous le haut de la palette, jusqu'au coin bas gauche ou, sans lui, jusqu'au
  // bas du canevas moins la marge d'origine de diagram-js.
  function available(el) {
    const top = el.getBoundingClientRect().top
    const corner = document.getElementById('canvas-corner')
    const cr = corner && corner.offsetParent ? corner.getBoundingClientRect() : null
    const limit = cr && cr.height ? cr.top - GAP : container.getBoundingClientRect().bottom - 20
    return Math.max(0, Math.floor(limit - top))
  }

  // Hauteur naturelle de la palette, sans plafond ni défilement, en une colonne ou en deux.
  function naturalHeight(el, twoColumn) {
    const had = el.classList.contains('two-column')
    const prev = el.style.maxHeight
    el.style.maxHeight = ''
    el.classList.toggle('two-column', twoColumn)
    const h = el.offsetHeight
    el.classList.toggle('two-column', had)
    el.style.maxHeight = prev
    return h
  }

  const original = palette._needsCollapse.bind(palette)
  palette._needsCollapse = function (availableHeight, entries) {
    const el = palette._container
    if (!el || !el.isConnected || !el.offsetParent) return original(availableHeight, entries)
    return naturalHeight(el, false) > available(el)
  }

  // Après chaque mise en page : plafond et défilement seulement quand deux colonnes débordent
  // encore. La barre de défilement s'ajoute à la largeur pour ne pas faire tomber une colonne.
  function clamp() {
    const el = palette._container
    if (!el || !el.offsetParent) return
    el.classList.remove(SCROLL_CLS)
    el.style.maxHeight = ''
    el.style.width = ''
    if (!palette.isOpen()) return
    const room = available(el)
    if (el.offsetHeight <= room) return
    el.classList.add(SCROLL_CLS)
    el.style.maxHeight = `${room}px`
    const cs = getComputedStyle(el)
    const bar = el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth)
    if (bar > 0) el.style.width = `${el.offsetWidth + bar}px`
  }
  eventBus.on('palette.changed', () => { watch(); clamp(); guardWheel() })

  // diagram-js déplace ou zoome le canevas à la molette sur tout son conteneur, palette
  // comprise. Quand la palette défile, la molette au-dessus d'elle la fait défiler, elle.
  let guarded = null
  function guardWheel() {
    const el = palette._container
    if (!el || el === guarded) return
    guarded = el
    el.addEventListener('wheel', (event) => {
      if (el.classList.contains(SCROLL_CLS) && !event.ctrlKey && !event.metaKey) event.stopPropagation()
    })
  }

  // Le canevas peut garder sa taille alors que la place change : barre d'outils du haut qui
  // passe sur deux lignes, coin bas gauche qui se resserre ou se remplit.
  const relayout = () => { if (palette._container) palette._layoutChanged() }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(relayout) : null
  const watched = new Set()
  function watch() {
    if (!ro) return
    for (const node of [container, document.getElementById('canvas-corner'), document.getElementById('canvas-tools')]) {
      if (node && !watched.has(node)) { watched.add(node); ro.observe(node) }
    }
  }
  if (ro) eventBus.on('diagram.destroy', () => ro.disconnect())
  window.addEventListener('resize', relayout)
  eventBus.on('diagram.destroy', () => window.removeEventListener('resize', relayout))
}
PaletteFit.$inject = ['palette', 'canvas', 'eventBus']

export const PaletteFitModule = {
  __init__: ['paletteFit'],
  paletteFit: ['type', PaletteFit],
}
