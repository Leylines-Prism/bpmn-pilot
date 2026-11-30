// Serveur MCP de l'éditeur BPMN.
//
//   POST /mcp     point d'entrée MCP (Streamable HTTP, sans session)
//   WS   /bridge  connexion des onglets de l'éditeur
//   POST /chat    chat intégré à l'éditeur (réponse en flux SSE)
//   GET  /healthz état du serveur et nombre d'onglets connectés
//
// N'écoute que sur 127.0.0.1 : rien n'est exposé sur le réseau. Dans le conteneur docker,
// MCP_HOST=0.0.0.0 le rend joignable par nginx, et MCP_ALLOWED_HOSTS limite les noms
// d'hôte acceptés (protection contre le DNS rebinding).

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import Anthropic from '@anthropic-ai/sdk'
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js'
import * as z from 'zod/v4'

import express from 'express'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { LOCAL_HOSTS, LOCKED_MESSAGE, mcpAccess } from './auth.js'
import { EditorBridge } from './bridge.js'
import { buildMcpServer as buildMcpServerFor } from './mcp-server.js'
import { DiagramStore, KINDS, MAX_XML_BYTES } from './diagrams.js'
import { MAX_VERSIONS, VersionStore } from './versions.js'
import { ExportStore, MAX_EXPORT_BYTES } from './exports.js'
import { ChatService } from './chat.js'
import { RelayBlockedError, checkRelayUrl, findRelayBlocked, relayBlockedMessage, relayFetch, relayPolicyFromEnv } from './relay-guard.js'
import { ConcurrencyGate, QuotaError, RateLimiter, assertRoom, quotaMessage, readLimits } from './limits.js'
import { HeadlessRenderer, headlessConfig } from './renderer.js'
import { OpenAICompatError } from '../src/ai/openai-compat.js'
import { buildTools } from '../src/ai/tools.js'
import { buildPrompts } from '../src/ai/prompts.js'
import { attachmentRefused, describeProviderError } from '../src/ai/errors.js'
import { checkAttachments } from '../src/ai/attachments.js'
import { PROVIDERS, apiErrorMessage, checkBaseUrl, listModels, providerBaseUrl } from '../src/ai/providers.js'

// Variables d'environnement facultatives dans mcp/.env (exclu de git).
try {
  process.loadEnvFile(new URL('.env', import.meta.url))
} catch {}

// Version annoncée aux clients MCP : celle de mcp/package.json, tenue égale à celle de
// l'application (test/version.test.mjs le vérifie).
const VERSION = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')).version

