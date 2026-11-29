// Lien de partage (src/share-link.js) et pack du projet (src/project-pack.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decodeShare, encodeShare, isLocked, shareFragment, shareUrl, MAX_LINK_LENGTH } from '../src/share-link.js'
import { collectLevels, levelFolders, linksIn, packManifest, packReadme, readPackManifest, rewriteLinks, versionFiles } from '../src/project-pack.js'
import { zip } from '../src/zip-write.js'
import { openZip } from '../src/ai/text-files.js'

const example = readFileSync(new URL('../public/examples/exemple-commandes.bpmn', import.meta.url), 'utf8')
const rich = readFileSync(new URL('./fixtures/pilot-extensions.bpmn', import.meta.url), 'utf8')

test('a share link carries the name and the whole XML, extensions included', async () => {
  for (const xml of [example, rich]) {
    const fragment = await encodeShare({ name: 'Commandes « été »', xml })
    assert.match(fragment, /^share=v1\.[A-Za-z0-9_-]+$/)
    assert.equal(isLocked(fragment), false)
    const back = await decodeShare(fragment)
    assert.equal(back.xml, xml)
    assert.equal(back.name, 'Commandes « été »')
  }
})

test('the example diagram fits well under the link limit', async () => {
  const url = shareUrl(await encodeShare({ name: 'x', xml: example }), 'https://example.com/app/?moi=1#Sub_1')
  assert.ok(url.startsWith('https://example.com/app/#share=v1.'))
  assert.ok(url.length < 4000, `${url.length} characters`)
  assert.ok(url.length < MAX_LINK_LENGTH)
})

test('a protected link needs the right password', async () => {
  const fragment = await encodeShare({ name: 'Secret', xml: example }, 'correct horse')
  assert.match(fragment, /^share=v1e\./)
  assert.equal(isLocked(fragment), true)
  await assert.rejects(decodeShare(fragment), /password required/)
  await assert.rejects(decodeShare(fragment, 'wrong horse'), /wrong password/)
  const back = await decodeShare(fragment, 'correct horse')
  assert.equal(back.xml, example)
  assert.equal(back.name, 'Secret')
  // Deux liens du même diagramme diffèrent (sel et vecteur aléatoires).
  assert.notEqual(fragment, await encodeShare({ name: 'Secret', xml: example }, 'correct horse'))
})

test('a read-only link says so, with or without a password, and older links stay editable', async () => {
  assert.equal((await decodeShare(await encodeShare({ name: 'x', xml: example }))).readOnly, false)
  assert.equal((await decodeShare(await encodeShare({ name: 'x', xml: example, readOnly: true }))).readOnly, true)
  const locked = await encodeShare({ name: 'x', xml: example, readOnly: true }, 'correct horse')
  assert.equal((await decodeShare(locked, 'correct horse')).readOnly, true)
})

test('a damaged or forged link is refused cleanly', async () => {
  const good = await encodeShare({ name: 'x', xml: example })
  for (const bad of ['', 'share=', 'share=v2.AAAA', 'share=v1.', 'share=v1.@@@', good.slice(0, good.length - 40), 'share=v1.' + 'A'.repeat(200), 'share=v1e.AAAA']) {
    await assert.rejects(decodeShare(bad), /invalid share link|password required/, bad.slice(0, 30))
  }
  // Un JSON valide sans XML n'ouvre rien.
  const { encodeShare: enc } = await import('../src/share-link.js')
  const empty = await enc({ name: 'x', xml: '   ' })
  await assert.rejects(decodeShare(empty), /invalid share link/)
})

test('the share fragment is found in an address or a hash, and only there', () => {
  assert.equal(shareFragment('https://example.com/#share=v1.abc'), 'share=v1.abc')
  assert.equal(shareFragment('#share=v1e.abc'), 'share=v1e.abc')
  assert.equal(shareFragment('#SubProcess_1'), null)
  assert.equal(shareFragment('https://example.com/?share=v1.abc'), null)
})

const level = (id, links = []) => `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:bpmnpilot="https://example.com/bpmnpilot" id="D_${id}">
  <bpmn:process id="P_${id}">
${links.map(([key, name], i) => `    <bpmn:callActivity id="Call_${i}" name="Étape ${i} &amp; co" bpmnpilot:linkedDiagram="${key}" bpmnpilot:linkedDiagramName="${name}" />`).join('\n')}
  </bpmn:process>
</bpmn:definitions>`

test('the project levels follow the linked call activities, without loops', async () => {
  const store = {
    'browser:top': { name: 'Commande', xml: level('top', [['browser:a', 'Livraison'], ['browser:gone', 'Facturation']]) },
    'browser:a': { name: 'Livraison', xml: level('a', [['browser:b', 'Transport'], ['browser:top', 'Commande']]) },
    'browser:b': { name: 'Transport', xml: level('b') },
    'browser:other': { name: 'Hors projet', xml: level('other') },
  }
  assert.deepEqual(linksIn(store['browser:top'].xml).map((l) => [l.key, l.name, l.element, l.label]), [
    ['browser:a', 'Livraison', 'Call_0', 'Étape 0 & co'],
    ['browser:gone', 'Facturation', 'Call_1', 'Étape 1 & co'],
  ])
  const levels = await collectLevels({ key: 'browser:top', name: 'Commande' }, {
    read: async (key) => store[key] || null,
    resolve: async (link) => (store[link.key] ? { key: link.key, name: store[link.key].name } : null),
  })
  assert.deepEqual(levels.map((l) => [l.name, l.depth, l.parent]), [['Commande', 0, null], ['Livraison', 1, 'browser:top'], ['Transport', 2, 'browser:a']])
  assert.deepEqual(levels[0].missing, ['Facturation'])
  assert.deepEqual(levelFolders(levels), ['01 Commande', '02 Livraison', '03 Transport'])
  assert.deepEqual(levelFolders([{ name: 'a/b:c' }, { name: '' }], 'Diagramme'), ['01 a b c', '02 Diagramme'])
})

