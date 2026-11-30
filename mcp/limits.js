// Limites du serveur, toutes réglables par variable d'environnement (0 coupe une limite) :
//
//   CHAT_MAX_CONCURRENT  conversations du chat en cours en même temps (défaut 4)
//   CHAT_RATE_LIMIT      requêtes par minute et par adresse sur /chat et /chat/models (défaut 30)
//   DIAGRAMS_MAX_COUNT   diagrammes dans « Mes diagrammes » (défaut 500)
//   STORAGE_MAX_MB       place prise par les diagrammes et leurs versions (défaut 1024)
//   EXPORTS_MAX_MB       place prise par le dossier des exports (défaut 1024)
//
// Elles valent aussi sans proxy devant le serveur. Derrière le nginx de l'image Docker, l'adresse
// du client arrive par X-Forwarded-For, lue seulement si TRUST_PROXY le permet (voir server.js).
// Une limite atteinte est refusée avec un message clair : rien n'est jamais supprimé d'office.

import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

export const LIMIT_DEFAULTS = {
  CHAT_MAX_CONCURRENT: 4,
  CHAT_RATE_LIMIT: 30,
  DIAGRAMS_MAX_COUNT: 500,
  STORAGE_MAX_MB: 1024,
  EXPORTS_MAX_MB: 1024,
}

const MB = 1024 * 1024

// Lit les limites. Une valeur vide garde le défaut ; une valeur illisible aussi, avec un avertissement.
export function readLimits(env = process.env) {
  const warnings = []
  const value = (name) => {
    const raw = String(env[name] ?? '').trim()
    if (!raw) return LIMIT_DEFAULTS[name]
    if (!/^\d+$/.test(raw)) {
      warnings.push(`${name}=${raw.slice(0, 40)} is not a whole number: default ${LIMIT_DEFAULTS[name]} kept`)
      return LIMIT_DEFAULTS[name]
    }
    return Number(raw)
  }
  return {
    chatConcurrent: value('CHAT_MAX_CONCURRENT'),
    chatRate: value('CHAT_RATE_LIMIT'),
    diagramsMaxCount: value('DIAGRAMS_MAX_COUNT'),
    storageMaxBytes: value('STORAGE_MAX_MB') * MB,
    exportsMaxBytes: value('EXPORTS_MAX_MB') * MB,
    warnings,
  }
}

// Fenêtre glissante d'une minute par clé (l'adresse du client). perMinute 0 : pas de limite.
export class RateLimiter {
  #hits = new Map()

  constructor(perMinute, { now = () => Date.now(), windowMs = 60_000 } = {}) {
    this.perMinute = perMinute
    this.now = now
    this.windowMs = windowMs
  }

  // Compte une requête. Renvoie 0 si elle passe, sinon le nombre de secondes à attendre.
  take(key) {
    if (!this.perMinute) return 0
    const now = this.now()
    const since = now - this.windowMs
    const list = (this.#hits.get(key) || []).filter((t) => t > since)
    if (list.length >= this.perMinute) {
      this.#hits.set(key, list)
      return Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000))
    }
    list.push(now)
    this.#hits.set(key, list)
    // Ménage : les adresses muettes depuis une fenêtre entière sont oubliées.
    if (this.#hits.size > 1000) {
      for (const [k, v] of this.#hits) if (!v.length || v[v.length - 1] <= since) this.#hits.delete(k)
    }
    return 0
  }
}

// Nombre de traitements simultanés. max 0 : pas de limite.
export class ConcurrencyGate {
  #active = 0

  constructor(max) {
    this.max = max
  }

  get active() {
    return this.#active
  }

  // Renvoie une fonction qui libère la place (sans effet au second appel), ou null si tout est pris.
  enter() {
    if (this.max && this.#active >= this.max) return null
    this.#active++
    let released = false
    return () => {
      if (released) return
      released = true
      this.#active--
    }
  }
}

// Place prise par un dossier, sous-dossiers compris. Les liens symboliques ne sont pas suivis.
export async function dirSize(dir) {
  let total = 0
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return 0
    throw err
  }
  for (const e of entries) {
    const path = join(dir, e.name)
    if (e.isDirectory()) total += await dirSize(path)
    else if (e.isFile()) total += (await lstat(path)).size
  }
  return total
}

export class QuotaError extends Error {
  constructor(kind, limit) {
    super(`${kind} quota reached`)
    this.code = 'QUOTA'
    this.kind = kind
    this.limit = limit
  }
}

// Message de refus d'un quota, dans la langue de l'éditeur.
export function quotaMessage(err, lang = 'en') {
  const fr = lang === 'fr'
  if (err.kind === 'count') {
    return fr
      ? `${err.limit} diagrammes au plus sur ce serveur (DIAGRAMS_MAX_COUNT) : supprimez-en d'abord.`
      : `At most ${err.limit} diagrams on this server (DIAGRAMS_MAX_COUNT): delete some first.`
  }
  const mb = Math.round(err.limit / MB)
  if (err.kind === 'exports') {
    return fr
      ? `Le dossier des exports a atteint ${mb} Mo (EXPORTS_MAX_MB) : faites-y de la place.`
      : `The exports folder has reached ${mb} MB (EXPORTS_MAX_MB): free some space there.`
  }
  return fr
    ? `Les diagrammes et leurs versions ont atteint ${mb} Mo (STORAGE_MAX_MB) : supprimez d'anciens diagrammes ou versions.`
    : `Diagrams and their versions have reached ${mb} MB (STORAGE_MAX_MB): delete old diagrams or versions.`
}

// Vérifie qu'une écriture de `adding` octets, qui en remplace `replacing`, tient dans `maxBytes`
// pour le dossier `dir`. maxBytes 0 : pas de limite.
export async function assertRoom({ dir, maxBytes, kind, adding, replacing = 0 }) {
  if (!maxBytes) return
  const used = await dirSize(dir)
  if (used - replacing + adding > maxBytes) throw new QuotaError(kind, maxBytes)
}