const HOST = process.env.MCP_HOST || '127.0.0.1'
const ALLOWED_HOSTS = (process.env.MCP_ALLOWED_HOSTS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
// Mode sans navigateur (MCP_HEADLESS=on, voir renderer.js), coupé par défaut.
const HEADLESS = headlessConfig()
const PORT = Number(process.env.MCP_PORT || 3333)
// Jeton facultatif demandé aux clients MCP (en-tête Authorization: Bearer …).
const MCP_TOKEN = (process.env.MCP_TOKEN || '').trim()
// Sans jeton, /mcp est fermé dès que le serveur accepte un nom non local (voir auth.js).
const MCP_ACCESS = mcpAccess({ host: HOST, allowedHosts: ALLOWED_HOSTS, token: MCP_TOKEN, auth: process.env.MCP_AUTH })
const ALLOWED_ORIGINS = (process.env.BPMN_EDITOR_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
// L'onglet invisible charge l'éditeur par le réseau interne (http://editor:8080 par défaut) :
// son origine et son nom d'hôte sont acceptés en plus.
if (HEADLESS.editorOrigin && !ALLOWED_ORIGINS.includes(HEADLESS.editorOrigin)) ALLOWED_ORIGINS.push(HEADLESS.editorOrigin)
const HEADLESS_HOST = HEADLESS.editorOrigin ? new URL(HEADLESS.editorOrigin).hostname : null

// Fichiers créés en 0640 et dossiers en 0750 : lisibles par le propriétaire et son groupe seulement.
process.umask(0o027)

// Journal du serveur. Les textes qu'il reçoit peuvent venir d'un modèle ou d'une requête :
// leurs caractères de contrôle (retours à la ligne, séquences ANSI…) sont écrits échappés,
// pour qu'ils ne puissent ni ajouter de fausses lignes ni agir sur le terminal.
const escapeControls = (text) =>
  text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
const log = (...args) =>
  console.error(new Date().toLocaleTimeString('fr-FR'), ...args.map((a) => (typeof a === 'string' ? escapeControls(a) : a)))
const renderer = HEADLESS.enabled
  ? new HeadlessRenderer({ cdpUrl: HEADLESS.cdpUrl, editorUrl: HEADLESS.editorUrl, idleMs: HEADLESS.idleMs, log })
  : null
const READ_ONLY_TOOLS = new Set()
const bridge = new EditorBridge({
  allowedOrigins: ALLOWED_ORIGINS,
  log,
  renderer,
  onHeadlessCall: (tool, send) => saveHeadlessDiagram(tool, send),
  onHeadlessOpen: (send) => resumeHeadlessDiagram(send),
  // Un onglet visible a ouvert le diagramme de la série en cours : l'onglet invisible se ferme
  // (tout est déjà enregistré), et les appels suivants vont à cet onglet.
  onHeadlessTake: (id) => {
    if (headlessSession?.id !== id) return
    headlessSession = null
    renderer.close()
  },
})
const chat = new ChatService({ bridge, log })
// Clés API saisies dans le navigateur (fenêtre Options, relayées par ce serveur).
// BROWSER_KEYS : « on » les accepte. Sans réglage, elles sont
// refusées : seuls les modèles du serveur sont proposés, et le serveur n'appelle jamais une
// adresse envoyée par une page. Une fois activées, les adresses jointes suivent la garde du
// relais (relay-guard.js : RELAY_ENDPOINTS, RELAY_MODE).
// L'ancien nom CHAT_RELAY n'est plus lu : un ancien fichier .env ne doit pas rouvrir les clés
// du navigateur que la 1.5.0 coupe par défaut. Le serveur prévient au démarrage.
const BROWSER_KEYS = (process.env.BROWSER_KEYS || '').trim()
const RELAY = /^(on|true|1|yes)$/i.test(BROWSER_KEYS)
if ((process.env.CHAT_RELAY || '').trim()) {
  log('[chat] CHAT_RELAY n\'est plus lu : les clés du navigateur restent refusées. Réglez BROWSER_KEYS=on pour les accepter.')
}
const RELAY_POLICY = relayPolicyFromEnv()
const TOOLS = buildTools(z)
for (const tool of TOOLS) if (tool.annotations?.readOnlyHint) READ_ONLY_TOOLS.add(tool.name)
const PROMPTS = buildPrompts(z)

const buildMcpServer = () => buildMcpServerFor({ bridge, tools: TOOLS, prompts: PROMPTS, version: VERSION, log })

// Hors de 127.0.0.1, les noms d'hôte acceptés sont ceux de MCP_ALLOWED_HOSTS, ou localhost par défaut.
const app = createMcpExpressApp(
  LOCAL_HOSTS.includes(HOST)
    ? { host: HOST }
    : { host: HOST, allowedHosts: [...(ALLOWED_HOSTS.length ? ALLOWED_HOSTS : ['localhost', '127.0.0.1']), ...(HEADLESS_HOST ? [HEADLESS_HOST] : [])] },
)

// Derrière un proxy (le nginx de l'image Docker), l'adresse du client vient de X-Forwarded-For.
// TRUST_PROXY dit à quels proxys se fier, avec la syntaxe d'Express (« uniquelocal », une adresse,
// un nombre de sauts). Vide : l'adresse de la connexion seule, que l'en-tête ne peut pas changer.
const TRUST_PROXY = (process.env.TRUST_PROXY || '').trim()
if (TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(TRUST_PROXY) ? Number(TRUST_PROXY) : TRUST_PROXY)

function checkToken(req, res, next) {
  if (MCP_ACCESS.locked) {
    return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: LOCKED_MESSAGE }, id: null })
  }
  if (!MCP_TOKEN) return next()
  const given = Buffer.from((req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim())
  const expected = Buffer.from(MCP_TOKEN)
  if (given.length === expected.length && timingSafeEqual(given, expected)) return next()
  res.set('WWW-Authenticate', 'Bearer')
  res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized: missing or wrong MCP token' }, id: null })
}

// Les clients MCP n'envoient pas d'en-tête Origin. Une requête qui en porte un vient d'une
// page web : seules les pages de l'éditeur sont acceptées, comme pour /chat et /bridge.
function checkMcpOrigin(req, res, next) {
  const origin = req.headers.origin
  if (origin === undefined || ALLOWED_ORIGINS.includes(origin)) return next()
  res.status(403).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Origin not allowed' }, id: null })
}

app.post('/mcp', checkMcpOrigin, checkToken, async (req, res) => {
  // À la connexion, le client MCP se présente (nom et version, rien d'autre) :
  // l'éditeur l'affiche sur son badge MCP.
  if (req.body?.method === 'initialize') bridge.noteMcpClient(req.body.params?.clientInfo)
  const server = buildMcpServer()
  try {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    res.on('close', () => {
      transport.close()
      server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (err) {
    log('[mcp] erreur de traitement :', err)
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null })
    }
  }
})

const methodNotAllowed = (req, res) =>
  res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null })
app.get('/mcp', methodNotAllowed)
app.delete('/mcp', methodNotAllowed)

app.get('/healthz', (req, res) => res.json({ ok: true, ...bridge.status(), chat: chat.status() }))
// Le navigateur sans écran répond-il ? Pour vérifier la stack après son démarrage.
app.get('/healthz/headless', async (req, res) => {
  if (!renderer) return res.json({ enabled: false })
  res.json({ enabled: true, browser: await renderer.reachable(), ...bridge.status().headless })
})

// ── Chat intégré ───────────────────────────────────────────────────────────
// Réservé aux pages de l'éditeur : chaque message consomme des crédits d'API.

