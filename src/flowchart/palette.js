// Profil de palette « Logigramme » : la palette, le menu contextuel et les menus Créer,
// Ajouter et Remplacer ne proposent que les formes du logigramme (./shapes.js), plus les
// couloirs. Les éléments créés restent des éléments BPMN marqués bpmnpilot:shape.
//
// Mêmes points d'accroche que la démo officielle bpmn-js-example-custom-controls : un
// fournisseur de palette, un fournisseur de menu contextuel et des entrées de menus. Le
// filtrage des entrées de bpmn-js se fait dans ../palette-profiles.js.

import { getBusinessObject, is } from 'bpmn-js/lib/util/ModelUtil'
import { T } from '../i18n/lang.js'
import { SHAPES, shapeGeometry, shapeFits, shapeOfBo } from './shapes.js'

export const FLOWCHART_PROFILE = 'flowchart'

// Entrées de la palette, dans l'ordre. end : un terminateur de fin.
const PALETTE = [
  { id: 'start', shape: 'terminator', type: 'bpmn:StartEvent', en: 'Start', fr: 'Début' },
  { id: 'process', shape: 'process' },
  { id: 'decision', shape: 'decision' },
  { id: 'io', shape: 'io' },
  { id: 'document', shape: 'document' },
  { id: 'database', shape: 'database' },
  { id: 'manual-input', shape: 'manual-input' },
  { id: 'preparation', shape: 'preparation' },
  { id: 'subroutine', shape: 'subroutine' },
  { id: 'end', shape: 'terminator', type: 'bpmn:EndEvent', en: 'End', fr: 'Fin' },
  { id: 'text', shape: 'text' },
]

const labelOf = (item) => (item.en ? T(item.en, item.fr) : T(SHAPES[item.shape].en, SHAPES[item.shape].fr))
const typeOf = (item) => item.type || SHAPES[item.shape].type

// Icône de la forme, dessinée avec la même géométrie que sur le canevas.
export function shapeIcon(shape, size = 22) {
  const w = 20
  const h = shape === 'process' || shape === 'decision' || shape === 'subroutine' ? 15 : shape === 'terminator' ? 11 : 14
  const geo = shapeGeometry(shape, w, h)
  const dash = shape === 'text' ? ' stroke-dasharray="2 2"' : ''
  const extra = (geo.extra || []).map((d) => `<path d="${d}"/>`).join('')
  const letter = shape === 'text' ? '<path d="M7 4.5h6M10 4.5v6" stroke-width="1.6"/>' : ''
  return `<svg viewBox="-1 -1 22 ${h + 2}" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true" style="overflow:visible"><path d="${geo.path}"${dash}/>${extra}${letter}</svg>`
}

// Élément prêt à poser : type BPMN, taille de la forme, attribut bpmnpilot:shape.
export function createFlowchartShape(elementFactory, shape, type = SHAPES[shape].type) {
  const { width, height } = SHAPES[shape]
  const element = elementFactory.createShape({ type, width, height })
  getBusinessObject(element).set('bpmnpilot:shape', shape)
  return element
}

