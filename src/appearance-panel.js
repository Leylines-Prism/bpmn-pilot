// Groupe « Style » du panneau de propriétés, en trois parties : couleurs de
// la forme, mise en forme du texte de l'élément sélectionné, puis Copier le style.
//
// Le pinceau et le bouton A du menu contextuel ouvrent un petit menu de
// couleurs qui mène à la partie Forme ou Texte. Leurs menus complets restent pour une
// sélection multiple. Ces réglages passent par les mêmes commandes : chaque geste s'annule par Ctrl+Z
// et le .bpmn reste au format standard (BPMN in Color, bpmndi:BPMNLabelStyle).
//
// Construit comme l'exemple officiel « properties-panel-extension » de
// bpmn-js-examples : un fournisseur de propriétés et des composants Preact
// écrits avec htm, branché sur le Preact du panneau.

import htm from 'htm'
import { h, render, createContext } from '@bpmn-io/properties-panel/preact'
import { useContext, useEffect, useRef, useState } from '@bpmn-io/properties-panel/preact/hooks'
import { useService } from 'bpmn-js-properties-panel'
import { getBusinessObject, is } from 'bpmn-js/lib/util/ModelUtil'
import { isConnection } from 'diagram-js/lib/util/ModelUtil'
import { getFillColor, getStrokeColor } from 'bpmn-js/lib/draw/BpmnRenderUtil'
import { isLabelExternal } from 'bpmn-js/lib/util/LabelUtil'
import { T } from './i18n/lang.js'
import { COLORS } from './color-palette.js'
import {
  FONTS, SIZES, TEXT_COLORS, AUTO_ICON, swatch as textSwatch, dot as textDot,
  fontOf, textColorOf, hasText,
  applyFont, applyTextColor, resetText,
} from './label-style.js'

const html = htm.bind(h)
const LOW_PRIORITY = 500
// Un seul groupe Style, avec trois parties : Forme, Texte, puis Copier le style.
const APPEARANCE_GROUP = 'appearance'
const SHAPE_PART = 'shape'
const TEXT_PART = 'text'

const targetOf = (element) => (element.type === 'label' ? element.labelTarget : element)

