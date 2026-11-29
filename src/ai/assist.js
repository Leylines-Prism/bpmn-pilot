// Compléments du chat intégré, autour de la boucle d'outils (chat-loop.js) :
//   - critique de la demande avant de dessiner : un appel sans outils, qui relève
//     ambiguïtés et manques (gravité, passage cité, question) ;
//   - rapport de contrôle après chaque réponse qui a modifié le diagramme (validate_diagram) ;
//   - autocorrection : si un contrôle échoue, le problème repart au modèle, deux tours au plus.
//     Un tour qui ne fait pas baisser le nombre de problèmes est annulé (« non retenu »).
//   - relecture du dessin par rapport à la demande, une fois le tour fini : un appel sans
//     outils, qui ne reçoit que les mots de l'utilisateur et le plan du diagramme, et relève
//     les étapes oubliées ou inventées, les sorties de décision et les couloirs qui diffèrent.
// La critique, l'autocorrection et la relecture se coupent dans Options ; le rapport reste toujours.
//
// Ce module n'importe que des modules sans dépendance : il tourne dans la page et sur le serveur.

import { CRITIQUE_POINTS, CRITIQUE_SEVERITIES, REVIEW_POINTS } from './prompts.js'

export const CRITIQUE_MIN_CHARS = 280 // en dessous, sans pièce jointe : une consigne, pas une description
export const MAX_CORRECTIONS = 2
const MAX_ISSUES = 6
const SEVERITIES = ['blocking', 'major', 'minor']
export const WRITE_TOOLS = ['add_shapes', 'connect_shapes', 'update_elements', 'style_elements', 'remove_elements', 'set_diagram_xml', 'import_mermaid', 'layout_diagram', 'move_elements', 'duplicate_elements', 'undo', 'redo']

export const CRITIQUE_SYSTEM = `You review a request to model a business process in BPMN, before it is drawn.
Find what is ambiguous or missing for a correct BPMN model:
${CRITIQUE_POINTS}

Severities:
${CRITIQUE_SEVERITIES}

Report only the points whose answer would change the structure of the model (who does what, which paths, which outcomes).
Leave out what a reasonable default covers. A short, clear request usually has no point, or one or two.
When the diagram already open in the editor or the earlier conversation is given below, the request may change that diagram:
review only the change, and never ask for what the diagram or the conversation already gives.

Answer with JSON only, no other text:
{"issues":[{"severity":"blocking","quote":"exact short passage of the request, or empty when the point is about something missing","question":"the question to ask the author","assumption":"the reasonable default the diagram will be drawn with if the author does not answer, in a few words"}]}
At most ${MAX_ISSUES} issues, most severe first. Write the questions and assumptions in the language of the request.
If the request is clear enough to model, or is not about a process, answer {"issues":[]}.`

// Relecture après le dessin. Les mots de l'utilisateur seuls, sans la conversation ni le
// raisonnement du modèle qui a dessiné : un résumé porterait la même erreur que le dessin.
export const REVIEW_KINDS = ['missing', 'invented', 'decision', 'lane']
export const REVIEW_SYSTEM = `You check a BPMN diagram against the request it was drawn from. You did not draw it.
You receive the request, word for word, and the outline of the diagram (shapes with their type, name and lane, then the flows).
List only real differences between what the request says and what is drawn:
${REVIEW_POINTS}

Answer with JSON only, no other text:
{"differences":[{"kind":"missing","quote":"exact short passage of the request, or empty","detail":"what differs, in one sentence"}]}
At most ${MAX_ISSUES} differences, most important first. Write the details in the language of the request.
If the diagram matches the request, answer {"differences":[]}.`

