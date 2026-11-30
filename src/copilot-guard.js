// Garde du Co-pilote IA : avant un changement qui efface beaucoup (plusieurs éléments supprimés,
// diagramme remplacé, table de décision ou formulaire écrasé), l'éditeur demande l'accord de la
// personne. La règle est appliquée ici, par le code qui exécute les outils, et non par le prompt :
// un diagramme ou une pièce jointe piégés peuvent tromper le modèle, pas cette fenêtre.
//
// Appliquée au chat intégré (dans la page ou par le serveur). Les agents MCP extérieurs n'y passent
// pas : leur client (Claude Code, Claude Desktop…) demande déjà l'accord avant un outil marqué
// destructiveHint, et l'onglet piloté peut être invisible (mode sans écran).
import { T } from './i18n/lang.js'
import { confirmDialog } from './confirm-dialog.js'
import { hasContent } from './replace-confirm.js'

// À partir de combien de formes supprimées dans une même réponse la personne est consultée.
export const REMOVE_CONFIRM_MIN = 3

const guards = new WeakMap() // outils -> contexte { modeler, getForm, decisions }

// Accords et refus de la réponse en cours du Co-pilote, remis à zéro à chaque message envoyé.
let turn = newTurnState()
function newTurnState() {
  return { approved: new Set(), declined: new Set(), removed: new Set() }
}
export function newCopilotTurn() {
  turn = newTurnState()
}

// createTools (src/mcp-bridge.js) déclare ici de quoi juger ses outils.
export function setToolGuard(tools, context) {
  guards.set(tools, context)
}

const SKIP = new Set(['label', 'bpmn:Process', 'bpmn:Collaboration'])
const isShape = (el) => el && !el.waypoints && !el.labelTarget && !SKIP.has(el.type)

// Formes retirées par remove_elements : les éléments eux-mêmes et ce qu'ils contiennent.
function shapesRemoved(elementRegistry, ids) {
  const out = new Map()
  const visit = (el) => {
    if (!el || out.has(el.id)) return
    if (isShape(el)) out.set(el.id, el)
    for (const child of el.children || []) visit(child)
  }
  for (const id of ids) {
    const el = elementRegistry.get(id)
    if (!el) return null // l'outil refusera lui-même l'appel
    visit(el)
  }
  return out
}

const nameOf = (el) => String(el.businessObject?.name || '').replace(/\s+/g, ' ').trim()

function listNames(elements) {
  const names = [...new Set(elements.map(nameOf).filter(Boolean))]
  if (!names.length) return ''
  const shown = names.slice(0, 5).map((n) => `« ${n.length > 60 ? n.slice(0, 57) + '…' : n} »`)
  const more = names.length - shown.length
  return shown.join(', ') + (more > 0 ? T(` and ${more} more`, ` et ${more} autre${more > 1 ? 's' : ''}`) : '')
}