// Sélection multiple : le panneau de bpmn-js n'affiche qu'un texte d'attente. Le groupe Style
// y est rendu à part (setupMultiStyle plus bas), hors du contexte du panneau : les services
// passent alors par ce contexte-ci. Les deux hooks sont appelés à chaque rendu, dans le même ordre.
const MultiServices = createContext(null)
function useSvc(name) {
  const injector = useContext(MultiServices)
  const fromPanel = useService(name)
  return injector ? injector.get(name, false) : fromPanel
}
// Éléments visés par une partie du groupe : la sélection multiple, ou l'élément du panneau.
const targetsOf = (element, elements) => (elements ? [...new Set(elements.map(targetOf))].filter(hasAppearance) : [targetOf(element)])
// Valeur commune à toutes les cibles, sinon '' (valeurs mêlées : aucune pastille active).
function common(targets, read) {
  const values = targets.map(read)
  return values.every((v) => v === values[0]) ? values[0] : ''
}
// Couleur lue dans le diagramme, en majuscules. Elle finit dans le HTML des menus : une
// valeur qui n'a pas l'allure d'une couleur CSS (guillemets, chevrons…) est ignorée.
const upper = (c) => {
  const value = c ? String(c).trim().toUpperCase() : ''
  return /^[#A-Z0-9(),.%\s-]{1,64}$/.test(value) ? value : ''
}

function fillOf(element) {
  const di = targetOf(element).di
  return upper(di?.get('color:background-color') || di?.get('bioc:fill'))
}
function strokeOf(element) {
  const di = targetOf(element).di
  return upper(di?.get('color:border-color') || di?.get('bioc:stroke'))
}

// ── Valeurs par défaut ──────────────────────────────────────────────────────
// Ce que bpmn-js dessine quand rien n'est réglé, lu dans son rendu et sa
// configuration plutôt qu'écrit en dur : les listes et les champs de couleur
// montrent ainsi la valeur réellement appliquée.

// Couleur CSS (nom, hsl…) en code hexadécimal, par le navigateur.
let colorContext
function toHex(color) {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toUpperCase()
  colorContext ||= document.createElement('canvas').getContext('2d')
  colorContext.fillStyle = '#000000'
  colorContext.fillStyle = color
  const value = String(colorContext.fillStyle)
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : ''
}

// Fond, contour et couleur du texte que l'élément prend sans réglage propre :
// la configuration du rendu (bpmnRenderer), sinon les valeurs de bpmn-js. Le
// texte suit le contour de l'élément, réglé ou non.
function defaultColors(element, config = {}) {
  const target = targetOf(element)
  const bare = { di: { get: () => undefined }, businessObject: target.businessObject }
  return {
    fill: toHex(getFillColor(bare, config.defaultFillColor)),
    stroke: toHex(getStrokeColor(bare, config.defaultStrokeColor)),
    text: toHex(config.defaultLabelColor || getStrokeColor(target, config.defaultStrokeColor)),
  }
}

// Police du rendu pour ce libellé : les libellés placés hors de la forme
// (événements, passerelles, flux, données) sont écrits un point plus petit.
function defaultFont(element, textRenderer) {
  const style = isLabelExternal(getBusinessObject(targetOf(element)))
    ? textRenderer.getExternalStyle() : textRenderer.getDefaultStyle()
  const family = String(style.fontFamily || '')
  return {
    size: parseInt(style.fontSize, 10) || null,
    name: family.split(',')[0].trim().replace(/^["']|["']$/g, ''),
    family,
  }
}

// Éléments qui ont une apparence réglable : formes et flux dessinés, hors racine.
function hasAppearance(element) {
  const target = targetOf(element)
  if (!target?.di || !is(target.di, 'bpmndi:BPMNShape') && !is(target.di, 'bpmndi:BPMNEdge')) return false
  const bo = getBusinessObject(target)
  return !is(bo, 'bpmn:Process') && !is(bo, 'bpmn:Collaboration')
}

// ── Couleurs proposées ──────────────────────────────────────────────────────
// Une seule ligne de couleurs toutes prêtes. La palette complète reste dans le
// pinceau du menu contextuel.
const SHAPE_ROW = [0, 1, 2, 6, 9, 11, 13, 15].map((i) => COLORS[i])

// Seconde ligne de la forme : fonds vifs, contour plus foncé de la même teinte
// et texte blanc (au moins 5:1 avec le blanc), posés en une seule étape.
const VIVID_TEXT = '#FFFFFF'
const VIVID_ROW = [
  { label: T('Vivid blue', 'Bleu vif'), fill: '#1565C0', stroke: '#0C386A' },
  { label: T('Vivid green', 'Vert vif'), fill: '#2E7D32', stroke: '#19451C' },
  { label: T('Vivid red', 'Rouge vif'), fill: '#C62828', stroke: '#6D1616' },
  { label: T('Raspberry', 'Framboise'), fill: '#AD1457', stroke: '#5F0B30' },
  { label: T('Vivid purple', 'Violet vif'), fill: '#6A1B9A', stroke: '#3A0F55' },
  { label: T('Vivid teal', 'Turquoise vif'), fill: '#00695C', stroke: '#003A33' },
  { label: T('Rust', 'Rouille'), fill: '#BF360C', stroke: '#691E07' },
  { label: T('Charcoal', 'Anthracite'), fill: '#37474F', stroke: '#1E272B' },
]

// Couleurs du texte, sur deux lignes sans doublon. Première ligne : le noir et un
// dégradé de gris, puis quatre teintes foncées pour les fonds clairs (au moins 6.6:1
// sur blanc). Seconde ligne : le blanc et des teintes vives, dont trois claires pour
// les fonds foncés (au moins 13:1 sur noir).
const TEXT_ROW = [
  { label: T('Black', 'Noir'), color: '#000000' },
  { label: T('Dark gray', 'Gris foncé'), color: '#424242' },
  { label: T('Gray', 'Gris'), color: '#757575' },
  { label: T('Light gray', 'Gris clair'), color: '#BDBDBD' },
  { label: T('Navy', 'Bleu nuit'), color: '#0D47A1' },
  { label: T('Forest green', 'Vert forêt'), color: '#1B5E20' },
  { label: T('Dark red', 'Rouge sombre'), color: '#B71C1C' },
  { label: T('Dark purple', 'Violet foncé'), color: '#4A148C' },
]
const CONTRAST_ROW = [
  { label: T('White', 'Blanc'), color: '#FFFFFF' },
  { label: T('Bright yellow', 'Jaune vif'), color: '#FFEB3B' },
  { label: T('Bright cyan', 'Cyan vif'), color: '#00E5FF' },
  { label: T('Neon green', 'Vert fluo'), color: '#76FF03' },
  { label: T('Blue', 'Bleu'), color: '#1E88E5' },
  { label: T('Orange', 'Orange'), color: '#E65100' },
  { label: T('Raspberry', 'Framboise'), color: '#AD1457' },
  { label: T('Brown', 'Brun'), color: '#6D4C41' },
]

// ── Pastille ────────────────────────────────────────────────────────────────

function Swatch({ title, fill, stroke, text, active, onClick, className = '' }) {
  return html`<button type="button" class=${'appearance-swatch' + (className && ' ' + className) + (active ? ' is-active' : '')}
    title=${title} aria-label=${title} aria-pressed=${active ? 'true' : 'false'} onClick=${onClick}>
    <span class="appearance-swatch-color" style=${{ background: fill || '#FFFFFF', borderColor: stroke || '#22242A', color: text || stroke || '#22242A' }}>${text ? 'A' : ''}</span>
  </button>`
}

// Pastille ronde d'une couleur de la palette, sans lettre : la lettre se lit mal en
// petite taille. Les styles déjà dans le diagramme restent dans la partie Copier et coller du groupe Style.
const TextDot = ({ color, ...props }) =>
  html`<${Swatch} ...${props} fill=${color} stroke="var(--line-strong)" className="is-dot" />`

// Sélecteur de couleur du système. Le Preact du panneau change onChange en
// « input » pour les champs : chaque mouvement dans le sélecteur ferait une
// étape d'annulation. On écoute donc l'événement natif « change », envoyé une
// fois la couleur choisie.
function ColorInput({ id, value, onPick }) {
  const ref = useRef()
  const pick = useRef(onPick)
  pick.current = onPick
  useEffect(() => {
    const input = ref.current
    const listener = () => pick.current(input.value.toUpperCase())
    input.addEventListener('change', listener)
    return () => input.removeEventListener('change', listener)
  }, [])
  return html`<input ref=${ref} id=${id} type="color" value=${value.toLowerCase()} />`
}

// Code hexadécimal modifiable : #RRGGBB ou #RGB, avec ou sans dièse. Appliqué à la
// validation (Entrée ou sortie du champ). Un code invalide est refusé et l'ancien revient.
function parseHex(text) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())
  if (!m) return null
  const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]
  return '#' + hex.toUpperCase()
}

