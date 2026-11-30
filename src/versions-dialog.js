// Versions nommées d'un diagramme de « Mes diagrammes » : des jalons (« v1 validée métier »), à
// comparer avec le diagramme actuel ou entre eux, et à restaurer.
//
//   - Une version vit là où vit son diagramme : dans le navigateur (IndexedDB) ou sur le serveur
//     (version docker, dossier .versions). Elle suit le diagramme dans le pack du projet (.zip).
//   - « Toute la carte » enregistre la même version sur chaque niveau de la carte (src/sub-levels.js),
//     avec un identifiant de groupe commun. Restaurer une telle version remet toute la carte.
//   - Restaurer garde d'abord l'état actuel dans une version « Avant restauration ». Pour le
//     diagramme ouvert, la restauration passe par l'historique : Ctrl+Z la défait.
//   - Les outils save_version et list_versions (src/ai/tools.js) passent par saveVersion et listOpen.

import { lang, T } from './i18n/lang.js'
import { addDialogClose } from './dialog-close.js'
import { confirmDialog } from './confirm-dialog.js'

const newId = () =>
  (crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`).toLowerCase()

const formatDate = (iso) => {
  try {
    return new Date(iso).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })
  } catch {
    return iso || ''
  }
}
const formatSize = (bytes) => {
  const mb = bytes / (1024 * 1024)
  return mb >= 1 ? `${mb.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US', { maximumFractionDigits: 1 })} ${T('MB', 'Mo')}` : `${Math.max(1, Math.round(bytes / 1024))} ${T('KB', 'Ko')}`
}
const refOfKey = (key) => {
  const at = String(key).indexOf(':')
  return at > 0 ? { place: key.slice(0, at), id: key.slice(at + 1) } : null
}
const keyOf = (ref) => `${ref.place}:${ref.id}`

// library : src/diagram-library.js. getXml() : XML du diagramme ouvert. reloadOpen(xml) : remplace
// le diagramme ouvert, de façon annulable, et le garde dans Mes diagrammes. collectMap() : niveaux
// de la carte du diagramme ouvert, [{ key, name, xml }] (key « lieu:id », ou « open »).
// compare({ before, after, title }) : vue Avant/après. deliver(content, name, ext, type) : export.
export function setupVersions({ library, getXml, getName, reloadOpen, collectMap, compare, deliver, setStatus, track = () => {} }) {
  let ref = null // diagramme montré : { place, id, name }
  let rows = []
  let mapLevels = []

  const dialog = document.createElement('dialog')
  dialog.id = 'versions-dialog'
  dialog.innerHTML = `
    <form method="dialog">
      <h2>${T('Versions', 'Versions')}</h2>
      <p class="hint" id="versions-hint"></p>
      <div class="versions-unsaved" hidden>
        <p class="hint">${T('The open diagram is not in My diagrams yet. Save it there to give it versions.', 'Le diagramme ouvert n\'est pas encore dans Mes diagrammes. Enregistrez-le pour lui donner des versions.')}</p>
        <div class="actions"><button type="button" class="btn primary" data-icon="library" id="versions-keep">${T('Save in My diagrams', 'Enregistrer dans Mes diagrammes')}</button></div>
      </div>
      <div class="versions-body">
        <div class="library-save">
          <label class="field">${T('Version name', 'Nom de la version')}
            <input type="text" id="version-name" maxlength="120" spellcheck="false" autocomplete="off" placeholder="${T('e.g. v1 approved by the business', 'ex. v1 validée métier')}" />
          </label>
          <label class="field">${T('Note (optional)', 'Note (facultative)')}
            <input type="text" id="version-note" maxlength="1000" autocomplete="off" />
          </label>
        </div>
        <label class="version-map" hidden><input type="checkbox" id="version-map" /> <span></span></label>
        <div class="actions">
          <button type="button" class="btn primary" data-icon="save" id="version-save">${T('Save a version', 'Enregistrer une version')}</button>
        </div>
        <p class="status" id="versions-status" role="status"></p>
        <div class="versions-compare-field" hidden>
          <label for="version-compare-target">${T('Compare with', 'Comparer avec')}</label>
          <select id="version-compare-target"></select>
        </div>
        <div class="library-list" id="versions-list"></div>
        <p class="hint" id="versions-storage"></p>
      </div>
      <div class="actions">
        <span class="grow"></span>
        <button type="submit" class="btn" value="close">${T('Close', 'Fermer')}</button>
      </div>
    </form>`
  addDialogClose(dialog, { help: ['help.html#versions', 'aide.html#versions'] })
  document.body.appendChild(dialog)

  const $ = (sel) => dialog.querySelector(sel)
  const status = $('#versions-status')
  const nameField = $('#version-name')
  const noteField = $('#version-note')
  const mapBox = $('#version-map')
  const target = $('#version-compare-target')

  const say = (msg, error = false) => {
    status.textContent = msg
    status.classList.toggle('error', error)
  }
  const isOpen = (r) => {
    const l = library.linked()
    return !!(l && r && l.place === r.place && l.id === r.id)
  }
  async function currentXml(r) {
    if (isOpen(r)) return getXml()
    const item = await library.getItem(r)
    if (!item?.xml) throw new Error(T('this diagram no longer exists in My diagrams', 'ce diagramme n\'existe plus dans Mes diagrammes'))
    return item.xml
  }

  // Niveaux de la carte du diagramme ouvert, enregistrés dans Mes diagrammes : [{ ref, name, xml }].
  async function savedMapLevels() {
    const levels = await collectMap()
    return levels.map((l) => ({ ref: refOfKey(l.key), name: l.name, xml: l.xml })).filter((l) => l.ref && l.ref.place && l.ref.id)
  }

  async function render() {
    const unsaved = !ref
    $('.versions-unsaved').hidden = !unsaved
    $('.versions-body').hidden = unsaved
    if (unsaved) {
      $('#versions-hint').textContent = ''
      return
    }
    $('#versions-hint').textContent = T(
      `Named milestones of “${ref.name}” (${library.placeLabel(ref.place)}), to compare or restore later.`,
      `Jalons nommés de « ${ref.name} » (${library.placeLabel(ref.place)}), à comparer ou à restaurer plus tard.`)
    mapLevels = isOpen(ref) ? await savedMapLevels().catch(() => []) : []
    const mapLabel = $('.version-map')
    mapLabel.hidden = mapLevels.length < 2
    mapLabel.querySelector('span').textContent = T(
      `Whole map: the same version on its ${mapLevels.length} levels`,
      `Toute la carte : la même version sur ses ${mapLevels.length} niveaux`)
    if (mapLabel.hidden) mapBox.checked = false
    try {
      rows = await library.versions.list(ref)
    } catch (err) {
      rows = []
      say(T(`Cannot list the versions: ${err?.message || err}`, `Impossible de lister les versions : ${err?.message || err}`), true)
    }
    renderCompareTarget()
    renderList()
    renderStorage()
  }

  function renderCompareTarget() {
    const kept = target.value
    target.replaceChildren(new Option(isOpen(ref) ? T('the open diagram', 'le diagramme ouvert') : T('the saved diagram', 'le diagramme enregistré'), ''))
    for (const v of rows) target.append(new Option(`${v.name} · ${formatDate(v.createdAt)}`, v.id))
    target.value = rows.some((v) => v.id === kept) ? kept : ''
    $('.versions-compare-field').hidden = rows.length === 0
  }

  function renderList() {
    const list = $('#versions-list')
    list.replaceChildren()
    if (!rows.length) {
      const p = document.createElement('p')
      p.className = 'library-empty'
      p.textContent = T('No version yet. Give the current state a name above to keep it.', 'Aucune version pour l\'instant. Donnez un nom à l\'état actuel ci-dessus pour le garder.')
      list.append(p)
      return
    }
    const table = document.createElement('table')
    table.innerHTML = `<thead><tr><th>${T('Version', 'Version')}</th><th>${T('Saved', 'Enregistrée')}</th><th><span class="sr-only">${T('Actions', 'Actions')}</span></th></tr></thead>`
    const body = document.createElement('tbody')
    for (const v of rows) {
      const tr = document.createElement('tr')
      const nameCell = document.createElement('td')
      nameCell.className = 'name'
      const title = document.createElement('span')
      title.textContent = v.name
      nameCell.append(title)
      if (v.group) {
        const tag = document.createElement('span')
        tag.className = 'library-kind'
        tag.textContent = T('Whole map', 'Toute la carte')
        tag.title = T(`Saved on the ${v.map?.length || 1} levels of the map together`, `Enregistrée ensemble sur les ${v.map?.length || 1} niveaux de la carte`)
        nameCell.append(' ', tag)
      }
      if (v.note) {
        const note = document.createElement('div')
        note.className = 'version-note'
        note.textContent = v.note
        nameCell.append(note)
      }
      const date = document.createElement('td')
      date.className = 'date'
      date.textContent = formatDate(v.createdAt)
      const actions = document.createElement('td')
      actions.className = 'row-actions'
      actions.append(
        rowButton(T('Compare', 'Comparer'), () => compareRow(v), target.value === v.id, 'compare'),
        rowButton(T('Restore', 'Restaurer'), () => restoreRow(v)),
        rowButton(T('Download', 'Télécharger'), () => downloadRow(v)),
        rowButton(T('Rename', 'Renommer'), () => startRename(v, title)),
        rowButton(T('Delete', 'Supprimer'), () => removeRow(v), false, null, 'danger'),
      )
      tr.append(nameCell, date, actions)
      body.append(tr)
    }
    table.append(body)
    list.append(table)
  }

  function rowButton(label, onClick, disabled = false, icon = null, variant = '') {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = variant ? `btn ${variant}` : 'btn'
    b.textContent = label
    b.disabled = disabled
    if (icon) b.dataset.icon = icon
    b.addEventListener('click', onClick)
    return b
  }

  async function renderStorage() {
    const line = $('#versions-storage')
    line.textContent = ''
    if (ref.place !== 'browser' || !navigator.storage?.estimate) return
    try {
      const [{ usage }, persisted] = await Promise.all([navigator.storage.estimate(), navigator.storage.persisted?.() ?? false])
      line.textContent = T(
        `Your browser keeps ${formatSize(usage || 0)} for BPMN Pilot (diagrams, versions, settings)${persisted ? ', protected from automatic clean-up' : ''}. Export a project pack to keep a copy elsewhere.`,
        `Votre navigateur garde ${formatSize(usage || 0)} pour BPMN Pilot (diagrammes, versions, réglages)${persisted ? ', à l\'abri du nettoyage automatique' : ''}. Exportez un pack du projet pour en garder une copie ailleurs.`)
    } catch { /* estimation indisponible */ }
  }

  // ── Enregistrer ──
  // Renvoie { name, levels } : le nom retenu et le nombre de niveaux où la version a été posée.
  async function saveVersion({ name, note = '', wholeMap = false } = {}) {
    if (!ref) throw new Error(T('the diagram is not in My diagrams', 'le diagramme n\'est pas dans Mes diagrammes'))
    const clean = String(name || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120)
    if (!clean) throw new Error(T('give the version a name', 'donnez un nom à la version'))
    let targets = [{ ref, xml: await currentXml(ref) }]
    let group
    if (wholeMap && isOpen(ref)) {
      const levels = await savedMapLevels()
      if (levels.length > 1) {
        targets = levels
        group = newId()
      }
    }
    const map = group ? targets.map((t) => keyOf(t.ref)) : undefined
    const createdAt = new Date().toISOString()
    for (const t of targets) await library.versions.save(t.ref, { name: clean, note, group, map, createdAt, xml: t.xml })
    track('version', { action: 'enregistree', carte: group ? 'oui' : 'non' })
    return { name: clean, levels: targets.length }
  }

  async function onSave() {
    say('')
    const button = $('#version-save')
    button.disabled = true
    try {
      const { name, levels } = await saveVersion({ name: nameField.value, note: noteField.value, wholeMap: mapBox.checked })
      nameField.value = ''
      noteField.value = ''
      mapBox.checked = false
      const msg = levels > 1
        ? T(`Version saved on the ${levels} levels of the map: “${name}”`, `Version enregistrée sur les ${levels} niveaux de la carte : « ${name} »`)
        : T(`Version saved: “${name}”`, `Version enregistrée : « ${name} »`)
      say(msg)
      setStatus(msg)
      await render()
    } catch (err) {
      say(T(`Cannot save the version: ${err?.message || err}`, `Impossible d'enregistrer la version : ${err?.message || err}`), true)
    } finally {
      button.disabled = false
    }
  }

  // ── Comparer ──
  async function compareRow(v) {
    say('')
    try {
      const full = await library.versions.get(ref, v.id)
      const version = { xml: full.xml, title: `${full.name} · ${formatDate(full.createdAt)}` }
      let pair
      if (target.value) {
        const other = await library.versions.get(ref, target.value)
        const side = { xml: other.xml, title: `${other.name} · ${formatDate(other.createdAt)}` }
        // La plus ancienne à gauche.
        pair = other.createdAt < full.createdAt ? [side, version] : [version, side]
      } else {
        pair = [version, { xml: await currentXml(ref), title: isOpen(ref) ? T('Open diagram', 'Diagramme ouvert') : T('Saved diagram', 'Diagramme enregistré') }]
      }
      track('comparer', { source: 'version' })
      dialog.close()
      await compare({ title: T(`Versions of “${ref.name}”`, `Versions de « ${ref.name} »`), before: pair[0], after: pair[1] })
      if (!dialog.open) dialog.showModal()
    } catch (err) {
      say(T(`Cannot compare: ${err?.message || err}`, `Comparaison impossible : ${err?.message || err}`), true)
    }
  }

  // ── Restaurer ──
  // Les versions d'un groupe, niveau par niveau : [{ ref, version }]. Un niveau supprimé depuis est sauté.
  async function groupMembers(v) {
    const members = []
    let missing = 0
    for (const key of v.map?.length ? v.map : [keyOf(ref)]) {
      const r = refOfKey(key)
      try {
        const found = (await library.versions.list(r)).find((x) => x.group === v.group)
        const item = found && (await library.getItem(r))
        if (found && item) members.push({ ref: { ...r, name: item.name }, version: found })
        else missing++
      } catch { missing++ }
    }
    return { members, missing }
  }

  async function restoreRow(v) {
    say('')
    try {
      const { members, missing } = v.group ? await groupMembers(v) : { members: [{ ref, version: v }], missing: 0 }
      if (!members.length) throw new Error(T('none of its levels is left in My diagrams', 'aucun de ses niveaux ne reste dans Mes diagrammes'))
      const many = members.length > 1
      const ok = await confirmDialog({
        title: T(`Restore “${v.name}”?`, `Restaurer « ${v.name} » ?`),
        message: (many
          ? T(`The ${members.length} levels of the map go back to this version.`, `Les ${members.length} niveaux de la carte reviennent à cette version.`)
          : T('The diagram goes back to this version.', 'Le diagramme revient à cette version.'))
          + T(' Their current state is kept first as the version “Before restoring”.', ' Leur état actuel est d\'abord gardé dans la version « Avant restauration ».')
          + (missing ? T(` ${missing} level(s) no longer in My diagrams are skipped.`, ` ${missing} niveau(x) absent(s) de Mes diagrammes sont laissés de côté.`) : ''),
        confirm: T('Restore', 'Restaurer'),
      })
      if (!ok) return
      // 1. Garder l'état actuel (s'il échoue, rien n'est remplacé).
      const group = many ? newId() : undefined
      const map = many ? members.map((m) => keyOf(m.ref)) : undefined
      const createdAt = new Date().toISOString()
      const backup = T(`Before restoring “${v.name}”`, `Avant restauration de « ${v.name} »`)
      for (const m of members) await library.versions.save(m.ref, { name: backup, group, map, createdAt, xml: await currentXml(m.ref) })
      // 2. Remettre chaque niveau.
      for (const m of members) {
        const full = await library.versions.get(m.ref, m.version.id)
        if (isOpen(m.ref)) await reloadOpen(full.xml)
        else await library.writeDiagram(m.ref, full.xml)
      }
      track('version', { action: 'restauree', carte: many ? 'oui' : 'non' })
      const msg = many
        ? T(`Map restored to “${v.name}” (${members.length} levels)`, `Carte restaurée à « ${v.name} » (${members.length} niveaux)`)
        : T(`Restored: “${v.name}”`, `Restauré : « ${v.name} »`)
      setStatus(msg)
      say(msg)
      await render()
    } catch (err) {
      say(T(`Cannot restore: ${err?.message || err}`, `Restauration impossible : ${err?.message || err}`), true)
    }
  }

  async function downloadRow(v) {
    try {
      const full = await library.versions.get(ref, v.id)
      await deliver(full.xml, `${ref.name} - ${v.name}`, 'bpmn', 'application/xml')
    } catch (err) {
      say(T(`Cannot download: ${err?.message || err}`, `Téléchargement impossible : ${err?.message || err}`), true)
    }
  }

  function startRename(v, cell) {
    const input = document.createElement('input')
    input.type = 'text'
    input.maxLength = 120
    input.value = v.name
    input.setAttribute('aria-label', T('New name', 'Nouveau nom'))
    cell.replaceChildren(input)
    input.focus()
    input.select()
    let done = false
    const finish = async (keep) => {
      if (done) return
      done = true
      const name = input.value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120)
      if (keep && name && name !== v.name) {
        try {
          await library.versions.update(ref, v.id, { name })
          say(T(`Renamed: “${name}”`, `Renommée : « ${name} »`))
        } catch (err) {
          say(T(`Rename failed: ${err?.message || err}`, `Échec du renommage : ${err?.message || err}`), true)
        }
      }
      render()
    }
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true) }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false) }
    })
    input.addEventListener('blur', () => finish(true))
  }

  async function removeRow(v) {
    if (!(await confirmDialog({
      title: T(`Delete the version “${v.name}”?`, `Supprimer la version « ${v.name} » ?`),
      message: v.group
        ? T('Only this level loses it: the other levels of the map keep theirs. The diagram itself does not change. This cannot be undone.', 'Seul ce niveau la perd : les autres niveaux de la carte gardent la leur. Le diagramme lui-même ne change pas. C\'est définitif.')
        : T('The diagram itself does not change. This cannot be undone.', 'Le diagramme lui-même ne change pas. C\'est définitif.'),
      confirm: T('Delete', 'Supprimer'),
      danger: true,
    }))) return
    try {
      await library.versions.remove(ref, v.id)
      say(T(`Deleted: “${v.name}”`, `Supprimée : « ${v.name} »`))
    } catch (err) {
      say(T(`Delete failed: ${err?.message || err}`, `Échec de la suppression : ${err?.message || err}`), true)
    }
    render()
  }

  // Ouvre la fenêtre pour `which` ({ place, id, name }), ou pour le diagramme ouvert.
  async function show(which) {
    say('')
    mapBox.checked = false
    if (which) ref = which
    else {
      const l = library.linked()
      ref = l ? { ...l, name: getName() } : null
    }
    await render()
    if (!dialog.open) dialog.showModal()
    if (ref) nameField.focus()
  }

  $('#versions-keep').addEventListener('click', async () => {
    const kept = await library.keepCurrent()
    if (!kept) return say(T('Cannot save the diagram in My diagrams.', 'Impossible d\'enregistrer le diagramme dans Mes diagrammes.'), true)
    ref = { ...kept, name: getName() }
    render()
    nameField.focus()
  })
  $('#version-save').addEventListener('click', onSave)
  for (const field of [nameField, noteField]) field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onSave() } })
  target.addEventListener('change', renderList)

  return {
    show,
    // ── Outils MCP save_version et list_versions : toujours sur le diagramme ouvert ──
    async saveForAgent({ name, note, wholeMap }) {
      let l = library.linked()
      if (!l) l = await library.keepCurrent()
      if (!l) throw new Error('The diagram could not be saved in My diagrams.')
      const keep = ref
      ref = { ...l, name: getName() }
      try {
        const out = await saveVersion({ name, note, wholeMap })
        setStatus(T(`Version saved by the agent: “${out.name}”`, `Version enregistrée par l'agent : « ${out.name} »`))
        if (dialog.open) render()
        return { saved: out.name, diagram: ref.name, levels: out.levels }
      } finally {
        if (!dialog.open) ref = keep
      }
    },
    async listOpen() {
      const l = library.linked()
      if (!l) return { diagram: getName(), inMyDiagrams: false, versions: [] }
      const list = await library.versions.list(l)
      return {
        diagram: getName(),
        inMyDiagrams: true,
        versions: list.map((v) => ({ name: v.name, ...(v.note ? { note: v.note } : {}), date: v.createdAt, ...(v.group ? { wholeMap: true } : {}) })),
      }
    },
  }
}