const ALLOWED_ORIGIN_SET = new Set(ALLOWED_ORIGINS)

// Langue des messages renvoyés à l'éditeur : celle de son interface (« lang » du corps), anglais par défaut.
const langOf = (req) => (req.body?.lang === 'fr' ? 'fr' : 'en')
const T = (req, en, fr) => (langOf(req) === 'fr' ? fr : en)
function chatCors(req, res, next) {
  const origin = req.headers.origin
  // Image docker : l'éditeur et le serveur partagent une adresse, et le navigateur
  // n'envoie pas d'en-tête Origin pour une lecture (GET) sur le même site.
  if (!origin && req.headers['sec-fetch-site'] === 'same-origin') return next()
  if (!origin || !ALLOWED_ORIGIN_SET.has(origin)) {
    return res.status(403).json({
      error: origin
        ? T(req, `This address (${origin}) is not allowed by the server: add it to BPMN_EDITOR_ORIGINS, then restart.`,
            `Cette adresse (${origin}) n'est pas autorisée par le serveur : ajoutez-la à BPMN_EDITOR_ORIGINS, puis redémarrez.`)
        : 'Origin not allowed',
    })
  }
  res.set('Access-Control-Allow-Origin', origin)
  res.set('Vary', 'Origin')
  if (req.method === 'OPTIONS') {
    res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE')
    res.set('Access-Control-Allow-Headers', 'Content-Type')
    res.set('Access-Control-Max-Age', '600')
    return res.sendStatus(204)
  }
  next()
}
// Débit par adresse et conversations simultanées (mcp/limits.js) : un appel au chat coûte des
// crédits d'API et garde une connexion ouverte. Les valeurs viennent des variables CHAT_*.
const LIMITS = readLimits()
const chatRate = new RateLimiter(LIMITS.chatRate)
const chatGate = new ConcurrencyGate(LIMITS.chatConcurrent)
function chatLimit(req, res, next) {
  const wait = chatRate.take(req.ip || req.socket.remoteAddress || '')
  if (wait) {
    res.set('Retry-After', String(wait))
    return res.status(429).json({ error: T(req, `Too many requests: try again in ${wait} s.`, `Trop de requêtes : réessayez dans ${wait} s.`) })
  }
  next()
}
function chatSlot(req, res, next) {
  const release = chatGate.enter()
  if (!release) {
    res.set('Retry-After', '10')
    return res.status(503).json({ error: T(req, 'The co-pilot is busy with other conversations: try again in a moment.', "Le Co-pilote est occupé par d'autres conversations : réessayez dans un instant.") })
  }
  res.on('close', release)
  next()
}

app.options('/chat', chatCors)
app.options('/chat/models', chatCors)
app.get('/chat', chatCors, (req, res) => res.json({ ...chat.status(), relay: RELAY, mcpAuth: Boolean(MCP_TOKEN), mcpLocked: MCP_ACCESS.locked }))

// Fournisseur réglé dans la fenêtre Options : { provider, format, baseUrl, apiKey, model? }.
// La clé n'est ni enregistrée ni écrite dans le journal. Renvoie null si invalide.
const PROVIDER_IDS = new Set(PROVIDERS.map((p) => p.id))
function readCustom(value, { needModel }) {
  if (!value || typeof value !== 'object') return null
  const { provider, label, format, baseUrl, apiKey, model } = value
  if (!PROVIDER_IDS.has(provider) || (format !== 'anthropic' && format !== 'openai')) return null
  const url = checkBaseUrl(providerBaseUrl(provider, baseUrl))
  if (!url) return null
  if (apiKey !== undefined && apiKey !== null && (typeof apiKey !== 'string' || apiKey.length > 500)) return null
  if (needModel && (typeof model !== 'string' || !model.trim() || model.length > 200)) return null
  const fallbackLabel = PROVIDERS.find((p) => p.id === provider).label
  return {
    provider,
    label: typeof label === 'string' && label.trim() ? label.trim().slice(0, 60) : fallbackLabel,
    format,
    baseUrl: url,
    apiKey: apiKey || null,
    model: needModel ? model.trim() : undefined,
  }
}

// Adresse refusée par la garde du relais, avant tout appel : message pour la page, ou null.
function relayRefusal(req, custom) {
  try {
    checkRelayUrl(custom.baseUrl, RELAY_POLICY)
    return null
  } catch (err) {
    if (err instanceof RelayBlockedError) return relayBlockedMessage(err, langOf(req))
    throw err
  }
}

// Message d'erreur d'un fournisseur relayé : la garde du relais d'abord, puis le fournisseur.
function relayFailure(req, err, custom) {
  const blocked = findRelayBlocked(err)
  if (blocked) return relayBlockedMessage(blocked, langOf(req))
  return describeProviderError(relayError(err), { label: custom.label, providerId: custom.provider, baseUrl: custom.baseUrl, lang: langOf(req) })
}