// Plan du diagramme pour la relecture, tiré de get_shapes : une ligne par forme, une par flux.
export function diagramOutline(shapes) {
  const list = shapes?.shapes || []
  const byId = new Map(list.map((s) => [s.id, s]))
  const label = (s) => (s ? `${s.name ? `"${s.name}"` : s.id}` : '?')
  const type = (t) => String(t || '').replace(/^bpmn:/, '')
  const lines = ['Shapes:']
  for (const s of list) {
    if (s.type === 'label') continue
    const lane = s.lane && byId.get(s.lane)
    lines.push(`- ${s.id} [${type(s.type)}${s.eventDefinition ? `, ${type(s.eventDefinition).replace(/EventDefinition$/, '')}` : ''}] ${s.name ? `"${s.name}"` : '(no name)'}` +
      (lane ? ` in lane ${label(lane)}` : '') + (s.attachedTo ? ` on ${label(byId.get(s.attachedTo))}` : ''))
  }
  lines.push('Flows:')
  for (const c of shapes?.connections || []) {
    lines.push(`- ${label(byId.get(c.source))} -> ${label(byId.get(c.target))} [${type(c.type)}]${c.name ? ` "${c.name}"` : ''}${c.condition ? ` if ${c.condition}` : ''}`)
  }
  return lines.join('\n').slice(0, 30000)
}

