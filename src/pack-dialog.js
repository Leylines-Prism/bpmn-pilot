// Exporter > Pack du projet : la fenêtre qui montre les niveaux du projet et laisse choisir
// les documents à joindre. La fabrication de l'archive est dans src/main.js (buildPack), qui
// a la main sur le canevas ; le format est décrit dans src/project-pack.js.

import { T } from './i18n/lang.js'
import { addDialogClose } from './dialog-close.js'

const KEY = 'bpmn-editor-pack-options'

// Documents proposés pour chaque niveau. Le .bpmn est toujours là.
const PACK_OPTIONS = [
  { id: 'models', on: true, en: 'Decisions (.dmn) and task forms (.form)', fr: 'Décisions (.dmn) et formulaires (.form)' },
  { id: 'versions', on: true, en: 'Named versions (.bpmn files in versions/)', fr: 'Versions nommées (fichiers .bpmn dans versions/)' },
  { id: 'svg', on: true, en: 'Image of the diagram (SVG)', fr: 'Image du diagramme (SVG)' },
  { id: 'pdf', on: false, en: 'Diagram as PDF', fr: 'Diagramme en PDF' },
  { id: 'doc-html', on: true, en: 'Documentation page (HTML)', fr: 'Page de documentation (HTML)' },
  { id: 'sheets-pdf', on: false, en: 'Procedure sheets (PDF)', fr: 'Fiches de procédure (PDF)' },
  { id: 'sheets-docx', on: false, en: 'Procedure sheets (Word)', fr: 'Fiches de procédure (Word)' },
  { id: 'sheets-md', on: false, en: 'Procedure sheets (Markdown)', fr: 'Fiches de procédure (Markdown)' },
  { id: 'report-pdf', on: false, expert: true, en: 'Process report (PDF)', fr: 'Rapport de processus (PDF)' },
  { id: 'report-md', on: false, expert: true, en: 'Process report (Markdown)', fr: 'Rapport de processus (Markdown)' },
]

function readChoices() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (saved && typeof saved === 'object') return saved
  } catch { /* stockage indisponible */ }
  return {}
}

// collect() → [{ name, depth, missing }]. build(levels, choices, progress) → crée et livre le .zip.
export function setupPackDialog({ button, collect, build, isExpert, isEmpty }) {
  button.addEventListener('click', async () => {
    if (isEmpty()) {
      alert(T('The diagram is empty: nothing to pack.', 'Le diagramme est vide : rien à mettre dans le pack.'))
      return
    }
    let levels
    try {
      levels = await collect()
    } catch (err) {
      alert(T('Project pack failed: ', 'Pack du projet impossible : ') + err.message)
      return
    }
    open(levels)
  })

  function open(levels) {
    const saved = readChoices()
    const expert = isExpert()
    const options = PACK_OPTIONS.filter((o) => expert || !o.expert)
    const dialog = document.createElement('dialog')
    dialog.id = 'pack-dialog'
    dialog.innerHTML = `
      <form method="dialog">
        <h2>${T('Project pack', 'Pack du projet')}</h2>
        <p class="hint"></p>
        <ul class="pack-tree"></ul>
        <fieldset><legend>${T('Also include, for each level', 'Joindre aussi, pour chaque niveau')}</legend></fieldset>
        <p class="hint pack-note"></p>
        <p class="error" role="alert"></p>
        <div class="actions"><span class="grow"></span>
          <button type="button" class="btn" id="pack-cancel">${T('Cancel', 'Annuler')}</button>
          <button type="submit" class="btn primary" id="pack-ok" data-icon="save">${T('Create the pack', 'Créer le pack')}</button>
        </div>
      </form>`
    addDialogClose(dialog, { help: ['help.html#project-pack', 'aide.html#pack-du-projet'] })
    document.body.appendChild(dialog)
    const $ = (sel) => dialog.querySelector(sel)
    $('.hint').textContent = levels.length > 1
      ? T(`${levels.length} levels: the open diagram's map, from its top level. Each level gets its own folder with its .bpmn file.`, `${levels.length} niveaux : la carte du diagramme ouvert, depuis son niveau le plus haut. Chaque niveau a son dossier avec son fichier .bpmn.`)
      : T('One level: the open diagram has no linked sub-level. It gets a folder with its .bpmn file.', 'Un niveau : le diagramme ouvert n\'a pas de sous-niveau lié. Il a son dossier avec son fichier .bpmn.')
    const tree = $('.pack-tree')
    for (const level of levels) {
      const li = document.createElement('li')
      li.style.marginLeft = `${level.depth * 16}px`
      li.textContent = level.name
      tree.append(li)
      for (const name of level.missing) {
        const miss = document.createElement('li')
        miss.style.marginLeft = `${(level.depth + 1) * 16}px`
        miss.className = 'pack-missing'
        miss.textContent = T(`${name} (missing from My diagrams)`, `${name} (absent de Mes diagrammes)`)
        tree.append(miss)
      }
    }
    const fieldset = $('fieldset')
    for (const o of options) {
      const label = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.name = o.id
      box.checked = typeof saved[o.id] === 'boolean' ? saved[o.id] : o.on
      label.append(box, ' ', T(o.en, o.fr))
      fieldset.append(label)
    }
    $('.pack-note').textContent = levels.length > 1
      ? T('Each level is opened in turn to make its documents, then the open diagram comes back. Undo starts again from there. A README.md lists the levels and how to reopen the pack.',
        'Chaque niveau est ouvert à tour de rôle pour faire ses documents, puis le diagramme ouvert revient. Annuler repart de là. Un README.md liste les niveaux et dit comment rouvrir le pack.')
      : T('A README.md lists the files and how to reopen the pack.', 'Un README.md liste les fichiers et dit comment rouvrir le pack.')
    const ok = $('#pack-ok')
    const error = $('.error')
    $('#pack-cancel').addEventListener('click', () => dialog.close())
    dialog.addEventListener('close', () => dialog.remove())
    $('form').addEventListener('submit', async (e) => {
      e.preventDefault()
      const choices = Object.fromEntries([...fieldset.querySelectorAll('input')].map((b) => [b.name, b.checked]))
      try { localStorage.setItem(KEY, JSON.stringify({ ...saved, ...choices })) } catch { /* stockage indisponible */ }
      ok.disabled = true
      error.textContent = ''
      try {
        await build(choices, (done, total) => { ok.textContent = T(`Level ${done} of ${total}…`, `Niveau ${done} sur ${total}…`) })
        dialog.close()
      } catch (err) {
        console.error('Project pack error:', err)
        error.textContent = T('Project pack failed: ', 'Pack du projet impossible : ') + err.message
        ok.textContent = T('Create the pack', 'Créer le pack')
        ok.disabled = false
      }
    })
    dialog.showModal()
  }
}