function FlowchartPalette(palette, create, elementFactory, contextPad, autoPlace, popupMenu, bpmnReplace, modeling, paletteProfiles) {
  const active = () => paletteProfiles.get() === FLOWCHART_PROFILE

  const make = (item) => createFlowchartShape(elementFactory, item.shape, typeOf(item))

  palette.registerProvider(500, {
    getPaletteEntries: () => {
      if (!active()) return {}
      const entries = {}
      for (const item of PALETTE) {
        const title = labelOf(item)
        const start = (event) => create.start(event, make(item))
        entries[`fc-create.${item.id}`] = {
          group: 'flowchart',
          html: `<div class="entry bpmn-pilot-fc-entry" draggable="true" title="${title}">${shapeIcon(item.shape)}</div>`,
          title,
          action: { dragstart: start, click: start },
        }
      }
      return entries
    },
  })

  // Menu contextuel : la suite la plus courante, et « Autre forme… » pour le reste.
  const APPEND = ['process', 'decision', 'end']
  contextPad.registerProvider(500, {
    getContextPadEntries: (element) => {
      if (!active() || element.type === 'label' || element.waypoints) return {}
      const bo = getBusinessObject(element)
      if (!is(bo, 'bpmn:FlowNode') || is(bo, 'bpmn:EndEvent')) return {}
      const entries = {}
      for (const id of APPEND) {
        const item = PALETTE.find((p) => p.id === id)
        const title = T(`Append: ${labelOf(item).toLowerCase()}`, `Ajouter à la suite : ${labelOf(item).toLowerCase()}`)
        entries[`fc-append.${id}`] = {
          group: 'model',
          html: `<div class="entry bpmn-pilot-fc-entry" title="${title}">${shapeIcon(item.shape, 18)}</div>`,
          title,
          action: {
            click: () => autoPlace.append(element, make(item)),
            dragstart: (event) => create.start(event, make(item), { source: element }),
          },
        }
      }
      entries['fc-append.more'] = {
        group: 'model',
        html: `<div class="entry bpmn-pilot-fc-entry bpmn-pilot-fc-more" title="${T('Append another shape…', 'Ajouter une autre forme…')}">…</div>`,
        title: T('Append another shape…', 'Ajouter une autre forme…'),
        action: {
          click: (event) => {
            const box = event.delegateTarget?.getBoundingClientRect?.() || event.target.getBoundingClientRect()
            popupMenu.open(element, 'bpmn-append', { x: box.left, y: box.bottom + 4 }, { title: T('Append a shape', 'Ajouter une forme'), width: 260 })
          },
        },
      }
      return entries
    },
  })

  // Menus Créer et Ajouter (touches N et A, et « Autre forme… »).
  const shapeEntries = (onPick) => Object.fromEntries(PALETTE.map((item) => [`fc-${item.id}`, {
    label: labelOf(item),
    imageHtml: shapeIcon(item.shape, 20),
    action: (event) => onPick(item, event),
  }]))
  popupMenu.registerProvider('bpmn-create', 500, {
    getPopupMenuEntries: () => (active() ? shapeEntries((item, event) => create.start(event, make(item))) : {}),
  })
  popupMenu.registerProvider('bpmn-append', 500, {
    getPopupMenuEntries: (element) => {
      if (!active()) return {}
      const bo = getBusinessObject(element)
      if (!is(bo, 'bpmn:FlowNode') || is(bo, 'bpmn:EndEvent')) return {}
      const entries = shapeEntries((item) => { autoPlace.append(element, make(item)); popupMenu.close() })
      delete entries['fc-start']
      return entries
    },
  })

  // Menu Remplacer : changer de forme. Même famille (une étape devient document) : simple
  // changement d'attribut. Sinon, l'élément est remplacé par le bon type BPMN.
  popupMenu.registerProvider('bpmn-replace', 500, {
    getPopupMenuEntries: (element) => {
      if (!active()) return {}
      const bo = getBusinessObject(element)
      if (!is(bo, 'bpmn:FlowNode') && !is(bo, 'bpmn:TextAnnotation')) return {}
      const current = shapeOfBo(bo)
      const entries = {}
      for (const item of PALETTE) {
        const type = typeOf(item)
        if (current === item.shape && (item.shape !== 'terminator' || bo.$type === type)) continue
        if (is(bo, 'bpmn:TextAnnotation') !== (item.shape === 'text')) continue
        entries[`fc-replace.${item.id}`] = {
          label: labelOf(item),
          imageHtml: shapeIcon(item.shape, 20),
          action: () => { changeShape(element, item.shape, item.type); popupMenu.close() },
        }
      }
      if (current) {
        entries['fc-replace.none'] = {
          label: T('BPMN look (no flowchart shape)', 'Aspect BPMN (sans forme de logigramme)'),
          className: 'bpmn-icon-task',
          action: () => { changeShape(element, null); popupMenu.close() },
        }
      }
      return entries
    },
  })

  function changeShape(element, shape, forcedType) {
    let target = element
    // Centre d'origine : un remplacement garde le coin haut gauche, pas le centre.
    const cx = element.x + element.width / 2
    const cy = element.y + element.height / 2
    if (shape) {
      const type = forcedType || (shapeFits(shape, element.type) ? element.type : SHAPES[shape].type)
      if (type !== element.type) {
        target = bpmnReplace.replaceElement(element, { type })
        if (!target) return
      }
    }
    modeling.updateModdleProperties(target, getBusinessObject(target), { 'bpmnpilot:shape': shape || undefined })
    const size = shape ? SHAPES[shape] : null
    if (size && !is(target, 'bpmn:TextAnnotation') && (target.width !== size.width || target.height !== size.height)) {
      modeling.resizeShape(target, {
        x: Math.round(cx - size.width / 2),
        y: Math.round(cy - size.height / 2),
        width: size.width,
        height: size.height,
      })
    }
    // Flux recalculés d'après la nouvelle forme (un remplacement les laisse parfois en détour).
    for (const c of [...(target.incoming || []), ...(target.outgoing || [])]) modeling.layoutConnection(c)
  }
  this.changeShape = changeShape
}
FlowchartPalette.$inject = ['palette', 'create', 'elementFactory', 'contextPad', 'autoPlace', 'popupMenu', 'bpmnReplace', 'modeling', 'paletteProfiles']

export const FlowchartPaletteModule = {
  __init__: ['flowchartPalette'],
  flowchartPalette: ['type', FlowchartPalette],
}
