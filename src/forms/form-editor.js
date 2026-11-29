// Fenêtre d'édition du formulaire d'une tâche (mode Expert, module Formulaires).
//
// form-js n'est chargé qu'à la première ouverture (import dynamique) : l'éditeur BPMN ne paie
// rien au démarrage. Deux onglets : Modifier (l'éditeur form-js, par glisser-déposer) et
// Aperçu (le formulaire tel que le verra la personne, avec les données qu'il enverrait).
// À la fermeture, les changements sont rangés dans le .bpmn en une seule commande (Ctrl+Z).
// Un formulaire que form-js refuse d'ouvrir n'est jamais réécrit : il reste tel quel dans le
// diagramme, et Exporter .form le rend pour qu'on le corrige ailleurs.
// Le filigrane bpmn.io de form-js reste visible, comme le veut sa licence.

import { lang, T } from '../i18n/lang.js'
import frBpmn from '../i18n/fr.js'
import { EXPORTER, checkForm, previewLimits } from './form-store.js'
import { useFrenchDefaults, localizeFormDom, frenchError } from './form-js-defaults.js'

let loading = null

// Charge form-js une fois : { FormEditor, Form, additionalModules }.
export function loadFormJs() {
  loading ||= Promise.all([
    import('@bpmn-io/form-js-editor'),
    import('@bpmn-io/form-js-viewer'),
    import('./form-js-fr.js'),
    import('@bpmn-io/form-js-viewer/dist/assets/form-js.css'),
    import('@bpmn-io/form-js-viewer/dist/assets/flatpickr/light.css'),
    import('@bpmn-io/form-js-editor/dist/assets/form-js-editor.css'),
    import('@bpmn-io/form-js-editor/dist/assets/dragula.css'),
    import('flatpickr'),
    import('flatpickr/dist/l10n/fr.js'),
  ]).then(([{ FormEditor }, { Form }, { default: frForm }, , , , , flatpickrModule, frLocale]) => {
    // Calendrier des champs Date en français (le format jj/mm/aaaa suit, lui, la langue du navigateur).
    const flatpickr = flatpickrModule.default || flatpickrModule
    const french = frLocale.French || frLocale.default?.French || frLocale.default?.fr
    if (lang === 'fr' && french) flatpickr.localize(french)
    const translate = (template, replacements = {}) =>
      (lang === 'fr' ? frForm[template] ?? frBpmn[template] ?? template : template).replace(/{([^}]+)}/g, (_, k) => (k in replacements ? replacements[k] : `{${k}}`))
    return { FormEditor, Form, additionalModules: [{ translate: ['value', translate] }] }
  })
  loading.catch(() => { loading = null })
  return loading
}

let dialog = null
let current = null // { editor, viewer, baseline, failed, onSave, download, fileName, sampleKey }
// Données d'essai de l'aperçu, par formulaire, le temps de la session (rien n'est rangé dans le .bpmn).
const samples = new Map()
const say2 = (id, text) => {
  const el = dialog.querySelector(id)
  el.textContent = text
  el.hidden = !text
}