function HexInput({ id, value, label, placeholder, onPick }) {
  const [text, setText] = useState(value || '')
  useEffect(() => setText(value || ''), [value])
  const commit = () => {
    if (!text.trim() || upper(text) === upper(value || '')) return setText(value || '')
    const hex = parseHex(text)
    if (hex) onPick(hex)
    else setText(value || '')
  }
  return html`<input type="text" id=${id} class="appearance-color-code" value=${text} maxlength="7" spellcheck="false"
    autocomplete="off" placeholder=${placeholder || T('Default', 'Par défaut')} aria-label=${label + ' (' + T('hexadecimal code', 'code hexadécimal') + ')'}
    title=${value || !placeholder ? T('Hexadecimal code, for example #1E88E5', 'Code hexadécimal, par exemple #1E88E5')
      : T(`Default: ${placeholder}. Type a code to change it`, `Par défaut : ${placeholder}. Tapez un code pour la changer`)}
    onInput=${(e) => setText(e.target.value)} onBlur=${commit}
    onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); commit() } else if (e.key === 'Escape') setText(value || '') }} />`
}

// Carré de couleur qui ouvre le sélecteur du système, avec son code hexadécimal à
// côté, modifiable.
function ColorField({ id, label, value, fallback, onChange }) {
  return html`<div class="appearance-color-field">
    <label for=${id}>${label}</label>
    <${ColorInput} id=${id} value=${value || fallback} onPick=${onChange} />
    <${HexInput} id=${id + '-hex'} label=${label} value=${value} placeholder=${fallback} onPick=${onChange} />
  </div>`
}

// ── Copier et coller le style ───────────────────────────────────────────────
// « Copier le style » garde en mémoire les couleurs de la forme, la police et la
// couleur du texte de l'élément sélectionné. « Coller le style » les applique à
// un ou plusieurs éléments (bouton du panneau, ou rouleau du menu contextuel
// pour une sélection multiple), en une seule étape d'annulation. Le style
// copié est retenu par ce navigateur, d'un diagramme à l'autre.

const STYLE_KEY = 'bpmn-editor-copied-style'
let copied = readCopied()

function readCopied() {
  try { return JSON.parse(localStorage.getItem(STYLE_KEY)) || null } catch { return null }
}

// Style complet d'un élément : couleurs de la forme, police et couleur du texte.
function styleOf(element) {
  const target = targetOf(element)
  return { fill: fillOf(target) || null, stroke: strokeOf(target) || null, font: fontOf(target), textColor: upper(textColorOf(target)) || null }
}
const styleKey = (style) => JSON.stringify([style.fill, style.stroke, style.textColor, style.font && Object.keys(style.font).sort().map((k) => [k, style.font[k]])])
const isDefaultStyle = (style) => !style.fill && !style.stroke && !style.font && !style.textColor

// Copie depuis le panneau ou depuis la pipette du menu contextuel : l'événement
// met à jour l'autre endroit (bouton Coller du panneau, rouleau du menu).
function copyStyle(eventBus, element) {
  copied = styleOf(element)
  try { localStorage.setItem(STYLE_KEY, JSON.stringify(copied)) } catch { /* stockage indisponible : le style vaut pour cette page */ }
  eventBus.fire('appearance.styleCopied', { element, style: copied })
}

const pasteTargets = (elements) => [...new Set(elements.map(targetOf))].filter(hasAppearance)

function registerPasteStyle(commandStack, modeling) {
  commandStack.registerHandler('appearance.pasteStyle', function () {
    this.preExecute = ({ elements, style }) => {
      modeling.setColor(elements, { fill: style.fill || undefined, stroke: style.stroke || undefined })
      const texts = elements.filter(hasText)
      if (!texts.length) return
      commandStack.execute('element.setLabelFont', { elements: texts, font: style.font || null })
      commandStack.execute('element.setLabelColor', { elements: texts, colors: texts.map(() => style.textColor || null) })
    }
    this.execute = () => []
    this.revert = () => []
  })
}
registerPasteStyle.$inject = ['commandStack', 'modeling']

// Couleurs de la forme et, si besoin, couleur du texte, en une seule étape
// d'annulation. textColor : une couleur, null pour la retirer, undefined pour
// ne pas y toucher.
function registerShapeColor(commandStack, modeling) {
  commandStack.registerHandler('appearance.setShapeColor', function () {
    this.preExecute = ({ elements, colors, textColor }) => {
      modeling.setColor(elements, colors)
      const texts = textColor === undefined ? [] : elements.filter(hasText)
      if (texts.length) commandStack.execute('element.setLabelColor', { elements: texts, colors: texts.map(() => textColor) })
    }
    this.execute = () => []
    this.revert = () => []
  })
}
registerShapeColor.$inject = ['commandStack', 'modeling']

function pasteStyle(commandStack, elements, style = copied) {
  const targets = pasteTargets(elements)
  if (style && targets.length) commandStack.execute('appearance.pasteStyle', { elements: targets, style })
}

// ── Styles du diagramme ─────────────────────────────────────────────────────
// Chaque style posé à la main sur un élément est repris automatiquement dans
// une ligne de la partie Copier et coller : un clic l'applique à l'élément sélectionné. La
// liste se lit dans le diagramme (elle suit donc le fichier), les styles
// modifiés le plus récemment en tête.

const USED_MAX = 8
const recent = new Map()
let tick = 0

// Les mêmes listes existent pour les seules couleurs de la forme (groupe Forme,
// menu du pinceau) et pour les seules couleurs du texte (groupe Texte, menu du
// bouton A). Chaque lecteur rend { key, value } pour un élément, ou null.
const USED_READERS = {
  style: (el) => {
    const style = styleOf(el)
    return isDefaultStyle(style) ? null : { key: styleKey(style), value: style }
  },
  shape: (el) => {
    const fill = fillOf(el)
    const stroke = strokeOf(el)
    return fill || stroke ? { key: `${fill}|${stroke}`, value: { fill: fill || undefined, stroke: stroke || undefined } } : null
  },
  text: (el) => {
    const color = hasText(el) && upper(textColorOf(el))
    return color ? { key: color, value: color } : null
  },
}

