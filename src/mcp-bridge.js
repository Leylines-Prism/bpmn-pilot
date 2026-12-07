// Pont entre l'éditeur et le serveur MCP (dossier mcp/).
//
// L'onglet se connecte au serveur par WebSocket, reçoit les appels d'outils,
// les exécute sur le bpmn-js ouvert et renvoie le résultat. Les modifications
// passent par l'API de modélisation de bpmn-js : elles s'affichent en direct
// et s'annulent avec Ctrl+Z comme une retouche à la main.

import { ACTIVE_AI_EVENT, agentRefusal, getActiveAi } from './active-ai.js'
import { getBusinessObject, is } from 'bpmn-js/lib/util/ModelUtil'
import { isBranchFlow } from './probability-panel.js'
import { isConditionalFlow } from './rules-panel.js'
import { IDENTITY_FIELDS, identityHolder } from './compliance.js'

const PILOT_FIELDS = ['assignee', 'systems', 'accountable', 'consulted', 'informed', 'aiPotential', 'aiPotentialReason', 'risks', 'controls', 'requirements', 'userStories', 'acceptanceCriteria', 'probability']
import { analysisUpdates, structureFingerprint, getChatModel, AI_SOURCE } from './copilot-analysis.js'

import { autoLayout } from './auto-layout.js'
import { separateMessageFlowsUndoable } from './separate-flows.js'
import { reloadWithCopy, getHistory } from './history.js'
import { trackAiChanges } from './ai-changes.js'
import { trackRevision } from './revision.js'
import { isFileResult } from './ai/file-result.js'
import { isImageResult } from './ai/image-result.js'
import { checkDiagram } from './diagram-checks.js'
import { setDecisionTable, summarize as summarizeDmn, checkDecision } from './dmn/dmn-model.js'
import { evaluateDecision, casesPerRule } from './dmn/dmn-eval.js'
import { formServiceOf } from './forms/form-service.js'
import { schemaFromSpec, describeForm, checkForm, canHoldForm } from './forms/form-store.js'
import { eventTriggerProblem } from './lint/event-triggers.js'
import { isAgentStep } from './lint/agent-steps.js'
import { renderDiagramPng } from './diagram-image.js'
import { unconnectedNotice } from './unconnected.js'
import { fitView } from './fit-view.js'
import { mermaidToDiagram } from './mermaid-import.js'
import { bpmnToMermaid } from './mermaid-export.js'
import { SHAPES, shapeOfBo, typeForShape } from './flowchart/shapes.js'
import { T } from './i18n/lang.js'
import { isTimerDefinition, timerKind, timerOf } from './timer-definition.js'
import { hasTaskIcon } from './task-icon-label.js'
import { FONTS, applyFont, applyTextColor, fillOf, fontOf, hasText, luminance, resetText, textColorOf } from './label-style.js'
import { miningTools } from './mining/mining-tools.js'
import { repairBpmnXml } from './ai/repair-xml.js'
import { encodeShare, shareUrl, shareSupported, MAX_LINK_LENGTH, LONG_LINK_LENGTH } from './share-link.js'
import { PASSWORD_MIN_LENGTH } from './password-key.js'
import { hasContent } from './replace-confirm.js'
import { setToolGuard, guardTool } from './copilot-guard.js'

// Formats de l'outil export_diagram qui portent le diagramme : l'export y signale les éléments sans flux.
const DIAGRAM_FORMATS = ['bpmn', 'svg', 'png', 'pdf', 'drawio', 'camunda8', 'camunda7']

// Valeurs FEEL (dates, durées) en texte, pour la réponse JSON de l'outil.
const plain = (v) => (v === null || v === undefined ? null : Array.isArray(v) ? v.map(plain) : typeof v === 'object' ? (Object.getPrototypeOf(v) === Object.prototype ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : String(v)) : v)

const RETRY_MIN_MS = 1000
// Dernier client MCP relié : l'analyse qu'il enregistre porte son nom.
let mcpClientName = ''
const RETRY_MAX_MS = 15000

// Renvoie l'état du pont : tabId est l'identifiant que le serveur a donné à
// cet onglet, null tant que le pont n'est pas relié.
// options.exportDiagram : voir createTools.
// options.headlessKey : clé de l'onglet invisible du mode sans navigateur (paramètre headless de
// l'adresse), présentée au serveur pour qu'il le reconnaisse.
// options.onHeadlessDiagram({ id, name }) : le serveur a enregistré un diagramme dessiné sans
// éditeur ouvert (onglets visibles seulement).
export function connectMcpBridge(modeler, url, options = {}) {
  // Version docker : le pont est servi par le même site que la page.
  try {
    servedByDocker = new URL(url, location.href).host === location.host
  } catch {}
  // options.tools : outils déjà créés pour ce modeler (version en ligne, partagés avec le chat
  // intégré). Les créer deux fois enregistrerait deux fois leurs commandes.
  const tools = options.tools || createTools(modeler, options)
  // options.badge : bouton déjà posé (version en ligne). options.local : relais lancé par
  // l'agent sur l'ordinateur (version en ligne), pour les infobulles.
  if (options.local) localRelay = true
  const badge = options.badge || createBadge()
  const state = { tabId: null, badge }
  const revision = trackRevision(modeler)
  let retryDelay = RETRY_MIN_MS
  let ws = null
  let stopped = false
  let retryTimer = null
  let mcpClient = null
  // Le nom d'un agent ne reste sur le badge que tant qu'il est actif : on le revoit chaque minute.
  setInterval(() => {
    if (badge.dataset.state === 'connected' && mcpClient) setBadge(badge, 'connected', mcpClient)
  }, 60_000)

  function connect() {
    setBadge(badge, 'connecting')
    ws = new WebSocket(url)

    ws.addEventListener('open', () => {
      retryDelay = RETRY_MIN_MS
      setBadge(badge, 'connected', mcpClient)
      send({ type: 'hello', title: document.title, ai: getActiveAi(), ...(options.headlessKey ? { headless: options.headlessKey } : {}) })
    })

    ws.addEventListener('message', async (event) => {
      let msg
      try {
        msg = JSON.parse(event.data)
      } catch {
        return
      }
      if (msg.type === 'welcome') {
        state.tabId = msg.id
        return
      }
      if (msg.type === 'mcp-client') {
        mcpClient = { name: String(msg.name || ''), version: String(msg.version || ''), seenAt: Number(msg.seenAt) || null, lastCall: Number(msg.lastCall) || null }
        mcpClientName = mcpClient.name ? clientLabel(mcpClient.name) : ''
        if (badge.dataset.state === 'connected') setBadge(badge, 'connected', mcpClient)
        return
      }
      if (msg.type === 'headless-diagram') {
        if (typeof msg.id === 'string' && typeof msg.name === 'string') options.onHeadlessDiagram?.({ id: msg.id, name: msg.name })
        return
      }
      if (msg.type !== 'call') return
      const tool = Object.hasOwn(tools, msg.tool) ? tools[msg.tool] : null
      try {
        // Appel d'un agent MCP alors que le Co-pilote est l'IA active (src/active-ai.js).
        if (msg.from === 'mcp' && getActiveAi() !== 'agent') throw new Error(agentRefusal())
        if (!tool) throw new Error(`Unknown tool: ${msg.tool}`)
        // Chat intégré passé par le serveur : même garde que dans la page. Le pont patiente
        // pendant que la personne répond.
        if (msg.from !== 'mcp') await guardTool(tools, msg.tool, msg.args || {}, { timeoutMs: CONFIRM_TIMEOUT_MS, onWait: () => send({ type: 'waiting', id: msg.id }) })
        // baseRevision : garde de cohérence facultative d'un agent MCP (voir src/revision.js).
        const { baseRevision, ...args } = msg.args || {}
        if (msg.from === 'mcp') revision.check(baseRevision)
        const data = await tool(args)
        const plain = data && typeof data === 'object' && !Array.isArray(data) && !isFileResult(data) && !isImageResult(data)
        send({ type: 'result', id: msg.id, ok: true, data: plain ? { ...data, revision: revision.value } : data })
      } catch (err) {
        console.warn('[MCP] %s :', String(msg.tool), err)
        send({ type: 'result', id: msg.id, ok: false, error: err.message || String(err) })
      }
    })

    ws.addEventListener('close', (event) => {
      state.tabId = null
      if (stopped) return
      setBadge(badge, 'disconnected')
      // 4003 : onglet invisible d'une session précédente du serveur, il ne doit plus se relier.
      if (event.code === 4003) return
      retryTimer = setTimeout(connect, retryDelay)
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS)
    })
  }

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
  }
  // L'utilisateur a ouvert ici le diagramme dessiné sans éditeur : le serveur ferme l'onglet
  // invisible et les appels suivants de l'agent arrivent dans cet onglet.
  state.takeHeadless = (id) => send({ type: 'headless-take', id })
  // Coupe la connexion et les nouvelles tentatives (version en ligne, agent local désactivé).
  state.stop = () => {
    stopped = true
    clearTimeout(retryTimer)
    ws?.close()
    setBadge(badge, 'off')
  }

  // Le serveur pilote l'onglet utilisé le plus récemment.
  const markActive = () => send({ type: 'active', ai: getActiveAi() })
  // Le serveur sait quelle IA l'onglet laisse agir (mode sans écran : l'agent va ailleurs).
  window.addEventListener(ACTIVE_AI_EVENT, () => send({ type: 'active', ai: getActiveAi() }))
  window.addEventListener('focus', markActive)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') markActive()
  })

  connect()
  return state
}

