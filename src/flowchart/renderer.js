// Dessin des formes de logigramme (attribut bpmnpilot:shape, voir ./shapes.js).
//
// Un rendu de bpmn-js de priorité plus haute que le sien, d'après l'exemple officiel
// bpmn-js-example-custom-rendering : il dessine la forme et son texte, garde les couleurs
// (bioc, color) et la police du libellé, et donne son contour aux flux pour qu'ils
// s'arrêtent au bord. Les événements et passerelles en forme de logigramme portent leur
// texte à l'intérieur : leur libellé externe n'est pas dessiné, et la saisie du texte se
// fait dans la forme.

import BaseRenderer from 'diagram-js/lib/draw/BaseRenderer'
import { append as svgAppend, attr as svgAttr, create as svgCreate, classes as svgClasses } from 'tiny-svg'
import { getFillColor, getStrokeColor, getLabelColor } from 'bpmn-js/lib/draw/BpmnRenderUtil'
import { shapeOfBo, shapeGeometry, HIDES_EXTERNAL_LABEL } from './shapes.js'
import { fontOf, styleOf } from '../label-style.js'

// Au-dessus de bpmn-js (1000), sous le style de texte (1500) et l'icône des tâches (1600).
const PRIORITY = 1400
const HIDDEN = 'bpmn-pilot-fc-hidden-label'
const EMPTY_TEXT = 'bpmn-pilot-fc-empty-text'

// Forme de logigramme d'un élément ou de l'hôte d'un libellé.
export function flowchartShape(element) {
  return element ? shapeOfBo(element.businessObject) : null
}

function hiddenLabel(element) {
  return element?.type === 'label' && HIDES_EXTERNAL_LABEL(flowchartShape(element.labelTarget))
}

export default function FlowchartRenderer(eventBus, textRenderer, config, canvas) {
  BaseRenderer.call(this, eventBus, PRIORITY)
  const colors = config?.bpmnRenderer || {}
  const fillDefault = colors.defaultFillColor
  const strokeDefault = colors.defaultStrokeColor
  const labelDefault = colors.defaultLabelColor

  this.canRender = (element) => hiddenLabel(element) || (element.type !== 'label' && !!flowchartShape(element))

  this.drawShape = (parentGfx, element, attrs = {}) => {
    if (element.type === 'label') {
      // Libellé externe d'une forme qui porte son texte : rien à dessiner.
      const empty = svgCreate('g')
      svgAppend(parentGfx, empty)
      return empty
    }
    const shape = flowchartShape(element)
    const { width: w, height: h } = element
    const geo = shapeGeometry(shape, w, h)
    const stroke = getStrokeColor(element, strokeDefault, attrs.stroke)
    const main = svgCreate('path', {
      d: geo.path,
      fill: geo.invisible ? 'transparent' : getFillColor(element, fillDefault, attrs.fill),
      stroke: geo.invisible ? 'none' : stroke,
      'stroke-width': 2,
      'stroke-linejoin': 'round',
    })
    svgAppend(parentGfx, main)
    for (const d of geo.extra || []) {
      svgAppend(parentGfx, svgCreate('path', { d, fill: 'none', stroke, 'stroke-width': 2 }))
    }
    const name = element.businessObject.name ?? element.businessObject.text ?? ''
    if (!name && shape === 'text') {
      // Texte libre encore vide : un cadre pointillé le garde visible sur le canevas. Son trait
      // vient seulement de leylines.css (#canvas) ; sans elle, le trait d'un SVG est nul, donc
      // l'export SVG, PNG ou PDF et l'impression, qui partent de saveSVG, ne le montrent pas.
      const frame = svgCreate('path', { d: geo.path, fill: 'none' })
      svgClasses(frame).add(EMPTY_TEXT)
      svgAppend(parentGfx, frame)
    }
    if (name) {
      const text = textRenderer.createText(name, {
        box: { width: geo.text.width, height: geo.text.height },
        align: shape === 'text' ? 'left-middle' : 'center-middle',
        padding: shape === 'text' ? 3 : 5,
        style: { ...(styleOf(fontOf(element)) || {}), fill: getLabelColor(element, labelDefault, strokeDefault) },
      })
      svgClasses(text).add('djs-label')
      svgAttr(text, { transform: `translate(${geo.text.x}, ${geo.text.y})` })
      svgAppend(parentGfx, text)
    }
    return main
  }

  this.getShapePath = (element) => {
    const geo = shapeGeometry(flowchartShape(element), element.width, element.height)
    // Contour en coordonnées absolues, pour le rognage des flux.
    return geo.path.replace(/([MLHVQTAZ])([^MLHVQTAZ]*)/g, (_, cmd, args) => cmd + absolute(cmd, args, element.x, element.y))
  }

  // Libellé masqué : ni visible, ni cliquable.
  const mark = (element) => {
    if (hiddenLabel(element)) canvas.addMarker(element, HIDDEN)
    else if (element?.type === 'label' && canvas.hasMarker(element, HIDDEN)) canvas.removeMarker(element, HIDDEN)
  }
  eventBus.on(['shape.added', 'shape.changed'], 500, (event) => mark(event.element))
  eventBus.on('elements.changed', 500, (event) => {
    for (const element of event.elements) if (element.label) mark(element.label)
  })
}
FlowchartRenderer.prototype = Object.create(BaseRenderer.prototype)
FlowchartRenderer.$inject = ['eventBus', 'textRenderer', 'config', 'canvas']