function build() {
  dialog = document.createElement('dialog')
  dialog.id = 'form-dialog'
  dialog.innerHTML = `
    <div class="fm-head">
      <button type="button" class="btn" id="fm-back" data-icon="undo"></button>
      <div class="fm-title"><small id="fm-subtitle"></small><h2 id="fm-name"></h2></div>
      <div class="fm-tabs" role="tablist">
        <button type="button" role="tab" data-view="edit">${T('Edit', 'Modifier')}</button>
        <button type="button" role="tab" data-view="preview">${T('Preview', 'Aperçu')}</button>
      </div>
      <span class="fm-grow"></span>
      <button type="button" class="btn" id="fm-export" data-icon="save" title="${T('This form as a .form file, for Camunda Modeler or a form-js application', 'Ce formulaire en fichier .form, pour Camunda Modeler ou une application form-js')}">${T('Export .form', 'Exporter .form')}</button>
      <button type="button" class="btn icon-only fm-close" aria-label="${T('Close', 'Fermer')}" title="${T('Close (Esc)', 'Fermer (Échap)')}">×</button>
    </div>
    <p class="fm-status" id="fm-status" role="status" hidden></p>
    <p class="fm-findings" id="fm-findings" role="status" hidden></p>
    <div class="fm-main">
      <div class="fm-body" id="fm-edit"></div>
      <div class="fm-preview" id="fm-preview" hidden>
        <div class="fm-preview-col">
          <p class="fm-preview-note" id="fm-preview-note" hidden></p>
          <div class="fm-preview-form" id="fm-preview-form"></div>
          <div class="fm-preview-actions">
            <button type="button" class="btn" id="fm-preview-reset">${T('Reset', 'Réinitialiser')}</button>
            <button type="button" class="btn primary" id="fm-preview-submit">${T('Submit', 'Envoyer')}</button>
          </div>
        </div>
        <aside class="fm-preview-data">
          <h3>${T('Data sent', 'Données envoyées')}</h3>
          <p class="hint">${T('Fill in the form and click Submit: here are the process variables it would fill in.', 'Remplissez le formulaire et cliquez sur Envoyer : voici les variables du processus qu\'il remplirait.')}</p>
          <pre id="fm-preview-out">{}</pre>
          <h3 class="fm-sample-title">${T('Test data', 'Données d\'essai')}</h3>
          <p class="hint">${T('Process variables the form receives, in JSON: they fill tables, document previews, options taken from a variable, conditions and texts. Kept until the page is closed, never saved in the diagram.', 'Variables du processus que le formulaire reçoit, en JSON : elles alimentent tableaux, aperçus de document, options tirées d\'une variable, conditions et textes. Gardées jusqu\'à la fermeture de la page, jamais rangées dans le diagramme.')}</p>
          <textarea id="fm-sample" rows="7" spellcheck="false" placeholder='{ "lignes": [{ "id": 1, "name": "Repas", "date": "2026-11-28" }] }'></textarea>
          <p class="fm-sample-error" id="fm-sample-error" role="alert" hidden></p>
          <button type="button" class="btn" id="fm-sample-apply">${T('Apply', 'Appliquer')}</button>
        </aside>
      </div>
    </div>`
  document.body.append(dialog)
  dialog.querySelector('.fm-close').addEventListener('click', () => close())
  dialog.querySelector('#fm-back').addEventListener('click', () => close())
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault()
    // Échap pendant une saisie ferme d'abord la saisie, pas la fenêtre.
    if (dialog.querySelector('.fm-main').contains(document.activeElement) && document.activeElement.matches('input, select, textarea, [contenteditable]')) {
      document.activeElement.blur()
      return
    }
    close()
  })
  for (const tab of dialog.querySelectorAll('.fm-tabs [data-view]')) tab.addEventListener('click', () => showView(tab.dataset.view))
  dialog.querySelector('#fm-preview-submit').addEventListener('click', () => current?.viewer?.submit())
  dialog.querySelector('#fm-preview-reset').addEventListener('click', () => {
    current?.viewer?.reset()
    dialog.querySelector('#fm-preview-out').textContent = '{}'
  })
  dialog.querySelector('#fm-export').addEventListener('click', () => {
    if (!current) return
    // Formulaire refusé par form-js : on rend celui du diagramme, tel quel.
    const schema = current.failed ? current.schema : currentSchema()
    current.download(JSON.stringify(schema, null, 2), `${current.fileName()}.form`, 'application/json')
  })
  dialog.querySelector('#fm-sample-apply').addEventListener('click', () => applySample())
  if (lang === 'fr') localizeFormDom(dialog)
}

const currentSchema = () => ({ ...current.editor.saveSchema(), exporter: EXPORTER })

// Lit la zone Données d'essai. Renvoie l'objet, ou null (avec un message) si le JSON ne va pas.
function readSample() {
  const text = dialog.querySelector('#fm-sample').value.trim()
  if (!text) {
    say2('#fm-sample-error', '')
    return {}
  }
  try {
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(T('expected an object such as { "amount": 120 }', 'il faut un objet, comme { "montant": 120 }'))
    say2('#fm-sample-error', '')
    return data
  } catch (err) {
    say2('#fm-sample-error', T(`Test data not applied: ${err.message}`, `Données d'essai non appliquées : ${err.message}`))
    return null
  }
}

function applySample() {
  if (!current) return
  const data = readSample()
  if (data === null) return
  samples.set(current.sampleKey, dialog.querySelector('#fm-sample').value)
  showView('preview')
}

// Constats sur les clés pendant l'édition (doublon, nom de variable invalide).
function showFindings() {
  if (!current || current.failed) return say2('#fm-findings', '')
  let findings = []
  try {
    findings = checkForm(current.editor.saveSchema()).filter((f) => f.code === 'bad-key' || f.code === 'duplicate-key')
  } catch { /* schéma en cours de modification */ }
  say2('#fm-findings', findings.map((f) => (lang === 'fr' ? f.fr : f.text)).join(' '))
}