// ── Indicateur dans la barre d'outils ──────────────────────────────────────

export function createBadge() {
  const badge = document.createElement('button')
  badge.type = 'button'
  badge.id = 'mcp-status'
  badge.style.cssText =
    'font-size:11px;white-space:nowrap;margin-left:auto;padding:2px 8px;border-radius:10px;border:1px solid #0f3460'
  const autosave = document.getElementById('autosave-status')
  const anchor = document.getElementById('btn-properties') || autosave
  if (anchor) {
    if (autosave) autosave.style.marginLeft = '12px'
    anchor.before(badge)
  } else {
    document.getElementById('toolbar')?.append(badge)
  }
  return badge
}

// Noms lisibles des clients MCP courants (clientInfo.name du protocole).
const CLIENT_NAMES = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude',
  'cursor-vscode': 'Cursor',
  'visual-studio-code': 'VS Code',
  'mcp-inspector': 'MCP Inspector',
  'gemini-cli-mcp-client': 'Gemini CLI',
  'codex-mcp-client': 'Codex',
  'Zed': 'Zed',
}
export { setBadge }
const clientLabel = (name) => CLIENT_NAMES[name] || (name.length > 24 ? name.slice(0, 23) + '…' : name)

const ACTIVE_MS = 15 * 60_000
let servedByDocker = false
let localRelay = false

function setBadge(badge, state, client = null) {
  const states = {
    connecting: [T('MCP: connecting…', 'MCP : connexion…'), '#888'],
    connected: [T('MCP: ready', 'MCP : prêt'), '#4ade80'],
    disconnected: [T('MCP: offline', 'MCP : hors ligne'), '#888'],
    off: ['MCP', '#888'],
  }
  const [text, color] = states[state]
  const known = state === 'connected' && client?.name
  // Un agent qui n'a rien fait depuis ACTIVE_MS n'est plus affiché : le badge revient à « prêt »,
  // et son nom reste dans l'infobulle.
  const activeAt = Math.max(client?.seenAt || 0, client?.lastCall || 0)
  const active = known && Date.now() - activeAt < ACTIVE_MS
  badge.textContent = active ? T('MCP: ', 'MCP : ') + clientLabel(client.name) : text
  badge.dataset.state = state
  badge.dataset.client = known ? clientLabel(client.name) : ''
  badge.style.color = color
  if (state === 'off') {
    badge.title = T('Connect an AI agent installed on this computer (MCP). Click for the steps.', 'Connecter un agent IA installé sur cet ordinateur (MCP). Cliquez pour les étapes.')
    return
  }
  if (state !== 'connected') {
    badge.title = localRelay
      ? T('Local relay unreachable: start your agent, it starts the relay. Click for the steps.', 'Relais local non joignable : lancez votre agent, il démarre le relais. Cliquez pour les étapes.')
      : servedByDocker
      ? T('MCP server unreachable. Check that the mcp container is running (docker compose ps) and read its log (docker compose logs mcp).',
          'Serveur MCP non joignable. Vérifiez que le conteneur mcp est démarré (docker compose ps) et lisez son journal (docker compose logs mcp).')
      : T('MCP server unreachable. Start it with: cd mcp && npm start', 'Serveur MCP non joignable. Lancez-le avec : cd mcp && npm start')
    return
  }
  const lines = [T('An AI can read and edit this diagram through the MCP server. Click to connect an agent.', 'Une IA peut lire et modifier ce diagramme par le serveur MCP. Cliquez pour connecter un agent.')]
  if (known) lines.unshift(T('Last client: ', 'Dernier client : ') + [client.name, client.version].filter(Boolean).join(' '))
  if (client?.lastCall) {
    const time = new Date(client.lastCall).toLocaleTimeString(document.documentElement.lang || undefined, { hour: '2-digit', minute: '2-digit' })
    lines.splice(known ? 1 : 0, 0, T('Last tool call at ', 'Dernier appel à ') + time)
  }
  badge.title = lines.join('\n')
}

// ── Outils ─────────────────────────────────────────────────────────────────

// Les outils qui écrivent sont suivis : ce qu'ils changent est marqué sur le canevas.
// options.exportDiagram({ format, name }) : l'export de l'éditeur (src/main.js), pour export_diagram.
// options.processReport({ simulate }) : le rapport de processus en Markdown, pour get_process_report.
// options.mining : l'analyse de journal d'événements de l'éditeur (src/mining/mining-ui.js).
// options.versions : les versions nommées de Mes diagrammes (src/versions-dialog.js), pour
// save_version et list_versions. Elles ne changent pas le diagramme : hors du suivi de l'IA.
// Les outils qui effacent beaucoup demandent l'accord de la personne quand le Co-pilote les
// appelle (src/copilot-guard.js) : guardTool(tools, name, args) avant l'appel.
export function createTools(modeler, { exportDiagram, processReport, decisions, mining, versions, getName } = {}) {
  const tools = { ...trackAiChanges(modeler, { ...buildTools(modeler, exportDiagram, processReport, decisions, getName), ...miningTools(mining) }), ...versionTools(versions) }
  setToolGuard(tools, { modeler, decisions, getForm: (element) => formServiceOf(modeler).getForm(element) })
  return tools
}

// Délai laissé à la personne pour répondre à la demande d'accord, quand l'appel vient du serveur
// (chat intégré de la version docker) : sous le délai étendu du pont (mcp/bridge.js).
const CONFIRM_TIMEOUT_MS = 4 * 60 * 1000

// Processus principal d'une racine : le processus lui-même, ou celui du premier pool qui en a un.
function processOfRoot(bo) {
  if (bo?.$instanceOf?.('bpmn:Process')) return bo
  return (bo?.participants || []).find((p) => p.processRef)?.processRef || null
}

function versionTools(versions) {
  const need = () => {
    if (!versions) throw new Error('Named versions are not available in this editor.')
    return versions
  }
  return {
    save_version: ({ name, note, wholeMap } = {}) => need().saveForAgent({ name, note, wholeMap: !!wholeMap }),
    list_versions: () => need().listOpen(),
  }
}

