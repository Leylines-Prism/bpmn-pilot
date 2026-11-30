// Garde du relais des fournisseurs réglés dans la fenêtre Options.
//
// Le relais appelle une adresse choisie par la page. La garde limite ce qu'il peut joindre :
//
// - toujours refusés : adresses de lien local (169.254.0.0/16, fe80::/10), adresse IPv6 des
//   métadonnées d'AWS, metadata.google.internal, adresses non routables ou de diffusion ;
// - refusés sauf déclaration : la machine elle-même (127.0.0.0/8, ::1), les réseaux privés
//   (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7…), donc aussi les autres conteneurs, et les
//   autres plages que les registres IANA disent non joignables sur internet (documentation
//   192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32, bancs d'essai…).
//   Un serveur de modèles local (Ollama, LiteLLM, vLLM) se déclare par son nom et son port
//   dans RELAY_ENDPOINTS, par exemple « ollama:11434,192.168.1.20:8000 » ;
// - HTTPS obligatoire, sauf pour un serveur déclaré ;
// - en mode strict (RELAY_MODE=strict), seules les adresses déclarées sont jointes, même publiques.
//
// Ces règles valent quelle que soit l'écriture de l'adresse (nom DNS, IPv4 dans IPv6, NAT64,
// 6to4). Le nom est résolu au moment même de la connexion, et la connexion part vers l'adresse
// vérifiée, sans seconde résolution : un nom qui change d'adresse entre le contrôle et l'appel
// (DNS rebinding) ne passe pas. Le nom reste utilisé pour TLS (SNI, certificat) et l'en-tête Host.
// Les redirections ne sont pas suivies.

import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { Agent, fetch as undiciFetch } from 'undici'

const FORBIDDEN_NAMES = new Set(['metadata.google.internal'])

// Huit groupes de 16 bits d'une adresse IPv6, ou null.
function ipv6Groups(address) {
  let text = address.toLowerCase()
  // Quatre derniers octets écrits en IPv4 (::ffff:169.254.169.254).
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/)
  if (dotted) {
    const bytes = dotted[2].split('.').map(Number)
    text = `${dotted[1]}${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`
  }
  const [head, tail] = text.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const missing = 8 - left.length - right.length
  if (text.includes('::') ? missing < 1 : missing !== 0) return null
  const groups = [...left, ...Array(text.includes('::') ? missing : 0).fill('0'), ...right].map((g) => parseInt(g, 16))
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null
}

// Plages tirées des registres IANA des adresses à usage spécial (IPv4 et IPv6), en notation CIDR.
// Une adresse que ces registres disent non joignable sur internet n'est jamais « public » : elle est
// refusée, ou acceptée seulement si elle est déclarée, car un réseau privé ou un VPN peut la router.
const FORBIDDEN_V4 = [
  '0.0.0.0/8', // « cette machine », non routable
  '169.254.0.0/16', // lien local : services de métadonnées des hébergeurs cloud
  '224.0.0.0/4', // multidiffusion
  '240.0.0.0/4', // réservé, et 255.255.255.255
]
const INTERNAL_V4 = [
  '127.0.0.0/8', // la machine elle-même
  '10.0.0.0/8',
  '172.16.0.0/12', // dont les réseaux Docker par défaut
  '192.168.0.0/16',
  '100.64.0.0/10', // espace partagé (CGNAT), utilisé par les réseaux privés virtuels
  '192.0.0.0/24', // réservé aux protocoles
  '192.0.2.0/24', // documentation (TEST-NET-1)
  '198.51.100.0/24', // documentation (TEST-NET-2)
  '203.0.113.0/24', // documentation (TEST-NET-3)
  '192.88.99.0/24', // ancien relais 6to4
  '198.18.0.0/15', // bancs d'essai
]

const v4Value = (ip) => ip.split('.').reduce((acc, part) => ((acc << 8) >>> 0) + Number(part), 0) >>> 0

function inRanges(ip, ranges) {
  const value = v4Value(ip)
  return ranges.some((cidr) => {
    const [base, bits] = cidr.split('/')
    const mask = Number(bits) === 0 ? 0 : (0xffffffff << (32 - Number(bits))) >>> 0
    return ((value & mask) >>> 0) === ((v4Value(base) & mask) >>> 0)
  })
}

function classifyV4(ip) {
  if (inRanges(ip, FORBIDDEN_V4)) return 'forbidden'
  return inRanges(ip, INTERNAL_V4) ? 'internal' : 'public'
}

