// Compteur de révision du diagramme ouvert. Il augmente à chaque changement de l'historique de
// bpmn-js (geste à la main, outil d'un agent, Annuler, Rétablir) et à chaque rechargement du
// diagramme (mise en page, import). Un agent le lit avec get_shapes, puis le renvoie en
// baseRevision : si le diagramme a changé entre-temps, l'appel est refusé sans rien modifier.
export function trackRevision(modeler) {
  let value = 0
  const eventBus = modeler.get('eventBus')
  eventBus.on('commandStack.changed', () => { value++ })
  eventBus.on('import.done', () => { value++ })
  return {
    get value() { return value },
    // Lève une erreur claire si baseRevision n'est plus la révision courante.
    check(baseRevision) {
      if (baseRevision === undefined || baseRevision === null) return
      if (baseRevision !== value) {
        throw new Error(`Stale revision: the diagram changed since revision ${baseRevision} (now ${value}). Nothing was modified. Call get_shapes again, then retry with baseRevision ${value}.`)
      }
    },
  }
}