function buildTools(modeler, exportDiagram, processReport, decisions, getName) {
  const canvas = modeler.get('canvas')
  const elementRegistry = modeler.get('elementRegistry')
  const elementFactory = modeler.get('elementFactory')
  const modeling = modeler.get('modeling')
  const bpmnFactory = modeler.get('bpmnFactory')
  const eventBus = modeler.get('eventBus')
  const commandStack = modeler.get('commandStack')

  // Chaque appel d'outil devient une seule commande de bpmn-js : un Ctrl+Z
  // l'annule en entier, et un échec en cours de route annule ce qui a été fait.
  commandStack.register('mcp.batch', {
    preExecute(context) {
      try {
        context.result = context.run()
      } catch (err) {
        context.error = err
      }
    },
    execute: () => [],
    revert: () => [],
  })

  function atomic(run) {
    const context = { run }
    commandStack.execute('mcp.batch', context)
    if (context.error) {
      commandStack.undo()
      throw context.error
    }
    return context.result
  }
  const bpmnRules = modeler.get('bpmnRules')
  const bpmnReplace = modeler.get('bpmnReplace')

  const withPrefix = (type) => (type.startsWith('bpmn:') ? type : 'bpmn:' + type)

  const copyPaste = modeler.get('copyPaste')

  async function stepHistory(direction, steps) {
    const history = getHistory()
    const can = () => (history?.modeler === modeler
      ? (direction === 'undo' ? history.canUndo() : history.canRedo())
      : (direction === 'undo' ? commandStack.canUndo() : commandStack.canRedo()))
    let done = 0
    while (done < steps && can()) {
      if (history?.modeler === modeler) await history[direction]()
      else commandStack[direction]()
      done++
    }
    const canUndo = history?.modeler === modeler ? history.canUndo() : commandStack.canUndo()
    const canRedo = history?.modeler === modeler ? history.canRedo() : commandStack.canRedo()
    return { [direction === 'undo' ? 'undone' : 'redone']: done, canUndo, canRedo }
  }

  // Identifiant lisible (Task_CheckInvoice) : même commande que le champ ID du panneau, qui
  // garde le dessin et les références à jour. Sur la racine, c'est le processus ; sur un pool
  // (collaboration), c'est son processus qui est renommé, l'identifiant que lit un moteur.
  function renameId(element, newId) {
    const id = String(newId || '').trim()
    if (!/^[A-Za-z_][\w.-]{0,254}$/.test(id)) throw new Error(`newId must start with a letter or _ and hold only letters, digits, _ - or ., at most 255 characters: "${newId}"`)
    const bo = getBusinessObject(element)
    if (is(element, 'bpmn:Collaboration')) throw new Error(`With pools, rename each process with newId on its pool, not on the diagram root ${element.id}`)
    const target = is(element, 'bpmn:Participant') ? bo.processRef : bo
    if (!target) throw new Error(`${element.id} has no process to rename`)
    if (target.id === id) return
    const ids = modeler.get('moddle').ids
    if (ids.assigned(id)) throw new Error(`The id ${id} is already used in the diagram`)
    if (target === bo) modeling.updateProperties(element, { id })
    else {
      ids.unclaim(target.id)
      modeling.updateModdleProperties(element, target, { id })
      ids.claim(id, target)
    }
  }

  function getElement(id) {
    const element = elementRegistry.get(id)
    if (!element || element.type === 'label' || element === canvas.getRootElement()) {
      throw new Error(`Element not found: ${id}`)
    }
    return element
  }

  // Fiche d'identité du processus, sur la racine : seulement les champs remplis.
  function identityFields(root) {
    const holder = identityHolder(getBusinessObject(root))
    return Object.fromEntries(IDENTITY_FIELDS.map((k) => [k, holder?.get?.(`bpmnpilot:${k}`)]).filter(([, v]) => v))
  }

  function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m)
    return (x + 0.05) / (y + 0.05)
  }
  function readability(element, spec) {
    const notes = []
    const di = element.di
    const stroke = di?.get?.('color:border-color') || di?.get?.('bioc:stroke') || '#000000'
    const fill = fillOf(element)
    // Libellé dans la forme (activités, pools) : sur son fond. Libellé à côté : sur le canevas.
    const background = element.label ? '#FFFFFF' : fill
    if (spec.textColor === undefined && hasText(element) && !textColorOf(element) && contrast(stroke, background) < 4.5) {
      applyTextColor(commandStack, [element], 'auto')
      notes.push(`Text set to ${textColorOf(element)}: the stroke ${stroke} is hard to read on ${background}. Pass textColor to choose another.`)
    }
    if (hasTaskIcon(element) && contrast(stroke, fill) < 3) {
      notes.push(`The task icon is drawn with the stroke: ${stroke} on the fill ${fill} is hard to see. Use a lighter fill or a darker stroke.`)
    }
    return notes
  }

  // Validation Camunda du fichier que produirait Exporter > BPMN pour Camunda (src/camunda-check.js).
  async function camundaCheckOf(engine) {
    const [{ toCamunda }, { checkCamundaInPage, generatedIdNotes }, { xml }] = await Promise.all([import('./export-camunda.js'), import('./camunda-check.js'), modeler.saveXML({ format: true })])
    const { xml: out } = await toCamunda(modeler.get('moddle'), xml, engine)
    const v = await checkCamundaInPage(out, engine)
    const ids = generatedIdNotes(modeler.getDefinitions())
    return {
      version: v.version,
      ok: v.ok,
      readyToDeploy: v.ready,
      ...(v.counts.unsupported ? { notSupported: v.unsupported } : {}),
      ...(v.counts.todo ? { toCompleteInCamundaModeler: v.todo } : {}),
      ...(v.counts.notes ? { warnings: v.notes } : {}),
      ...(ids.length ? { readableIds: ids } : {}),
    }
  }

  function describe(element) {
    const bo = getBusinessObject(element)
    const out = { id: element.id, type: element.type }
    if (bo.name) out.name = bo.name
    const eventDef = bo.eventDefinitions?.[0]
    if (eventDef) out.eventDefinition = eventDef.$type
    const timer = timerOf(eventDef)
    if (timer) out.timer = timer.value
    else if (isTimerDefinition(eventDef)) out.timer = null
    if (element.host) out.attachedTo = element.host.id
    if (bo.cancelActivity === false || bo.isInterrupting === false) out.interrupting = false
    const marker = markerOf(bo)
    if (marker) out.marker = marker
    if (bo.triggeredByEvent) out.eventSubProcess = true
    if (isAgentStep(bo)) out.agent = true
    const fcShape = shapeOfBo(bo)
    if (fcShape) out.shape = fcShape
    const style = styleOf(element)
    if (style) out.style = style
    // Documentation (Markdown) : le Co-pilote s'appuie dessus pour répondre et rédiger.
    const documentation = (bo.documentation || []).map((d) => d.text || '').join('\n\n').trim()
    if (documentation) out.documentation = documentation.length > 1500 ? documentation.slice(0, 1500) + '…' : documentation
    // Champs BPMN-Pilot renseignés : l'IA les lit avant de les compléter, sans les écraser.
    for (const k of PILOT_FIELDS) {
      const v = bo.get?.(`bpmnpilot:${k}`)
      if (v !== undefined && v !== null && v !== '') out[k] = v
    }
    // Activité appelante liée à un diagramme de Mes diagrammes (carte à plusieurs niveaux).
    const linked = bo.get?.('bpmnpilot:linkedDiagramName')
    if (linked) out.linkedDiagram = linked
    const condition = bo.conditionExpression?.body?.trim()
    if (condition) out.condition = condition
    if (element.waypoints) {
      out.source = element.source?.id
      out.target = element.target?.id
    } else {
      out.x = Math.round(element.x + element.width / 2)
      out.y = Math.round(element.y + element.height / 2)
      out.width = element.width
      out.height = element.height
      if (element.parent && element.parent !== canvas.getRootElement()) out.parent = element.parent.id
      const lane = laneOf(element)
      if (lane) out.lane = lane.id
      const incoming = element.incoming.map((c) => c.id)
      const outgoing = element.outgoing.map((c) => c.id)
      if (incoming.length) out.incoming = incoming
      if (outgoing.length) out.outgoing = outgoing
    }
    return out
  }

  // Couleurs et mise en forme du texte réglées sur l'élément, ou null s'il n'y en a pas.
  function styleOf(element) {
    const di = element.di
    const out = {}
    const fill = di?.get?.('color:background-color') || di?.get?.('bioc:fill')
    const stroke = di?.get?.('color:border-color') || di?.get?.('bioc:stroke')
    if (fill && !element.waypoints) out.fill = fill.toUpperCase()
    if (stroke) out.stroke = stroke.toUpperCase()
    const text = textColorOf(element)
    if (text) out.textColor = text.toUpperCase()
    const font = fontOf(element)
    if (font?.isBold) out.bold = true
    if (font?.isItalic) out.italic = true
    if (font?.isUnderline) out.underline = true
    if (font?.size) out.fontSize = font.size
    if (font?.name) out.font = font.name
    return Object.keys(out).length ? out : null
  }

  // #RGB ou #RRGGBB, avec ou sans dièse, en #RRGGBB. Chaîne vide : null (réglage retiré).
  function hexColor(value) {
    if (!value) return null
    const hex = value.replace('#', '')
    return '#' + (hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex).toUpperCase()
  }

  // Conteneur par défaut : le processus, ou le premier participant d'une collaboration.
  function defaultParent() {
    const root = canvas.getRootElement()
    if (is(root, 'bpmn:Collaboration')) {
      const participant = root.children.find((c) => is(c, 'bpmn:Participant'))
      if (participant) return participant
    }
    return root
  }

  // Lane qui contient une forme (la plus profonde), d'après les flowNodeRef du modèle.
  function laneOf(element) {
    if (is(element, 'bpmn:Lane') || is(element, 'bpmn:Participant')) return null
    const bo = getBusinessObject(element)
    const lanes = elementRegistry.filter((e) => is(e, 'bpmn:Lane') && (e.businessObject.flowNodeRef || []).includes(bo))
    return lanes.find((l) => !lanes.some((o) => o !== l && o.parent === l)) || null
  }

  // Participant qui porte une lane, éventuellement imbriquée.
  function laneParticipant(lane) {
    let p = lane.parent
    while (p && !is(p, 'bpmn:Participant')) p = p.parent
    return p
  }

  const laneCenterY = (lane) => lane.y + lane.height / 2

  // Ajoute une lane en bas d'un participant. La première lane d'un pool vide
  // ramène le pool à la hauteur d'une lane, pour que toutes aient la même taille.
  function addLaneTo(participant) {
    const lanes = participant.children.filter((c) => is(c, 'bpmn:Lane'))
    if (!lanes.length) {
      const hasContent = participant.children.some((c) => c.type !== 'label')
      if (!hasContent) modeling.resizeShape(participant, { x: participant.x, y: participant.y, width: participant.width, height: 120 })
      modeling.splitLane(participant, 1)
      return participant.children.find((c) => is(c, 'bpmn:Lane'))
    }
    const last = lanes.reduce((a, b) => (a.y + a.height >= b.y + b.height ? a : b))
    return modeling.addLane(last, 'bottom')
  }

  // Décale une position vers la droite tant qu'elle chevauche une forme du conteneur.
  function freeInRow(parent, shape, position) {
    const others = (parent.children || []).filter(
      (c) => !c.waypoints && c.type !== 'label' && !is(c, 'bpmn:Lane') && !is(c, 'bpmn:Participant'),
    )
    const margin = 30
    const hit = (pos) =>
      others.find(
        (s) =>
          pos.x - shape.width / 2 < s.x + s.width + margin &&
          pos.x + shape.width / 2 > s.x - margin &&
          pos.y - shape.height / 2 < s.y + s.height + margin &&
          pos.y + shape.height / 2 > s.y - margin,
      )
    for (let i = 0, s; i < 50 && (s = hit(position)); i++) position.x = s.x + s.width + margin + shape.width / 2
    return position
  }

  // Marqueur d'une activité : boucle, multi-instance parallèle ou séquentielle, compensation.
  function markerOf(bo) {
    const loop = bo.loopCharacteristics
    if (loop && loop.$type === 'bpmn:StandardLoopCharacteristics') return 'loop'
    if (loop && loop.$type === 'bpmn:MultiInstanceLoopCharacteristics') return loop.isSequential ? 'sequential' : 'parallel'
    if (bo.isForCompensation) return 'compensation'
    return null
  }

  function setMarker(element, marker) {
    if (!is(element, 'bpmn:Activity')) throw new Error(`A marker applies only to a task, subprocess or call activity: ${element.id}`)
    if (marker === 'compensation') return modeling.updateProperties(element, { isForCompensation: true })
    let loopCharacteristics
    if (marker === 'loop') loopCharacteristics = bpmnFactory.create('bpmn:StandardLoopCharacteristics')
    else if (marker === 'parallel' || marker === 'sequential') {
      loopCharacteristics = bpmnFactory.create('bpmn:MultiInstanceLoopCharacteristics', { isSequential: marker === 'sequential' })
    }
    modeling.updateProperties(element, { loopCharacteristics, ...(marker === 'none' ? { isForCompensation: false } : {}) })
  }

  // Après création ou modification : options propres aux événements et aux activités,
  // puis refus d'une combinaison d'événement et de déclencheur que la norme n'admet pas.
  function finishElement(element, spec) {
    const bo = getBusinessObject(element)
    if (spec.interrupting !== undefined) {
      if (is(element, 'bpmn:BoundaryEvent')) modeling.updateProperties(element, { cancelActivity: spec.interrupting })
      else if (is(element, 'bpmn:StartEvent') && bo.$parent?.triggeredByEvent) modeling.updateProperties(element, { isInterrupting: spec.interrupting })
      else throw new Error(`interrupting applies only to a boundary event or to the start event of an event subprocess: ${element.id}`)
    }
    if (spec.marker) setMarker(element, spec.marker)
    if (spec.agent !== undefined) {
      if (!is(element, 'bpmn:AdHocSubProcess')) throw new Error(`agent applies only to an AdHocSubProcess: ${element.id}. Give type AdHocSubProcess.`)
      modeling.updateProperties(element, { 'bpmnpilot:agent': spec.agent ? true : undefined })
    }
    // Un événement de lien se repère à son nom : la définition prend celui de l'événement.
    const link = (bo.eventDefinitions || []).find((d) => d.$type === 'bpmn:LinkEventDefinition')
    if (link && bo.name && link.name !== bo.name) modeling.updateModdleProperties(element, link, { name: bo.name })
    const problem = eventTriggerProblem(bo)
    if (problem) {
      throw new Error(`${problem} (BPMN 2.0): ${element.id}, ${element.type.replace('bpmn:', '')} with ${bo.eventDefinitions?.[0]?.$type.replace('bpmn:', '') || 'no event definition'}. Nothing was changed.`)
    }
  }

  function createShape(spec) {
    // Forme de logigramme : le type BPMN suit la forme s'il ne lui convient pas.
    const type = spec.shape ? typeForShape(spec.shape, withPrefix(spec.type || SHAPES[spec.shape].type)) : withPrefix(spec.type)
    const attrs = { type }
    if (spec.shape) Object.assign(attrs, { width: SHAPES[spec.shape].width, height: SHAPES[spec.shape].height })
    if (spec.eventDefinition) attrs.eventDefinitionType = withPrefix(spec.eventDefinition)
    if (spec.eventSubProcess) {
      if (attrs.type !== 'bpmn:SubProcess') throw new Error('eventSubProcess applies only to a SubProcess.')
      attrs.triggeredByEvent = true
      attrs.isExpanded = true
    } else if (spec.expanded !== undefined && ['bpmn:SubProcess', 'bpmn:Transaction', 'bpmn:AdHocSubProcess'].includes(attrs.type)) {
      attrs.isExpanded = spec.expanded
    }
    try {
      // Un pool reçoit son propre processus, pour pouvoir contenir des lanes et des formes.
      if (attrs.type === 'bpmn:Participant') return elementFactory.createParticipantShape({})
      const shape = elementFactory.createShape(attrs)
      if (spec.shape) getBusinessObject(shape).set('bpmnpilot:shape', spec.shape)
      return shape
    } catch (err) {
      throw new Error(`Invalid BPMN type "${spec.type}": ${err.message}`, { cause: err })
    }
  }

  // Pose ou retire (null) une forme de logigramme : le type BPMN change si la forme ne lui
  // convient pas, et la forme prend sa taille, au même centre.
  function setFlowchartShape(element, shape) {
    if (shape === null || shape === '') {
      modeling.updateModdleProperties(element, getBusinessObject(element), { 'bpmnpilot:shape': undefined })
      return element
    }
    if (!SHAPES[shape]) throw new Error(`Unknown flowchart shape "${shape}": ${Object.keys(SHAPES).join(', ')}`)
    let target = element
    // Centre d'origine : un remplacement garde le coin haut gauche, pas le centre.
    const cx = element.x + element.width / 2
    const cy = element.y + element.height / 2
    let type = typeForShape(shape, element.type)
    // Début ou fin selon les flux : un terminateur ne coupe pas un flux existant.
    if (shape === 'terminator' && type !== element.type) {
      const ins = element.incoming?.some((c) => is(c, 'bpmn:SequenceFlow'))
      const outs = element.outgoing?.some((c) => is(c, 'bpmn:SequenceFlow'))
      type = !ins ? 'bpmn:StartEvent' : !outs ? 'bpmn:EndEvent' : 'bpmn:IntermediateThrowEvent'
    }
    if (type !== element.type) {
      target = bpmnReplace.replaceElement(element, { type })
      if (!target) throw new Error(`Cannot give the shape ${shape} to ${element.id}`)
    }
    modeling.updateModdleProperties(target, getBusinessObject(target), { 'bpmnpilot:shape': shape })
    const { width, height } = SHAPES[shape]
    if (!is(target, 'bpmn:TextAnnotation') && (target.width !== width || target.height !== height)) {
      modeling.resizeShape(target, { x: Math.round(cx - width / 2), y: Math.round(cy - height / 2), width, height })
    }
    // Flux recalculés d'après la nouvelle forme (un remplacement les laisse parfois en détour).
    for (const c of [...(target.incoming || []), ...(target.outgoing || [])]) modeling.layoutConnection(c)
    return target
  }

  // Position libre à droite des formes existantes du conteneur.
  function nextFreePosition(parent, shape) {
    const shapes = (parent.children || []).filter((c) => !c.waypoints && c.type !== 'label' && !is(c, 'bpmn:Lane'))
    if (!shapes.length) {
      return { x: (parent.x ?? 100) + 150, y: parent.y !== undefined ? parent.y + parent.height / 2 : 200 }
    }
    const right = Math.max(...shapes.map((s) => s.x + s.width))
    const last = shapes.reduce((a, b) => (a.x + a.width >= b.x + b.width ? a : b))
    return { x: right + 80 + shape.width / 2, y: last.y + last.height / 2 }
  }

  // Position calculée par bpmn-js (comme le menu « ajouter à la suite »),
  // décalée vers le bas tant qu'elle chevauche une forme existante. bpmn-js
  // ne tient compte que des formes déjà reliées à la source.
  function appendPosition(source, shape) {
    const position = eventBus.fire('autoPlace', { source, shape }) || {
      x: source.x + source.width + 80 + shape.width / 2,
      y: source.y + source.height / 2,
    }
    const siblings = (source.parent?.children || []).filter(
      (c) => !c.waypoints && c.type !== 'label' && !is(c, 'bpmn:Lane') && !is(c, 'bpmn:Participant'),
    )
    const margin = 20
    const overlaps = (pos) =>
      siblings.some(
        (s) =>
          pos.x - shape.width / 2 < s.x + s.width + margin &&
          pos.x + shape.width / 2 > s.x - margin &&
          pos.y - shape.height / 2 < s.y + s.height + margin &&
          pos.y + shape.height / 2 > s.y - margin,
      )
    for (let i = 0; i < 50 && overlaps(position); i++) position.y += shape.height + margin * 2
    return position
  }

  const tools = {
    get_shapes({ ids } = {}) {
      const root = canvas.getRootElement()
      const wanted = ids?.length ? new Set(ids) : null
      const elements = elementRegistry.filter((e) => e.type !== 'label' && e !== root && (!wanted || wanted.has(e.id)))
      return {
        root: { id: root.id, type: root.type, ...identityFields(root) },
        shapes: elements.filter((e) => !e.waypoints).map(describe),
        connections: elements.filter((e) => e.waypoints).map(describe),
      }
    },

    async get_diagram_xml() {
      const { xml } = await modeler.saveXML({ format: true })
      return xml
    },

    // Lien de partage (Exporter > Lien…), fabriqué dans l'onglet : le diagramme compressé, et
    // chiffré si un mot de passe est donné, dans le fragment de l'adresse de l'éditeur.
    async get_share_link({ password, readOnly } = {}) {
      if (!shareSupported()) throw new Error('This browser cannot compress a share link.')
      if (!hasContent(modeler)) throw new Error('The diagram is empty: nothing to share.')
      if (password && password.length < PASSWORD_MIN_LENGTH) throw new Error(`The password needs at least ${PASSWORD_MIN_LENGTH} characters.`)
      const { xml } = await modeler.saveXML({ format: false })
      const url = shareUrl(await encodeShare({ name: getName?.() || '', xml, readOnly: !!readOnly }, password || ''), location.href)
      if (url.length > MAX_LINK_LENGTH) {
        throw new Error(`Too long for a link (${url.length} characters, at most ${MAX_LINK_LENGTH}): export the .bpmn file instead (export_diagram).`)
      }
      return {
        url,
        length: url.length,
        protected: !!password,
        readOnly: !!readOnly,
        ...(url.length > LONG_LINK_LENGTH ? { note: 'Long link: fine in a browser or an email, some messaging apps cut it.' } : {}),
      }
    },

    // { image: { mediaType, data (base64), width, height } }
    get_diagram_image() {
      return renderDiagramPng(modeler)
    },

    // Produit le fichier comme le menu Exporter. Rien ne se télécharge sans clic de l'utilisateur.
    // Un export du diagramme qui laisse des éléments sans flux réussit, avec un avertissement pour l'agent.
    async export_diagram({ format, name, returnFile, language }) {
      if (!exportDiagram) throw new Error('Exporting is not available in this editor.')
      const result = await exportDiagram({ format, name, returnFile, language })
      if (!DIAGRAM_FORMATS.includes(format)) return result
      const notice = unconnectedNotice(modeler.getDefinitions(), { exporting: true })
      return notice.unconnected && result && typeof result === 'object' ? { ...result, ...notice } : result
    },

    async set_diagram_xml({ xml }) {
      // bpmn-js reste inutilisable après l'import d'un XML lisible mais sans
      // partie graphique : on vérifie donc le document avant de l'importer.
      // Le texte qu'un modèle laisse autour du document (bloc de code, phrase, balise
      // de fin répétée) est retiré d'abord.
      const { xml: cleaned, repairs } = repairBpmnXml(xml)
      xml = cleaned
      let definitions
      try {
        ;({ rootElement: definitions } = await modeler.get('moddle').fromXML(xml, 'bpmn:Definitions'))
      } catch (err) {
        throw new Error(`Unreadable BPMN XML, diagram unchanged: ${err.message}`, { cause: err })
      }
      if (!definitions.diagrams?.some((d) => d.plane?.bpmnElement)) {
        throw new Error('The XML contains no drawn diagram (BPMNDiagram with a BPMNPlane), diagram unchanged.')
      }
      const { warnings } = await reloadWithCopy(modeler, () => modeler.importXML(xml))
      fitView(canvas)
      return {
        imported: true,
        elements: elementRegistry.filter((e) => e.type !== 'label').length,
        warnings: warnings.map((w) => w.message),
        ...(repairs.length ? { repaired: repairs } : {}),
      }
    },

    async import_mermaid({ mermaid, subgraphs, name, flowchart }) {
      const fc = flowchart ?? modeler.get('paletteProfiles').get() === 'flowchart'
      const r = await mermaidToDiagram(mermaid, { subgraphs, flowchart: fc, name: name || T('Process', 'Processus'), T })
      if (r.errors.length) throw new Error(`${r.errors.join(' ')} Diagram unchanged.`)
      const { warnings } = await reloadWithCopy(modeler, () => modeler.importXML(r.xml))
      fitView(canvas)
      return { imported: true, counts: r.counts, warnings: [...r.warnings, ...warnings.map((w) => w.message)] }
    },

    get_diagram_mermaid() {
      return bpmnToMermaid(modeler.getDefinitions())
    },

    add_shapes({ shapes }) {
      return atomic(() => {
        const byKey = {}
        const created = []
        for (const spec of shapes) {
          if (withPrefix(spec.type) === 'bpmn:Lane') {
            const target = spec.parent ? byKey[spec.parent] || getElement(spec.parent) : defaultParent()
            if (!is(target, 'bpmn:Participant')) {
              throw new Error('A lane goes in a participant (pool): create the Participant first, then give its id as "parent".')
            }
            const lane = addLaneTo(target)
            if (spec.name) modeling.updateLabel(lane, spec.name)
            if (spec.key) byKey[spec.key] = lane
            const entry = describe(lane)
            if (spec.key) entry.key = spec.key
            created.push(entry)
            continue
          }

          if (spec.attachTo) {
            // Événement de bordure : posé sur le bord bas de l'activité, à droite des autres.
            const host = byKey[spec.attachTo] || getElement(spec.attachTo)
            if (!is(host, 'bpmn:Activity')) {
              throw new Error(`An event can only be attached to a task, subprocess or call activity, not ${host.type}.`)
            }
            const shape = createShape({ ...spec, type: 'BoundaryEvent' })
            const count = host.attachers.length
            const position = { x: host.x + host.width - 20 - count * 60, y: host.y + host.height }
            if (position.x < host.x + 18) position.x = host.x + 18
            if (!bpmnRules.canAttach([shape], host, null, position)) {
              throw new Error(`Cannot attach the event to ${host.id}`)
            }
            const element = modeling.createShape(shape, position, host, { attach: true })
            if (spec.name) modeling.updateLabel(element, spec.name)
            finishElement(element, spec)
            if (spec.key) byKey[spec.key] = element
            const entry = describe(element)
            if (spec.key) entry.key = spec.key
            created.push(entry)
            continue
          }

          const shape = createShape(spec)
          let element
          const target = spec.parent ? byKey[spec.parent] || getElement(spec.parent) : null
          const lane = target && is(target, 'bpmn:Lane') ? target : null

          if (lane) {
            // Dans une lane : la forme appartient au participant, à la hauteur de la lane.
            const participant = laneParticipant(lane)
            const source = spec.after ? byKey[spec.after] || getElement(spec.after) : null
            let position
            if (spec.x !== undefined && spec.y !== undefined) position = { x: spec.x, y: spec.y }
            else {
              const base = source ? appendPosition(source, shape) : nextFreePosition(participant, shape)
              position = freeInRow(participant, shape, { x: base.x, y: laneCenterY(lane) })
            }
            if (!bpmnRules.canCreate(shape, participant, null, position)) {
              throw new Error(`Cannot place ${shape.type} in ${lane.id}`)
            }
            element = source
              ? modeling.appendShape(source, shape, position, participant)
              : modeling.createShape(shape, position, participant)
          } else if (spec.after) {
            const source = byKey[spec.after] || getElement(spec.after)
            element = modeling.appendShape(source, shape, appendPosition(source, shape), source.parent)
          } else {
            // Un nouveau pool va dans la collaboration, pas dans le premier pool.
            const parent = target || (is(shape, 'bpmn:Participant') ? canvas.getRootElement() : defaultParent())
            const position =
              spec.x !== undefined && spec.y !== undefined ? { x: spec.x, y: spec.y } : nextFreePosition(parent, shape)
            if (!bpmnRules.canCreate(shape, parent, null, position)) {
              throw new Error(`Cannot place ${shape.type} in ${parent.id}`)
            }
            element = modeling.createShape(shape, position, parent)
          }

          if (spec.name) modeling.updateLabel(element, spec.name)
          finishElement(element, spec)
          if (spec.key) byKey[spec.key] = element
          const entry = describe(element)
          if (spec.key) entry.key = spec.key
          created.push(entry)
        }
        return { created, ...unconnectedNotice(modeler.getDefinitions()) }
      })
    },

    connect_shapes({ connections }) {
      return atomic(() => {
        const created = []
        for (const spec of connections) {
          const source = getElement(spec.source)
          const target = getElement(spec.target)
          const connection = modeling.connect(source, target)
          if (!connection) {
            throw new Error(`Connection not allowed by the BPMN rules: ${spec.source} → ${spec.target}`)
          }
          if (spec.name) modeling.updateLabel(connection, spec.name)
          created.push(describe(connection))
        }
        // Deux flux de messages tracés sur la même voie entre deux pools se superposent :
        // on décale les segments qui se recouvrent, comme après Ranger.
        if (created.some((c) => c.type === 'bpmn:MessageFlow')) separateMessageFlowsUndoable(modeler)
        return { created, ...unconnectedNotice(modeler.getDefinitions()) }
      })
    },

    update_elements({ elements }) {
      return atomic(() => {
        const updated = []
        for (const spec of elements) {
          // La racine du diagramme ne porte que la fiche d'identité du processus, et son identifiant.
          const root = canvas.getRootElement()
          if (spec.id === root.id) {
            const fields = IDENTITY_FIELDS.filter((k) => spec[k] !== undefined)
            const other = Object.keys(spec).filter((k) => k !== 'id' && k !== 'name' && k !== 'newId' && !IDENTITY_FIELDS.includes(k) && spec[k] !== undefined)
            if (other.length || (!fields.length && spec.name === undefined && spec.newId === undefined)) {
              throw new Error(`The diagram root ${spec.id} takes only the process name, identity and id: name, ${IDENTITY_FIELDS.join(', ')}, newId`)
            }
            // Nom du processus principal (champ Nom du panneau) : le processus lui-même, ou celui
            // du premier couloir quand le diagramme a des pools.
            if (spec.name !== undefined) {
              const process = processOfRoot(getBusinessObject(root))
              if (!process) throw new Error(`No process to name in ${spec.id}: name the pool with its own id`)
              modeling.updateModdleProperties(root, process, { name: (spec.name || '').trim() || undefined })
            }
            if (fields.length) {
              const props = {}
              for (const k of fields) props[`bpmnpilot:${k}`] = typeof spec[k] === 'string' ? spec[k].trim() || undefined : spec[k] ?? undefined
              modeling.updateModdleProperties(root, identityHolder(getBusinessObject(root)), props)
            }
            if (spec.newId !== undefined) renameId(root, spec.newId)
            updated.push({ previousId: spec.id, id: root.id, type: root.type, ...(spec.name !== undefined ? { name: (spec.name || '').trim() } : {}), identity: fields })
            continue
          }
          const misplaced = IDENTITY_FIELDS.filter((k) => spec[k] !== undefined)
          if (misplaced.length) throw new Error(`${misplaced.join(', ')} apply only to the diagram root (${root.id}): ${spec.id}`)
          let element = getElement(spec.id)
          if (spec.type || spec.eventDefinition) {
            const target = { type: withPrefix(spec.type || element.type) }
            if (spec.eventDefinition) target.eventDefinitionType = withPrefix(spec.eventDefinition)
            const replaced = bpmnReplace.replaceElement(element, target)
            if (!replaced) throw new Error(`Cannot replace ${spec.id}`)
            element = replaced
          }
          if (spec.shape !== undefined) element = setFlowchartShape(element, spec.shape)
          if (spec.name !== undefined) modeling.updateLabel(element, spec.name)
          if (spec.documentation !== undefined) {
            const bo = getBusinessObject(element)
            const text = spec.documentation.trim()
            modeling.updateModdleProperties(element, bo, {
              documentation: text ? [bpmnFactory.create('bpmn:Documentation', { text })] : [],
            })
          }
          if (spec.timer !== undefined) {
            const definition = getBusinessObject(element).eventDefinitions?.find(isTimerDefinition)
            if (!definition) throw new Error(`timer applies only to a timer event (eventDefinition TimerEventDefinition): ${spec.id}`)
            const value = (spec.timer || '').trim()
            const kind = value ? timerKind(value) : null
            if (value && !kind) throw new Error(`timer must be ISO 8601: a duration such as P5D or PT4H, a cycle such as R3/PT1H, or a date such as 2026-12-24T09:00:00Z. Got "${value}" on ${spec.id}`)
            const props = { timeDuration: undefined, timeCycle: undefined, timeDate: undefined }
            if (kind) props[kind] = bpmnFactory.create('bpmn:FormalExpression', { body: value })
            modeling.updateModdleProperties(element, definition, props)
          }
          if (spec.probability !== undefined) {
            if (!isBranchFlow(element)) throw new Error(`probability applies only to a sequence flow leaving an exclusive, inclusive, complex or event-based gateway: ${spec.id}`)
            const bo = getBusinessObject(element)
            // Valeur proposée par l'IA : marquée jusqu'à sa revue dans le panneau Probabilité.
            modeling.updateModdleProperties(element, bo, {
              'bpmnpilot:probability': spec.probability === null ? undefined : spec.probability,
              'bpmnpilot:probabilitySource': spec.probability === null ? undefined : AI_SOURCE,
            })
          }
          if (spec.condition !== undefined) {
            if (!isConditionalFlow(element)) throw new Error(`condition applies only to a non-default sequence flow leaving an exclusive or inclusive gateway: ${spec.id}`)
            const text = (spec.condition || '').trim()
            const bo = getBusinessObject(element)
            const previous = (bo.conditionExpression?.body || '').trim()
            const name = (bo.name || '').trim()
            const props = { conditionExpression: text ? bpmnFactory.create('bpmn:FormalExpression', { body: text }) : undefined }
            if (!name || name === previous) props.name = text || undefined
            modeling.updateProperties(element, props)
          }
          const activityFields = ['assignee', 'systems', 'accountable', 'consulted', 'informed', 'aiPotential', 'aiPotentialReason', 'risks', 'controls', 'requirements', 'userStories', 'acceptanceCriteria'].filter((k) => spec[k] !== undefined)
          if (activityFields.length) {
            if (!is(element, 'bpmn:Activity')) throw new Error(`${activityFields.join(', ')} apply only to activities: ${spec.id}`)
            const bo = getBusinessObject(element)
            const props = {}
            for (const k of activityFields) props[`bpmnpilot:${k}`] = typeof spec[k] === 'string' ? spec[k].trim() || undefined : spec[k] ?? undefined
            modeling.updateModdleProperties(element, bo, props)
          }
          finishElement(element, spec)
          if (spec.newId !== undefined) renameId(element, spec.newId)
          updated.push({ previousId: spec.id, ...describe(element), ...(is(element, 'bpmn:Participant') && spec.newId !== undefined ? { processId: getBusinessObject(element).processRef?.id } : {}) })
        }
        return { updated }
      })
    },

    // Mêmes commandes que les groupes Forme et Texte du panneau : Ctrl+Z les annule avec le reste.
    // Lisibilité après un changement de couleur. Sans couleur de texte réglée, bpmn-js écrit le
    // texte avec la couleur du contour : peu lisible sur le fond, il passe en noir ou blanc.
    // Les icônes des tâches sont dessinées avec le contour : on le signale, sans le changer.
    style_elements({ elements }) {
      return atomic(() => {
        const styled = []
        for (const spec of elements) {
          const element = getElement(spec.id)
          const wantsText = spec.textColor !== undefined || ['bold', 'italic', 'underline', 'fontSize', 'font'].some((k) => spec[k] !== undefined)
          if (wantsText && !hasText(element)) throw new Error(`Element has no label to format: ${spec.id}`)
          if (spec.reset) {
            modeling.setColor([element], { fill: null, stroke: null })
            if (hasText(element)) resetText(commandStack, [element])
          }
          const colors = {}
          if (spec.fill !== undefined && !element.waypoints) colors.fill = hexColor(spec.fill)
          if (spec.stroke !== undefined) colors.stroke = hexColor(spec.stroke)
          if (Object.keys(colors).length) modeling.setColor([element], colors)
          const font = {}
          if (spec.bold !== undefined) font.isBold = spec.bold
          if (spec.italic !== undefined) font.isItalic = spec.italic
          if (spec.underline !== undefined) font.isUnderline = spec.underline
          if (spec.fontSize !== undefined) font.size = spec.fontSize
          if (spec.font !== undefined) font.name = FONTS.find((f) => f.name === spec.font)?.name || spec.font
          if (Object.keys(font).length) applyFont(commandStack, [element], font)
          // Après le fond : « auto » choisit le noir ou le blanc d'après le nouveau fond.
          if (spec.textColor !== undefined) applyTextColor(commandStack, [element], spec.textColor === 'auto' ? 'auto' : hexColor(spec.textColor))
          const notes = Object.keys(colors).length ? readability(element, spec) : []
          styled.push({ id: element.id, style: styleOf(element) || {}, ...(notes.length ? { notes } : {}) })
        }
        return { styled }
      })
    },

    async layout_diagram() {
      try {
        var warnings = await autoLayout(modeler)
      } catch (err) {
        throw new Error(`Layout failed, diagram unchanged: ${err.message}`, { cause: err })
      }
      const elements = elementRegistry.filter((e) => e.type !== 'label' && e !== canvas.getRootElement())
      return {
        laidOut: true,
        ...(warnings.length ? { warnings } : {}),
        shapes: elements.filter((e) => !e.waypoints).length,
        connections: elements.filter((e) => e.waypoints).length,
      }
    },

    // Place ou décale des formes précises : centre visé (x, y) ou décalage (dx, dy).
    move_elements({ elements }) {
      return atomic(() => {
        const plan = elements.map((spec) => {
          const element = getElement(spec.id)
          if (element.waypoints) throw new Error(`A connection follows its shapes and cannot be moved on its own: ${spec.id}`)
          if (is(element, 'bpmn:Lane')) throw new Error(`A lane moves with its pool: move the pool instead (${spec.id})`)
          const absolute = spec.x !== undefined || spec.y !== undefined
          const relative = spec.dx !== undefined || spec.dy !== undefined
          if (absolute === relative) throw new Error(`Give either x and y, or dx and dy: ${spec.id}`)
          if (absolute && (spec.x === undefined || spec.y === undefined)) throw new Error(`Give both x and y: ${spec.id}`)
          const delta = absolute
            ? { x: Math.round(spec.x - (element.x + element.width / 2)), y: Math.round(spec.y - (element.y + element.height / 2)) }
            : { x: Math.round(spec.dx || 0), y: Math.round(spec.dy || 0) }
          return { element, delta }
        })
        // Les formes qui partent du même décalage bougent ensemble : les flux entre elles suivent
        // intacts. Les autres flux touchés sont retracés une fois toutes les formes en place, sinon
        // un flux entre deux formes déplacées l'une après l'autre garde un détour.
        const groups = new Map()
        for (const { element, delta } of plan) {
          if (!delta.x && !delta.y) continue
          const key = `${delta.x},${delta.y}`
          if (!groups.has(key)) groups.set(key, { delta, elements: [] })
          groups.get(key).elements.push(element)
        }
        const groupOf = new Map()
        for (const [key, { delta, elements: group }] of groups) {
          for (const e of group) groupOf.set(e, key)
          modeling.moveElements(group, delta)
        }
        if (groups.size) {
          const touched = new Set()
          for (const e of groupOf.keys()) for (const c of [...(e.incoming || []), ...(e.outgoing || [])]) touched.add(c)
          for (const c of touched) {
            const sameGroup = groupOf.has(c.source) && groupOf.get(c.source) === groupOf.get(c.target)
            if (!sameGroup && c.parent) modeling.layoutConnection(c)
          }
        }
        return {
          moved: plan.map(({ element }) => ({ id: element.id, x: Math.round(element.x + element.width / 2), y: Math.round(element.y + element.height / 2) })),
        }
      })
    },

    // Copier-coller de l'éditeur (copyPaste), sous le groupe copié ou décalé de dx, dy.
    duplicate_elements({ ids, dx, dy }) {
      return atomic(() => {
        const elements = ids.map(getElement)
        if (elements.some((e) => e.waypoints)) throw new Error('Give shapes only: the connections between them are copied with them')
        const parent = elements[0].parent
        if (elements.some((e) => e.parent !== parent)) throw new Error('All the shapes to copy must have the same parent (the same pool, or the process)')
        const xs = elements.map((e) => e.x)
        const ys = elements.map((e) => e.y)
        const box = {
          x: Math.min(...xs), y: Math.min(...ys),
          width: Math.max(...elements.map((e) => e.x + e.width)) - Math.min(...xs),
          height: Math.max(...elements.map((e) => e.y + e.height)) - Math.min(...ys),
        }
        const point = {
          x: Math.round(box.x + box.width / 2 + (dx ?? 0)),
          y: Math.round(box.y + box.height / 2 + (dy ?? box.height + 60)),
        }
        let cache = null
        const keep = (event) => { cache = event.cache }
        eventBus.on('copyPaste.pasteElement', keep)
        let pasted
        try {
          pasted = copyPaste.duplicate(elements, { element: parent, point })
        } finally {
          eventBus.off('copyPaste.pasteElement', keep)
        }
        if (!pasted?.length) throw new Error('These shapes cannot be copied here')
        const copies = {}
        for (const [original, copy] of Object.entries(cache || {})) {
          if (copy && copy.type !== 'label' && elementRegistry.get(copy.id)) copies[original] = copy.id
        }
        return { copies, elements: pasted.filter((e) => e.type !== 'label').map(describe) }
      })
    },

    // Annuler et Rétablir de l'éditeur (src/history.js) : un appel d'outil ou un geste par pas,
    // rechargements compris (mise en page, diagramme remplacé).
    async undo({ steps = 1 } = {}) {
      return stepHistory('undo', steps)
    },

    async redo({ steps = 1 } = {}) {
      return stepHistory('redo', steps)
    },

    // Rapport complet (src/diagram-checks.js) : compteurs, sept contrôles, et le détail de bpmnlint.
    async validate_diagram({ target } = {}) {
      const report = await checkDiagram(modeler)
      const decisionFindings = decisions ? (await decisions.check()).map(({ fr, ...f }) => f) : []
      const issues = (report.lint?.issues || []).map((issue) => {
        const element = elementRegistry.get(issue.id)
        const name = element ? getBusinessObject(element).name : undefined
        return { id: issue.id, ...(name ? { name } : {}), category: issue.category, rule: issue.rule, message: issue.message }
      })
      // Erreurs : celles de bpmnlint, plus chaque problème des autres contrôles.
      const structural = report.checks.filter((c) => c.id !== 'lint' && !c.ok).reduce((n, c) => n + c.problems.length + (c.more || 0), 0)
      // Avertissements de lisibilité : comptés sans faire échouer le contrôle.
      const readability = report.checks.reduce((n, c) => n + (c.warnings?.length || 0) + (c.moreWarnings || 0), 0)
      return {
        errors: (report.lint?.errors || 0) + structural + decisionFindings.filter((f) => f.level === 'error').length,
        warnings: (report.lint?.warnings || 0) + readability + decisionFindings.filter((f) => f.level === 'warning').length,
        infos: report.lint?.infos || 0,
        counts: report.counts,
        checks: report.checks
          .filter((c) => !c.skipped)
          .map((c) => ({
            check: c.id,
            ok: c.ok,
            ...(c.ok ? {} : { problems: c.problems, ...(c.more ? { more: c.more } : {}) }),
            ...(c.warnings?.length ? { warnings: c.warnings, ...(c.moreWarnings ? { moreWarnings: c.moreWarnings } : {}) } : {}),
          })),
        issues,
        ...(decisionFindings.length ? { decisions: decisionFindings } : {}),
        ...(target ? { camunda: await camundaCheckOf(target === 'camunda7' ? 7 : 8) } : {}),
      }
    },

    // Décisions DMN rangées dans le .bpmn (src/dmn/).
    async get_decisions() {
      if (!decisions) throw new Error('Decisions are not available in this editor.')
      const summary = await decisions.getSummary()
      const calledBy = {}
      for (const el of elementRegistry.filter((e) => e.type === 'bpmn:BusinessRuleTask')) {
        const ref = decisions.decisionRefOf(el)
        ;(calledBy[ref || ''] ||= []).push(el.id)
      }
      return {
        model: summary.name || null,
        decisions: summary.decisions.map((d) => ({ ...d, calledBy: calledBy[d.id] || [] })),
        inputData: summary.inputData,
        ...(summary.knowledge.length ? { knowledge: summary.knowledge } : {}),
        unlinkedTasks: calledBy[''] || [],
        findings: (await decisions.check()).map(({ fr, ...f }) => f),
      }
    },

    async set_decision_table(spec) {
      if (!decisions) throw new Error('Decisions are not available in this editor.')
      if (spec.linkTo) getElement(spec.linkTo)
      const { xml, decisionId, created } = await setDecisionTable(decisions.getXml() || null, spec)
      const summary = await summarizeDmn(xml)
      atomic(() => {
        decisions.saveXml(xml)
        if (spec.linkTo) decisions.linkNow(spec.linkTo, decisionId, summary)
      })
      const decision = summary.decisions.find((d) => d.id === decisionId)
      return {
        decisionId,
        created,
        rules: decision?.rules.length || 0,
        ...(spec.linkTo ? { linkedTo: spec.linkTo } : {}),
        findings: checkDecision(decision).map(({ fr, ...f }) => f),
      }
    },

    async test_decision({ decisionId, cases }) {
      if (!decisions) throw new Error('Decisions are not available in this editor.')
      const summary = await decisions.getSummary()
      const decision = summary.decisions.find((d) => d.id === decisionId)
      if (!decision) throw new Error(`Unknown decision ${decisionId}. Read the ids with get_decisions.`)
      if (decision.kind !== 'table') throw new Error(`Decision ${decisionId} is not a decision table.`)
      const run = (inputs) => {
        try {
          const r = evaluateDecision(decision, inputs)
          return { matched: r.matched, result: plain(r.result), ...(r.error ? { error: r.error } : {}), ...(r.warnings.length ? { warnings: r.warnings } : {}) }
        } catch (err) {
          return { error: err.message }
        }
      }
      if (cases?.length) return { decisionId, hitPolicy: decision.hitPolicy, cases: cases.map((inputs) => ({ inputs, ...run(inputs) })) }
      const perRule = casesPerRule(decision)
      return {
        decisionId,
        hitPolicy: decision.hitPolicy,
        cases: perRule.map((c) => {
          const r = run(c.inputs)
          return { rule: c.rule, inputs: c.inputs, ...r, fires: !r.error && !!r.matched?.includes(c.rule) && (decision.hitPolicy !== 'FIRST' || r.matched[0] === c.rule) }
        }),
        ...(perRule.length < decision.rules.length ? { skippedRules: decision.rules.map((_, n) => n + 1).filter((n) => !perRule.some((c) => c.rule === n)) } : {}),
      }
    },

    async link_decision({ elementId, decisionId }) {
      if (!decisions) throw new Error('Decisions are not available in this editor.')
      getElement(elementId)
      const summary = await decisions.getSummary()
      const task = atomic(() => decisions.linkNow(elementId, decisionId || '', summary))
      return decisionId ? { linked: task.id, decisionId } : { unlinked: task.id }
    },

    // Formulaires des tâches utilisateur et événements de début (src/forms/).
    get_task_forms({ elementId } = {}) {
      const forms = formServiceOf(modeler)
      const one = elementId ? getElement(elementId) : null
      const items = forms.list().map(({ bo, schema }) => ({
        elementId: bo.id,
        name: bo.name || '',
        type: bo.$type.replace('bpmn:', ''),
        ...describeForm(schema),
        findings: checkForm(schema).map(({ fr, ...f }) => f),
        ...(one && one.id === bo.id ? { schema } : {}),
      }))
      const withoutForm = elementRegistry
        .filter((e) => e.type !== 'label' && e.businessObject && canHoldForm(e.businessObject) && !items.some((i) => i.elementId === e.id))
        .map((e) => e.id)
      return {
        forms: items,
        withoutForm,
        dataFindings: forms.dataFindings().map(({ fr, ...f }) => f),
      }
    },

    set_task_form({ elementId, title, intro, fields = [], schema }) {
      const forms = formServiceOf(modeler)
      const element = getElement(elementId)
      let next = null
      if (schema) {
        try {
          next = JSON.parse(schema)
        } catch (err) {
          throw new Error(`The schema is not valid JSON: ${err.message}`, { cause: err })
        }
        if (!next || typeof next !== 'object' || !Array.isArray(next.components)) throw new Error('A form-js schema is an object with a components list.')
      } else if (fields.length || title || intro) {
        next = schemaFromSpec({ title, intro, fields }, forms.getForm(element)?.id)
      }
      const target = atomic(() => forms.setForm(element, next))
      if (!next) return { removed: target.id }
      const saved = forms.getForm(target)
      return {
        elementId: target.id,
        ...(target.id !== elementId || target.type !== element.type ? { turnedInto: target.type.replace('bpmn:', '') } : {}),
        formId: saved.id,
        variables: describeForm(saved).variables,
        findings: checkForm(saved).map(({ fr, ...f }) => f),
        dataFindings: forms.dataFindings().map(({ fr, ...f }) => f),
      }
    },

    async get_process_report({ simulate, language } = {}) {
      if (!processReport) throw new Error('The process report is not available in this editor.')
      return processReport({ simulate: !!simulate, language })
    },

    // Analyse du processus, enregistrée dans le .bpmn pour le rapport (src/copilot-analysis.js).
    set_report_commentary({ summary = '', points = [] }) {
      const definitions = modeler.getDefinitions()
      const root = canvas.getRootElement()
      for (const p of points) for (const id of p.elements || []) getElement(id)
      const text = String(summary).trim()
      const data = text || points.length
        ? {
            author: getChatModel() || mcpClientName || 'MCP',
            date: new Date().toISOString(),
            fingerprint: structureFingerprint(definitions),
            summary: text,
            points: points.map((p) => ({ kind: p.kind, elements: [...new Set(p.elements || [])], text: String(p.text).trim() })),
          }
        : null
      return atomic(() => {
        for (const { bo, extensionElements } of analysisUpdates(modeler.get('moddle'), definitions, getBusinessObject(root), data)) {
          modeling.updateModdleProperties(root, bo, { extensionElements })
        }
        return data ? { saved: true, points: data.points.length, author: data.author } : { removed: true }
      })
    },

    remove_elements({ ids }) {
      return atomic(() => {
        const elements = ids.map(getElement)
        modeling.removeElements(elements)
        return { removed: ids }
      })
    },
  }
  return tools
}