const LIMIT_NAMES = {
  image: () => T('external image', 'image externe'),
  iframe: () => T('iframe', 'iframe'),
  documentPreview: () => T('document preview', 'aperçu de document'),
}
function showLimits(schema) {
  const limits = previewLimits(schema)
  if (!limits.length) return say2('#fm-preview-note', '')
  const list = limits.map((l) => `${LIMIT_NAMES[l.type]()}${l.label ? ` « ${l.label} »` : ''}`).join(', ')
  say2('#fm-preview-note', T(
    `This preview cannot show external content (${list}): the security policy of BPMN Pilot only lets the page load its own files. These components will show in the application that runs the form, such as Camunda Tasklist.`,
    `Cet aperçu ne peut pas montrer de contenu externe (${list}) : la politique de sécurité de BPMN Pilot ne laisse la page charger que ses propres fichiers. Ces composants s'afficheront dans l'application qui exécute le formulaire, Camunda Tasklist par exemple.`))
}

function say(text, error = false) {
  const status = dialog.querySelector('#fm-status')
  status.textContent = text
  status.hidden = !text
  status.classList.toggle('error', !!error)
}

async function showView(view) {
  for (const tab of dialog.querySelectorAll('.fm-tabs [data-view]')) {
    tab.classList.toggle('on', tab.dataset.view === view)
    tab.setAttribute('aria-selected', String(tab.dataset.view === view))
  }
  dialog.querySelector('#fm-edit').hidden = view !== 'edit'
  dialog.querySelector('#fm-preview').hidden = view !== 'preview'
  if (view !== 'preview' || !current || current.failed) return
  const { Form, additionalModules } = await loadFormJs()
  current.viewer?.destroy()
  const host = dialog.querySelector('#fm-preview-form')
  host.replaceChildren()
  const out = dialog.querySelector('#fm-preview-out')
  out.textContent = '{}'
  current.viewer = new Form({ container: host, additionalModules })
  current.viewer.on('submit', ({ data, errors }) => {
    out.textContent = Object.keys(errors || {}).length ? T('The form has errors: see the fields in red.', 'Le formulaire a des erreurs : voir les champs en rouge.') : JSON.stringify(data, null, 2)
  })
  const schema = currentSchema()
  showLimits(schema)
  try {
    await current.viewer.importSchema(schema, readSample() || {})
  } catch (err) {
    say(T(`The preview cannot show this form: ${err.message}`, `L'aperçu ne peut pas afficher ce formulaire : ${frenchError(err.message)}`), true)
  }
}

// options : { schema, title, subtitle, fileName(), download(content, name, type), onSave(schema) }
export async function openFormEditor(options) {
  if (!dialog) build()
  if (current) close({ save: true })
  dialog.querySelector('#fm-name').textContent = options.title
  dialog.querySelector('#fm-subtitle').textContent = options.subtitle || ''
  dialog.querySelector('#fm-back').textContent = T('Back to the diagram', 'Retour au diagramme')
  say(T('Loading the form editor…', 'Chargement de l\'éditeur de formulaires…'))
  if (!dialog.open) dialog.showModal()
  let lib
  try {
    lib = await loadFormJs()
  } catch (err) {
    say(T(`The form editor cannot load: ${err.message}`, `L'éditeur de formulaires ne se charge pas : ${err.message}`), true)
    return
  }
  const host = dialog.querySelector('#fm-edit')
  host.replaceChildren()
  const editor = new lib.FormEditor({ container: host, additionalModules: lib.additionalModules, exporter: EXPORTER })
  if (lang === 'fr') useFrenchDefaults(editor)
  const sampleKey = `${options.fileName()}|${options.schema?.id || ''}`
  current = { ...options, editor, viewer: null, baseline: '', failed: false, sampleKey }
  dialog.querySelector('#fm-sample').value = samples.get(sampleKey) || ''
  say2('#fm-sample-error', '')
  say2('#fm-findings', '')
  try {
    await editor.importSchema(options.schema)
    current.baseline = JSON.stringify(editor.saveSchema())
    say('')
    editor.on('changed', showFindings)
    showFindings()
  } catch (err) {
    // Rien ne sera rangé à la fermeture : le formulaire du diagramme reste intact.
    current.failed = true
    host.replaceChildren()
    say(T(
      `This form cannot be opened: ${err.message}. It is kept as it is in the diagram: Export .form gives it back so you can fix it.`,
      `Ce formulaire ne s'ouvre pas : ${frenchError(err.message)}. Il est gardé tel quel dans le diagramme : Exporter .form le rend pour le corriger.`), true)
  }
  dialog.querySelector('.fm-tabs [data-view=preview]').disabled = current.failed
  showView('edit')
}

export function close({ save = true } = {}) {
  if (!current) {
    dialog?.close()
    return
  }
  const { editor, viewer, baseline, onSave, failed } = current
  if (save && !failed) {
    try {
      const schema = editor.saveSchema()
      if (JSON.stringify(schema) !== baseline) onSave?.({ ...schema, exporter: EXPORTER })
    } catch (err) {
      console.warn('Form not saved:', err)
    }
  }
  viewer?.destroy()
  editor.destroy()
  current = null
  if (dialog.open) dialog.close()
}