const RELAY_OFF = (req) => T(req, 'API keys entered in the browser are off on this server. Set its own keys (ANTHROPIC_API_KEY, OPENAI_MODELS, MISTRAL_API_KEY), or turn browser keys on with BROWSER_KEYS=on.', 'Les clés API saisies dans le navigateur sont désactivées sur ce serveur. Réglez ses propres clés (ANTHROPIC_API_KEY, OPENAI_MODELS, MISTRAL_API_KEY), ou activez les clés du navigateur avec BROWSER_KEYS=on.')

// Erreur d'un fournisseur relayé, telle qu'elle repart vers le navigateur. Le relais
// appelle une adresse choisie par la page : seul le message d'une erreur d'API en JSON
// est renvoyé, limité à 200 caractères. Le reste du corps (page HTML, réponse d'un
// service interne…) n'est jamais renvoyé, seul le statut.
function relayError(err) {
  if (!err || typeof err !== 'object' || typeof err.status !== 'number') return err
  // providerJson : erreurs de listModels et d'OpenAICompatClient. Sinon, SDK Anthropic.
  const message = err.providerJson === undefined ? apiErrorMessage(err.error) : err.providerJson ? err.message : ''
  return { name: err.name, status: err.status, message: String(message || '').slice(0, 200) }
}

// Bouton « Tester » ou « Lister » de la fenêtre Options, relayé par le serveur.
app.post('/chat/models', chatCors, chatLimit, async (req, res) => {
  if (!RELAY) return res.json({ error: RELAY_OFF(req) })
  const custom = readCustom(req.body, { needModel: false })
  if (!custom) return res.status(400).json({ error: T(req, 'Invalid settings', 'Réglages invalides') })
  const refusal = relayRefusal(req, custom)
  if (refusal) return res.json({ error: refusal })
  try {
    const models = await listModels({ ...custom, signal: AbortSignal.timeout(15000), fetch: relayFetch })
    res.json({ models })
  } catch (err) {
    res.json({ error: relayFailure(req, err, custom) })
  }
})

// Les messages avec pièces jointes (images, PDF) dépassent la limite de 100 Ko du
// lecteur JSON général : ils arrivent avec leur propre type, lu ici jusqu'à 34 Mo.
const chatBody = express.json({ type: 'application/vnd.bpmn-chat+json', limit: '34mb' })
const KEEPALIVE_MS = 20000 // signal de vie du flux du chat

app.post('/chat', chatCors, chatBody, chatLimit, chatSlot, async (req, res) => {
  const { conversationId, tabId, text, model } = req.body ?? {}
  const attachments = checkAttachments(req.body?.attachments)
  if (!attachments) return res.status(400).json({ error: T(req, 'Invalid attachments (type or size)', 'Pièces jointes invalides (type ou taille)') })
  if (typeof text !== 'string' || !text.trim() || text.length > 100000 || typeof tabId !== 'string') {
    return res.status(400).json({ error: T(req, 'Invalid request', 'Requête invalide') })
  }
  if (req.body.custom !== undefined && !RELAY) return res.status(400).json({ error: RELAY_OFF(req) })
  const custom = req.body.custom === undefined ? null : readCustom(req.body.custom, { needModel: true })
  if (req.body.custom !== undefined && !custom) return res.status(400).json({ error: T(req, 'Invalid provider settings', 'Réglages du fournisseur invalides') })
  const refusal = custom && relayRefusal(req, custom)
  if (refusal) return res.status(400).json({ error: refusal })
  // Sinon, seuls les modèles configurés sur le serveur sont acceptés.
  if (!custom && model !== undefined && (typeof model !== 'string' || !chat.hasModel(model))) {
    return res.status(400).json({ error: T(req, 'Unknown model', 'Modèle inconnu') })
  }
  res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  const emit = (event) => res.write(`data: ${JSON.stringify(event)}\n\n`)
  // Signal de vie : un commentaire SSE à intervalle régulier, ignoré par la page. Sans lui, un
  // modèle lent qui lit la demande ou réfléchit longtemps laisse le flux muet, et un proxy coupe
  // la connexion (nginx au bout de proxy_read_timeout, 10 min dans l'image Docker).
  const alive = setInterval(() => res.write(': alive\n\n'), KEEPALIVE_MS)

  // Le bouton « Arrêter » de l'éditeur coupe la requête : on interrompt l'appel en cours.
  const abort = new AbortController()
  res.on('close', () => {
    clearInterval(alive)
    abort.abort()
  })

  try {
    await chat.send({
      conversationId: typeof conversationId === 'string' ? conversationId : undefined,
      tabId,
      model,
      custom,
      text: text.trim(),
      attachments,
      emit,
      signal: abort.signal,
      lang: langOf(req),
      assist: req.body.assist && typeof req.body.assist === 'object' ? req.body.assist : {},
      rewind: req.body.rewind === true,
    })
    emit({ type: 'done' })
  } catch (err) {
    if (!abort.signal.aborted) {
      log('[chat] erreur :', err.message)
      emit({ type: 'error', message: custom ? relayFailure(req, err, custom) : chatErrorMessage(err, langOf(req)) })
    }
  }
  clearInterval(alive)
  res.end()
})

