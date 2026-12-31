// Fichiers hostiles à l'import : entités externes (XXE), expansion d'entités, balises et
// liens à schéma script dans les libellés et la documentation. Aucun d'eux ne doit lire un
// fichier, exploser en mémoire, ni laisser passer du HTML actif dans ce que l'éditeur affiche.
// Les fichiers sont dans test/fixtures/hostile/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createDeflateRaw, constants as zlibConstants } from 'node:zlib'
import * as fc from 'fast-check'
import { BpmnModdle } from 'bpmn-moddle'
import { checkXml } from '../src/diagram-checks.js'
import { parseDmn } from '../src/dmn/dmn-model.js'
import { drawioToBpmn, parseXml, MAX_INFLATED_BYTES } from '../src/flowchart/drawio.js'
import { importMermaid } from '../src/mermaid-import.js'
import { markdownToHtml, safeUrl } from '../src/doc/markdown.js'
import { parseMarkdown } from '../src/ai/markdown.js'
import { openZip } from '../src/ai/text-files.js'

const fixture = (name) => readFileSync(new URL(`./fixtures/hostile/${name}`, import.meta.url), 'utf8')
const moddle = BpmnModdle()
const runs = (numRuns) => ({ numRuns, ...(process.env.FC_SEED ? { seed: Number(process.env.FC_SEED) } : {}) })

// Tout texte tiré d'un fichier hostile : aucun contenu de /etc/passwd, aucune entité développée.
function assertNoLeak(value) {
  const s = JSON.stringify(value) ?? ''
  assert.doesNotMatch(s, /root:x?:0:0/, 'an external entity was resolved')
  assert.doesNotMatch(s, /(lol){20}/, 'an internal entity was expanded')
}

// ── XML : entités externes et expansion ──

test('BPMN with an external entity is refused, nothing is read from disk', async () => {
  const { rootElement, warnings } = await moddle.fromXML(fixture('xxe.bpmn'))
  assert.ok(warnings.length > 0, 'the DOCTYPE must be reported')
  assertNoLeak(rootElement)
})

test('BPMN with nested entities does not expand (billion laughs)', async () => {
  const start = Date.now()
  const { rootElement } = await moddle.fromXML(fixture('entity-expansion.bpmn'))
  assert.ok(Date.now() - start < 2000, 'parsing must stay fast')
  assertNoLeak(rootElement)
})

test('the diagram checks survive hostile XML', async () => {
  for (const name of ['xxe.bpmn', 'entity-expansion.bpmn', 'markup-labels.bpmn']) {
    const start = Date.now()
    const report = await checkXml(fixture(name), { moddle })
    assert.ok(Date.now() - start < 5000, `${name}: checks must stay fast`)
    assertNoLeak(report)
  }
})

test('DMN with an external entity is refused or left unexpanded', async () => {
  let result
  try { result = await parseDmn(fixture('xxe.dmn')) } catch (err) { result = { error: err.message } }
  assertNoLeak(result)
})

test('the draw.io reader never expands a DOCTYPE entity', () => {
  const tree = parseXml('<!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd"><!ENTITY y "expanded">]><a v="&x;&y;">&x;&y;</a>')
  const a = tree.children.find((c) => c.name === 'a')
  assert.equal(a.attrs.v, '&x;&y;')
  assert.equal(a.text, '&x;&y;')
})

// ── Bombes de décompression ──

// Flux deflate d'environ 1 Mo qui se décompresse en `mb` Mo : un même bloc répété, chacun
// terminé par un vidage complet, puis un bloc final vide. Rien de gros n'est alloué ici.
async function deflateBomb(mb) {
  const deflate = createDeflateRaw()
  const parts = []
  deflate.on('data', (b) => parts.push(b))
  deflate.write(Buffer.alloc(1 << 20, 0x61))
  await new Promise((resolve) => deflate.flush(zlibConstants.Z_FULL_FLUSH, resolve))
  const block = Buffer.concat(parts)
  return Buffer.concat([...Array(mb).fill(block), Buffer.from([0x03, 0x00])])
}