test('a pack reopens with its links pointing to the new diagrams', async () => {
  const levels = [
    { key: 'browser:top', name: 'Commande', depth: 0, parent: null, missing: [], xml: level('top', [['browser:a', 'Livraison']]) },
    { key: 'browser:a', name: 'Livraison', depth: 1, parent: 'browser:top', missing: [], xml: level('a') },
  ]
  const folders = levelFolders(levels)
  const bpmnNames = ['Commande.bpmn', 'Livraison.bpmn']
  const t = (en) => en
  const files = [
    { name: 'README.md', data: packReadme({ title: 'Commande', levels, folders, files: [bpmnNames.slice(0, 1), bpmnNames.slice(1)], date: '2026-11-29', version: '1.4.7', t }) },
    { name: 'bpmn-pilot-pack.json', data: packManifest({ title: 'Commande', levels, folders, bpmnNames, version: '1.4.7' }) },
    ...levels.map((l, i) => ({ name: `${folders[i]}/${bpmnNames[i]}`, data: l.xml })),
  ]
  const archive = await openZip(await zip(files))
  const { title, diagrams } = readPackManifest(await archive.read('bpmn-pilot-pack.json'))
  assert.equal(title, 'Commande')
  assert.deepEqual(diagrams.map((d) => d.file), ['01 Commande/Commande.bpmn', '02 Livraison/Livraison.bpmn'])
  assert.match(await archive.read('README.md'), /01 Commande/)
  const xml = await archive.read(diagrams[0].file)
  const moved = rewriteLinks(xml, new Map([['browser:a', 'server:new-id'], ['browser:top', 'server:top-id']]))
  assert.match(moved, /bpmnpilot:linkedDiagram="server:new-id"/)
  assert.doesNotMatch(moved, /browser:a/)
  // Un lien que le pack ne connaît pas reste tel quel.
  assert.equal(rewriteLinks(xml, new Map()), xml)
})

test('a forged pack manifest is refused', () => {
  for (const bad of ['', '{}', '{"format":"bpmn-pilot-pack","version":1,"diagrams":[]}', '{"format":"bpmn-pilot-pack","version":1,"diagrams":[{"key":"a","file":"../x.exe"}]}', '{"format":"other","version":1,"diagrams":[{"key":"a","file":"a.bpmn"}]}']) {
    assert.throws(() => readPackManifest(bad), /not a BPMN Pilot pack/, bad)
  }
  const many = JSON.stringify({ format: 'bpmn-pilot-pack', version: 1, diagrams: Array.from({ length: 201 }, (_, i) => ({ key: `k${i}`, file: `${i}.bpmn` })) })
  assert.throws(() => readPackManifest(many), /too many/)
})

test('named versions travel in the pack manifest, and bad entries are dropped', () => {
  const levels = [
    { key: 'browser:top', name: 'Commande', depth: 0, parent: null, missing: [] },
    { key: 'browser:a', name: 'Livraison', depth: 1, parent: 'browser:top', missing: [] },
  ]
  const folders = levelFolders(levels)
  const at = '2026-11-29T13:05:00.000Z'
  const list = [{ name: 'v1 validée', createdAt: at }, { name: 'v1 validée', createdAt: at }, { name: 'a/b', createdAt: 'nope' }]
  const files = versionFiles(list)
  assert.equal(new Set(files).size, 3)
  assert.ok(files.every((f) => f.startsWith('versions/') && f.endsWith('.bpmn')))
  assert.match(files[1], /\(2\)\.bpmn$/)
  assert.equal(files[2], 'versions/a b.bpmn')
  const group = { group: 'g1', map: ['browser:top', 'browser:a'] }
  const versions = [
    [{ name: 'Carte v1', note: 'revue', createdAt: at, ...group, file: 'versions/v1.bpmn' }],
    [{ name: 'Carte v1', note: '', createdAt: at, ...group, file: 'versions/v1.bpmn' }],
  ]
  const text = packManifest({ title: 'Commande', levels, folders, bpmnNames: ['Commande.bpmn', 'Livraison.bpmn'], version: '1.5.0', versions })
  const { diagrams } = readPackManifest(text)
  assert.deepEqual(diagrams[0].versions, [{ name: 'Carte v1', note: 'revue', createdAt: at, group: 'g1', map: ['browser:top', 'browser:a'], file: '01 Commande/versions/v1.bpmn' }])
  // Un ancien pack, sans versions, se rouvre comme avant.
  const old = packManifest({ title: 'Commande', levels, folders, bpmnNames: ['Commande.bpmn', 'Livraison.bpmn'], version: '1.4.7' })
  assert.doesNotMatch(old, /versions/)
  assert.deepEqual(readPackManifest(old).diagrams[1].versions, [])
  // Une version mal décrite est ignorée, sans refuser le pack.
  const forged = JSON.parse(text)
  forged.diagrams[0].versions.push({ name: '', file: 'x.bpmn' }, { name: 'x', file: 'x.exe' }, 'nope')
  assert.equal(readPackManifest(JSON.stringify(forged)).diagrams[0].versions.length, 1)
})