// ── Mes diagrammes, enregistrés sur le serveur ─────────────────────────────
// Mêmes règles d'origine que le chat : seules les pages de l'éditeur y ont accès.

const diagrams = new DiagramStore()

// ── Diagrammes dessinés sans éditeur ouvert ────────────────────────────────
// Après chaque appel qui modifie le diagramme de l'onglet invisible, son XML est enregistré dans
// « Mes diagrammes » : un fichier par série d'appels, nommé d'après sa date. Les onglets visibles
// en sont prévenus et proposent de l'ouvrir. Rien ne reste seulement en mémoire.
// La série survit à la fermeture de l'onglet invisible pour inactivité : l'onglet suivant reprend
// son diagramme (resumeHeadlessDiagram) et continue le même fichier. Elle s'arrête quand un onglet
// visible reprend le diagramme, ou quand le fichier a été supprimé.
let headlessSession = null // { id, name }
const two = (n) => String(n).padStart(2, '0')
async function resumeHeadlessDiagram(send) {
  if (!headlessSession) return
  const item = await diagrams.get(headlessSession.id)
  if (!item?.xml) {
    headlessSession = null
    return
  }
  await send('set_diagram_xml', { xml: item.xml })
  log(`[headless] diagramme repris : ${headlessSession.name}`)
}
async function saveHeadlessDiagram(tool, send) {
  if (READ_ONLY_TOOLS.has(tool) || !renderer?.target) return
  if (!headlessSession) {
    const d = new Date()
    headlessSession = {
      id: randomUUID(),
      name: `Agent ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}h${two(d.getMinutes())}`,
    }
  }
  const xml = await send('get_diagram_xml', {})
  if (typeof xml !== 'string' || !xml.includes('<')) return
  await diagramRoom(headlessSession.id, xml)
  const saved = await diagrams.put(headlessSession.id, headlessSession.name, xml)
  bridge.notifyTabs({ type: 'headless-diagram', id: headlessSession.id, name: headlessSession.name, updatedAt: saved.updatedAt })
}
const xmlBody = express.text({ type: ['application/xml', 'text/xml', 'text/plain'], limit: MAX_XML_BYTES })
function checkId(req, res, next) {
  if (!DiagramStore.validId(req.params.id)) return res.status(400).json({ error: 'Invalid id' })
  next()
}
// Erreur d'écriture ou de lecture d'un dossier de données : la cause, en clair, avec le dossier
// et la marche à suivre. Le cas courant est un dossier monté créé par Docker au nom de root.
const STORAGE_CAUSES = {
  EACCES: ['the server has no right to write there', "le serveur n'a pas le droit d'y écrire"],
  EPERM: ['the server has no right to write there', "le serveur n'a pas le droit d'y écrire"],
  EROFS: ['the folder is read-only', 'le dossier est en lecture seule'],
  ENOSPC: ['the disk is full', 'le disque est plein'],
  ENOENT: ['the folder does not exist and could not be created', "le dossier n'existe pas et n'a pas pu être créé"],
  ENOTDIR: ['the folder does not exist and could not be created', "le dossier n'existe pas et n'a pas pu être créé"],
}
const RIGHTS_HINT = [
  'With Docker, the data folder must belong to the user the server runs as (PUID:PGID, 1000:1000 by default): use the latest docker-compose file, whose data-init service does it at start, or run chown -R 1000:1000 on the host folder, then restart.',
  "Avec Docker, le dossier de données doit appartenir à l'utilisateur du serveur (PUID:PGID, 1000:1000 par défaut) : reprenez le dernier fichier docker-compose, dont le service data-init le fait au démarrage, ou lancez chown -R 1000:1000 sur le dossier de l'hôte, puis redémarrez.",
]
function storageError(req, err, dir, generic) {
  const cause = STORAGE_CAUSES[err?.code]
  if (!cause) return generic
  const fr = langOf(req) === 'fr'
  const rights = err.code === 'EACCES' || err.code === 'EPERM'
  return fr
    ? `Dossier ${dir} inutilisable : ${cause[1]} (${err.code}).${rights ? ` ${RIGHTS_HINT[1]}` : ''}`
    : `Folder ${dir} unusable: ${cause[0]} (${err.code}).${rights ? ` ${RIGHTS_HINT[0]}` : ''}`
}
const failed = (req, res, err) => {
  if (err.code === 'QUOTA') return res.status(507).json({ error: quotaMessage(err, langOf(req)), limit: true })
  log('[diagrams] erreur :', err.message)
  res.status(500).json({ error: storageError(req, err, diagrams.dir, T(req, 'Storage error', 'Erreur de stockage')) })
}

// Quotas de « Mes diagrammes » : nombre de diagrammes, place prise avec les versions.
async function diagramRoom(id, xml) {
  const old = await diagrams.sizeOf(id)
  if (old === null && LIMITS.diagramsMaxCount && (await diagrams.list()).length >= LIMITS.diagramsMaxCount) {
    throw new QuotaError('count', LIMITS.diagramsMaxCount)
  }
  await assertRoom({ dir: diagrams.dir, maxBytes: LIMITS.storageMaxBytes, kind: 'storage', adding: Buffer.byteLength(xml), replacing: old || 0 })
}

