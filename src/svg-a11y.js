// SVG exporté lisible par un lecteur d'écran : role="img", un <title> (le nom du diagramme)
// et un <desc> (ce qu'il contient, en une phrase), reliés par aria-labelledby.
// Contrat repris de diagram-design (MIT, cathrynlavery/diagram-design) : le <title> est le
// premier enfant du <svg>, avant tout le reste.

import { escapeXml } from './zip-write.js'
import { T, num } from './i18n/lang.js'

const TITLE_ID = 'bpmn-pilot-title'
const DESC_ID = 'bpmn-pilot-desc'

// svg : texte du SVG ; title, desc : textes simples.
export function accessibleSvg(svg, { title, desc }) {
  const open = String(svg).match(/<svg\b[^>]*>/)
  if (!open) return svg
  let tag = open[0].replace(/\s(role|aria-labelledby)="[^"]*"/g, '')
  tag = tag.replace(/\/?>$/, (end) => ` role="img" aria-labelledby="${TITLE_ID} ${DESC_ID}"${end}`)
  const inner = `<title id="${TITLE_ID}">${escapeXml(title)}</title><desc id="${DESC_ID}">${escapeXml(desc)}</desc>`
  const at = open.index + open[0].length
  return svg.slice(0, open.index) + tag + inner + svg.slice(at)
}

// Pluriel : « 0 gateways » en anglais, « 0 passerelle » en français.
const plural = (n, en, fr) => `${num(n)} ${T(n === 1 ? en : `${en}s`, n > 1 ? `${fr}s` : fr)}`

// Phrase qui décrit le niveau affiché : compte les tâches, passerelles et événements.
export function describeLevel(counts) {
  const parts = [plural(counts.activities, 'task', 'tâche'), plural(counts.gateways, 'gateway', 'passerelle'), plural(counts.events, 'event', 'événement')]
  const list = T(`${parts[0]}, ${parts[1]} and ${parts[2]}`, `${parts[0]}, ${parts[1]} et ${parts[2]}`)
  return counts.pools > 1
    ? T(`BPMN diagram of ${num(counts.pools)} pools, with ${list}.`, `Diagramme BPMN de ${num(counts.pools)} participants, avec ${list}.`)
    : T(`BPMN process diagram with ${list}.`, `Diagramme de processus BPMN avec ${list}.`)
}

// Comptes du niveau affiché dans l'éditeur.
export function levelCounts(modeler) {
  const canvas = modeler.get('canvas')
  const root = canvas.getRootElement()
  const counts = { activities: 0, gateways: 0, events: 0, pools: 0 }
  for (const el of modeler.get('elementRegistry').getAll()) {
    if (el.type === 'label' || el === root || canvas.findRoot(el) !== root) continue
    const bo = el.businessObject
    if (bo?.$instanceOf?.('bpmn:Activity')) counts.activities++
    else if (bo?.$instanceOf?.('bpmn:Gateway')) counts.gateways++
    else if (bo?.$instanceOf?.('bpmn:Event')) counts.events++
    else if (bo?.$instanceOf?.('bpmn:Participant')) counts.pools++
  }
  return counts
}

// Ajoute au SVG du niveau affiché (svg, tiré de saveSVG) son titre et sa description.
// À appeler en dernier : le <title> se place alors avant tout ce que l'export a ajouté.
export function withAccessibility(modeler, svg, { title } = {}) {
  const name = String(title || modeler.get('canvas').getRootElement().businessObject?.name || '').trim() || T('BPMN diagram', 'Diagramme BPMN')
  return accessibleSvg(svg, { title: name, desc: describeLevel(levelCounts(modeler)) })
}
