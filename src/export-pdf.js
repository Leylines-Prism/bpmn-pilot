// Export PDF vectoriel du diagramme, entièrement dans le navigateur :
// le SVG de bpmn-js est redessiné en PDF par svg2pdf.js sur jsPDF.
// Les deux bibliothèques ne sont chargées qu'au premier export.

import { isAgentStep } from './lint/agent-steps.js'
import { T } from './i18n/lang.js'

// 1 px CSS = 0,75 pt : le PDF garde la taille réelle du diagramme à l'écran.
const PX_TO_PT = 0.75
const MARGIN_PT = 18
const TITLE_PT = 16

// La pastille « Agent IA » des étapes d'agent (src/agent-step.js) est une surcouche HTML du
// canevas, absente du SVG de bpmn-js : on la redessine dans le SVG avant la conversion.
const BADGE_H = 16
function withAgentBadges(svg, modeler) {
  const badges = modeler.get('elementRegistry')
    .filter((el) => !el.waypoints && el.type !== 'label' && isAgentStep(el.businessObject))
    .map((el) => {
      const label = T('AI agent', 'Agent IA')
      const w = Math.round(label.length * 5.6 + 14)
      const x = el.x + 8
      const y = el.y - 10
      return `<g class="agent-step-badge"><rect x="${x}" y="${y}" width="${w}" height="${BADGE_H}" rx="8" fill="#0F6FAD" stroke="#FFFFFF" stroke-width="2"/>` +
        `<text x="${x + w / 2}" y="${y + 11.5}" text-anchor="middle" font-family="Arial, sans-serif" font-size="10" font-weight="600" fill="#FFFFFF">${label}</text></g>`
    })
  return badges.length ? svg.replace(/<\/svg>\s*$/, `${badges.join('')}</svg>`) : svg
}

// title : nommé en tête de page (export demandé au Co-pilote), et dans les propriétés du PDF.
export async function exportPdf(modeler, { title = '' } = {}) {
  const canvas = modeler.get('canvas')
  const root = canvas.getRootElement()
  if (!modeler.get('elementRegistry').filter((el) => el !== root && !el.labelTarget).length) {
    throw new Error('le diagramme est vide')
  }
  const [{ jsPDF }, { svg2pdf }] = await Promise.all([import('jspdf'), import('svg2pdf.js')])
  const svg = withAgentBadges((await modeler.saveSVG()).svg, modeler)

  // svg2pdf lit les styles calculés : le SVG doit être dans la page le temps de l'export.
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden'
  host.innerHTML = svg
  document.body.appendChild(host)
  try {
    const el = host.querySelector('svg')
    const width = parseFloat(el.getAttribute('width')) || 800
    const height = parseFloat(el.getAttribute('height')) || 600
    const w = width * PX_TO_PT
    const h = height * PX_TO_PT
    const head = title ? TITLE_PT + MARGIN_PT : 0
    const pageW = Math.max(w + 2 * MARGIN_PT, title ? 320 : 0)
    const pageH = h + 2 * MARGIN_PT + head
    const doc = new jsPDF({
      orientation: pageW >= pageH ? 'landscape' : 'portrait',
      unit: 'pt',
      format: [pageW, pageH],
    })
    if (title) {
      doc.setProperties({ title })
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(TITLE_PT)
      doc.setTextColor(17, 24, 39)
      doc.text(title, MARGIN_PT, MARGIN_PT + TITLE_PT * 0.8, { maxWidth: pageW - 2 * MARGIN_PT })
    }
    await svg2pdf(el, doc, { x: MARGIN_PT, y: MARGIN_PT + head, width: w, height: h })
    return doc.output('blob')
  } finally {
    host.remove()
  }
}
