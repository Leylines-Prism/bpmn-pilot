// Nom du processus principal : une seule source, le champ Nom du processus (attribut name de
// bpmn:process, gardé dans le fichier .bpmn). Tant qu'il est vide, on affiche partout le même
// repli, le nom du diagramme (barre du haut), en italique : fil d'Ariane de bpmn-js, Plan du
// diagramme et en-tête du panneau Processus. Jamais l'identifiant (Process_1).
//
// openName() ouvre le panneau sur le processus (ou le participant d'un couloir), le champ Nom
// déplié et en focus. Le crayon du fil d'Ariane et du Plan l'appelle.

import { getBusinessObject, is } from 'bpmn-js/lib/util/ModelUtil'
import { T } from './i18n/lang.js'
import './process-name.css'

export const PENCIL_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.6 2.6l2.8 2.8-7.9 7.9-3.4.6.6-3.4z M9.2 4l2.8 2.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>'

const clean = (s) => (s || '').replace(/\s+/g, ' ').trim()

// Pour les modules de bpmn-js qui n'ont pas l'objet rendu par setupProcessName (ex. la
// navigation des erreurs) : nom affiché d'un niveau racine, ou null avant l'installation.
let current = null
export function rootDisplayName(bo) {
  return current ? current.display(bo).text : null
}

export function setupProcessName(modeler, { getName, nameInput }) {
  const canvas = modeler.get('canvas')
  const eventBus = modeler.get('eventBus')
  const selection = modeler.get('selection')
  const elementRegistry = modeler.get('elementRegistry')
  const propertiesPanel = modeler.get('propertiesPanel')
  const listeners = new Set()

  // Participant d'une collaboration qui porte ce processus, s'il y en a un.
  function participantOf(process) {
    for (const root of modeler.getDefinitions?.()?.rootElements || []) {
      if (!is(root, 'bpmn:Collaboration')) continue
      const p = (root.participants || []).find((x) => x.processRef === process)
      if (p) return p
    }
    return null
  }

  // { text, fallback } : le nom à afficher pour un processus ou un participant.
  function display(bo) {
    const own = clean(bo?.name)
    if (own) return { text: own, fallback: false }
    if (is(bo, 'bpmn:Process')) {
      const p = participantOf(bo)
      if (clean(p?.name)) return { text: clean(p.name), fallback: false }
    } else if (is(bo, 'bpmn:Participant') && clean(bo.processRef?.name)) {
      return { text: clean(bo.processRef.name), fallback: false }
    }
    return { text: getName(), fallback: true }
  }

  const fallbackTitle = () => T(
    'Unnamed process: the diagram name is shown. Click the pencil to name it.',
    'Processus sans nom : le nom du diagramme est affiché. Cliquez sur le crayon pour le nommer.',
  )

  function pencil(bo, extraClass) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = `process-name-edit ${extraClass || ''}`.trim()
    b.innerHTML = PENCIL_ICON
    const label = is(bo, 'bpmn:Participant') ? T('Rename this pool', 'Renommer ce couloir') : T('Name the process', 'Nommer le processus')
    b.title = label
    b.setAttribute('aria-label', label)
    for (const type of ['mousedown', 'pointerdown']) b.addEventListener(type, (e) => e.stopPropagation())
    b.addEventListener('click', (e) => {
      e.preventDefault()
      e.stopPropagation()
      openName(bo)
    })
    return b
  }

  // ── Ouvrir le champ Nom ──
  function mainRoot() {
    return canvas.getRootElements().find((r) => !is(getBusinessObject(r), 'bpmn:SubProcess'))
  }

  function openName(bo) {
    if (document.body.classList.contains('properties-hidden')) document.getElementById('btn-properties')?.click()
    const main = mainRoot()
    if (main && main !== canvas.getRootElement()) canvas.setRootElement(main)
    // Un participant se sélectionne. Sans sélection, le panneau montre la racine : le processus.
    const target = is(bo, 'bpmn:Process') ? participantOf(bo) || null : bo
    const shape = target && elementRegistry.get(target.id)
    if (shape) selection.select(shape)
    else selection.select([])
    requestAnimationFrame(() => requestAnimationFrame(() => {
      eventBus.fire('propertiesPanel.showEntry', { id: 'name', focus: true })
    }))
  }

  // ── Fil d'Ariane de bpmn-js (sous-processus repliés) ──
  // Il écrit name || id. On remplace le premier maillon, celui du processus, par le même nom
  // que partout ailleurs, et on y ajoute le crayon.
  const crumbs = canvas.getContainer().querySelector('.bjs-breadcrumbs')

  function rootById(id) {
    return (modeler.getDefinitions?.()?.rootElements || []).find((r) => r.id === id)
  }

  function patchCrumbs() {
    const li = crumbs?.firstElementChild
    const a = li?.querySelector('.bjs-crumb')
    if (!a) return
    const id = li.dataset.processId || decodeURIComponent((a.getAttribute('href') || '').replace(/^#/, ''))
    const bo = rootById(id)
    if (!bo || !is(bo, 'bpmn:Process')) return
    li.dataset.processId = id
    const { text, fallback } = display(bo)
    a.textContent = text
    a.title = fallback ? fallbackTitle() : text
    a.classList.toggle('is-fallback', fallback)
    if (!li.querySelector('.process-name-edit')) li.append(pencil(bo, 'in-crumbs'))
  }
  if (crumbs) new MutationObserver(patchCrumbs).observe(crumbs, { childList: true })

  // ── En-tête du panneau Processus ──
  // Sans nom, le panneau n'écrit que le type (« PROCESSUS ») : le repli s'affiche dessous, en
  // italique, par une règle CSS qui lit data-fallback.
  let shown = null
  let generalOpened = false
  let layout = {}
  eventBus.on('propertiesPanel.layoutChanged', ({ layout: current }) => { layout = current || {} })

  function patchHeader() {
    const labels = document.querySelector('#properties-panel .bio-properties-panel-header-labels')
    if (!labels) return
    const bo = shown && getBusinessObject(shown)
    const named = bo && (is(bo, 'bpmn:Process') || is(bo, 'bpmn:Participant')) ? display(bo) : null
    if (named?.fallback) {
      labels.dataset.fallback = named.text
      labels.title = fallbackTitle()
    } else {
      delete labels.dataset.fallback
      labels.removeAttribute('title')
    }
  }

  eventBus.on('propertiesPanel.updated', ({ element }) => {
    shown = element
    requestAnimationFrame(patchHeader)
    // Le groupe Général (champ Nom) s'ouvre la première fois qu'on affiche un processus.
    if (!generalOpened && element && is(getBusinessObject(element), 'bpmn:Process')) {
      generalOpened = true
      if (!layout.groups?.general) propertiesPanel.setLayout({ ...layout, groups: { ...(layout.groups || {}), general: { open: true } } })
    }
  })

  function refresh() {
    patchCrumbs()
    patchHeader()
    for (const fn of listeners) fn()
  }
  nameInput?.addEventListener('input', refresh)
  nameInput?.addEventListener('change', refresh)
  nameInput?.addEventListener('namechange', refresh)
  eventBus.on('import.done', () => requestAnimationFrame(refresh))
  eventBus.on('elements.changed', ({ elements }) => {
    if (elements.some((e) => is(getBusinessObject(e), 'bpmn:Process') || is(getBusinessObject(e), 'bpmn:Participant'))) refresh()
  })

  current = { display }
  return {
    display,
    pencil,
    openName,
    fallbackTitle,
    onChange(fn) { listeners.add(fn) },
  }
}
