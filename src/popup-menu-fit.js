// Hauteur des menus surgissants (Créer un élément, Remplacer, Ajouter…) selon l'écran.
// diagram-js limite leur liste à 280 px, quelle que soit la hauteur de la fenêtre : sur un
// grand écran, il fallait faire défiler une liste qui aurait tenu en entier. Ici, la liste
// prend la hauteur dont elle a besoin, dans la limite du canevas (12 px de marge en haut et en
// bas), sans descendre sous les 280 px d'origine. Le menu est ensuite placé dans le canevas :
// s'il dépasse en bas, il remonte, sans passer sur la barre d'outils.
// diagram-js recalcule la place du menu à chaque rendu (_ensureVisible) : le réglage se fait
// donc là, à chaque fois. Les menus qui fixent leur propre hauteur (Texte, profils de
// palette…) ne changent pas.

const MARGIN = 12
const DEFAULT = 280 // max-height de .djs-popup-results dans diagram-js

// Donne sa hauteur à la liste. Renvoie faux si ce menu a sa propre hauteur.
function sizeResults(popup, bounds) {
  const results = popup.querySelector('.djs-popup-results')
  if (!results) return false
  results.style.maxHeight = ''
  if (parseFloat(getComputedStyle(results).maxHeight) !== DEFAULT) return false
  // Le menu suit le zoom du canevas (transform: scale) : mesures en pixels du menu.
  const scale = popup.getBoundingClientRect().height / popup.offsetHeight || 1
  const chrome = popup.offsetHeight - results.clientHeight
  const room = (bounds.height - 2 * MARGIN) / scale - chrome
  results.style.maxHeight = `${Math.max(DEFAULT, Math.min(results.scrollHeight, room))}px`
  return true
}

export default function PopupMenuFit(popupMenu, canvas) {
  const original = popupMenu._ensureVisible.bind(popupMenu)
  popupMenu._ensureVisible = function (popup, position) {
    const bounds = canvas.getContainer().getBoundingClientRect()
    const sized = bounds.height > 0 && sizeResults(popup, bounds)
    const placed = original(popup, position)
    if (!sized) return placed
    const height = popup.getBoundingClientRect().height
    const y = Math.max(bounds.top + MARGIN, Math.min(placed.y, bounds.bottom - MARGIN - height))
    return { ...placed, y }
  }
}
PopupMenuFit.$inject = ['popupMenu', 'canvas']

export const PopupMenuFitModule = {
  __init__: ['popupMenuFit'],
  popupMenuFit: ['type', PopupMenuFit],
}
