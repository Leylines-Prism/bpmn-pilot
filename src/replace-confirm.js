// Confirmation avant qu'un import remplace le diagramme ouvert (Coller du XML, Depuis Mermaid,
// Depuis un tableau, Grille rôles × tâches). L'import vide l'historique : Annuler ne ramène pas
// le diagramme d'avant. Rien n'est demandé quand le canevas est vide.
import { T } from './i18n/lang.js'
import { confirmDialog } from './confirm-dialog.js'

// Renvoyé par onCreate / onImport quand la personne refuse : la fenêtre reste ouverte, sans erreur.
export const REPLACE_CANCELLED = Symbol('replace-cancelled')

const CONTAINERS = new Set(['bpmn:Process', 'bpmn:Collaboration'])

export function hasContent(modeler) {
  return modeler.get('elementRegistry').filter((el) => !el.labelTarget && !CONTAINERS.has(el.type)).length > 0
}

// Renvoie une promesse : true pour remplacer.
export async function confirmReplace(modeler) {
  if (!hasContent(modeler)) return true
  return confirmDialog({
    title: T('Replace the current diagram?', 'Remplacer le diagramme actuel ?'),
    message: T('It will be lost if it has not been saved, and Undo will not bring it back.', 'Il sera perdu s\'il n\'a pas été sauvegardé, et Annuler ne le ramènera pas.'),
    confirm: T('Replace', 'Remplacer'),
  })
}
