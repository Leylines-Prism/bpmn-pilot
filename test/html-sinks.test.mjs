// Garde-fou contre le XSS : chaque écriture de HTML brut dans le DOM (innerHTML, outerHTML,
// insertAdjacentHTML, document.write, srcdoc, createContextualFragment) a été relue. Le relevé
// tient dans test/fixtures/html-sinks.json, fichier par fichier.
//
// Un nouvel emploi fait échouer ce test. Avant de mettre le relevé à jour, vérifier que tout
// texte venu d'un diagramme, d'un fichier importé, d'une réponse du Co-pilote ou d'un message
// d'erreur passe par escapeHtml (src/html-escape.js) ou par textContent, et que les liens
// passent par safeUrl (src/doc/markdown.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SINK = /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)|\.insertAdjacentHTML\s*\(|document\.write(?:ln)?\s*\(|\.srcdoc\s*=|createContextualFragment\s*\(/g
const reviewed = JSON.parse(readFileSync(new URL('./fixtures/html-sinks.json', import.meta.url), 'utf8'))

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
}

test('every raw HTML write in the editor has been reviewed', () => {
  const found = {}
  for (const file of walk(join(ROOT, 'src'))) {
    if (!/\.js$/.test(file) || /[\\/]packed-/.test(file)) continue
    const count = (readFileSync(file, 'utf8').match(SINK) || []).length
    if (count) found[relative(ROOT, file).split('\\').join('/')] = count
  }
  const problems = []
  for (const [file, count] of Object.entries(found)) {
    const allowed = reviewed.files[file] || 0
    if (count > allowed) problems.push(`${file}: ${count} raw HTML write(s), ${allowed} reviewed`)
  }
  for (const [file, allowed] of Object.entries(reviewed.files)) {
    const count = found[file] || 0
    if (count < allowed) problems.push(`${file}: ${count} raw HTML write(s) left, lower the reviewed count from ${allowed}`)
  }
  assert.deepEqual(problems, [], `Review the change, then update test/fixtures/html-sinks.json:\n${problems.join('\n')}`)
})
