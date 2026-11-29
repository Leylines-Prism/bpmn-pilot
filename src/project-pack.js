// Pack du projet (Exporter > Pack du projet) : une archive .zip du diagramme ouvert et de tous
// les niveaux de sa carte (src/sub-levels.js), avec les documents choisis pour chaque niveau.
//
//   - Le projet part du haut de la carte : si l'on est descendu dans un sous-niveau, le pack
//     commence au diagramme le plus haut du fil d'Ariane. Les niveaux se trouvent en suivant
//     les activités appelantes liées (bpmnpilot:linkedDiagram), dans Mes diagrammes. Seuls ces
//     niveaux entrent dans le pack, pas le reste de Mes diagrammes.
//   - Un dossier par niveau (« 01 Commande », « 02 Livraison »…), un sommaire README.md, et
//     bpmn-pilot-pack.json, qui permet de rouvrir le pack : Ouvrir > le .zip range chaque
//     diagramme dans Mes diagrammes et refait les liens entre niveaux.
//
// Ce module ne touche ni à la page ni au canevas : il tourne aussi dans les tests.

const PACK_FORMAT = 'bpmn-pilot-pack'
export const PACK_MANIFEST = 'bpmn-pilot-pack.json'
// Garde-fous : un pack forgé ne doit pas remplir Mes diagrammes ni la mémoire de l'onglet.
const MAX_PACK_LEVELS = 200

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decodeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e] ?? m
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
})
const escapeAttr = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const attrOf = (tag, name) => {
  const m = new RegExp(`\\s[\\w-]+:${name}\\s*=\\s*"([^"]*)"`).exec(tag)
  return m ? decodeXml(m[1]) : ''
}

// Liens vers d'autres niveaux dans un .bpmn : [{ key, name, element, label }], dans l'ordre du fichier.
export function linksIn(xml) {
  const out = []
  for (const [tag] of String(xml || '').matchAll(/<(?:[\w-]+:)?callActivity\b(?:[^>"]|"[^"]*")*>/g)) {
    const key = attrOf(tag, 'linkedDiagram')
    const name = attrOf(tag, 'linkedDiagramName')
    if (!key && !name) continue
    const id = /\sid\s*=\s*"([^"]*)"/.exec(tag)
    const label = /\sname\s*=\s*"([^"]*)"/.exec(tag)
    out.push({ key, name, element: id ? decodeXml(id[1]) : '', label: label ? decodeXml(label[1]) : '' })
  }
  return out
}

// Niveaux du projet, du haut vers le bas, en profondeur d'abord.
// root : { key, name }. read(key) → { xml, name } ou null. resolve(link) → { key, name } ou null.
// Renvoie [{ key, name, xml, depth, parent, missing: [noms des liens introuvables] }].
export async function collectLevels(root, { read, resolve }) {
  const levels = []
  const seen = new Set()
  async function visit(ref, depth, parent) {
    if (seen.has(ref.key) || levels.length >= MAX_PACK_LEVELS) return
    seen.add(ref.key)
    const item = await read(ref.key)
    if (!item?.xml) return
    const level = { key: ref.key, name: item.name || ref.name, xml: item.xml, depth, parent, missing: [] }
    levels.push(level)
    for (const link of linksIn(item.xml)) {
      const target = await resolve(link)
      if (!target) level.missing.push(link.name || link.key)
      else await visit(target, depth + 1, ref.key)
    }
  }
  await visit(root, 0, null)
  return levels
}

const safe = (name) => String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80)

// Dossier de chaque niveau : « 01 Nom ». Les noms vides deviennent « Diagramme ».
export function levelFolders(levels, fallback = 'Diagram') {
  const width = Math.max(2, String(levels.length).length)
  return levels.map((l, i) => `${String(i + 1).padStart(width, '0')} ${safe(l.name) || fallback}`)
}

// Sommaire du pack, en Markdown. t(en, fr) : texte dans la langue de l'interface.
export function packReadme({ title, levels, folders, files, date, version, t }) {
  const lines = [`# ${title}`, '', t(`Project pack exported by BPMN Pilot ${version} on ${date}.`, `Pack du projet exporté par BPMN Pilot ${version} le ${date}.`), '']
  lines.push(`## ${t('Levels of the map', 'Niveaux de la carte')}`, '')
  levels.forEach((l, i) => {
    lines.push(`${'  '.repeat(l.depth)}- **${l.name}**${t(': ', ' : ')}\`${folders[i]}/\``)
    for (const name of l.missing) lines.push(`${'  '.repeat(l.depth + 1)}- ${t(`${name} (missing from My diagrams, not in the pack)`, `${name} (absent de Mes diagrammes, pas dans le pack)`)}`)
  })
  lines.push('', `## ${t('Files', 'Fichiers')}`, '')
  folders.forEach((folder, i) => {
    lines.push(`- \`${folder}/\``)
    for (const f of files[i]) lines.push(`  - ${f}`)
  })
  lines.push('', `## ${t('Reopen the pack', 'Rouvrir le pack')}`, '',
    t('In BPMN Pilot, Open > choose this .zip: every diagram goes to My diagrams with its named versions, the links between levels are restored, and the top level opens. Each .bpmn file also opens on its own in any BPMN 2.0 tool.',
      'Dans BPMN Pilot, Ouvrir > choisissez ce .zip : chaque diagramme rejoint Mes diagrammes avec ses versions nommées, les liens entre niveaux sont refaits et le niveau le plus haut s\'ouvre. Chaque fichier .bpmn s\'ouvre aussi seul dans tout outil BPMN 2.0.'), '')
  return lines.join('\n')
}

