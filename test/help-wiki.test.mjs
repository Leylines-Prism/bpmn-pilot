// Wiki généré depuis l'aide (scripts/help-wiki.mjs) : une page par section dans chaque langue,
// et aucun lien interne vers une page qui n'existe pas.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Targets of the Markdown links [text](target), with balanced parentheses in the target.
function linkTargets(md) {
  const out = []
  for (let i = md.indexOf('](', 0); i >= 0; i = md.indexOf('](', i + 2)) {
    let depth = 1
    let j = i + 2
    for (; j < md.length && depth; j++) if (md[j] === '(') depth++; else if (md[j] === ')') depth--
    out.push(md.slice(i + 2, j - 1))
  }
  return out
}

test('help wiki: every section becomes a page and every internal link resolves', () => {
  const out = mkdtempSync(join(tmpdir(), 'wiki-'))
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/help-wiki.mjs', import.meta.url)), '--out', out, '--ref', 'v0.0.0'])
    const pages = new Set(['Home'])
    for (const dir of ['fr', 'en']) for (const f of readdirSync(join(out, dir))) pages.add(f.replace(/\.md$/, ''))
    for (const [dir, file] of [['fr', 'aide.html'], ['en', 'help.html']]) {
      const sections = (readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').match(/<section id=/g) || []).length
      assert.equal(readdirSync(join(out, dir)).filter((f) => f !== '_Sidebar.md').length, sections + 1, `${dir}: one page per section plus the index`)
    }
    for (const dir of ['fr', 'en', '.']) {
      for (const f of readdirSync(join(out, dir)).filter((x) => x.endsWith('.md'))) {
        const md = readFileSync(join(out, dir, f), 'utf8')
        assert.doesNotMatch(md, /<span|class=|data-icon/, `${dir}/${f}: leftover help markup`)
        for (const target of linkTargets(md)) {
          if (/^https?:/.test(target)) continue
          assert.ok(pages.has(target.split('#')[0]), `${dir}/${f}: link to missing page ${target}`)
        }
      }
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
