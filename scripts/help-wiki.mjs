#!/usr/bin/env node
// Builds the GitHub wiki from the in-app help (aide.html in French, help.html in English):
// one Markdown page per help section, a sidebar per language, and a bilingual home page.
// Images point at the release tag on raw.githubusercontent.com, so a wiki built for v1.4.7
// keeps showing the v1.4.7 screenshots. Run by .github/workflows/wiki.yml after each release:
//
//   node scripts/help-wiki.mjs --out wiki-out --ref v1.4.7 [--repo Leylines-Prism/bpmn-pilot]
//
// Both editions appear in the wiki: passages kept for one edition only (<!-- online --> and
// <!-- docker --> in the help) are labelled "Online version" or "Docker version".

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
)
const OUT = args.out || 'wiki-out'
const REF = args.ref || 'main'
const REPO = args.repo || process.env.GITHUB_REPOSITORY || 'Leylines-Prism/bpmn-pilot'
const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SITE = 'https://bpmn.leylines.fr/'
const RAW = `https://raw.githubusercontent.com/${REPO}/${REF}`

const LANGS = {
  fr: {
    file: 'aide.html', dir: 'fr', home: 'Aide', other: 'en',
    online: 'Version en ligne', docker: 'Version Docker',
    generated: 'Page générée depuis l\'aide de l\'éditeur ({ref}). Toute modification faite ici est remplacée à la release suivante : modifiez `aide.html` dans le dépôt.',
    openEditor: 'Ouvrir l\'éditeur', other_label: 'English',
  },
  en: {
    file: 'help.html', dir: 'en', home: 'Help', other: 'fr',
    online: 'Online version', docker: 'Docker version',
    generated: 'Page generated from the editor\'s help ({ref}). Changes made here are replaced at the next release: edit `help.html` in the repository.',
    openEditor: 'Open the editor', other_label: 'Français',
  },
}

// ---------------------------------------------------------------- a small HTML tree parser
// The help is hand-written, well-formed HTML: a tokenizer and a stack are enough.