// Ce que l'appel efface, ou null s'il ne demande pas d'accord. key : un accord donné pour
// cette clé vaut pour le reste de la réponse (par exemple une autocorrection qui remplace à nouveau).
export async function riskyAction(context, name, args = {}) {
  const { modeler, getForm, decisions } = context
  const elementRegistry = modeler.get('elementRegistry')
  if (name === 'set_diagram_xml' || name === 'import_mermaid') {
    if (!hasContent(modeler)) return null
    const count = elementRegistry.filter(isShape).length
    return {
      key: 'replace',
      title: T('Let the AI co-pilot replace the whole diagram?', 'Autoriser le Co-pilote IA à remplacer tout le diagramme ?'),
      message: T(
        `The current diagram (${count} element${count > 1 ? 's' : ''}) would give way to a new one. If you allow it, you can still go back afterwards.`,
        `Le diagramme actuel (${count} élément${count > 1 ? 's' : ''}) laisserait la place à un nouveau. Si vous autorisez, vous pourrez revenir en arrière.`,
      ),
    }
  }
  if (name === 'remove_elements') {
    const removed = shapesRemoved(elementRegistry, Array.isArray(args.ids) ? args.ids : [])
    if (!removed) return null
    const total = new Set([...turn.removed, ...removed.keys()])
    if (total.size < REMOVE_CONFIRM_MIN) {
      for (const id of removed.keys()) turn.removed.add(id)
      return null
    }
    const n = removed.size
    const names = listNames([...removed.values()])
    const before = total.size - n
    return {
      key: null,
      ids: [...removed.keys()],
      title: T(`Let the AI co-pilot remove ${n} element${n > 1 ? 's' : ''}?`, `Autoriser le Co-pilote IA à supprimer ${n} élément${n > 1 ? 's' : ''} ?`),
      message:
        (names ? T(`Including ${names}. `, `Dont ${names}. `) : '') +
        (before ? T(`It has already removed ${before} in this reply. `, `Il en a déjà supprimé ${before} dans cette réponse. `) : '') +
        T('If you allow it, you can still go back afterwards.', 'Si vous autorisez, vous pourrez revenir en arrière.'),
    }
  }
  if (name === 'set_decision_table' && args.decisionId && decisions) {
    const summary = await decisions.getSummary()
    const decision = summary?.decisions?.find((d) => d.id === args.decisionId)
    const rules = decision?.rules?.length || 0
    if (!decision || !rules) return null
    const label = decision.name || decision.id
    return {
      key: 'decision:' + decision.id,
      title: T('Let the AI co-pilot overwrite a decision table?', 'Autoriser le Co-pilote IA à écraser une table de décision ?'),
      message: T(
        `The table of the decision « ${label} » (${rules} rule${rules > 1 ? 's' : ''}) would be replaced by a new one.`,
        `La table de la décision « ${label} » (${rules} règle${rules > 1 ? 's' : ''}) serait remplacée par une nouvelle.`,
      ),
    }
  }
  if (name === 'set_task_form' && getForm) {
    const element = elementRegistry.get(args.elementId)
    if (!element || !getForm(element)) return null
    const removing = !args.schema && !(args.fields || []).length && !args.title && !args.intro
    const label = nameOf(element) || element.id
    return {
      key: 'form:' + element.id,
      title: removing
        ? T('Let the AI co-pilot remove a form?', 'Autoriser le Co-pilote IA à supprimer un formulaire ?')
        : T('Let the AI co-pilot replace a form?', 'Autoriser le Co-pilote IA à remplacer un formulaire ?'),
      message: removing
        ? T(`The form of « ${label} » would be removed.`, `Le formulaire de « ${label} » serait supprimé.`)
        : T(`The form of « ${label} » would be replaced by a new one, field by field.`, `Le formulaire de « ${label} » serait remplacé par un nouveau, champ par champ.`),
    }
  }
  return null
}

// Réponse renvoyée au modèle quand la personne refuse : elle reprend la consigne du prompt.
export function declinedMessage(timedOut = false) {
  return timedOut
    ? 'The user did not confirm this change in the editor in time, so nothing was changed. Do not try again in this reply, by this tool or another one. Say what you meant to do and wait for the user.'
    : 'The user declined this change in the editor, so nothing was changed. Do not try again in this reply, by this tool or another one (removing elements one by one, undo, a new XML). Say what you meant to do and wait for the user.'
}

// Erreur d'outil venue d'un refus de la personne (pour le panneau, qui le dit autrement).
export const isDeclined = (error) => /The user (declined|did not confirm) (this|the) change/.test(String(error || ''))

// Vérifie un appel d'outil du Co-pilote avant son exécution. Lève une erreur (renvoyée au modèle
// comme résultat de l'outil) si la personne refuse. options.timeoutMs : sans réponse dans ce délai,
// la fenêtre se ferme et vaut refus (appel venu du serveur, qui n'attend pas indéfiniment).
// options.onWait() : appelé quand la fenêtre s'ouvre.
export async function guardTool(tools, name, args, { timeoutMs = 0, onWait } = {}) {
  const context = guards.get(tools)
  if (!context) return
  const risk = await riskyAction(context, name, args)
  if (!risk) return
  if (risk.key && turn.approved.has(risk.key)) return
  if (turn.declined.has(name)) throw new Error(declinedMessage())
  onWait?.()
  let timer = null
  let timedOut = false
  const answer = confirmDialog({
    title: risk.title,
    message: risk.message,
    confirm: T('Allow', 'Autoriser'),
    cancel: T('Decline', 'Refuser'),
    danger: true,
  })
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      document.getElementById('confirm-dialog')?.close('cancel')
    }, timeoutMs)
  }
  const ok = await answer
  clearTimeout(timer)
  if (!ok) {
    turn.declined.add(name)
    throw new Error(declinedMessage(timedOut))
  }
  if (risk.key) turn.approved.add(risk.key)
  for (const id of risk.ids || []) turn.removed.add(id)
}