// Décale les nombres d'une commande de chemin SVG : x pairs, y impairs, sauf pour A
// (rayons, rotation et drapeaux gardés) et H ou V (un seul axe).
function absolute(cmd, args, dx, dy) {
  const n = args.trim().split(/[\s,]+/).filter(Boolean).map(Number)
  if (!n.length) return ''
  let out
  if (cmd === 'H') out = n.map((v) => v + dx)
  else if (cmd === 'V') out = n.map((v) => v + dy)
  else if (cmd === 'A') out = n.map((v, i) => (i % 7 === 5 ? v + dx : i % 7 === 6 ? v + dy : v))
  else out = n.map((v, i) => (i % 2 ? v + dy : v + dx))
  return out.map((v) => Math.round(v * 100) / 100).join(',')
}

// Saisie du texte : dans la forme, comme pour une tâche, même pour un événement ou une
// passerelle (dont bpmn-js placerait la saisie sous la forme, sur le libellé externe).
function FlowchartEditing(eventBus, labelEditingProvider, canvas, textRenderer, directEditing) {
  // bpmn-js ouvre la saisie après la pose d'une activité ou d'un événement, pas d'une
  // passerelle : on l'ouvre aussi pour la décision du logigramme.
  const editDecision = (shape) => {
    if (shape && flowchartShape(shape) === 'decision') directEditing.activate(shape)
  }
  eventBus.on('create.end', 400, (event) => {
    const { context, isTouch } = event
    if (isTouch || !context?.canExecute || context.hints?.createElementsBehavior === false) return
    editDecision(context.shape)
  })
  eventBus.on('autoPlace.end', 400, (event) => editDecision(event.shape))

  const activate = labelEditingProvider.activate.bind(labelEditingProvider)
  labelEditingProvider.activate = (element) => {
    const target = element?.labelTarget || element
    const shape = flowchartShape(target)
    const context = activate(target)
    if (!context || !HIDES_EXTERNAL_LABEL(shape)) return context
    const bbox = canvas.getAbsoluteBBox(target)
    const zoom = canvas.zoom()
    const geo = shapeGeometry(shape, target.width, target.height)
    const base = textRenderer.getDefaultStyle()
    return {
      ...context,
      bounds: {
        x: bbox.x + geo.text.x * zoom,
        y: bbox.y + geo.text.y * zoom,
        width: geo.text.width * zoom,
        height: geo.text.height * zoom,
      },
      options: { centerVertically: true },
      style: {
        ...context.style,
        backgroundColor: null,
        border: null,
        fontSize: `${base.fontSize * zoom}px`,
        lineHeight: base.lineHeight,
        fontFamily: base.fontFamily,
        fontWeight: base.fontWeight,
        textAlign: 'center',
      },
    }
  }
}
FlowchartEditing.$inject = ['eventBus', 'labelEditingProvider', 'canvas', 'textRenderer', 'directEditing']

// Contour de sélection : un rectangle arrondi autour de la forme (bpmn-js dessinerait un
// cercle autour d'un événement et un losange serré autour d'une passerelle).
const OFFSET = 5
function FlowchartOutline(outline, styles, eventBus, canvas) {
  // Une forme posée ou retirée après coup (Remplacer, outil de l'IA) : le contour déjà créé
  // par bpmn-js (cercle, losange) ou par ce module est retiré, pour être refait au bon dessin.
  eventBus.on('element.changed', 1500, ({ element }) => {
    if (!element || element.type === 'label' || element.waypoints) return
    const gfx = canvas.getGraphics(element)
    const current = gfx?.querySelector(':scope > .djs-outline')
    if (!current) return
    const ours = current.classList.contains('bpmn-pilot-fc-outline')
    if (ours === !!flowchartShape(element)) return
    current.remove()
    outline.createOutline?.(element)
  })
  const style = styles.cls('djs-outline', ['no-fill'])
  const size = (element) => ({ x: -OFFSET, y: -OFFSET, width: element.width + OFFSET * 2, height: element.height + OFFSET * 2 })
  outline.registerProvider(1500, {
    getOutline: (element) => {
      if (element.type === 'label' || !flowchartShape(element)) return undefined
      const rect = svgCreate('rect')
      svgAttr(rect, { ...size(element), rx: 8, ...style })
      svgClasses(rect).add('bpmn-pilot-fc-outline')
      return rect
    },
    updateOutline: (element, gfx) => {
      if (element.type === 'label' || !flowchartShape(element)) return false
      svgAttr(gfx, size(element))
      return true
    },
  })
}
FlowchartOutline.$inject = ['outline', 'styles', 'eventBus', 'canvas']

export const FlowchartRenderModule = {
  __init__: ['flowchartRenderer', 'flowchartEditing', 'flowchartOutline'],
  flowchartOutline: ['type', FlowchartOutline],
  flowchartRenderer: ['type', FlowchartRenderer],
  flowchartEditing: ['type', FlowchartEditing],
}