// Mémoire prise pendant fn : une décompression sans plafond en prendrait plus d'un Go.
async function peakGrowth(fn) {
  globalThis.gc?.()
  const before = process.memoryUsage().rss
  let peak = before
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 5)
  try { await fn() } finally { clearInterval(timer) }
  peak = Math.max(peak, process.memoryUsage().rss)
  return (peak - before) / (1 << 20)
}

test('a compressed draw.io page that inflates past the cap is refused early', async () => {
  const data = (await deflateBomb(1024)).toString('base64')
  let r
  const grew = await peakGrowth(async () => { r = await drawioToBpmn(`<mxfile host="app"><diagram id="x" name="Page-1">${data}</diagram></mxfile>`) })
  assert.equal(r.xml, '')
  assert.match(r.errors[0], /too large/)
  assert.ok(grew < 4 * MAX_INFLATED_BYTES / (1 << 20), `memory grew by ${Math.round(grew)} MB`)
})

test('a zip bomb in an Office attachment stops before it fills memory', async () => {
  const packed = await deflateBomb(1024)
  const size = 1024 * (1 << 20)
  const name = Buffer.from('word/document.xml')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8)
  local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10)
  central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(name.length, 28)
  central.writeUInt32LE(0, 42)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length + name.length, 12); end.writeUInt32LE(local.length + name.length + packed.length, 16)
  const zip = new Uint8Array(Buffer.concat([local, name, packed, central, name, end]))
  const archive = await openZip(zip)
  const grew = await peakGrowth(() => assert.rejects(archive.read('word/document.xml'), /too large/))
  assert.ok(grew < 256, `memory grew by ${Math.round(grew)} MB`)
})

// ── Balises dans les libellés : l'import garde du texte, jamais du HTML ──

// Noms de tous les éléments du XML produit, relus par bpmn-moddle.
async function namesOf(xml) {
  const { rootElement, warnings } = await moddle.fromXML(xml)
  assert.deepEqual(warnings.map((w) => w.message), [], 'the produced XML must be valid')
  const names = []
  const visit = (el) => {
    if (!el || typeof el !== 'object') return
    if (typeof el.name === 'string') names.push(el.name)
    for (const key of ['rootElements', 'flowElements', 'participants', 'laneSets', 'lanes', 'artifacts']) {
      for (const child of el[key] || []) visit(child)
    }
  }
  visit(rootElement)
  return names
}

// Une cellule html=1 perd ses balises. Une cellule en texte simple garde ses caractères tels
// quels (« a < b » est un nom permis) : ils restent du texte, échappé dans le XML.
test('draw.io labels with markup come in as plain text', async () => {
  const r = await drawioToBpmn(fixture('markup-labels.drawio'))
  assert.deepEqual(r.errors, [])
  const names = await namesOf(r.xml)
  // « <scr<b>ipt> » : le retrait répété ne laisse aucune balise reconstituée.
  assert.ok(names.includes('ipt>window.__hostile=1Start'), 'script tags are stripped from an HTML label')
  assert.ok(names.includes('Check'), 'image tags are stripped from an HTML label')
  assert.ok(names.includes('go'), 'link tags are stripped from an HTML flow label')
  assert.ok(names.includes('"><svg onload=window.__hostile=1>'), 'a plain-text label is kept as text')
  assert.doesNotMatch(r.xml, /<(script|img|svg)\b/i, 'raw markup reached the XML')
})

test('Mermaid labels with markup are escaped in the produced XML', async () => {
  const r = importMermaid(fixture('markup-labels.mmd'))
  assert.deepEqual(r.errors, [])
  assert.doesNotMatch(r.xml, /<(script|img|svg|a)\b/i, 'raw markup reached the XML')
  assert.doesNotMatch(r.xml, /javascript:/i, 'a script-scheme link reached the XML')
  await namesOf(r.xml)
})