const VOID = new Set(['img', 'br', 'hr', 'meta', 'link', 'input', 'source', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon'])

// Scanned by hand rather than with one big regular expression: the input is our own help,
// but a scanner has no backtracking and reads comments the way browsers do.
function parse(html) {
  const root = { tag: '#root', attrs: {}, children: [] }
  const stack = [root]
  let i = 0
  while (i < html.length) {
    const top = stack.at(-1)
    if (html.startsWith('<!--', i)) {
      let end = html.indexOf('-->', i + 4)
      if (end < 0) end = html.length
      const mark = /^(\/?)(online|docker)$/.exec(html.slice(i + 4, end).trim())
      if (mark && !mark[1]) {
        const node = { tag: 'edition', attrs: { edition: mark[2] }, children: [] }
        top.children.push(node)
        stack.push(node)
      } else if (mark && top.tag === 'edition') stack.pop()
      i = end + 3
      continue
    }
    if (html[i] !== '<') {
      const next = html.indexOf('<', i)
      const end = next < 0 ? html.length : next
      top.children.push({ tag: '#text', text: html.slice(i, end) })
      i = end
      continue
    }
    let end = html.indexOf('>', i)
    if (end < 0) end = html.length
    const inside = html.slice(i + 1, end)
    i = end + 1
    const name = /^\/?([a-zA-Z0-9-]+)/.exec(inside)
    if (!name) continue
    const tag = name[1].toLowerCase()
    if (inside[0] === '/') {
      const at = stack.findLastIndex((n) => n.tag === tag)
      if (at > 0) stack.length = at
      continue
    }
    const attrs = {}
    for (const a of inside.slice(name[0].length).matchAll(/([^\s="'/]+)(?:="([^"]*)"|='([^']*)')?/g)) attrs[a[1]] = a[2] ?? a[3] ?? ''
    const node = { tag, attrs, children: [] }
    top.children.push(node)
    if (!VOID.has(tag) && !inside.trimEnd().endsWith('/')) stack.push(node)
  }
  return root
}

// « *Version en ligne :* » / “*Online version:*”
const label = (lang, edition) => `*${LANGS[lang][edition]}${lang === 'fr' ? ' :' : ':'}*`
const cls = (n) => ` ${n.attrs?.class || ''} `
const hasClass = (n, c) => cls(n).includes(` ${c} `)
const isEl = (n) => n.tag && n.tag[0] !== '#'
function find(n, pred, out = []) {
  if (pred(n)) out.push(n)
  for (const c of n.children || []) find(c, pred, out)
  return out
}
const decode = (s) => s
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, '\'').replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&')
const textOf = (n) => n.tag === '#text' ? decode(n.text) : skipInline(n) ? '' : (n.children || []).map(textOf).join('')
const skipInline = (n) => n.tag === 'svg' || n.tag === 'script' || (n.tag === 'span' && hasClass(n, 'ico'))

// ---------------------------------------------------------------- pages and links

function slug(title) {
  return title.replace(/:/g, '-').replace(/[\\/*?"<>|#%]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')
}

function collect(lang) {
  const conf = LANGS[lang]
  const tree = parse(readFileSync(join(ROOT, conf.file), 'utf8'))
  const main = find(tree, (n) => n.tag === 'main')[0]
  const pages = []
  const groups = []
  const intro = []
  const walk = (nodes, edition) => {
    for (const n of nodes) {
      if (!isEl(n)) continue
      if (n.tag === 'edition') { walk(n.children, n.attrs.edition); continue }
      if (n.tag === 'footer') continue
      if (hasClass(n, 'part-banner')) {
        groups.push({ id: n.attrs.id, title: textOf(find(n, (c) => hasClass(c, 'part-title'))[0] || n).trim(), pages: [] })
        continue
      }
      if (n.tag === 'section') {
        const h2 = find(n, (c) => c.tag === 'h2')[0]
        const title = textOf(h2).replace(/\s+/g, ' ').trim()
        const page = { id: n.attrs.id, title, name: slug(title), node: n, edition, lang }
        pages.push(page)
        if (!groups.length) groups.push({ title: '', pages: [] })
        groups.at(-1).pages.push(page)
        continue
      }
    }
  }
  // lead paragraphs sit in edition blocks inside .hero: keep their edition
  const hero = find(main, (n) => hasClass(n, 'hero'))[0]
  for (const e of hero ? hero.children : []) {
    if (e.tag === 'edition') for (const p of find(e, (c) => hasClass(c, 'lead'))) intro.push({ p, edition: e.attrs.edition })
    else if (hasClass(e, 'lead')) intro.push({ p: e })
  }
  walk(main.children)
  // every id of the page → wiki page and anchor
  const ids = new Map()
  for (const page of pages) {
    ids.set(page.id, { page: page.name })
    for (const n of find(page.node, (c) => c.attrs?.id && c !== page.node)) ids.set(n.attrs.id, { page: page.name, anchor: n.attrs.id })
  }
  for (const g of groups) if (g.id && g.pages[0]) ids.set(g.id, { page: g.pages[0].name })
  return { conf, pages, groups, intro, ids }
}

// ---------------------------------------------------------------- Markdown rendering

function makeRenderer(lang, all) {
  const { conf, ids } = all[lang]
  const other = all[conf.other]

  const href = (h) => {
    if (!h) return h
    if (/^(https?:|mailto:)/.test(h)) return h
    if (h === './' || h === '/' || h === 'index.html' || h === './index.html') return SITE
    const m = /^(?:\.?\/?)?([a-z]+\.html)?(?:#(.*))?$/.exec(h)
    if (m) {
      const file = m[1]
      const target = file === other.conf.file ? other.ids : file && file !== conf.file ? null : ids
      if (file && !target) return SITE + file + (m[2] ? '#' + m[2] : '')
      if (m[2] === undefined) return file === other.conf.file ? other.conf.home : conf.home
      const t = target.get(m[2])
      if (t) return t.page + (t.anchor ? '#' + t.anchor : '')
    }
    if (h.startsWith('/docs/') || h.startsWith('/src/') || h.startsWith('/public/')) return RAW + h
    return SITE + h.replace(/^\.?\//, '')
  }
  const src = (s) => (s.startsWith('/') ? RAW + (s.startsWith('/src/') || s.startsWith('/docs/') ? s : '/public' + s) : s)
  const esc = (s) => s.replace(/([\\*_`[\]])/g, '\\$1')

  function inline(n) {
    if (n.tag === '#text') return esc(decode(n.text)).replace(/\s+/g, ' ')
    if (skipInline(n)) return ''
    const inner = () => (n.children || []).map(inline).join('')
    switch (n.tag) {
      case 'code': return '`' + textOf(n).replace(/\s+/g, ' ') + '`'
      case 'kbd': return '<kbd>' + textOf(n).trim() + '</kbd>'
      case 'strong': case 'b': return wrap('**', inner())
      case 'em': case 'i': return wrap('*', inner())
      case 'br': return '<br>'
      case 'a': {
        const label = inner().trim()
        return n.attrs.href ? `[${label}](${href(n.attrs.href)})` : label
      }
      case 'img': return `![${(n.attrs.alt || '').replace(/[[\]]/g, '')}](${src(n.attrs.src)})`
      // La page d'aide lit une vidéo ; le wiki affiche le GIF du même nom.
      case 'video': return `![${(n.attrs['aria-label'] || '').replace(/[[\]]/g, '')}](${src(n.attrs.src.replace(/\.mp4$/, '.gif'))})`
      case 'span':
        if (hasClass(n, 'uib') || hasClass(n, 'ui')) return wrap('**', inner())
        return inner()
      case 'edition': return inner()
      default: return inner()
    }
  }
  const wrap = (m, s) => {
    const t = s.trim()
    if (!t) return ''
    const lead = /^\s/.test(s) ? ' ' : ''
    const trail = /\s$/.test(s) ? ' ' : ''
    return lead + m + t + m + trail
  }
  const line = (n) => inline(n).replace(/\s+/g, ' ').trim()

  // a table with merged cells stays HTML; others become Markdown tables
  // The symbol icons come from the bpmn.io font, which the wiki does not have: the symbol
  // column of the memo is dropped, and the event matrix marks each allowed combination with ●.
  function htmlTable(n) {
    const dropFirst = hasClass(n, 'symbols-table')
    const out = (x) => {
      if (x.tag === '#text') return decode(x.text).replace(/\s+/g, ' ').replace(/</g, '&lt;')
      if (x.tag === 'span' && hasClass(x, 'ico') && x.attrs.role === 'img') return '●'
      if (skipInline(x)) return ''
      if (x.tag === 'small') return `<br><small>${x.children.map(out).join('')}</small>`
      if (x.tag === 'tr' && dropFirst) {
        const cells = x.children.filter(isEl)
        if (cells.length > 1) return `<tr>${cells.slice(1).map(out).join('')}</tr>`
      }
      if (['table', 'thead', 'tbody', 'tr', 'th', 'td'].includes(x.tag)) {
        const span = ['colspan', 'rowspan'].filter((a) => x.attrs[a]).map((a) => ` ${a}="${a === 'colspan' && dropFirst ? x.attrs[a] - 1 : x.attrs[a]}"`).join('')
        return `<${x.tag}${span}>${x.children.map(out).join('')}</${x.tag}>`
      }
      if (x.tag === 'code' || x.tag === 'kbd' || x.tag === 'strong' || x.tag === 'em') return `<${x.tag}>${x.children.map(out).join('')}</${x.tag}>`
      if (x.tag === 'b' || (x.tag === 'span' && (hasClass(x, 'ui') || hasClass(x, 'uib')))) return `<strong>${x.children.map(out).join('')}</strong>`
      if (x.tag === 'a' && x.attrs.href) return `<a href="${href(x.attrs.href)}">${x.children.map(out).join('')}</a>`
      if (x.tag === 'br') return '<br>'
      return (x.children || []).map(out).join('')
    }
    return out(n).replace(/>\s+</g, '><')
  }
  function table(n) {
    // merged cells, or a | that would split a Markdown cell: keep the table in HTML
    if (find(n, (c) => c.attrs?.colspan || c.attrs?.rowspan).length || textOf(n).includes('|')) return htmlTable(n)
    const rows = find(n, (c) => c.tag === 'tr')
    const cells = (r) => r.children.filter((c) => c.tag === 'td' || c.tag === 'th').map((c) => line(c) || ' ')
    const head = rows[0] && rows[0].children.some((c) => c.tag === 'th') ? cells(rows.shift()) : null
    const width = Math.max(head?.length || 0, ...rows.map((r) => cells(r).length))
    const pad = (a) => [...a, ...Array(width - a.length).fill(' ')]
    const lines = [`| ${pad(head || Array(width).fill(' ')).join(' | ')} |`, `|${' --- |'.repeat(width)}`]
    for (const r of rows) lines.push(`| ${pad(cells(r)).join(' | ')} |`)
    return lines.join('\n')
  }

  function blocks(nodes, depth = 0) {
    const out = []
    let run = []
    const flush = () => {
      const t = run.map(inline).join('').replace(/\s+/g, ' ').trim()
      if (t) out.push(t)
      run = []
    }
    for (const n of nodes) {
      if (!isEl(n) || INLINE.has(n.tag)) {
        if (isEl(n) && n.tag === 'edition' && hasBlock(n)) { flush(); out.push(...edition(n, depth)); continue }
        run.push(n)
        continue
      }
      flush()
      out.push(...block(n, depth))
    }
    flush()
    return out
  }
  const INLINE = new Set(['#text', 'a', 'code', 'kbd', 'strong', 'b', 'em', 'i', 'span', 'small', 'img', 'video', 'br', 'svg', 'edition', 'sup', 'sub', 'abbr'])
  const BLOCK_TAGS = new Set(['p', 'div', 'ul', 'ol', 'li', 'table', 'figure', 'details', 'section', 'h2', 'h3', 'h4', 'hr', 'pre'])
  const hasBlock = (n) => find(n, (c) => BLOCK_TAGS.has(c.tag)).length > 0

  function edition(n, depth) {
    const body = blocks(n.children, depth)
    if (!body.length) return []
    return [label(lang, n.attrs.edition), ...body]
  }
  const quote = (parts, kind) => [kind ? `> [!${kind}]` : null, ...parts.join('\n\n').split('\n').map((l) => (l ? `> ${l}` : '>'))].filter((l) => l !== null).join('\n')

  function list(n, depth) {
    const ordered = n.tag === 'ol'
    let i = 0
    const items = []
    for (const li of n.children.filter((c) => c.tag === 'li' || c.tag === 'edition')) {
      if (li.tag === 'edition') {
        for (const sub of li.children.filter((c) => c.tag === 'li')) items.push(item(sub, ordered ? `${++i}.` : '-', depth))
        continue
      }
      items.push(item(li, ordered ? `${++i}.` : '-', depth))
    }
    return items.join('\n')
  }
  function item(li, bullet, depth) {
    const indent = ' '.repeat(bullet.length + 1)
    const parts = []
    const inl = []
    for (const c of li.children) {
      if (c.tag === 'ul' || c.tag === 'ol') parts.push(list(c, depth + 1))
      else if (c.tag === 'p') parts.push(line(c))
      else inl.push(c)
    }
    const head = inl.map(inline).join('').replace(/\s+/g, ' ').trim()
    const lines = [head, ...parts].filter(Boolean)
    return `${bullet} ` + lines.map((l, k) => (k ? l.split('\n').map((x) => indent + x).join('\n') : l)).join('\n')
  }

  function block(n, depth) {
    if (n.tag === 'h2' || n.tag === 'hr' || n.tag === 'script' || n.tag === 'svg') return []
    if (n.tag === 'h3' || n.tag === 'h4') {
      const anchor = n.attrs.id ? `<a id="${n.attrs.id}"></a>\n` : ''
      return [`${anchor}${n.tag === 'h3' ? '##' : '###'} ${line(n)}`]
    }
    if (n.tag === 'p') {
      if (hasClass(n, 'prompt-text')) {
        const text = textOf(n).split('\n').map((l) => l.trim()).filter(Boolean)
        return ['```text\n' + (hasClass(n, 'structured') ? text.join('\n') : text.join(' ')) + '\n```']
      }
      if (hasClass(n, 'prompt-title') || hasClass(n, 'fig-title') || hasClass(n, 'note-title')) return [`**${textOf(n).replace(/\s+/g, ' ').trim()}**`]
      const t = line(n)
      return t ? [t] : []
    }
    if (n.tag === 'ul' || n.tag === 'ol') return [list(n, depth)]
    if (n.tag === 'table') return [table(n)]
    if (n.tag === 'figure') {
      const imgs = find(n, (c) => c.tag === 'img' || c.tag === 'video').map(inline)
      const cap = find(n, (c) => c.tag === 'figcaption')[0]
      return [imgs.join('\n'), cap ? `*${line(cap).replace(/^\*+|\*+$/g, '')}*` : ''].filter(Boolean)
    }
    if (n.tag === 'details') {
      const summary = find(n, (c) => c.tag === 'summary')[0]
      const body = blocks(n.children.filter((c) => c !== summary), depth)
      return [`<details>\n<summary>${summary ? textOf(summary).replace(/\s+/g, ' ').trim() : ''}</summary>\n\n${body.join('\n\n')}\n\n</details>`]
    }
    if (n.tag === 'edition') return edition(n, depth)
    if (n.tag === 'div' && hasClass(n, 'note')) {
      return [quote(blocks(n.children, depth), hasClass(n, 'warn') ? 'WARNING' : 'NOTE')]
    }
    return blocks(n.children, depth)
  }

  return { blocks, line, inline, href }
}

// ---------------------------------------------------------------- write the wiki

const all = { fr: collect('fr'), en: collect('en') }
const names = new Map()
for (const lang of Object.keys(all)) {
  for (const p of all[lang].pages) {
    if (names.has(p.name)) throw new Error(`Two wiki pages named ${p.name} (${names.get(p.name)} and ${lang})`)
    names.set(p.name, lang)
  }
  if (names.has(all[lang].conf.home)) throw new Error(`Page name ${all[lang].conf.home} taken`)
}

rmSync(OUT, { recursive: true, force: true })
for (const lang of Object.keys(all)) {
  const { conf, pages, groups, intro } = all[lang]
  const r = makeRenderer(lang, all)
  const dir = join(OUT, conf.dir)
  mkdirSync(dir, { recursive: true })
  const footer = `\n\n---\n\n<sub>${conf.generated.replace('{ref}', REF)}</sub>\n`
  for (const p of pages) {
    let body = r.blocks(p.node.children).join('\n\n')
    if (p.edition) body = label(lang, p.edition) + '\n\n' + body
    writeFileSync(join(dir, `${p.name}.md`), body.replace(/\n{3,}/g, '\n\n') + footer)
  }
  const toc = groups.map((g) => [g.title ? `**${g.title}**\n` : '', ...g.pages.map((p) => `- [${p.title}](${p.name})${p.edition ? ` *(${conf[p.edition]})*` : ''}`)].join('\n')).join('\n\n')
  const lead = intro.map(({ p, edition }) => (edition ? label(lang, edition) + ' ' : '') + r.line(p)).join('\n\n')
  const homeTitle = find(parse(readFileSync(join(ROOT, conf.file), 'utf8')), (n) => n.tag === 'h1')[0]
  writeFileSync(join(dir, `${conf.home}.md`), `# ${textOf(homeTitle).trim()}\n\n${lead}\n\n**[${conf.openEditor}](${SITE})** · [${conf.other_label}](${LANGS[conf.other].home})\n\n${toc}${footer}`)
  writeFileSync(join(dir, '_Sidebar.md'), `**[${conf.home}](${conf.home})** · [${conf.other_label}](${LANGS[conf.other].home})\n\n${toc}\n`)
}
writeFileSync(join(OUT, 'Home.md'), [
  '# BPMN Pilot',
  '',
  'BPMN 2.0 editor with a built-in AI co-pilot and an MCP server for your own AI agent. Éditeur BPMN 2.0 avec co-pilote IA intégré et serveur MCP pour votre propre agent IA.',
  '',
  `- **[Help (English)](${LANGS.en.home})**`,
  `- **[Aide (français)](${LANGS.fr.home})**`,
  '',
  `[Open the editor / Ouvrir l'éditeur](${SITE}) · [Repository / Dépôt](https://github.com/${REPO})`,
  '',
  '---',
  '',
  `<sub>Generated from the editor's help (${REF}). / Généré depuis l'aide de l'éditeur (${REF}).</sub>`,
  '',
].join('\n'))
writeFileSync(join(OUT, '_Sidebar.md'), `- [Help (English)](${LANGS.en.home})\n- [Aide (français)](${LANGS.fr.home})\n`)
console.log(`wiki: ${all.fr.pages.length} pages fr, ${all.en.pages.length} pages en, in ${OUT} (images from ${REF})`)