function trackRecentStyles(eventBus) {
  eventBus.on('elements.changed', ({ elements }) => {
    for (const el of elements) {
      if (el.type === 'label' || !hasAppearance(el)) continue
      for (const [kind, read] of Object.entries(USED_READERS)) {
        const used = read(el)
        if (used) recent.set(`${kind}:${used.key}`, ++tick)
      }
    }
  })
  eventBus.on('import.done', () => recent.clear())
}
trackRecentStyles.$inject = ['eventBus']

// Ce qui est réglé à la main dans le diagramme, sans doublon, le plus récent en tête.
function usedIn(elementRegistry, kind, max = USED_MAX) {
  const read = USED_READERS[kind]
  const seen = new Map()
  elementRegistry.forEach((el) => {
    if (el.type === 'label' || !hasAppearance(el)) return
    const used = read(el)
    if (used && !seen.has(used.key)) seen.set(used.key, { ...used, order: seen.size })
  })
  const rank = (item) => recent.get(`${kind}:${item.key}`) || 0
  return [...seen.values()].sort((a, b) => rank(b) - rank(a) || a.order - b.order).slice(0, max)
}

const usedStyles = (elementRegistry) => usedIn(elementRegistry, 'style').map(({ key, value }) => ({ key, style: value }))
const USED_LABEL = () => T('Used in this diagram', 'Déjà dans le diagramme')
const shapeTitle = ({ fill, stroke }) => [fill && `${T('Fill', 'Fond')} ${fill}`, stroke && `${T('Stroke', 'Contour')} ${stroke}`].filter(Boolean).join(', ')

function describeStyle(style) {
  const font = style.font || {}
  const parts = [
    style.fill && `${T('Fill', 'Fond')} ${style.fill}`,
    style.stroke && `${T('Stroke', 'Contour')} ${style.stroke}`,
    font.name, font.size && `${font.size}`,
    font.isBold && T('bold', 'gras'), font.isItalic && T('italic', 'italique'), font.isUnderline && T('underline', 'souligné'),
    style.textColor && `${T('Text', 'Texte')} ${style.textColor}`,
  ]
  return parts.filter(Boolean).join(', ')
}

function UsedStyles({ element, elements }) {
  const commandStack = useSvc('commandStack')
  const elementRegistry = useSvc('elementRegistry')
  const styles = usedStyles(elementRegistry)
  if (!styles.length) return null
  const targets = elements || [element]
  const current = common(targets, (el) => styleKey(styleOf(el)))
  const label = USED_LABEL()
  return html`<div class="appearance-used">
    <div class="appearance-sublabel">${label}</div>
    <div class="appearance-swatches" role="group" aria-label=${label}>
      ${styles.map(({ key, style }) => html`<button type="button" key=${key}
        class=${'appearance-swatch' + (key === current ? ' is-active' : '')}
        title=${describeStyle(style)} aria-label=${describeStyle(style)} aria-pressed=${key === current ? 'true' : 'false'}
        onClick=${() => pasteStyle(commandStack, targets, style)}><${StylePreview} style=${style} /></button>`)}
    </div>
  </div>`
}

// Aperçu du style copié : la forme et un « A » dans la couleur et la police du texte.
function StylePreview({ style }) {
  const font = style.font || {}
  return html`<span class="appearance-style-preview" aria-hidden="true" style=${{
    background: style.fill || '#FFFFFF', borderColor: style.stroke || '#22242A', color: style.textColor || style.stroke || '#22242A',
    fontFamily: FONTS.find((f) => f.name === font.name)?.family || 'Arial, sans-serif',
    fontWeight: font.isBold ? 700 : 400, fontStyle: font.isItalic ? 'italic' : 'normal', textDecoration: font.isUnderline ? 'underline' : 'none',
  }}>A</span>`
}

// Rouleau du menu du canevas, dans un carré peint avec le style copié : le
// carré prend le fond et le contour de la forme, le rouleau la couleur du
// texte. Sans style copié, le rouleau reste seul, au trait.
const ROLLER_PATHS = html`<rect x="3" y="3" width="13" height="5" rx="1.2" /><path d="M16 5.5h2.5v5H10v3" /><rect x="8.6" y="13.5" width="2.8" height="6" rx="1" />`

function RollerPreview({ style }) {
  return html`<${PaintedIcon} style=${style} paths=${ROLLER_PATHS} viewBox="0 0 22 22" />`
}

// Pipette du bouton Copier le style, dans un carré peint avec le style de
// l'élément sélectionné : on voit ce qui sera copié.
const PIPETTE_PATHS = html`<path d="m2.5 21.5 1-1h2.8l8.6-8.6" /><path d="M3.5 20.5v-2.8l8.6-8.6" /><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z" />`

function PipettePreview({ style }) {
  return html`<${PaintedIcon} style=${style} paths=${PIPETTE_PATHS} viewBox="0 0 24 24" />`
}

// Icône au trait dans un carré : le carré prend le fond et le contour du style,
// l'icône la couleur du texte. Sans style, l'icône reste seule, au trait.
function PaintedIcon({ style, paths, viewBox }) {
  const svg = (color) => html`<svg xmlns="http://www.w3.org/2000/svg" viewBox=${viewBox} fill="none" stroke=${color}
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`
  if (!style) return html`<span class="appearance-roller" aria-hidden="true">${svg('currentColor')}</span>`
  return html`<span class="appearance-roller is-painted" aria-hidden="true"
    style=${{ background: style.fill || '#FFFFFF', borderColor: style.stroke || '#22242A' }}>
    ${svg(style.textColor || style.stroke || '#22242A')}
  </span>`
}