export function parseReview(reply) {
  const text = String(reply || '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!Array.isArray(data?.differences)) return null
  return data.differences
    .filter((d) => d && typeof d.detail === 'string' && d.detail.trim())
    .slice(0, MAX_ISSUES)
    .map((d) => ({
      kind: REVIEW_KINDS.includes(d.kind) ? d.kind : 'missing',
      quote: typeof d.quote === 'string' ? d.quote.trim().slice(0, 300) : '',
      detail: d.detail.trim().slice(0, 500),
    }))
}

// Gardé pour le message suivant : si l'utilisateur demande de corriger, le modèle sait quoi.
export function reviewNote(differences) {
  const lines = differences.map((d) => `- [${d.kind}] ${d.quote ? `"${d.quote}": ` : ''}${d.detail}`)
  return `[After your last reply, a review compared the diagram with the user's request and showed the user these differences:
${lines.join('\n')}
If the user asks to fix them, fix these. Otherwise ignore this note.]`
}

export const wantsCritique = (text, attachments = []) => attachments.length > 0 || String(text || '').trim().length >= CRITIQUE_MIN_CHARS

// Lit la réponse de la critique. Renvoie la liste des points, ou null si elle est illisible.
export function parseCritique(reply) {
  const text = String(reply || '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let data
  try {
    data = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!Array.isArray(data?.issues)) return null
  return data.issues
    .filter((i) => i && typeof i.question === 'string' && i.question.trim())
    .slice(0, MAX_ISSUES)
    .map((i) => ({
      severity: SEVERITIES.includes(i.severity) ? i.severity : 'minor',
      quote: typeof i.quote === 'string' ? i.quote.trim().slice(0, 300) : '',
      question: i.question.trim().slice(0, 500),
      ...(typeof i.assumption === 'string' && i.assumption.trim() ? { assumption: i.assumption.trim().slice(0, 300) } : {}),
    }))
}

// Ajouté au message de l'utilisateur : le modèle dessine quand même, avec les hypothèses de la
// critique. Le panneau montre déjà chaque point et son hypothèse : la réponse ne les répète pas.
export function critiqueNote(issues) {
  const lines = issues.map((i) => `- [${i.severity}] ${i.quote ? `"${i.quote}": ` : ''}${i.question}${i.assumption ? ` Assumption: ${i.assumption}` : ''}`)
  return `[A review of this request, shown to the user above your reply with the assumption of each point, found these open points:
${lines.join('\n')}
Draw the process anyway, with the assumption given for each point (or a reasonable one when none is given).
Do not list the points or the assumptions again in your reply: mention only an assumption you did not follow, and why.]`
}

// Ce que la critique sait du contexte : le diagramme ouvert (résultat de get_shapes) et la fin
// de la conversation. Sans cela, une demande de modification paraît incomplète.
const MAX_CONTEXT_SHAPES = 80
const MAX_CONTEXT_TURNS = 4
const MAX_CONTEXT_CHARS = 600
export function critiqueContext({ shapes, messages = [] } = {}) {
  const parts = []
  const list = (shapes?.shapes || []).filter((s) => s && s.type)
  if (list.length) {
    const lines = list.slice(0, MAX_CONTEXT_SHAPES).map((s) => `- ${String(s.type).replace(/^bpmn:/, '')}${s.name ? `: ${String(s.name).replace(/\s+/g, ' ').slice(0, 80)}` : ''}`)
    if (list.length > MAX_CONTEXT_SHAPES) lines.push(`- and ${list.length - MAX_CONTEXT_SHAPES} more`)
    parts.push(`Diagram open in the editor (${list.length} shapes, ${(shapes.connections || []).length} connections):\n${lines.join('\n')}`)
  }
  const turns = []
  for (const m of messages) {
    const text = messageText(m.content)
    if (text) turns.push(`${m.role === 'assistant' ? 'Co-pilot' : 'User'}: ${text.length > MAX_CONTEXT_CHARS ? text.slice(0, MAX_CONTEXT_CHARS) + '…' : text}`)
  }
  if (turns.length) parts.push(`Earlier conversation (latest last):\n${turns.slice(-MAX_CONTEXT_TURNS).join('\n')}`)
  return parts.join('\n\n')
}

// Texte d'un message de l'historique, sans les notes de l'éditeur ni les résultats d'outils.
function messageText(content) {
  const raw = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n') : ''
  return raw.replace(/\[(?:A review of this request|Automatic check by the editor|Note from the editor|An attachment or image|Image returned by)[\s\S]*?\]/g, '').replace(/\s+/g, ' ').trim()
}

const CHECK_NAMES = {
  xml: 'well-formed XML',
  metamodel: 'BPMN 2.0 metamodel',
  references: 'references and scopes',
  di: 'diagram interchange',
  reimport: 'bpmn-js reimport',
  lint: 'bpmnlint',
  readability: 'readability',
}

// Problèmes d'un rapport de validate_diagram : ceux des contrôles échoués.
export const reportProblems = (report) => (report?.checks || []).filter((c) => !c.ok).reduce((n, c) => n + (c.problems?.length || 0) + (c.more || 0), 0)

export function correctionMessage(report) {
  const lines = []
  for (const c of report.checks.filter((c) => !c.ok)) {
    for (const p of c.problems || []) lines.push(`- ${CHECK_NAMES[c.check] || c.check}: ${p.id ? `${p.id}: ` : ''}${p.message}`)
    if (c.more) lines.push(`- ${CHECK_NAMES[c.check] || c.check}: ${c.more} more`)
  }
  return `[Automatic check by the editor after your reply: ${reportProblems(report)} problem(s) to fix.
${lines.slice(0, 25).join('\n')}
Fix them with the tools, without changing what the process does. Read the diagram with get_shapes first if needed.
Then reply in one short sentence saying what you fixed.]`
}

export const REVERTED_NOTE =
  '[Note from the editor: your last automatic correction did not reduce the problems, so it was undone. Read the diagram with get_shapes before changing it.]'

// Suivi d'un tour : ce qui a été écrit, les tours de correction, et le rapport final.
// executeTool : celui de la boucle. emit : reçoit { type: 'report', report, corrections }.
export function createAssist({ assist = {}, executeTool, emit, log = console.error }) {
  let wrote = false
  let asked = 0
  let kept = 0
  let pending = null // tour de correction en cours : { before, xml }
  let touched = false // le tour a modifié le diagramme (pour la relecture)

  async function check() {
    try {
      return await executeTool('validate_diagram', {})
    } catch (err) {
      log(`[chat] contrôle impossible : ${err.message}`)
      return null
    }
  }

  return {
    // Après chaque outil : un outil d'écriture réussi déclenchera le contrôle.
    toolDone(name, isError) {
      if (!isError && WRITE_TOOLS.includes(name)) wrote = touched = true
    },

    get touched() {
      return touched
    },

    // À la réponse finale. Renvoie le message de correction à envoyer au modèle, ou null
    // pour terminer le tour. conv reçoit pendingNote quand une correction est annulée.
    async afterAnswer(conv) {
      if (!wrote && !pending) return null
      wrote = false
      let report = await check()
      if (!report) return null
      if (pending) {
        const { before, xml } = pending
        pending = null
        if (reportProblems(report) < reportProblems(before)) kept++
        else {
          try {
            await executeTool('set_diagram_xml', { xml })
            report = before
            conv.pendingNote = REVERTED_NOTE
          } catch (err) {
            log(`[chat] correction non annulée : ${err.message}`)
          }
        }
      }
      if (assist.autocorrect && reportProblems(report) > 0 && asked < MAX_CORRECTIONS && !(asked > kept)) {
        let xml
        try {
          xml = await executeTool('get_diagram_xml', {})
        } catch (err) {
          log(`[chat] autocorrection impossible : ${err.message}`)
        }
        if (typeof xml === 'string') {
          asked++
          pending = { before: report, xml }
          emit({ type: 'status', phase: 'correcting', round: asked })
          return correctionMessage(report)
        }
      }
      emit({ type: 'report', report, corrections: { asked, kept } })
      return null
    },
  }
}

// Critique de la demande. call(system, userText) renvoie le texte de la réponse du modèle.
// Renvoie le texte à envoyer au modèle pour le dessin (la demande, avec les points relevés).
// context() : renvoie ce que la critique doit savoir du diagramme ouvert et de la conversation.
export async function runCritique({ assist = {}, text, attachments = [], call, context, emit, signal, log = console.error }) {
  if (!assist.critique || !wantsCritique(text, attachments)) return text
  emit({ type: 'status', phase: 'critique' })
  let issues
  let failed = null // 'error' : l'appel a échoué ; 'unreadable' : réponse sans liste lisible
  let known = ''
  try {
    known = (await context?.()) || ''
  } catch (err) {
    log(`[chat] contexte de la critique indisponible : ${err.message}`)
  }
  try {
    issues = parseCritique(await call(known ? `${CRITIQUE_SYSTEM}\n\n${known}` : CRITIQUE_SYSTEM))
    if (!issues) failed = 'unreadable'
  } catch (err) {
    if (signal?.aborted) throw err
    log(`[chat] critique impossible : ${err.message}`)
    issues = null
    failed = 'error'
  }
  emit({ type: 'critique', issues: issues || [], ...(failed ? { failed } : {}) })
  return issues?.length ? `${text}\n\n${critiqueNote(issues)}` : text
}

// Relecture du dessin par rapport à la demande, à la fin du tour. Mêmes conditions que la
// critique : un message long ou une pièce jointe, et le tour a modifié le diagramme.
// call(system, userText) renvoie le texte de la réponse du modèle, avec les pièces jointes.
export async function runReview({ assist = {}, text, attachments = [], touched, executeTool, call, emit, signal, conv, log = console.error }) {
  if (!assist.review || !touched || !wantsCritique(text, attachments)) return
  emit({ type: 'status', phase: 'review' })
  let differences = null
  let failed = null
  try {
    const outline = diagramOutline(await executeTool('get_shapes', {}))
    differences = parseReview(await call(REVIEW_SYSTEM, `REQUEST (word for word):\n${text}\n\nDIAGRAM OUTLINE:\n${outline}`))
    if (!differences) failed = 'unreadable'
  } catch (err) {
    if (signal?.aborted) throw err
    log(`[chat] relecture impossible : ${err.message}`)
    failed = 'error'
  }
  emit({ type: 'review', differences: differences || [], ...(failed ? { failed } : {}) })
  if (differences?.length && conv) conv.pendingNote = conv.pendingNote ? `${conv.pendingNote}\n\n${reviewNote(differences)}` : reviewNote(differences)
}