app.options('/diagrams', chatCors)
app.options('/diagrams/:id', chatCors)
app.get('/diagrams', chatCors, async (req, res) => {
  try { res.json({ diagrams: await diagrams.list() }) } catch (err) { failed(req, res, err) }
})
app.get('/diagrams/:id', chatCors, checkId, async (req, res) => {
  try {
    const item = await diagrams.get(req.params.id)
    if (!item) return res.status(404).json({ error: 'Not found' })
    res.json(item)
  } catch (err) { failed(req, res, err) }
})
app.put('/diagrams/:id', chatCors, checkId, xmlBody, async (req, res) => {
  const name = DiagramStore.cleanName(req.query.name)
  const kind = req.query.kind === undefined ? 'bpmn' : req.query.kind
  if (!name || !KINDS[kind] || typeof req.body !== 'string' || !req.body.includes('<')) return res.status(400).json({ error: 'Invalid diagram' })
  try {
    await diagramRoom(req.params.id, req.body)
    res.json(await diagrams.put(req.params.id, name, req.body, kind))
  } catch (err) { failed(req, res, err) }
})
app.patch('/diagrams/:id', chatCors, checkId, async (req, res) => {
  const name = DiagramStore.cleanName(req.body?.name)
  if (!name) return res.status(400).json({ error: 'Invalid name' })
  try {
    const meta = await diagrams.rename(req.params.id, name)
    if (!meta) return res.status(404).json({ error: 'Not found' })
    res.json(meta)
  } catch (err) { failed(req, res, err) }
})
app.delete('/diagrams/:id', chatCors, checkId, async (req, res) => {
  try {
    await diagrams.remove(req.params.id)
    await versions.removeAll(req.params.id)
    res.json({ ok: true })
  } catch (err) { failed(req, res, err) }
})

// ── Versions nommées d'un diagramme du serveur (mcp/versions.js) ─────────────
// GET  /diagrams/:id/versions → { versions: [{ id, name, note, group, map, createdAt, size }] }
// GET  /diagrams/:id/versions/:vid → la version avec son XML
// PUT  /diagrams/:id/versions/:vid  { name, note, group, map, createdAt, xml } → crée la version
// PATCH /diagrams/:id/versions/:vid { name, note } ; DELETE /diagrams/:id/versions/:vid

const versions = new VersionStore(diagrams.dir)
const versionBody = express.json({ limit: MAX_XML_BYTES + 64 * 1024 })
function checkVersionId(req, res, next) {
  if (!VersionStore.validId(req.params.vid)) return res.status(400).json({ error: 'Invalid id' })
  next()
}
async function diagramExists(req, res, next) {
  try {
    if (!(await diagrams.get(req.params.id))) return res.status(404).json({ error: 'Not found' })
    next()
  } catch (err) { failed(req, res, err) }
}
app.options('/diagrams/:id/versions', chatCors)
app.options('/diagrams/:id/versions/:vid', chatCors)
app.get('/diagrams/:id/versions', chatCors, checkId, async (req, res) => {
  try { res.json({ versions: await versions.list(req.params.id) }) } catch (err) { failed(req, res, err) }
})
app.get('/diagrams/:id/versions/:vid', chatCors, checkId, checkVersionId, async (req, res) => {
  try {
    const item = await versions.get(req.params.id, req.params.vid)
    if (!item) return res.status(404).json({ error: 'Not found' })
    res.json(item)
  } catch (err) { failed(req, res, err) }
})
app.put('/diagrams/:id/versions/:vid', chatCors, checkId, checkVersionId, versionBody, diagramExists, async (req, res) => {
  const meta = VersionStore.cleanMeta(req.body)
  const xml = req.body?.xml
  if (!meta || typeof xml !== 'string' || !xml.includes('<') || Buffer.byteLength(xml) > MAX_XML_BYTES) return res.status(400).json({ error: 'Invalid version' })
  try {
    await assertRoom({ dir: diagrams.dir, maxBytes: LIMITS.storageMaxBytes, kind: 'storage', adding: Buffer.byteLength(xml) })
    res.json(await versions.put(req.params.id, req.params.vid, meta, xml))
  } catch (err) {
    if (err.code === 'VERSION_LIMIT') return res.status(409).json({ error: T(req, `at most ${MAX_VERSIONS} versions per diagram: delete old ones first`, `${MAX_VERSIONS} versions au plus par diagramme : supprimez d'abord d'anciennes versions`), limit: true })
    failed(req, res, err)
  }
})
app.patch('/diagrams/:id/versions/:vid', chatCors, checkId, checkVersionId, versionBody, async (req, res) => {
  const fields = {}
  if (req.body?.name !== undefined) {
    fields.name = VersionStore.cleanName(req.body.name)
    if (!fields.name) return res.status(400).json({ error: 'Invalid name' })
  }
  if (req.body?.note !== undefined) fields.note = VersionStore.cleanNote(req.body.note)
  try {
    const meta = await versions.update(req.params.id, req.params.vid, fields)
    if (!meta) return res.status(404).json({ error: 'Not found' })
    res.json(meta)
  } catch (err) { failed(req, res, err) }
})
app.delete('/diagrams/:id/versions/:vid', chatCors, checkId, checkVersionId, async (req, res) => {
  try {
    await versions.remove(req.params.id, req.params.vid)
    res.json({ ok: true })
  } catch (err) { failed(req, res, err) }
})