// Préfixe IPv6 [groupes de tête, longueur] : vrai si les « bits » premiers bits de g y correspondent.
function inV6(g, head, bits) {
  for (let i = 0; bits > 0; i++, bits -= 16) {
    const mask = bits >= 16 ? 0xffff : (0xffff << (16 - bits)) & 0xffff
    if ((g[i] & mask) !== ((head[i] || 0) & mask)) return false
  }
  return true
}
const FORBIDDEN_V6 = [
  [[0x100, 0, 0, 0], 64], // 100::/64, rejet
]
const INTERNAL_V6 = [
  [[0x2001, 0x0db8], 32], // documentation
  [[0x3fff, 0x0000], 20], // documentation
  [[0x2001, 0x0000], 23], // attributions des protocoles de l'IETF, dont Teredo
  [[0x0064, 0xff9b, 0x0001], 48], // NAT64 à usage local
  [[0x5f00], 16], // identifiants de segment SRv6
]

const v4Of = (hi, lo) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`

// « forbidden » (jamais), « internal » (machine ou réseau privé : seulement si déclaré) ou « public ».
export function classifyAddress(address) {
  const ip = String(address).replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  if (isIP(ip) === 4) return classifyV4(ip)
  if (isIP(ip) !== 6) return 'forbidden'
  const g = ipv6Groups(ip)
  if (!g) return 'forbidden'
  if (g.every((x) => x === 0)) return 'forbidden' // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return 'internal' // ::1
  if ((g[0] & 0xff00) === 0xff00) return 'forbidden' // multidiffusion ff00::/8
  if ((g[0] & 0xffc0) === 0xfe80) return 'forbidden' // lien local fe80::/10
  if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every((x) => x === 0) && g[7] === 0x0254) return 'forbidden' // fd00:ec2::254
  if (FORBIDDEN_V6.some(([head, bits]) => inV6(g, head, bits))) return 'forbidden'
  if ((g[0] & 0xfe00) === 0xfc00) return 'internal' // adresses uniques locales fc00::/7
  if ((g[0] & 0xffc0) === 0xfec0) return 'internal' // ancien site local fec0::/10
  // IPv4 dans IPv6 : ::ffff:a.b.c.d, ::a.b.c.d, NAT64 64:ff9b::a.b.c.d et 6to4 2002:abcd:efgh::.
  const mapped = g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)
  if (mapped || nat64) return classifyV4(v4Of(g[6], g[7]))
  if (g[0] === 0x2002) return classifyV4(v4Of(g[1], g[2]))
  if (INTERNAL_V6.some(([head, bits]) => inV6(g, head, bits))) return 'internal'
  return 'public'
}

// Adresse IP (sans crochets) que le relais ne joint jamais, même déclarée.
export const isForbiddenAddress = (address) => classifyAddress(address) === 'forbidden'

// Réglages lus dans l'environnement : RELAY_MODE (standard ou strict) et RELAY_ENDPOINTS.
export function relayPolicyFromEnv(env = process.env) {
  const endpoints = new Set()
  for (const raw of String(env.RELAY_ENDPOINTS || '').split(/[\s,;]+/)) {
    const entry = normalizeEndpoint(raw)
    if (entry) endpoints.add(entry)
  }
  return { strict: /^strict$/i.test(String(env.RELAY_MODE || '').trim()), endpoints }
}

// « hôte:port », en minuscules, IPv6 entre crochets. Sans port : 80 pour http, 443 sinon.
function normalizeEndpoint(raw) {
  const text = String(raw).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  if (!text) return null
  try {
    const url = new URL(`${/^http:\/\//i.test(String(raw).trim()) ? 'http' : 'https'}://${text}`)
    return `${url.hostname}:${url.port || (url.protocol === 'http:' ? 80 : 443)}`
  } catch {
    return null
  }
}

export class RelayBlockedError extends Error {
  constructor(reason, endpoint) {
    super(`address not allowed (${reason}): ${endpoint}`)
    this.name = 'RelayBlockedError'
    this.code = 'RELAY_BLOCKED'
    this.reason = reason // forbidden, private, http, not-listed
    this.endpoint = endpoint
  }
}

function endpointOf(url) {
  const port = url.port || (url.protocol === 'http:' ? '80' : '443')
  return `${url.hostname.toLowerCase()}:${port}`
}

function checkAddresses(addresses, { listed, endpoint }) {
  if (!addresses.length) throw new RelayBlockedError('forbidden', endpoint)
  const kinds = addresses.map(classifyAddress)
  if (kinds.includes('forbidden')) throw new RelayBlockedError('forbidden', endpoint)
  if (kinds.includes('internal') && !listed) throw new RelayBlockedError('private', endpoint)
}