// Intertitre d'une partie du groupe Style (icône en CSS, comme le menu du canevas).
const partTitles = {}
function partTitle(part, label) {
  partTitles[part] ||= function PartTitle({ id }) {
    return html`<h4 class=${'appearance-part-title is-' + part} data-entry-id=${id} data-part=${part}>${label()}</h4>`
  }
  return partTitles[part]
}

function CopyPasteEntry({ element, elements, id }) {
  const commandStack = useSvc('commandStack')
  const eventBus = useSvc('eventBus')
  const targets = elements || [element]
  const [, setVersion] = useState(0)
  useEffect(() => {
    const refresh = () => setVersion((v) => v + 1)
    eventBus.on('appearance.styleCopied', refresh)
    return () => eventBus.off('appearance.styleCopied', refresh)
  }, [eventBus])
  return html`<div class="bio-properties-panel-entry appearance-entry" data-entry-id=${id}>
    <div class="appearance-row">
      ${elements ? null : html`<button type="button" class="appearance-button" id=${id + '-copy'}
        title=${T("Remember this element's colors and text formatting", 'Retenir les couleurs et la mise en forme du texte de cet élément')}
        onClick=${() => copyStyle(eventBus, element)}><${PipettePreview} style=${styleOf(element)} />${T('Copy style', 'Copier le style')}</button>`}
      <button type="button" class="appearance-button" id=${id + '-paste'} disabled=${!copied}
        title=${!copied ? T('Copy a style first', "Copiez d'abord un style") : elements ? T('Apply the copied style to the selected elements', 'Appliquer le style copié aux éléments sélectionnés') : T('Apply the copied style to this element', 'Appliquer le style copié à cet élément')}
        onClick=${() => pasteStyle(commandStack, targets)}>
        <${RollerPreview} style=${copied} />${T('Paste style', 'Coller le style')}
      </button>
    </div>
    <${UsedStyles} element=${element} elements=${elements} />
  </div>`
}