// versions (facultatif) : pour chaque niveau, ses versions nommées
// [{ name, note, group, map, createdAt, file }], file étant relatif au dossier du niveau.
export function packManifest({ title, levels, folders, bpmnNames, version, versions = [] }) {
  return JSON.stringify({
    format: PACK_FORMAT,
    version: 1,
    app: `BPMN Pilot ${version}`,
    title,
    diagrams: levels.map((l, i) => ({
      key: l.key,
      name: l.name,
      file: `${folders[i]}/${bpmnNames[i]}`,
      parent: l.parent,
      ...(versions[i]?.length ? { versions: versions[i].map((v) => ({ ...v, file: `${folders[i]}/${v.file}` })) } : {}),
    })),
  }, null, 2) + '\n'
}

// Noms des fichiers des versions d'un niveau, dans son sous-dossier versions/ :
// « 2026-11-29 14h05 v1 validée.bpmn », sans doublon. list : [{ name, createdAt }].
export function versionFiles(list) {
  const two = (n) => String(n).padStart(2, '0')
  const used = new Set()
  return list.map((v) => {
    const d = new Date(v.createdAt)
    const stamp = Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}h${two(d.getMinutes())} `
    const base = `versions/${stamp}${safe(v.name) || 'version'}`
    let file = `${base}.bpmn`
    for (let n = 2; used.has(file.toLowerCase()); n++) file = `${base} (${n}).bpmn`
    used.add(file.toLowerCase())
    return file
  })
}

// Manifeste lu dans un pack : { title, diagrams: [{ key, name, file }] }. Lève une erreur sinon.
export function readPackManifest(text) {
  let data
  try { data = JSON.parse(text) } catch { throw new Error('not a BPMN Pilot pack') }
  if (data?.format !== PACK_FORMAT || data.version !== 1 || !Array.isArray(data.diagrams) || !data.diagrams.length) throw new Error('not a BPMN Pilot pack')
  if (data.diagrams.length > MAX_PACK_LEVELS) throw new Error('too many diagrams in the pack')
  const diagrams = data.diagrams.map((d) => {
    if (typeof d?.key !== 'string' || typeof d.file !== 'string' || !d.file.endsWith('.bpmn')) throw new Error('not a BPMN Pilot pack')
    return { key: d.key, name: typeof d.name === 'string' ? d.name.slice(0, 120) : '', file: d.file, versions: readVersions(d.versions) }
  })
  return { title: typeof data.title === 'string' ? data.title.slice(0, 120) : '', diagrams }
}

// Versions nommées d'un niveau, lues dans le manifeste : on garde ce qui est bien formé, au plus
// MAX_VERSIONS. Une version mal décrite est laissée de côté sans bloquer le pack.
const MAX_VERSIONS = 100
function readVersions(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const v of list.slice(0, MAX_VERSIONS)) {
    if (typeof v?.file !== 'string' || !v.file.endsWith('.bpmn') || typeof v.name !== 'string' || !v.name.trim()) continue
    const date = typeof v.createdAt === 'string' ? new Date(v.createdAt) : null
    out.push({
      name: v.name.slice(0, 120),
      note: typeof v.note === 'string' ? v.note.slice(0, 1000) : '',
      createdAt: date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined,
      ...(typeof v.group === 'string' && v.group ? { group: v.group.slice(0, 64), map: Array.isArray(v.map) ? v.map.filter((k) => typeof k === 'string').slice(0, MAX_PACK_LEVELS) : [] } : {}),
      file: v.file,
    })
  }
  return out
}

// Remplace les liens entre niveaux d'un .bpmn : keys = Map(ancienne clé → nouvelle clé).
export function rewriteLinks(xml, keys) {
  return String(xml).replace(/(\s[\w-]+:linkedDiagram\s*=\s*")([^"]*)(")/g, (all, start, value, end) => {
    const next = keys.get(decodeXml(value))
    return next ? `${start}${escapeAttr(next)}${end}` : all
  })
}
