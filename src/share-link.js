// Lien de partage (Exporter > Lien…) : le diagramme voyage dans l'adresse elle-même.
//
// Le nom et le XML du diagramme sont compressés (deflate) dans la page, éventuellement
// chiffrés par un mot de passe (AES-GCM 256 bits, clé PBKDF2-SHA-256 comme pour les fichiers
// chiffrés), puis encodés en base64url dans le fragment : #share=v1.<données> ou
// #share=v1e.<données> quand le lien a un mot de passe. Le fragment n'est jamais envoyé au
// serveur ni dans l'en-tête Referer. Tout ce que le .bpmn porte suit le lien : propriétés,
// documentation, décisions DMN, formulaires, objectifs, couleurs.
//
// Ce module ne touche pas à la page : il tourne aussi dans les tests.

import { deriveKey, PASSWORD_ITERATIONS } from './password-key.js'

const PREFIX = 'share='
const PLAIN = 'v1'
const LOCKED = 'v1e'
// Au-delà, le lien est refusé : le fichier .bpmn convient mieux. Les navigateurs acceptent
// bien plus long (2 Mo pour Chrome), mais les messageries coupent souvent avant.
export const MAX_LINK_LENGTH = 32000
// Au-delà, le lien passe dans un navigateur et un mail, mais certaines messageries le coupent.
export const LONG_LINK_LENGTH = 8000
// Plafond du texte décompressé : un lien forgé ne doit pas remplir la mémoire de l'onglet.
const MAX_TEXT_BYTES = 20 * 1024 * 1024
const SALT = 16
const IV = 12

const invalid = () => new Error('invalid share link')

function toBase64Url(bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw invalid()
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
  try {
    return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0))
  } catch {
    throw invalid()
  }
}

async function readAll(stream, limit) {
  const reader = stream.getReader()
  const parts = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw invalid()
    }
    parts.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const part of parts) { out.set(part, at); at += part.length }
  return out
}

const deflate = (bytes) => readAll(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw')), Infinity)

async function inflate(bytes) {
  try {
    return await readAll(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')), MAX_TEXT_BYTES)
  } catch {
    throw invalid()
  }
}

// Le navigateur sait-il fabriquer et lire un lien ? (CompressionStream : Chrome 80, Firefox 113, Safari 16.4.)
export const shareSupported = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function'

// Fragment (sans #) qui porte le diagramme : share=v1.… ou, avec un mot de passe, share=v1e.…
// readOnly : le lien ouvre le diagramme en mode présentation (r: 1 dans les données, chiffré
// avec elles quand le lien a un mot de passe).
export async function encodeShare({ name = '', xml, readOnly = false }, password = '') {
  const packed = await deflate(new TextEncoder().encode(JSON.stringify({ n: String(name || ''), x: xml, ...(readOnly ? { r: 1 } : {}) })))
  if (!password) return `${PREFIX}${PLAIN}.${toBase64Url(packed)}`
  const salt = crypto.getRandomValues(new Uint8Array(SALT))
  const iv = crypto.getRandomValues(new Uint8Array(IV))
  const key = await deriveKey(password, salt, PASSWORD_ITERATIONS)
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, packed))
  const box = new Uint8Array(SALT + IV + sealed.length)
  box.set(salt, 0)
  box.set(iv, SALT)
  box.set(sealed, SALT + IV)
  return `${PREFIX}${LOCKED}.${toBase64Url(box)}`
}

// Adresse complète du lien, à partir de l'adresse de la page (sans sa recherche ni son fragment).
export function shareUrl(fragment, page) {
  const url = new URL(page)
  url.search = ''
  url.hash = fragment
  return url.toString()
}

// Fragment de partage contenu dans une adresse ou un hash (#share=…), ou null.
export function shareFragment(hashOrUrl) {
  const text = String(hashOrUrl || '')
  const at = text.indexOf('#')
  const hash = at >= 0 ? text.slice(at + 1) : text
  return hash.startsWith(PREFIX) ? hash : null
}

export const isLocked = (fragment) => String(fragment).startsWith(`${PREFIX}${LOCKED}.`)

// Diagramme d'un fragment de partage : { name, xml, readOnly }.
// Erreurs : « invalid share link », « password required », « wrong password ».
export async function decodeShare(fragment, password = '') {
  const body = String(fragment || '')
  if (!body.startsWith(PREFIX)) throw invalid()
  const dot = body.indexOf('.')
  const version = body.slice(PREFIX.length, dot)
  if (dot < 0 || (version !== PLAIN && version !== LOCKED)) throw invalid()
  let packed = fromBase64Url(body.slice(dot + 1))
  if (version === LOCKED) {
    if (!password) throw new Error('password required')
    if (packed.length <= SALT + IV) throw invalid()
    const key = await deriveKey(password, packed.subarray(0, SALT), PASSWORD_ITERATIONS)
    try {
      packed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: packed.subarray(SALT, SALT + IV) }, key, packed.subarray(SALT + IV)))
    } catch {
      throw new Error('wrong password')
    }
  }
  let data
  try {
    data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await inflate(packed)))
  } catch {
    throw invalid()
  }
  if (typeof data?.x !== 'string' || !data.x.trim()) throw invalid()
  return { name: typeof data.n === 'string' ? data.n.slice(0, 200) : '', xml: data.x, readOnly: data.r === 1 }
}