const PIPETTE_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m2.5 21.5 1-1h2.8l8.6-8.6"/><path d="M3.5 20.5v-2.8l8.6-8.6"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>`
const ROLLER_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="13" height="5" rx="1.2"/><path d="M16 5.5h2.5v5H10v3"/><rect x="8.6" y="13.5" width="2.8" height="6" rx="1"/></svg>`

// ── Couleurs de la forme ────────────────────────────────────────────────────

function ShapeColorEntry({ element, elements, id }) {
  const modeling = useSvc('modeling')
  const commandStack = useSvc('commandStack')
  const config = useSvc('config')
  const targets = targetsOf(element, elements)
  const target = targets[0]
  const edge = targets.every((t) => isConnection(t))
  const defaults = defaultColors(target, config?.bpmnRenderer)
  const fill = common(targets, fillOf)
  const stroke = common(targets, strokeOf)
  const set = (colors) => modeling.setColor(targets, colors)
  const swatches = SHAPE_ROW.map((c, i) => html`<${Swatch} key=${i} title=${c.label} fill=${c.fill} stroke=${c.stroke}
    active=${c.fill ? upper(c.fill) === fill && upper(c.stroke) === stroke : !fill && !stroke}
    onClick=${() => setPale(c)} />`)
  // Un fond vif met le texte en blanc. Revenir à un fond pâle retire ce blanc,
  // illisible sur fond clair. Un flux n'a pas de fond : son libellé reste tel quel.
  const whiteText = targets.some((t) => upper(textColorOf(t)) === VIVID_TEXT)
  const shapes = targets.filter((t) => !isConnection(t))
  const setPale = (c) => commandStack.execute('appearance.setShapeColor', {
    elements: targets, colors: { fill: c.fill, stroke: c.stroke }, textColor: whiteText && !edge ? null : undefined,
  })
  // Fond vif : texte blanc sur les formes seulement, un flux garde son libellé.
  const setVivid = (c) => {
    commandStack.execute('appearance.setShapeColor', {
      elements: shapes.length ? shapes : targets, colors: { fill: c.fill, stroke: c.stroke }, textColor: edge ? undefined : VIVID_TEXT,
    })
    const flows = targets.filter((t) => isConnection(t))
    if (shapes.length && flows.length) modeling.setColor(flows, { stroke: c.stroke })
  }
  const vivid = VIVID_ROW.map((c, i) => html`<${Swatch} key=${i} title=${c.label} fill=${c.fill} stroke=${c.stroke}
    active=${c.fill === fill && c.stroke === stroke} onClick=${() => setVivid(c)} />`)
  return html`<div class="bio-properties-panel-entry appearance-entry" data-entry-id=${id}>
    <div class="bio-properties-panel-label">${T('Color', 'Couleur')}</div>
    <div class="appearance-swatch-flow">
      <div class="appearance-swatches" role="group" aria-label=${T('Shape color', 'Couleur de la forme')}>${swatches}</div>
      <div class="appearance-swatches" role="group" aria-label=${T('Vivid shape colors', 'Couleurs vives de la forme')}>${vivid}</div>
    </div>
    ${edge ? null : html`<${ColorField} id=${id + '-fill'} label=${T('Fill', 'Fond')} value=${fill} fallback=${defaults.fill} onChange=${(v) => set({ fill: v })} />`}
    <${ColorField} id=${id + '-stroke'} label=${T('Stroke', 'Contour')} value=${stroke} fallback=${defaults.stroke} onChange=${(v) => set({ stroke: v })} />
  </div>`
}

// ── Texte ───────────────────────────────────────────────────────────────────

function TextStyleEntry({ element, elements: selection, id }) {
  const commandStack = useSvc('commandStack')
  const config = useSvc('config')
  const textRenderer = useSvc('textRenderer')
  const elements = targetsOf(element, selection).filter((t) => !selection || hasText(t))
  const target = elements[0]
  const base = defaultFont(target, textRenderer)
  const baseColor = defaultColors(target, config?.bpmnRenderer).text
  // Plusieurs éléments : un réglage n'est montré actif que s'il est le même partout.
  const fonts = elements.map((t) => fontOf(t) || {})
  const font = Object.fromEntries(['isBold', 'isItalic', 'isUnderline', 'size', 'name'].map((k) => [k, fonts.every((f) => f[k] === fonts[0][k]) ? fonts[0][k] : undefined]))
  const color = common(elements, (t) => upper(textColorOf(t)))
  const toggle = (key, letter, title, cls) => html`<button type="button"
    class=${'appearance-toggle ' + cls + (font[key] ? ' is-active' : '')}
    title=${title} aria-label=${title} aria-pressed=${font[key] ? 'true' : 'false'}
    onClick=${() => applyFont(commandStack, elements, { [key]: !font[key] })}>${letter}</button>`
  // Premier choix : la valeur que le rendu applique sans réglage, par exemple
  // « 12 » ou « Arial », plutôt qu'un simple « Par défaut ».
  const select = (sid, label, value, base, options, onChange) => html`<div class="appearance-select">
    <label for=${sid}>${label}</label>
    <select id=${sid} class="bio-properties-panel-input" value=${value} onChange=${(e) => onChange(e.target.value)}>
      <option value="" style=${base.family ? { fontFamily: base.family } : null}>${base.label || T('Default', 'Par défaut')}</option>
      ${options.map((o) => html`<option value=${o.value} style=${o.family ? { fontFamily: o.family } : null}>${o.label}</option>`)}
    </select>
  </div>`
  return html`<div class="bio-properties-panel-entry appearance-entry" data-entry-id=${id}>
    <div class="bio-properties-panel-label">Style</div>
    <div class="appearance-toggles" role="group" aria-label="Style">
      ${toggle('isBold', T('B', 'G'), T('Bold', 'Gras'), 'is-bold')}
      ${toggle('isItalic', 'I', T('Italic', 'Italique'), 'is-italic')}
      ${toggle('isUnderline', T('U', 'S'), T('Underline', 'Souligné'), 'is-underline')}
    </div>
    <div class="appearance-selects">
      ${select(id + '-size', T('Size', 'Taille'), font.size ? String(font.size) : '', { label: base.size },
        SIZES.map((s) => ({ value: String(s.size), label: `${s.label} (${s.size})` })),
        (v) => applyFont(commandStack, elements, { size: v ? Number(v) : undefined }))}
      ${select(id + '-font', T('Font', 'Police'), font.name || '', { label: base.name, family: base.family },
        FONTS.map((f) => ({ value: f.name, label: f.name, family: f.family })),
        (v) => applyFont(commandStack, elements, { name: v || undefined }))}
    </div>
    <div class="bio-properties-panel-label">${T('Text color', 'Couleur du texte')}</div>
    <div class="appearance-swatch-flow">
    <div class="appearance-swatches" role="group" aria-label=${T('Text color', 'Couleur du texte')}>
      ${TEXT_ROW.map((c, i) => html`<${TextDot} key=${i} title=${c.label} color=${c.color}
        active=${color === c.color} onClick=${() => applyTextColor(commandStack, elements, c.color)} />`)}
    </div>
    <div class="appearance-swatches" role="group" aria-label=${T('More text colors', 'Autres couleurs du texte')}>
      ${CONTRAST_ROW.map((c, i) => html`<${TextDot} key=${i} title=${c.label} color=${c.color}
        active=${color === c.color} onClick=${() => applyTextColor(commandStack, elements, c.color)} />`)}
    </div>
    </div>
    <${ColorField} id=${id + '-color'} label=${T('Other', 'Autre')} value=${color || ''} fallback=${baseColor}
      onChange=${(v) => applyTextColor(commandStack, elements, v)} />
    <div class="appearance-row">
      <button type="button" class="appearance-button" title=${T('Black or white, whichever reads best on the fill', 'Noir ou blanc, le plus lisible sur le fond')}
        onClick=${() => applyTextColor(commandStack, elements, 'auto')}>
        <span class="appearance-icon" dangerouslySetInnerHTML=${{ __html: AUTO_ICON }}></span>Auto
      </button>
      <button type="button" class="appearance-button" title=${T('Remove formatting and color', 'Retirer la mise en forme et la couleur')}
        onClick=${() => resetText(commandStack, elements)}>${T('Default text', 'Texte par défaut')}</button>
    </div>
  </div>`
}

// ── Fournisseur ─────────────────────────────────────────────────────────────

function AppearancePropertiesProvider(propertiesPanel) {
  propertiesPanel.registerProvider(LOW_PRIORITY, this)
}
AppearancePropertiesProvider.$inject = ['propertiesPanel']

AppearancePropertiesProvider.prototype.getGroups = function (element) {
  return (groups) => {
    if (!hasAppearance(element)) return groups
    const target = targetOf(element)
    const entries = [
      { id: 'appearance-title-shape', component: partTitle(SHAPE_PART, () => T('Shape', 'Forme')) },
      { id: 'appearance-shape-color', component: ShapeColorEntry, isEdited: () => !!(fillOf(target) || strokeOf(target)) },
    ]
    if (hasText(target)) {
      entries.push(
        { id: 'appearance-title-text', component: partTitle(TEXT_PART, () => T('Text', 'Texte')) },
        { id: 'appearance-text', component: TextStyleEntry, isEdited: () => !!(fontOf(target) || textColorOf(target)) },
      )
    }
    entries.push(
      { id: 'appearance-title-style', component: partTitle('style', () => T('Copy and paste', 'Copier et coller')) },
      { id: 'appearance-copy-paste', component: CopyPasteEntry },
    )
    const added = [{ id: APPEARANCE_GROUP, label: T('Style', 'Style'), entries }]
    const general = groups.findIndex((g) => g.id === 'general')
    groups.splice(general + 1, 0, ...added)
    return groups
  }
}

// ── Pinceau et bouton A du menu contextuel ──────────────────────────────────
// Pour un seul élément, ils ouvrent un petit menu de couleurs : cinq couleurs
// toutes prêtes, puis jusqu'à trois couleurs déjà dans le diagramme, et un
// bouton « Plus… » qui ouvre le panneau sur le groupe Forme ou Texte. Un
// choix referme le menu.
// Pour plusieurs éléments, le panneau ne s'affiche pas : ils gardent leur menu
// complet (palette du pinceau, menu Texte).

const QUICK_SHAPE = [2, 6, 9, 11, 13].map((i) => COLORS[i])
const QUICK_TEXT = [0, 3, 7, 12, 14].map((i) => TEXT_COLORS[i])
const QUICK_USED_MAX = 3
const QUICK_SHAPE_MENU = 'quick-shape-color'
const QUICK_TEXT_MENU = 'quick-text-color'

const shapeIcon = (fill, stroke) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="22" height="22"><rect x="2.5" y="2.5" width="19" height="19" rx="4" fill="${fill || '#FFFFFF'}" stroke="${stroke || '#22242A'}" stroke-width="3"/></svg>`

