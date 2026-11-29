// Versions nommées des diagrammes enregistrés sur le serveur (« Mes diagrammes », version docker).
//
// Une version est un jalon nommé d'un diagramme : son XML à un moment donné, avec un nom, une note,
// et pour une version de toute la carte, l'identifiant de groupe partagé par tous ses niveaux.
// Elles vivent à côté des diagrammes, dans le dossier caché .versions : un dossier par diagramme,
// un fichier .bpmn par version et un index.json qui les décrit. La liste de Mes diagrammes ne les
// voit pas (elle ignore les dossiers et les fichiers cachés).

import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { DIR_MODE, FILE_MODE } from './files.js'

export const MAX_VERSIONS = 100
const MAX_NAME = 120
const MAX_NOTE = 1000
const MAX_MAP = 200
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const KEY = /^(browser|server):[a-z0-9][a-z0-9-]{0,63}$/
const INDEX = 'index.json'

export class VersionLimitError extends Error {
  constructor() {
    super(`at most ${MAX_VERSIONS} versions per diagram`)
    this.code = 'VERSION_LIMIT'
  }
}

export class VersionStore {
  #queue = Promise.resolve()

  constructor(diagramsDir) {
    this.dir = join(diagramsDir, '.versions')
  }

  static validId(id) {
    return typeof id === 'string' && ID.test(id)
  }

  static cleanName(name) {
    if (typeof name !== 'string') return null
    const clean = name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, MAX_NAME)
    return clean || null
  }

  static cleanNote(note) {
    if (typeof note !== 'string') return ''
    return note.replace(/[\u0000-\u0009\u000b-\u001f]/g, '').trim().slice(0, MAX_NOTE)
  }

  // Champs reçus de l'éditeur, nettoyés : { name, note, group, map, createdAt }. name est requis.
  static cleanMeta({ name, note, group, map, createdAt } = {}) {
    const clean = { name: VersionStore.cleanName(name), note: VersionStore.cleanNote(note) }
    if (!clean.name) return null
    if (group !== undefined && group !== '') {
      if (!VersionStore.validId(group)) return null
      clean.group = group
      clean.map = (Array.isArray(map) ? map : []).filter((k) => typeof k === 'string' && KEY.test(k)).slice(0, MAX_MAP)
    }
    const date = typeof createdAt === 'string' ? new Date(createdAt) : null
    clean.createdAt = date && !Number.isNaN(date.getTime()) && date.getTime() <= Date.now() + 60_000 ? date.toISOString() : new Date().toISOString()
    return clean
  }

  // Versions d'un diagramme, la plus récente d'abord, sans leur XML.
  async list(diagramId) {
    const index = await this.#readIndex(diagramId)
    return Object.entries(index)
      .map(([id, meta]) => ({ id, ...meta }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  async get(diagramId, versionId) {
    const meta = (await this.#readIndex(diagramId))[versionId]
    if (!meta) return null
    try {
      const xml = await readFile(join(this.dir, diagramId, `${versionId}.bpmn`), 'utf8')
      return { id: versionId, ...meta, xml }
    } catch (err) {
      if (err.code === 'ENOENT') return null
      throw err
    }
  }

  // Crée une version (ou la remplace si elle existe déjà, pour un import rejoué).
  put(diagramId, versionId, meta, xml) {
    return this.#locked(async () => {
      const index = await this.#readIndex(diagramId)
      if (!index[versionId] && Object.keys(index).length >= MAX_VERSIONS) throw new VersionLimitError()
      const folder = join(this.dir, diagramId)
      await mkdir(folder, { recursive: true, mode: DIR_MODE })
      await this.#writeAtomic(folder, `${versionId}.bpmn`, xml)
      index[versionId] = { ...meta, size: Buffer.byteLength(xml) }
      await this.#writeIndex(diagramId, index)
      return { id: versionId, ...index[versionId] }
    })
  }

  // Change le nom ou la note d'une version.
  update(diagramId, versionId, { name, note }) {
    return this.#locked(async () => {
      const index = await this.#readIndex(diagramId)
      const meta = index[versionId]
      if (!meta) return null
      if (name !== undefined) meta.name = name
      if (note !== undefined) meta.note = note
      await this.#writeIndex(diagramId, index)
      return { id: versionId, ...meta }
    })
  }

  remove(diagramId, versionId) {
    return this.#locked(async () => {
      const index = await this.#readIndex(diagramId)
      if (!index[versionId]) return
      delete index[versionId]
      await this.#writeIndex(diagramId, index)
      await rm(join(this.dir, diagramId, `${versionId}.bpmn`), { force: true })
    })
  }

  // Toutes les versions d'un diagramme, quand on supprime le diagramme.
  removeAll(diagramId) {
    return this.#locked(() => rm(join(this.dir, diagramId), { recursive: true, force: true }))
  }

  #locked(fn) {
    const run = this.#queue.then(fn, fn)
    this.#queue = run.catch(() => {})
    return run
  }

  async #readIndex(diagramId) {
    try {
      const data = JSON.parse(await readFile(join(this.dir, diagramId, INDEX), 'utf8'))
      const index = {}
      for (const [id, meta] of Object.entries(data?.versions ?? {})) {
        if (VersionStore.validId(id) && meta && typeof meta.name === 'string' && typeof meta.createdAt === 'string') index[id] = meta
      }
      return index
    } catch (err) {
      if (err.code === 'ENOENT') return {}
      throw err
    }
  }

  async #writeIndex(diagramId, index) {
    const folder = join(this.dir, diagramId)
    if (!Object.keys(index).length) {
      // Plus aucune version : le dossier du diagramme disparaît.
      const left = await readdir(folder).catch(() => [])
      if (left.every((f) => f === INDEX || f.endsWith('.bpmn'))) return rm(folder, { recursive: true, force: true })
    }
    await mkdir(folder, { recursive: true, mode: DIR_MODE })
    await this.#writeAtomic(folder, INDEX, JSON.stringify({ version: 1, versions: index }, null, 2))
  }

  async #writeAtomic(folder, file, content) {
    const tmp = join(folder, `.${file}.${process.pid}.tmp`)
    await writeFile(tmp, content, { encoding: 'utf8', mode: FILE_MODE })
    await rename(tmp, join(folder, file))
  }
}