// ── Documentation en Markdown : seul un HTML connu en sort ──

const ALLOWED_TAGS = new Set(['p', 'br', 'strong', 'em', 'code', 'a', 'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const ALLOWED_ATTRS = new Set(['href', 'target', 'rel', 'start'])

// Vérifie chaque balise produite : nom connu, attributs connus, liens http(s) ou mailto.
function assertSafeHtml(html) {
  for (const m of html.matchAll(/<\/?([a-zA-Z][\w-]*)([^>]*)>/g)) {
    const [, tag, rest] = m
    assert.ok(ALLOWED_TAGS.has(tag.toLowerCase()), `unexpected tag <${tag}> in ${html}`)
    for (const a of rest.matchAll(/([^\s=]+)\s*=\s*"([^"]*)"/g)) {
      assert.ok(ALLOWED_ATTRS.has(a[1].toLowerCase()), `unexpected attribute ${a[1]} in ${html}`)
      if (a[1] === 'href') assert.match(a[2], /^(https?:\/\/|mailto:)/i, `unsafe link ${a[2]}`)
    }
    // Rien d'autre que des paires attribut="valeur" dans la balise.
    assert.match(rest.replace(/\s*[^\s=]+\s*=\s*"[^"]*"/g, ''), /^\s*$/, `stray content in <${tag}${rest}>`)
  }
}

test('the hostile documentation renders to safe HTML', async () => {
  const { rootElement } = await moddle.fromXML(fixture('markup-labels.bpmn'))
  const process = rootElement.rootElements[0]
  const docs = [process, ...process.flowElements].flatMap((el) => (el.documentation || []).map((d) => d.text))
  assert.ok(docs.length >= 2)
  for (const text of docs) {
    const html = markdownToHtml(text)
    assertSafeHtml(html)
    assert.doesNotMatch(html, /<script|<iframe|<img/i)
  }
})

const HOSTILE = ['<', '>', '"', "'", '&', '[', ']', '(', ')', '*', '_', '`', '#', '-', '>', '\n', ' ', ':', '/', '\\',
  'javascript:', 'JaVaScRiPt:', 'data:', 'vbscript:', 'https://example.com', 'mailto:a@example.com', '<script>', '</p>',
  '<img src=x onerror=1>', 'onerror=', '" onmouseover="', '&#106;avascript:', '%6aavascript:', '\u0000', ' ']
const hostileText = fc.array(fc.constantFrom(...HOSTILE), { maxLength: 40 }).map((parts) => parts.join(''))

test('fuzz: Markdown documentation never produces active HTML', () => {
  fc.assert(fc.property(hostileText, (text) => {
    assertSafeHtml(markdownToHtml(text))
    assertSafeHtml(markdownToHtml(text, { headingOffset: 2 }))
  }), runs(3000))
})

test('fuzz: only http(s) and mailto links are accepted', () => {
  fc.assert(fc.property(hostileText, (url) => {
    const safe = safeUrl(url)
    if (safe) assert.match(safe, /^(https?:\/\/|mailto:)[^\s<>"']+$/i)
  }), runs(3000))
})

// Les réponses du Co-pilote sont rendues par createElement : on vérifie l'arbre lui-même.
function linksOf(blocks, out = []) {
  for (const node of Array.isArray(blocks) ? blocks : [blocks]) {
    if (!node || typeof node !== 'object') continue
    if (node.type === 'link') out.push(node.href)
    for (const value of Object.values(node)) if (value && typeof value === 'object') linksOf(value, out)
  }
  return out
}

test('fuzz: Co-pilot answers only turn http(s) addresses into links', () => {
  fc.assert(fc.property(hostileText, (text) => {
    for (const href of linksOf(parseMarkdown(text))) assert.match(href, /^https?:\/\//)
  }), runs(3000))
})