function AppearanceContextPad(contextPad, eventBus, propertiesPanel, commandStack, popupMenu, modeling, elementRegistry) {
  contextPad.registerProvider(LOW_PRIORITY, this)
  this._commandStack = commandStack
  this._contextPad = contextPad
  this._popupMenu = popupMenu
  this._modeling = modeling
  this._elementRegistry = elementRegistry
  this._eventBus = eventBus
  let layout = {}
  eventBus.on('propertiesPanel.layoutChanged', ({ layout: current }) => { layout = current || {} })

  this._open = (part) => {
    if (document.body.classList.contains('properties-hidden')) document.getElementById('btn-properties')?.click()
    propertiesPanel.setLayout({ ...layout, groups: { ...(layout.groups || {}), [APPEARANCE_GROUP]: { open: true } } })
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const group = document.querySelector(`#properties-panel [data-group-id="group-${APPEARANCE_GROUP}"]`)
      if (!group) return
      const title = group.querySelector(`.appearance-part-title[data-part="${part}"]`) || group
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      title.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' })
      group.querySelector('.bio-properties-panel-group-header')?.focus?.({ preventScroll: true })
    }))
  }

  // Un style copié fait apparaître le rouleau : on redessine le menu ouvert.
  eventBus.on('appearance.styleCopied', () => {
    const target = contextPad._current?.target
    if (target) contextPad.open(target, true)
  })

  popupMenu.registerProvider(QUICK_SHAPE_MENU, { getPopupMenuEntries: (element) => this._shapeEntries(element) })
  popupMenu.registerProvider(QUICK_TEXT_MENU, { getPopupMenuEntries: (element) => this._textEntries(element) })
}
AppearanceContextPad.$inject = ['contextPad', 'eventBus', 'propertiesPanel', 'commandStack', 'popupMenu', 'modeling', 'elementRegistry']

// Ouvre un petit menu sous le menu contextuel, comme le menu Texte.
AppearanceContextPad.prototype._openMenu = function (element, menu, title, event) {
  const rect = this._contextPad.getPad(element).html.getBoundingClientRect()
  this._popupMenu.open(element, menu, { x: rect.left, y: rect.bottom + 5, cursor: { x: event.x, y: event.y } }, { title, width: 190 })
}

// Bas du menu : revenir à la couleur par défaut, ou ouvrir le panneau.
AppearanceContextPad.prototype._moreEntries = function (prefix, part, reset, isDefault) {
  const group = { id: 'more' }
  return {
    [prefix + '-default']: {
      label: T('Default', 'Par défaut'),
      title: T('Back to the default color', 'Revenir à la couleur par défaut'),
      className: isDefault ? 'is-active' : '',
      group,
      action: reset,
    },
    [prefix + '-more']: {
      label: T('More…', 'Plus…'),
      title: T('More options in the panel', "Plus d'options dans le panneau"),
      group,
      action: () => { this._popupMenu.close(); this._open(part) },
    },
  }
}

AppearanceContextPad.prototype._shapeEntries = function (element) {
  const target = targetOf(element)
  const fill = fillOf(target)
  const stroke = strokeOf(target)
  const set = (colors) => () => { this._popupMenu.close(); this._modeling.setColor([target], colors) }
  const isActive = (c) => upper(c.fill) === fill && upper(c.stroke) === stroke
  const entries = {}
  QUICK_SHAPE.forEach((c, i) => {
    entries[`quick-shape-${i}`] = {
      title: c.label, imageHtml: shapeIcon(c.fill, c.stroke), className: isActive(c) ? 'is-active' : '',
      group: { id: 'quick' }, action: set({ fill: c.fill, stroke: c.stroke }),
    }
  })
  const used = { id: 'used', name: USED_LABEL() }
  usedIn(this._elementRegistry, 'shape', QUICK_USED_MAX).forEach(({ value }, i) => {
    entries[`quick-shape-used-${i}`] = {
      title: shapeTitle(value), imageHtml: shapeIcon(value.fill, value.stroke), className: isActive(value) ? 'is-active' : '',
      group: used, action: set({ fill: value.fill, stroke: value.stroke }),
    }
  })
  return { ...entries, ...this._moreEntries('quick-shape', SHAPE_PART, set({ fill: undefined, stroke: undefined }), !fill && !stroke) }
}