// Contrôle d'une adresse avant toute connexion : schéma, nom, déclaration, HTTPS, et l'adresse IP
// si elle est écrite telle quelle. Renvoie { endpoint, listed } ou lève RelayBlockedError.
export function checkRelayUrl(input, policy = relayPolicyFromEnv()) {
  let url
  try {
    url = new URL(input)
  } catch {
    throw new RelayBlockedError('forbidden', String(input).slice(0, 100))
  }
  const endpoint = endpointOf(url)
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '')
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || FORBIDDEN_NAMES.has(host)) {
    throw new RelayBlockedError('forbidden', endpoint)
  }
  const listed = policy.endpoints.has(endpoint)
  if (policy.strict && !listed) throw new RelayBlockedError('not-listed', endpoint)
  if (isIP(host)) checkAddresses([host], { listed, endpoint })
  if (url.protocol === 'http:' && !listed) throw new RelayBlockedError('http', endpoint)
  return { endpoint, listed }
}

// Résolution faite par la connexion elle-même : les adresses obtenues sont vérifiées, puis
// transmises telles quelles à la socket. Aucune autre résolution n'a lieu pour cette connexion.
function pinnedLookup(resolve, listed) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options
      options = {}
    }
    const opts = typeof options === 'number' ? { family: options } : options || {}
    Promise.resolve()
      .then(() => resolve(hostname, { all: true, verbatim: true }))
      .then((answers) => {
        const all = answers.map((a) => ({ address: a.address, family: a.family || isIP(a.address) }))
        checkAddresses(all.map((a) => a.address), { listed, endpoint: hostname })
        const usable = opts.family === 4 || opts.family === 6 ? all.filter((a) => a.family === opts.family) : all
        if (!usable.length) throw Object.assign(new Error(`no address for ${hostname}`), { code: 'ENOTFOUND' })
        if (opts.all) callback(null, usable)
        else callback(null, usable[0].address, usable[0].family)
      })
      .catch((err) => callback(err))
  }
}

// Erreur de garde, où qu'elle soit dans la chaîne des causes (fetch, SDK).
export function findRelayBlocked(err) {
  for (let e = err, depth = 0; e && depth < 6; e = e.cause, depth++) {
    if (e instanceof RelayBlockedError) return e
  }
  return null
}

// fetch du relais, pour une politique donnée. resolve : résolution DNS (remplaçable dans les essais).
export function createRelayFetch({ policy = relayPolicyFromEnv(), resolve = lookup } = {}) {
  // Deux agents : l'un refuse toute adresse privée, l'autre les accepte. Le second ne sert
  // qu'aux adresses déclarées : ses connexions, rangées par hôte et port, ne vont qu'à elles.
  const agents = {
    open: new Agent({ connect: { lookup: pinnedLookup(resolve, false) } }),
    listed: new Agent({ connect: { lookup: pinnedLookup(resolve, true) } }),
  }
  const relayFetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const { listed } = checkRelayUrl(url, policy)
    try {
      return await undiciFetch(url, {
        method: init.method ?? input?.method,
        headers: init.headers ?? input?.headers,
        body: init.body,
        signal: init.signal,
        duplex: init.body ? 'half' : undefined,
        redirect: 'manual',
        dispatcher: listed ? agents.listed : agents.open,
      })
    } catch (err) {
      throw findRelayBlocked(err) || err
    }
  }
  relayFetch.close = () => Promise.all([agents.open.close(), agents.listed.close()])
  return relayFetch
}

// Le fetch du relais du serveur, réglé par l'environnement.
let defaultFetch = null
export function relayFetch(input, init) {
  defaultFetch ??= createRelayFetch()
  return defaultFetch(input, init)
}

// Message pour la page, en français ou en anglais.
export function relayBlockedMessage(err, lang = 'en') {
  const fr = lang === 'fr'
  const host = err.endpoint
  switch (err.reason) {
    case 'private':
      return fr
        ? `Adresse locale ou privée refusée (${host}). Pour un serveur de modèles local (Ollama, LiteLLM, vLLM…), ajoutez « ${host} » à la variable RELAY_ENDPOINTS du serveur.`
        : `Local or private address refused (${host}). For a local model server (Ollama, LiteLLM, vLLM…), add "${host}" to the server's RELAY_ENDPOINTS variable.`
    case 'http':
      return fr
        ? `HTTPS obligatoire pour ${host}. Pour un serveur de modèles local (Ollama, LiteLLM, vLLM…), ajoutez « ${host} » à la variable RELAY_ENDPOINTS du serveur.`
        : `HTTPS is required for ${host}. For a local model server (Ollama, LiteLLM, vLLM…), add "${host}" to the server's RELAY_ENDPOINTS variable.`
    case 'not-listed':
      return fr
        ? `Adresse non autorisée (${host}) : le serveur est en mode strict (RELAY_MODE=strict) et ne joint que les adresses de RELAY_ENDPOINTS.`
        : `Address not allowed (${host}): the server runs in strict mode (RELAY_MODE=strict) and only reaches the addresses in RELAY_ENDPOINTS.`
    default:
      return fr ? `Adresse refusée par le serveur (${host}).` : `Address refused by the server (${host}).`
  }
}
