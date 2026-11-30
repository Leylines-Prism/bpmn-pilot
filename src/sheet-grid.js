// Grille façon tableur pour la fenêtre « Depuis un tableau » : lettres de colonnes,
// numéros de lignes, première ligne en en-tête, une case modifiable par cellule.
// Coller des lignes copiées d'Excel (ou du CSV) dans une case les répartit à partir
// de cette case. Il reste toujours une ligne et une colonne vides au bout, pour
// continuer la saisie. Entrée ou flèche bas sur la dernière ligne en ajoute une, et addRows()
// en ajoute plusieurs (bouton « Ajouter des lignes » de la fenêtre).

import { parseDelimited } from './sheet-io.js'
import { escapeHtml as esc } from './html-escape.js'

const MIN_ROWS = 11
const MIN_COLS = 6

// A, B, … Z, AA, AB…
function columnName(i) {
  let s = ''
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
  return s
}

// Lignes sans les lignes et colonnes vides du bout.
function trimRows(rows) {
  const out = rows.map((r) => r.map((c) => String(c ?? '')))
  while (out.length && out[out.length - 1].every((c) => !c.trim())) out.pop()
  const width = out.reduce((w, r) => {
    let n = r.length
    while (n && !r[n - 1].trim()) n--
    return Math.max(w, n)
  }, 0)
  return out.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ''))
}