// ── Exports enregistrés sur le serveur ─────────────────────────────────────
// Le menu Exporter, réglé sur « Serveur » ou « Les deux », envoie ici le fichier produit.
// POST /exports?format=pdf&name=Mon%20processus → { file: "Mon processus.pdf" }

const exportsStore = new ExportStore()
const exportBody = express.raw({ type: 'application/octet-stream', limit: MAX_EXPORT_BYTES })
app.options('/exports', chatCors)
app.post('/exports', chatCors, exportBody, async (req, res) => {
  const format = req.query.format
  const name = DiagramStore.cleanName(req.query.name)
  if (!name || !ExportStore.validFormat(format)) return res.status(400).json({ error: T(req, 'Invalid name or format', 'Nom ou format invalide') })
  if (!ExportStore.validContent(format, req.body)) return res.status(400).json({ error: T(req, 'The file does not match its format', 'Le fichier ne correspond pas à son format') })
  try {
    await assertRoom({ dir: exportsStore.dir, maxBytes: LIMITS.exportsMaxBytes, kind: 'exports', adding: req.body.length })
    res.json({ file: await exportsStore.save(name, format, req.body) })
  } catch (err) {
    if (err.code === 'QUOTA') return res.status(507).json({ error: quotaMessage(err, langOf(req)), limit: true })
    log('[exports] erreur :', err.message)
    res.status(500).json({ error: storageError(req, err, exportsStore.dir, T(req, 'The server could not save the file', "Le serveur n'a pas pu enregistrer le fichier")) })
  }
})

// Dossier monté sans droit d'écriture pour le serveur : le dire au démarrage, avec la solution.
for (const store of [diagrams, exportsStore]) {
  store.ready.catch((err) => {
    log(`[fichiers] ${store.dir} inaccessible (${err.code || err.message}).`)
    if (err.code === 'EACCES') log('Le dossier monté doit appartenir à l\'utilisateur du conteneur : réglez PUID et PGID (voir le README).')
  })
}

function chatErrorMessage(err, lang = 'en') {
  const T = (en, fr) => (lang === 'fr' ? fr : en)
  const refused = attachmentRefused(err, lang)
  if (refused) return refused
  if (err instanceof Anthropic.AuthenticationError) return T('API key rejected. Check ANTHROPIC_API_KEY on the server.', "Clé API refusée. Vérifiez ANTHROPIC_API_KEY sur le serveur.")
  if (err instanceof Anthropic.PermissionDeniedError) return T('This API key has no access to this model.', "Cette clé API n'a pas accès à ce modèle.")
  if (err instanceof Anthropic.RateLimitError) return T('API usage limit reached, or credits used up. Try again later.', "Limite d'utilisation de l'API atteinte, ou crédits épuisés. Réessayez plus tard.")
  if (err instanceof Anthropic.BadRequestError) return T(`Request rejected by the API: ${err.message}`, `Requête refusée par l'API : ${err.message}`)
  if (err instanceof Anthropic.APIError) return T(`API error (${err.status ?? 'network'}): ${err.message}`, `Erreur de l'API (${err.status ?? 'réseau'}) : ${err.message}`)
  if (err instanceof OpenAICompatError && err.provider === 'mistral') {
    if (err.status === 401 || err.status === 403) return T('API key rejected by Mistral. Check MISTRAL_API_KEY on the server.', 'Clé API refusée par Mistral. Vérifiez MISTRAL_API_KEY sur le serveur.')
    if (err.status === 404) return T(`Model or address not found at Mistral. Check MISTRAL_BASE_URL and MISTRAL_MODELS (${err.message}).`, `Modèle ou adresse introuvable chez Mistral. Vérifiez MISTRAL_BASE_URL et MISTRAL_MODELS (${err.message}).`)
    if (err.status === 429) return T('Mistral usage limit reached, or credits used up. Try again later.', "Limite d'utilisation de Mistral atteinte, ou crédits épuisés. Réessayez plus tard.")
    if (err.status === null) return T(`Mistral unreachable. Check MISTRAL_BASE_URL (${err.message}).`, `Mistral injoignable. Vérifiez MISTRAL_BASE_URL (${err.message}).`)
    return T(`Mistral error (${err.status}): ${err.message}`, `Erreur de Mistral (${err.status}) : ${err.message}`)
  }
  if (err instanceof OpenAICompatError) {
    if (err.status === 401 || err.status === 403) return T('API key rejected by the OpenAI-compatible provider. Check OPENAI_API_KEY on the server.', 'Clé API refusée par le fournisseur compatible OpenAI. Vérifiez OPENAI_API_KEY sur le serveur.')
    if (err.status === 404) return T(`Model or address not found at the OpenAI-compatible provider. Check OPENAI_BASE_URL and OPENAI_MODELS (${err.message}).`, `Modèle ou adresse introuvable chez le fournisseur compatible OpenAI. Vérifiez OPENAI_BASE_URL et OPENAI_MODELS (${err.message}).`)
    if (err.status === 429) return T('Provider usage limit reached, or credits used up. Try again later.', "Limite d'utilisation du fournisseur atteinte, ou crédits épuisés. Réessayez plus tard.")
    if (err.status === null) return T(`OpenAI-compatible provider unreachable. Check OPENAI_BASE_URL (${err.message}).`, `Fournisseur compatible OpenAI injoignable. Vérifiez OPENAI_BASE_URL (${err.message}).`)
    return T(`OpenAI-compatible provider error (${err.status}): ${err.message}`, `Erreur du fournisseur compatible OpenAI (${err.status}) : ${err.message}`)
  }
  return err.message
}

