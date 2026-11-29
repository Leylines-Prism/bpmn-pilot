// Versions nommées des diagrammes du serveur (mcp/versions.js), dans un dossier temporaire.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DiagramStore } from '../mcp/diagrams.js'
import { MAX_VERSIONS, VersionStore } from '../mcp/versions.js'

const XML = '<?xml version="1.0" encoding="UTF-8"?><definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL"/>'

async function withStores(run) {
  const dir = await mkdtemp(join(tmpdir(), 'bpmn-versions-'))
  try {
    await run(new DiagramStore(dir), new VersionStore(dir), dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('cleanMeta requires a name, cleans the note and keeps only valid map keys', () => {
  assert.equal(VersionStore.cleanMeta({ name: '  ' }), null)
  assert.equal(VersionStore.cleanMeta({ name: 'v1', group: '../x' }), null)
  const meta = VersionStore.cleanMeta({ name: ' v1\u0000 ', note: 'line 1\nline 2\u0007', group: 'g1', map: ['server:d1', 'browser:d2', '../etc', 42], createdAt: '2026-11-01T10:00:00.000Z' })
  assert.deepEqual(meta, { name: 'v1', note: 'line 1\nline 2', group: 'g1', map: ['server:d1', 'browser:d2'], createdAt: '2026-11-01T10:00:00.000Z' })
  // Une date à venir ou illisible devient la date du jour.
  const future = VersionStore.cleanMeta({ name: 'v', createdAt: '2999-01-01T00:00:00Z' })
  assert.ok(Date.parse(future.createdAt) <= Date.now())
  assert.ok(!Number.isNaN(Date.parse(VersionStore.cleanMeta({ name: 'v', createdAt: 'nope' }).createdAt)))
})

test('versions are saved, listed newest first, read, renamed and removed', () =>
  withStores(async (diagrams, versions, dir) => {
    await diagrams.put('d1', 'Order', XML)
    await versions.put('d1', 'v1', VersionStore.cleanMeta({ name: 'First', createdAt: '2026-11-01T10:00:00Z' }), XML)
    await versions.put('d1', 'v2', VersionStore.cleanMeta({ name: 'Second', note: 'after review', createdAt: '2026-11-02T10:00:00Z' }), XML + ' ')
    assert.deepEqual((await versions.list('d1')).map((v) => v.name), ['Second', 'First'])
    assert.equal((await versions.get('d1', 'v1')).xml, XML)
    assert.equal(await versions.get('d1', 'nope'), null)
    assert.equal((await versions.update('d1', 'v1', { name: 'Renamed', note: 'n' })).name, 'Renamed')
    await versions.remove('d1', 'v2')
    assert.deepEqual((await versions.list('d1')).map((v) => v.id), ['v1'])
    // Le dossier caché n'entre pas dans la liste de Mes diagrammes.
    assert.deepEqual((await diagrams.list()).map((d) => d.name), ['Order'])
    assert.ok((await readdir(dir)).includes('.versions'))
    await versions.remove('d1', 'v1')
    assert.deepEqual(await versions.list('d1'), [])
    assert.deepEqual(await readdir(join(dir, '.versions')), [])
  }))

test('removeAll deletes every version of a diagram, and only of that one', () =>
  withStores(async (_, versions) => {
    const meta = VersionStore.cleanMeta({ name: 'v' })
    await versions.put('d1', 'a', meta, XML)
    await versions.put('d2', 'b', meta, XML)
    await versions.removeAll('d1')
    assert.deepEqual(await versions.list('d1'), [])
    assert.equal((await versions.list('d2')).length, 1)
  }))

test(`a diagram holds at most ${MAX_VERSIONS} versions`, () =>
  withStores(async (_, versions) => {
    const meta = VersionStore.cleanMeta({ name: 'v' })
    for (let i = 0; i < MAX_VERSIONS; i++) await versions.put('d1', `v${i}`, meta, XML)
    await assert.rejects(versions.put('d1', 'extra', meta, XML), { code: 'VERSION_LIMIT' })
    // Remplacer une version existante reste possible.
    await versions.put('d1', 'v0', meta, XML)
  }))