AppearanceContextPad.prototype._textEntries = function (element) {
  const target = targetOf(element)
  const color = upper(textColorOf(target))
  const set = (value) => () => { this._popupMenu.close(); applyTextColor(this._commandStack, [target], value) }
  const entries = {}
  QUICK_TEXT.forEach((c, i) => {
    entries[`quick-text-${i}`] = {
      title: c.label, imageHtml: textDot(c.color), className: color === c.color ? 'is-active' : '',
      group: { id: 'quick' }, action: set(c.color),
    }
  })
  const used = { id: 'used', name: USED_LABEL() }
  usedIn(this._elementRegistry, 'text', QUICK_USED_MAX).forEach(({ value }, i) => {
    entries[`quick-text-used-${i}`] = {
      title: value, imageHtml: textSwatch(value), className: color === value ? 'is-active' : '',
      group: used, action: set(value),
    }
  })
  return { ...entries, ...this._moreEntries('quick-text', TEXT_PART, set(null), !color) }
}

// Pipette : retient le style de l'élément, comme Copier le style du panneau.
AppearanceContextPad.prototype._copyEntry = function (element) {
  return {
    'copy-style': {
      group: 'edit',
      title: T('Copy style', 'Copier le style'),
      html: `<div class="entry">${PIPETTE_ICON}</div>`,
      action: { click: () => copyStyle(this._eventBus, element) },
    },
  }
}

AppearanceContextPad.prototype._pasteEntry = function (elements) {
  if (!copied || !pasteTargets(elements).length) return {}
  return {
    'paste-style': {
      group: 'edit',
      title: T('Paste style', 'Coller le style'),
      html: `<div class="entry">${ROLLER_ICON}</div>`,
      action: { click: () => pasteStyle(this._commandStack, elements) },
    },
  }
}

AppearanceContextPad.prototype.getMultiElementContextPadEntries = function (elements) {
  return this._pasteEntry(elements)
}

AppearanceContextPad.prototype.getContextPadEntries = function (element) {
  return (entries) => {
    if (!hasAppearance(element)) return entries
    const redirect = (key, menu, title) => {
      if (!entries[key]) return
      entries[key] = { ...entries[key], action: { click: (event) => this._openMenu(element, menu, title, event) } }
    }
    redirect('set-color', QUICK_SHAPE_MENU, T('Shape color', 'Couleur de la forme'))
    if (hasText(targetOf(element))) redirect('label-style', QUICK_TEXT_MENU, T('Text color', 'Couleur du texte'))
    return { ...entries, ...this._copyEntry(element), ...this._pasteEntry([element]) }
  }
}

// ── Sélection multiple ──────────────────────────────────────────────────────
// Le panneau de bpmn-js ne montre qu'un texte d'attente pour plusieurs éléments. À la place,
// le groupe Style s'affiche pour toute la sélection : Coller le style (l'usage de Copier le
// style), couleurs de la forme, texte et styles du diagramme, posés sur tous les éléments en
// une seule étape d'annulation par geste. Copier le style n'y figure pas : il faut un modèle.

function MultiStyle({ elements }) {
  const withText = elements.some(hasText)
  const n = elements.length
  return html`<div class="bio-properties-panel bio-theme-parent multi-style">
    <div class="bio-properties-panel-header">
      <div class="bio-properties-panel-header-labels">
        <div class="bio-properties-panel-header-type">${T('Selection', 'Sélection')}</div>
        <div class="bio-properties-panel-header-label">${T(`${n} elements`, `${n} éléments`)}</div>
      </div>
    </div>
    <div class="bio-properties-panel-scroll-container">
      <div class="bio-properties-panel-group" data-group-id=${'group-' + APPEARANCE_GROUP}>
        <div class="bio-properties-panel-group-header open"><div class="bio-properties-panel-group-header-title">Style</div></div>
        <div class="bio-properties-panel-group-entries open">
          <${partTitle('style', () => T('Copy and paste', 'Copier et coller'))} id="multi-title-style" />
          <${CopyPasteEntry} elements=${elements} id="multi-copy-paste" />
          <${partTitle(SHAPE_PART, () => T('Shape', 'Forme'))} id="multi-title-shape" />
          <${ShapeColorEntry} elements=${elements} id="multi-shape-color" />
          ${withText ? html`<${partTitle(TEXT_PART, () => T('Text', 'Texte'))} id="multi-title-text" />
          <${TextStyleEntry} elements=${elements} id="multi-text" />` : null}
        </div>
      </div>
    </div>
  </div>`
}

function MultiStylePanel(eventBus, selection, injector, config) {
  const parent = typeof config?.parent === 'string' ? document.querySelector(config.parent) : config?.parent
  if (!parent) return
  const box = document.createElement('div')
  box.className = 'multi-style-box'
  box.hidden = true
  parent.append(box)
  let shown = []
  const update = () => {
    const targets = pasteTargets(selection.get())
    shown = selection.get().length > 1 && targets.length ? targets : []
    parent.classList.toggle('multi-style-on', shown.length > 0)
    box.hidden = !shown.length
    render(shown.length ? html`<${MultiServices.Provider} value=${injector}><${MultiStyle} elements=${shown} /></${MultiServices.Provider}>` : null, box)
  }
  eventBus.on('selection.changed', update)
  eventBus.on(['elements.changed', 'appearance.styleCopied'], () => { if (shown.length) update() })
  eventBus.on('diagram.destroy', () => { render(null, box); box.remove() })
}
MultiStylePanel.$inject = ['eventBus', 'selection', 'injector', 'config.propertiesPanel']

export const AppearancePanelModule = {
  __init__: ['appearancePropertiesProvider', 'appearanceContextPad', 'appearanceMultiStyle', registerPasteStyle, registerShapeColor, trackRecentStyles],
  appearanceMultiStyle: ['type', MultiStylePanel],
  appearancePropertiesProvider: ['type', AppearancePropertiesProvider],
  appearanceContextPad: ['type', AppearanceContextPad],
}