const httpServer = app.listen(PORT, HOST, (err) => {
  if (err) {
    log('Démarrage impossible :', err.message)
    process.exit(1)
  }
  log(`Serveur MCP BPMN prêt sur http://${HOST}:${PORT}/mcp`)
  if (MCP_TOKEN) log('Les clients MCP doivent fournir le jeton MCP_TOKEN.')
  const publicHosts = MCP_ACCESS.publicHosts.join(', ')
  if (MCP_ACCESS.locked) {
    log(`ATTENTION : le serveur accepte le nom ${publicHosts} mais MCP_TOKEN est vide : /mcp est fermé (réponse 401).`)
    log('Réglez MCP_TOKEN (la fenêtre « Connecter un agent » en génère un), ou MCP_AUTH=off pour ouvrir /mcp sans jeton.')
  } else if (MCP_ACCESS.openOnPurpose) {
    log(`ATTENTION : MCP_AUTH=off, /mcp est ouvert sans jeton sous le nom ${publicHosts}.`)
    log('Quiconque atteint cette adresse peut piloter l\'éditeur, utiliser les clés d\'API du serveur et lire les diagrammes.')
  }
  if (!RELAY) log('Clés API du navigateur refusées (BROWSER_KEYS=on pour les accepter).')
  else log(`Clés API du navigateur acceptées. Garde du relais : mode ${RELAY_POLICY.strict ? 'strict' : 'standard'}, adresses déclarées : ${[...RELAY_POLICY.endpoints].join(', ') || 'aucune'}.`)
  log(`Origines de l'éditeur autorisées : ${ALLOWED_ORIGINS.join(', ')}`)
  if (renderer) {
    log(`Mode sans navigateur actif : navigateur ${HEADLESS.cdpUrl}, éditeur ${HEADLESS.editorUrl}, fermeture après ${HEADLESS.idleMs / 1000} s sans appel.`)
    renderer.reachable().then((ok) => {
      if (!ok) log(`Attention : le navigateur sans écran (${HEADLESS.cdpUrl}) ne répond pas. Le service renderer est-il démarré ?`)
      else renderer.closeStale().then((n) => n && log(`[headless] ${n} onglet(s) invisible(s) d'une session précédente fermé(s)`), () => {})
    })
  }
  for (const warning of chat.warnings) log(`Attention : ${warning}`)
  for (const warning of LIMITS.warnings) log(`Attention : ${warning}`)
  const shown = (n, unit = '') => (n ? `${n}${unit}` : 'sans limite')
  log(`Limites : ${shown(LIMITS.chatConcurrent)} conversation(s) à la fois, ${shown(LIMITS.chatRate, '/min')} par adresse sur /chat, ${shown(LIMITS.diagramsMaxCount)} diagrammes, ${shown(LIMITS.storageMaxBytes / 1048576, ' Mo')} pour les diagrammes, ${shown(LIMITS.exportsMaxBytes / 1048576, ' Mo')} pour les exports`)
  log(
    chat.enabled
      ? `Chat intégré actif : ${chat.models.map((m) => m.key).join(', ')} (par défaut ${chat.defaultKey})`
      : 'Chat intégré inactif : ni MISTRAL_API_KEY, ni ANTHROPIC_API_KEY, ni OPENAI_MODELS ne sont définies',
  )
})
httpServer.on('upgrade', (req, socket, head) => bridge.handleUpgrade(req, socket, head))

// Transport stdio (option --stdio, ou MCP_TRANSPORT=stdio) : le client MCP lance le serveur
// lui-même et lui parle par l'entrée et la sortie standard. Le serveur HTTP reste ouvert pour
// les onglets de l'éditeur (/bridge). Les journaux vont sur la sortie d'erreur, jamais sur la
// sortie standard qui porte le protocole.
if (process.argv.includes('--stdio') || process.env.MCP_TRANSPORT === 'stdio') {
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js')
  await buildMcpServer().connect(new StdioServerTransport())
  process.stdin.on('end', () => process.exit(0))
  log('[mcp] transport stdio actif')
}
