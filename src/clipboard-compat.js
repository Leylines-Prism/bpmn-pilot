// Presse-papiers sous Safari (et tout navigateur strict sur le geste de l'utilisateur).
//
// Copier en image (Ctrl+Maj+C) : bpmn-js-copy-as-image attend la fin du rendu PNG avant
// d'appeler navigator.clipboard.write. Safari exige que l'écriture parte pendant le geste :
// passé l'attente, il la refuse (NotAllowedError). On écrit tout de suite un ClipboardItem
// qui reçoit la promesse du PNG, comme le prévoit l'API, et qui marche aussi sous Chrome,
// Edge et Firefox.
//
// Coller une forme : bpmn-js-native-copy-paste relit le presse-papiers du système à chaque
// collage. Quand le navigateur refuse cette lecture (permission refusée, navigation privée,
// page intégrée), le collage ne faisait rien. On garde une copie locale de la dernière forme
// copiée et on la colle à la place.

const LIBRARY_PRIORITY = 2050
const FALLBACK = 'failed to paste from clipboard'

export function setupClipboardCompat(modeler) {
  const eventBus = modeler.get('eventBus')
  const copyPaste = modeler.get('copyPaste')

  // ── Coller : copie locale de secours ──────────────────────────────────────
  let localTree = null
  let lastPaste = null
  eventBus.on('copyPaste.elementsCopied', LIBRARY_PRIORITY + 1, (context) => {
    if (context.hints?.clip !== false) localTree = context.tree
  })
  eventBus.on('copyPaste.pasteElements', LIBRARY_PRIORITY + 1, (context) => {
    lastPaste = context.tree ? null : { element: context.element, point: context.point, hints: context.hints }
  })
  eventBus.on('native-copy-paste:error', ({ message }) => {
    if (message !== FALLBACK || !localTree || !lastPaste) return
    const context = lastPaste
    lastPaste = null
    copyPaste.paste({ ...context, tree: localTree })
  })

  // ── Copier en image ───────────────────────────────────────────────────────
  const editorActions = modeler.get('editorActions', false)
  const renderer = modeler.get('elementsRenderer', false)
  if (!editorActions || !renderer || typeof ClipboardItem !== 'function') return
  try { editorActions.unregister('copySelectionAsImage') } catch { /* action absente */ }
  editorActions.register('copySelectionAsImage', () => {
    const selection = modeler.get('selection')
    if (!selection.get().length) return null
    const png = renderer.renderSelectionAsPNG().then((blob) => blob || Promise.reject(new Error('nothing to copy')))
    return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => png)
  })
}