// onChange(rows) reçoit les lignes non vides, ou null si la grille est vide.
// placeholder : lignes montrées en grisé tant que la grille est vide.
export function createSheetGrid({ onChange, placeholder = [], label = '' }) {
  const wrap = document.createElement('div')
  wrap.className = 'sheet-grid'
  wrap.setAttribute('role', 'group')
  if (label) wrap.setAttribute('aria-label', label)
  let data = []
  let minRows = MIN_ROWS

  function render(focus) {
    const rows = trimRows(data)
    const empty = !rows.length
    const nRows = Math.max(minRows, rows.length + 1)
    const nCols = Math.max(MIN_COLS, (rows[0]?.length || 0) + 1)
    const ph = empty ? placeholder : []
    // Largeur de chaque colonne d'après son texte le plus long (police à chasse fixe).
    const widths = Array.from({ length: nCols }, (_, c) => {
      const longest = Math.max(0, ...[...rows, ...ph].map((r) => String(r?.[c] ?? '').length))
      return Math.min(42, Math.max(12, longest + 2))
    })
    let html = '<table><thead><tr><th class="corner"></th>'
    for (let c = 0; c < nCols; c++) html += `<th scope="col">${columnName(c)}</th>`
    html += '</tr></thead><tbody>'
    for (let r = 0; r < nRows; r++) {
      html += `<tr${r === 0 ? ' class="head"' : ''}><th scope="row">${r + 1}</th>`
      for (let c = 0; c < nCols; c++) {
        const v = rows[r]?.[c] ?? ''
        const p = ph[r]?.[c] ?? ''
        html += `<td><input style="width:${widths[c]}ch" data-r="${r}" data-c="${c}" value="${esc(v)}"${p ? ` placeholder="${esc(p)}"` : ''} aria-label="${columnName(c)}${r + 1}" spellcheck="false" autocomplete="off"></td>`
      }
      html += '</tr>'
    }
    wrap.innerHTML = html + '</tbody></table>'
    data = rows
    if (focus) cell(focus.r, focus.c)?.focus()
  }

  const cell = (r, c) => wrap.querySelector(`input[data-r="${r}"][data-c="${c}"]`)

  function setCell(r, c, v) {
    while (data.length <= r) data.push([])
    while (data[r].length <= c) data[r].push('')
    data[r][c] = v
  }

  function emit() {
    const rows = trimRows(data).filter((r) => r.some((c) => c.trim()))
    onChange(rows.length ? rows.map((r) => r.map((c) => c.trim())) : null)
  }

  // Après une saisie : on n'ajoute une ligne ou une colonne que si la dernière se remplit,
  // pour ne pas perdre le curseur en redessinant à chaque touche.
  wrap.addEventListener('input', (e) => {
    const t = e.target
    if (!t.dataset.r) return
    const r = +t.dataset.r
    const c = +t.dataset.c
    const wasEmpty = !trimRows(data).length
    setCell(r, c, t.value)
    const isEmpty = !trimRows(data).length
    const lastRow = wrap.querySelectorAll('tbody tr').length - 1
    const lastCol = wrap.querySelectorAll('thead th').length - 2
    // Redessiner aussi quand la grille cesse d'être vide (ou le redevient) : le modèle grisé
    // s'efface ou revient.
    if (r >= lastRow || c >= lastCol || wasEmpty !== isEmpty) {
      const pos = t.selectionStart
      render({ r, c })
      const again = cell(r, c)
      if (again) again.setSelectionRange(pos, pos)
    } else {
      // La colonne s'élargit avec le texte saisi, sans redessiner la grille.
      const longest = Math.max(0, ...data.map((row) => String(row?.[c] ?? '').length))
      const w = `${Math.min(42, Math.max(12, longest + 2))}ch`
      wrap.querySelectorAll(`input[data-c="${c}"]`).forEach((i) => { i.style.width = w })
    }
    emit()
  })

  // Coller plusieurs cellules : on les répartit à partir de la case visée.
  wrap.addEventListener('paste', (e) => {
    const t = e.target
    if (!t.dataset.r) return
    const text = e.clipboardData?.getData('text/plain') ?? ''
    if (!/[\t\n]/.test(text.replace(/\n+$/, ''))) return
    e.preventDefault()
    const pasted = parseDelimited(text)
    const r0 = +t.dataset.r
    const c0 = +t.dataset.c
    pasted.forEach((row, i) => row.forEach((v, j) => setCell(r0 + i, c0 + j, v)))
    render({ r: r0 + pasted.length - 1, c: c0 })
    emit()
  })

  // Entrée et flèches haut/bas passent d'une ligne à l'autre, comme dans un tableur.
  wrap.addEventListener('keydown', (e) => {
    const t = e.target
    if (!t.dataset.r || e.altKey || e.ctrlKey || e.metaKey) return
    const r = +t.dataset.r
    const c = +t.dataset.c
    let next = null
    if (e.key === 'Enter' || e.key === 'ArrowDown') next = cell(r + (e.shiftKey && e.key === 'Enter' ? -1 : 1), c)
    else if (e.key === 'ArrowUp') next = cell(r - 1, c)
    else if (e.key === 'ArrowLeft' && t.selectionStart === 0 && t.selectionEnd === 0) next = cell(r, c - 1)
    else if (e.key === 'ArrowRight' && t.selectionStart === t.value.length) next = cell(r, c + 1)
    // Dernière ligne : Entrée ou flèche bas en ajoute une, comme au bout d'un tableur.
    if (!next && (e.key === 'ArrowDown' || (e.key === 'Enter' && !e.shiftKey))) {
      minRows = wrap.querySelectorAll('tbody tr').length + 1
      render()
      next = cell(r + 1, c)
    }
    if (!next) {
      if (e.key === 'Enter') e.preventDefault()
      return
    }
    e.preventDefault()
    next.focus()
    next.select()
  })

  render()
  return {
    el: wrap,
    setRows(rows) { data = (rows || []).map((r) => [...r]); minRows = MIN_ROWS; render() },
    // Ajoute n lignes vides au bout, les fait défiler en vue et place le curseur dans la première.
    addRows(n = 10) {
      const first = wrap.querySelectorAll('tbody tr').length
      minRows = first + n
      render({ r: first, c: 0 })
      cell(first, 0)?.scrollIntoView({ block: 'nearest' })
    },
    focus() { cell(0, 0)?.focus() },
  }
}
