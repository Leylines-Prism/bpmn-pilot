// Panneau de chat intégré : l'utilisateur décrit un processus, l'IA le dessine
// dans cet onglet.
//
// Deux modes :
//   - « server » (version docker, développement) : la boucle tourne sur le serveur
//     (dossier mcp/, route /chat), qui exécute les outils dans l'onglet par le pont.
//     Les modèles viennent du serveur (variables d'environnement) ou de la fenêtre
//     Options, dont la clé part avec chaque message et n'est pas enregistrée.
//   - « online » (site public) : la boucle tourne dans la page et appelle
//     directement le fournisseur réglé dans Options, avec la clé du visiteur.

import { describeProviderError } from './ai/errors.js'
import { listModels } from './ai/providers.js'
import { connectionFor, loadSettings, userModels } from './ai-settings.js'
import { createOptionsDialog } from './options-dialog.js'
import { lang, num, T } from './i18n/lang.js'
import { IMAGE_TYPES, MAX_ATTACHMENTS, MAX_IMAGE_BYTES, MAX_PDF_BYTES, MAX_TOTAL_BYTES, PDF_TYPE, supports } from './ai/attachments.js'
import { fileToText, textFileKind, TEXT_FILE_ACCEPT, withTextFiles } from './ai/text-files.js'
import { makeResizable } from './panel-resize.js'
import { onPageHide, range, track, trackOnce } from './analytics.js'
import { AI_ROUND_EVENT, newAiRound, undoAiRound } from './ai-changes.js'
import { EXPORT_READY_EVENT } from './export-offer.js'
import fr from './i18n/fr.js'
import { isLocalAddress } from './ai/local-address.js'
import { addDialogClose } from './dialog-close.js'
import { setChatModel } from './copilot-analysis.js'
import { MIC_ICON, setupVoiceInput, voiceSupported } from './voice-input.js'
import { renderMarkdownInto } from './ai/markdown.js'
import { ACTIVE_AI_EVENT, getActiveAi, setActiveAi } from './active-ai.js'
import { guardTool, newCopilotTurn, isDeclined } from './copilot-guard.js'

const TOOL_LABELS = {
  get_shapes: T('reading the diagram', 'lecture du diagramme'),
  get_diagram_xml: T('reading the XML', 'lecture du XML'),
  get_diagram_image: T('looking at the diagram', 'coup d\'œil au diagramme'),
  get_process_report: T('process report', 'rapport de processus'),
  set_report_commentary: T('analysis for the report', 'analyse pour le rapport'),
  set_diagram_xml: T('drawing the diagram', 'dessin du diagramme'),
  import_mermaid: T('overall drawing', "dessin d'ensemble"),
  get_diagram_mermaid: T('reading as Mermaid', 'lecture en Mermaid'),
  get_share_link: T('share link', 'lien de partage'),
  export_diagram: 'export',
  save_version: T('named version', 'version nommée'),
  list_versions: T('named versions', 'versions nommées'),
  add_shapes: T('adding shapes', 'ajout de formes'),
  connect_shapes: T('connections', 'connexions'),
  update_elements: T('changes', 'modification'),
  style_elements: T('colors and text', 'couleurs et texte'),
  remove_elements: T('removal', 'suppression'),
  layout_diagram: T('layout', 'mise en page'),
  move_elements: T('moving shapes', 'déplacement de formes'),
  duplicate_elements: T('copying shapes', 'copie de formes'),
  undo: T('undo', 'annulation'),
  redo: T('redo', 'rétablissement'),
  validate_diagram: 'validation',
  get_decisions: T('reading the decisions', 'lecture des décisions'),
  set_decision_table: T('decision table', 'table de décision'),
  link_decision: T('decision link', 'lien de décision'),
  test_decision: T('testing the table', 'essai de la table'),
  get_task_forms: T('reading the forms', 'lecture des formulaires'),
  set_task_form: T('task form', 'formulaire de tâche'),
  load_event_log: T('loading the event log', 'chargement du journal'),
  get_log_summary: T('reading the event log', 'lecture du journal'),
  map_log_activities: T('matching log steps', 'correspondance des étapes'),
  apply_log_frequencies: T('real frequencies', 'fréquences réelles'),
  check_conformance: T('conformance check', 'contrôle de conformité'),
}

// Ligne d'état pendant la préparation d'un outil : ce que fait le Co-pilote, en mots.
const PROGRESS_LABELS = {
  get_shapes: T('reads the diagram', 'lit le diagramme'),
  get_diagram_xml: T('reads the diagram', 'lit le diagramme'),
  get_diagram_image: T('looks at the diagram', 'regarde le diagramme'),
  set_diagram_xml: T('draws the diagram', 'dessine le diagramme'),
  import_mermaid: T('draws the diagram', 'dessine le diagramme'),
  add_shapes: T('adds shapes', 'ajoute des formes'),
  connect_shapes: T('connects the shapes', 'relie les formes'),
  update_elements: T('changes elements', 'modifie des éléments'),
  style_elements: T('sets colors and text', 'règle couleurs et texte'),
  remove_elements: T('removes elements', 'supprime des éléments'),
  layout_diagram: T('tidies up the diagram', 'range le diagramme'),
  move_elements: T('moves shapes', 'déplace des formes'),
  duplicate_elements: T('copies shapes', 'copie des formes'),
  validate_diagram: T('checks the diagram', 'vérifie le diagramme'),
  set_decision_table: T('writes the decision table', 'écrit la table de décision'),
  test_decision: T('tests the decision table', 'essaie la table de décision'),
  set_task_form: T('writes the form', 'écrit le formulaire'),
  set_report_commentary: T('writes the analysis', "écrit l'analyse"),
  get_process_report: T('reads the process report', 'lit le rapport de processus'),
  export_diagram: T('prepares the file', 'prépare le fichier'),
  save_version: T('saves a named version', 'enregistre une version nommée'),
  list_versions: T('reads the named versions', 'lit les versions nommées'),
}

// Outils qui changent le diagramme : la réponse se recadre et peut être annulée.
const WRITES = new Set(['add_shapes', 'connect_shapes', 'update_elements', 'style_elements', 'remove_elements', 'set_diagram_xml', 'import_mermaid', 'layout_diagram', 'move_elements', 'duplicate_elements', 'set_decision_table', 'link_decision', 'set_task_form', 'apply_log_frequencies'])

// Texte écrit par le modèle avant un appel d'outil : au-delà, c'est du contenu (une analyse
// rédigée avant de l'enregistrer), gardé dans la réponse ; en deçà, une ligne d'état passagère.
const WORK_NOTE_MAX = 280

// Gravités écrites en tête de ligne par le modèle ([Important]…) : mêmes pastilles que la critique.
const SEVERITY_TAGS = /\[(À trancher|To decide|Bloquant|Blocking|Important|Mineur|Minor)\]/g
const SEVERITY_OF_TAG = { 'À trancher': 'blocking', 'To decide': 'blocking', Bloquant: 'blocking', Blocking: 'blocking', Important: 'major', Mineur: 'minor', Minor: 'minor' }

function decorateSeverities(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes = []
  const hasTag = new RegExp(SEVERITY_TAGS.source)
  while (walker.nextNode()) if (hasTag.test(walker.currentNode.data)) nodes.push(walker.currentNode)
  for (const node of nodes) {
    const parts = node.data.split(SEVERITY_TAGS)
    const frag = document.createDocumentFragment()
    parts.forEach((part, i) => {
      if (i % 2 === 0) {
        if (part) frag.append(part)
        return
      }
      const badge = document.createElement('span')
      badge.className = `chat-sev ${SEVERITY_OF_TAG[part]}`
      badge.textContent = part === 'Bloquant' ? 'À trancher' : part === 'Blocking' ? 'To decide' : part
      frag.append(badge)
    })
    node.replaceWith(frag)
  }
}

// Message de bpmnlint dans la langue de l'interface (mêmes traductions que le canevas).
const lintText = (message) => (lang === 'fr' ? fr[message] || message : message)

// Erreur d'un outil refusé, dite simplement ; le détail technique reste à côté.
const toolFailure = (name) => T(`The editor refused this step (${TOOL_LABELS[name] || name}).`, `L'éditeur a refusé cette étape (${TOOL_LABELS[name] || name}).`)

const CSS = `
#chat-panel { width: 340px; flex-shrink: 0; display: none; flex-direction: column; background: #16213e; border-left: 1px solid #0f3460; }
#chat-panel.open { display: flex; }
#chat-panel header { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-bottom: 1px solid #0f3460; font-size: 13px; font-weight: 600; }
#chat-panel header span { flex: 1; }
#chat-panel header .btn { font-size: 12px; height: 28px; padding: 0 8px; }
#chat-log { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 10px; font-size: 13px; line-height: 1.45; }
.chat-msg { padding: 8px 10px; border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere; }
.chat-msg.user { align-self: flex-end; max-width: 85%; background: #0f3460; }
.chat-msg.assistant { background: #1f2a4a; }
.chat-msg.notice { color: #9ca3af; font-size: 12px; background: transparent; padding: 0 2px; }
.chat-msg.error { color: #fca5a5; font-size: 12px; background: rgba(233,69,96,0.12); }
.chat-tools { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.chat-tools span { font-size: 11px; padding: 1px 7px; border-radius: 10px; border: 1px solid #0f3460; color: #9ca3af; white-space: nowrap; }
.chat-tools span.failed { color: #fca5a5; border-color: #e94560; }
.chat-status { font-size: 11px; color: #9ca3af; margin-top: 6px; }
#chat-form { display: flex; gap: 6px; padding: 8px; border-top: 1px solid #0f3460; }
#chat-input { flex: 1; resize: none; height: 60px; padding: 6px 8px; border-radius: 4px; border: 1px solid #0f3460; background: #1a1a2e; color: #e0e0e0; font: inherit; font-size: 13px; }
#chat-input:disabled { opacity: 0.5; }
`


// mode : « server » ou « online ». En mode server : chatUrl et bridge (pont MCP).
// En mode online : tools, les outils exécutés sur le bpmn-js de la page.
// Longueur maximale d'un message, la même que celle acceptée par le serveur.
const MAX_MESSAGE = 100000

const EXPAND_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/></svg>`

const WIDEN_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v11M6 8H1.5M3.5 6 1.5 8l2 2M10 8h4.5M12.5 6l2 2-2 2"/></svg>`
const NARROW_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v11M1.5 8H6M4 6l2 2-2 2M14.5 8H10M12 6l-2 2 2 2"/></svg>`
const DETACH_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3H3.5A1 1 0 0 0 2.5 4v8.5a1 1 0 0 0 1 1H12a1 1 0 0 0 1-1V9M9.5 2.5h4v4M13.5 2.5 8 8"/></svg>`
const ATTACH_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5 12.5 20a5.5 5.5 0 0 1-7.8-7.8l8.9-8.9a3.7 3.7 0 0 1 5.2 5.2l-8.9 8.9a1.8 1.8 0 0 1-2.6-2.6L15.5 6.6"/></svg>`
const PDF_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8.5 16.5v-4h1.2a1.2 1.2 0 0 1 0 2.4H8.5M13 12.5v4h.8a2 2 0 0 0 0-4zM17.5 12.5h-1.6v4M15.9 14.5h1.3"/></svg>`
const MAX_IMAGE_SIDE = 1568 // au-delà, l'image est réduite : le modèle n'en voit pas plus

const DOC_ICON = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M8.5 12.5h7M8.5 15.5h7M8.5 18.5h4"/></svg>`
// Erreurs de lecture d'un fichier (src/ai/text-files.js), en français.
const READ_ERRORS_FR = {
  'unsupported file type': 'type de fichier non pris en charge',
  'file too large': 'fichier trop volumineux',
  'document too large once unpacked': 'document trop volumineux une fois décompressé',
  'not a valid document (zip)': 'document illisible ou abîmé',
  'unsupported compression': 'compression non prise en charge',
  'not a Word document': "ce n'est pas un document Word",
  'not a PowerPoint presentation': "ce n'est pas une présentation PowerPoint",
  'not an Excel workbook': "ce n'est pas un classeur Excel",
  'not an OpenDocument file': "ce n'est pas un fichier OpenDocument",
}
const readError = (err) => READ_ERRORS_FR[err.message] || err.message
const sizeText = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} ${T('MB', 'Mo')}` : `${Math.max(1, Math.round(bytes / 1024))} ${T('KB', 'Ko')}`

const blobToBase64 = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

// Réduit une grande image (côté le plus long à 1568 px), ou la convertit si son
// format n'est pas accepté par les modèles. Renvoie un Blob.
async function prepareImage(file) {
  let bitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    if (IMAGE_TYPES.includes(file.type)) return file
    throw new Error(T('this image cannot be read', 'image illisible'))
  }
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height))
  const keep = IMAGE_TYPES.includes(file.type) && scale === 1 && file.size <= MAX_IMAGE_BYTES
  if (keep || (file.type === 'image/gif' && file.size <= MAX_IMAGE_BYTES)) {
    bitmap.close?.()
    return file
  }
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close?.()
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'
  const encode = (as, quality) => new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), as, quality))
  const blob = await encode(type, 0.9)
  // Une photo enregistrée en PNG peut rester trop lourde : on passe alors en JPEG.
  return blob && blob.size > MAX_IMAGE_BYTES && type === 'image/png' ? encode('image/jpeg', 0.85) : blob
}

// Événement window { detail: { text, label } } : une demande toute prête pour le Co-pilote.
export const COPILOT_ASK_EVENT = 'bpmn-pilot-copilot-ask'
// Événements window envoyés par le panneau, écoutés par src/main.js :
//   REVEAL_EVENT : le diagramme doit rester visible (taille du canevas changée, réponse finie) ;
//   SELECT_EVENT { detail: { id } } : montrer un élément cité dans le rapport de contrôle ;
//   OPEN_DECISION_EVENT { detail: { decisionId } } : ouvrir la table de décision écrite par l'IA.
const REVEAL_EVENT = 'bpmn-pilot-copilot-reveal'
const SELECT_EVENT = 'bpmn-pilot-copilot-select'
const OPEN_DECISION_EVENT = 'bpmn-pilot-open-decision'

export function createChatPanel({ mode, chatUrl, bridge, tools }) {
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)

  const panel = document.createElement('aside')
  panel.id = 'chat-panel'
  panel.innerHTML = `
    <header><span class="chat-title-icon" data-icon="assistant" aria-hidden="true"></span><span class="chat-title"><span class="chat-title-name">${T('AI co-pilot', 'Co-pilote IA')}</span><span class="chat-title-model" hidden></span></span><button class="btn icon-only" type="button" id="chat-widen" aria-pressed="false" title="${T('Widen the panel to two thirds of the screen (click again to go back)', "Agrandir le panneau aux deux tiers de l'écran (un autre clic le ramène)")}" aria-label="${T('Widen the panel', 'Agrandir le panneau')}">${WIDEN_ICON}</button>${'documentPictureInPicture' in window ? `<button class="btn icon-only" type="button" id="chat-detach" aria-pressed="false" title="${T('Detach into its own window, which can go on another screen (close it to bring the panel back)', "Détacher dans une fenêtre à part, à poser sur un autre écran (la fermer ramène le panneau)")}" aria-label="${T('Detach into a window', 'Détacher dans une fenêtre')}">${DETACH_ICON}</button>` : ''}<span class="chat-head-break" aria-hidden="true"></span><button class="btn" type="button" id="chat-settings" title="${T('Providers, API keys and models', 'Fournisseurs, clés API et modèles')}">Options</button><button class="btn" type="button" id="chat-reset" title="${T('Start a new conversation; the diagram is kept', 'Commencer une nouvelle discussion ; le diagramme est conservé')}">${T('New chat', 'Nouvelle discussion')}</button></header>
    <div class="ai-source" role="radiogroup" aria-label="${T('Source of the co-pilot', 'Source du co-pilote')}"><span class="ai-source-label">${T('Works with', 'Fonctionne avec')}</span><button type="button" class="btn" role="radio" data-ai="copilot" data-icon="lock" title="${T('An AI model called with your API key (or the server models): you write in this panel', 'Un modèle d\'IA appelé avec votre clé API (ou les modèles du serveur) : vous écrivez dans ce panneau')}">${T('API key', 'Clé API')}</button><button type="button" class="btn" role="radio" data-ai="agent" data-icon="plug" title="${T('Your own AI agent, connected through MCP: you talk to it in its own window', 'Votre propre agent IA, relié par MCP : vous lui parlez dans sa propre fenêtre')}">${T('MCP agent', 'Agent MCP')}</button></div>
    <div id="chat-mcp-view" hidden>
      <p>${T('Your AI agent (Claude Desktop, Claude Code, Cursor…) works on this diagram through MCP. Write to it in its own window: this panel sends it nothing.', 'Votre agent IA (Claude Desktop, Claude Code, Cursor…) travaille sur ce diagramme par MCP. Écrivez-lui dans sa propre fenêtre : ce panneau ne lui transmet rien.')}</p>
      <div id="chat-mcp-slot"></div>
      <p class="hint">${T('The MCP status above gives the setup steps. Web assistants (claude.ai, ChatGPT, Le Chat) cannot connect: use their desktop app.', 'L\'état MCP ci-dessus donne les étapes de connexion. Les assistants web (claude.ai, ChatGPT, Le Chat) ne peuvent pas se connecter : utilisez leur application de bureau.')}</p>
    </div>
    <div id="chat-log" aria-live="polite"></div>
    <div id="chat-attachments" hidden></div>
    <div id="chat-destination" hidden></div>
    <div id="chat-voice-meter" hidden></div>
    <div id="chat-voice-interim" aria-live="polite" hidden></div>
    <form id="chat-form">
      <div class="chat-input-wrap">
        <textarea id="chat-input" placeholder="${T('Describe the process to draw, or what to change… Documents, images and PDFs accepted.', 'Décrivez le processus à dessiner ou à modifier… Documents, images et PDF acceptés.')}"></textarea>
        <button type="button" id="chat-expand" title="${T('Expand the input', 'Agrandir la zone de saisie')}" aria-label="${T('Expand the input', 'Agrandir la zone de saisie')}">${EXPAND_ICON}</button>
        <button type="button" id="chat-attach" title="${T('Attach a file: image, PDF, Word, Excel, PowerPoint, text, CSV, JSON… (you can also paste or drop it)', 'Joindre un fichier : image, PDF, Word, Excel, PowerPoint, texte, CSV, JSON… (il peut aussi être collé ou glissé)')}" aria-label="${T('Attach a file', 'Joindre un fichier')}">${ATTACH_ICON}</button>
        <input type="file" id="chat-attach-input" accept="image/png,image/jpeg,image/gif,image/webp,application/pdf,${TEXT_FILE_ACCEPT}" multiple hidden>
        ${voiceSupported() ? `<button type="button" id="chat-mic">${MIC_ICON}</button>` : ''}
      </div>
      <button class="btn primary" type="submit" id="chat-send" title="${T('Send (Enter; Shift+Enter for a new line)', 'Envoyer (Entrée ; Maj+Entrée pour aller à la ligne)')}">${T('Send', 'Envoyer')}</button>
    </form>
    <div id="chat-tokens" hidden></div>
    <dialog id="chat-editor">
      <form method="dialog">
        <h2>${T('Message to the co-pilot', "Message au co-pilote")}</h2>
        <textarea id="chat-editor-text" placeholder="${T('Paste or write a long message. Ctrl+Enter to send.', 'Collez ou écrivez un long message. Ctrl+Entrée pour envoyer.')}"></textarea>
        <div id="chat-editor-voice-interim" aria-live="polite" hidden></div>
        <div id="chat-editor-attachments" hidden></div>
        <div class="chat-editor-actions">
          <button class="btn icon-only" type="button" id="chat-editor-attach" title="${T('Attach a file: image, PDF, Word, Excel, PowerPoint, text, CSV, JSON… (you can also paste or drop it)', 'Joindre un fichier : image, PDF, Word, Excel, PowerPoint, texte, CSV, JSON… (il peut aussi être collé ou glissé)')}" aria-label="${T('Attach a file', 'Joindre un fichier')}">${ATTACH_ICON}</button>
          ${voiceSupported() ? `<button class="btn icon-only" type="button" id="chat-editor-mic">${MIC_ICON}</button><div id="chat-editor-voice-meter" hidden></div>` : ''}
          <button class="btn" type="button" id="chat-editor-file" title="${T('Insert the text of a file in the message, to trim it before sending. To send the file as it is, attach it instead.', 'Insérer le texte d\'un fichier dans le message, pour l\'élaguer avant l\'envoi. Pour envoyer le fichier tel quel, joignez-le plutôt.')}">${T('Insert text from a file…', 'Insérer le texte d\'un fichier…')}</button>
          <input type="file" id="chat-editor-input" accept="${TEXT_FILE_ACCEPT}" hidden>
          <span class="chat-editor-count" aria-live="polite"></span>
          <button class="btn" type="submit" value="close">${T('Close', 'Fermer')}</button>
          <button class="btn primary" type="submit" value="send" id="chat-editor-send" title="${T('Send (Ctrl+Enter)', 'Envoyer (Ctrl+Entrée)')}">${T('Send', 'Envoyer')}</button>
        </div>
      </form>
    </dialog>`
  document.getElementById('properties-panel').after(panel)
  makeResizable(panel, { name: 'chat', label: T('AI co-pilot width', "Largeur du co-pilote IA"), min: 300, max: 900, fallback: 360 })
  const resizer = panel.previousElementSibling?.classList.contains('panel-resizer') ? panel.previousElementSibling : null
  resizer?.classList.add('chat-resizer')

  const toggle = document.createElement('button')
  toggle.className = 'btn'
  toggle.id = 'btn-chat'
  toggle.type = 'button'
  toggle.title = T('Open or close the AI co-pilot', "Ouvrir ou fermer le co-pilote IA")
  // « Co-pilote IA » en entier, ou « IA » seul quand le modèle s'affiche à côté.
  const toggleFull = document.createElement('span')
  toggleFull.className = 'chat-btn-full'
  toggleFull.textContent = T('AI co-pilot', 'Co-pilote IA')
  const toggleShort = document.createElement('span')
  toggleShort.className = 'chat-btn-short'
  toggleShort.textContent = T('AI', 'IA')
  toggleShort.setAttribute('aria-hidden', 'true')
  toggle.append(toggleFull, toggleShort)
  toggle.setAttribute('aria-label', T('AI co-pilot', 'Co-pilote IA'))
  // Le modèle choisi, en petit à côté du nom (masqué sur écran étroit).
  const toggleModel = document.createElement('span')
  toggleModel.className = 'chat-btn-model'
  toggleModel.hidden = true
  toggle.append(toggleModel)
  // À droite de la barre, juste après le badge MCP (version docker), ou en tête
  // du groupe de droite quand il n'y a pas de badge (version en ligne), puis
  // l'état de la sauvegarde.
  const badge = document.getElementById('mcp-status')
  const autosave = document.getElementById('autosave-status')
  const anchor = document.getElementById('btn-properties') || autosave
  if (badge) badge.after(toggle)
  else if (anchor) {
    anchor.before(toggle)
    toggle.classList.add('push-right')
    autosave.style.marginLeft = '12px'
  } else document.getElementById('btn-expert').after(toggle)
  // Le bouton du panneau Processus passe à gauche du Co-pilote : les deux panneaux de droite
  // s'ouvrent depuis le même groupe, le Co-pilote au bord, comme son panneau.
  const panelButton = document.getElementById('btn-properties')
  if (panelButton && toggle.previousElementSibling !== panelButton) {
    toggle.before(panelButton)
    if (toggle.classList.contains('push-right')) {
      toggle.classList.remove('push-right')
      panelButton.classList.add('push-right')
    }
  }

  const log = panel.querySelector('#chat-log')
  const form = panel.querySelector('#chat-form')
  const input = panel.querySelector('#chat-input')
  const sendButton = panel.querySelector('#chat-send')
  const titleName = panel.querySelector('.chat-title-name')
  const titleModel = panel.querySelector('.chat-title-model')
  const destination = panel.querySelector('#chat-destination')

  let controller = null // requête en cours, pour le bouton « Arrêter »
  let checked = false
  let settings = loadSettings()
  let serverModels = [] // { id, label, provider, providerLabel }, envoyés par le serveur
  // Clés API du navigateur acceptées par le serveur (false si le compose fournit les siennes).
  let browserKeys = true
  let models = [] // modèles du fournisseur actif : serverModels ou ceux de la fenêtre Options
  let currentId = '' // modèle du co-pilote, choisi dans la fenêtre Options
  let modelOverride = '' // modèle choisi pour une relance, le temps de cette réponse
  let roundReply = null // dernière réponse qui a changé le diagramme
  // Discussion en cours : sur le serveur ({ id }) ou dans la page ({ messages }).
  // kind « server:anthropic », « local:openai »… : l'historique ne passe pas d'un format à l'autre.
  let conversation = null

  const currentModel = () => models.find((m) => m.id === (modelOverride || currentId))
  const kindOf = (m) => `${mode === 'online' ? 'local' : 'server'}:${m.source === 'user' ? m.format : m.provider}`

  const options = createOptionsDialog({
    mode,
    test: testConnection,
    // Clés effacées : la liste des modèles utilisables change aussitôt.
    onForget() {
      fillModels()
      announce()
    },
    onSave(saved) {
      settings = saved
      const before = currentModel()
      fillModels()
      const model = currentModel()
      // Un historique ne passe pas d'un format d'API à l'autre.
      if (conversation && model && before?.id !== model.id) {
        if (conversation.kind !== kindOf(model)) {
          conversation = null
          resetTokens()
          add('notice', T(`Different provider: the chat starts over with ${model.label}. The diagram does not change.`, `Autre fournisseur : la discussion repart de zéro avec ${model.label}. Le diagramme, lui, ne change pas.`))
        } else {
          add('notice', T(`The next messages will go to ${model.label}.`, `Les prochains messages iront à ${model.label}.`))
        }
      }
      announce()
      input.focus()
    },
  })

  // Bouton Tester ou Lister : directement depuis la page en ligne, par le serveur sinon.
  async function testConnection(conn) {
    if (mode === 'online') {
      try {
        return await listModels({ ...conn, browser: true, signal: AbortSignal.timeout(15000) })
      } catch (err) {
        throw new Error(describeProviderError(err, { label: conn.label, providerId: conn.provider, browser: true, origin: location.origin, lang }), { cause: err })
      }
    }
    let res
    try {
      res = await fetch(`${chatUrl}/models`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...conn, lang }),
      })
    } catch {
      throw new Error(T('Server unreachable. Start it with: cd mcp && npm start', 'Serveur injoignable. Lancez-le avec : cd mcp && npm start'))
    }
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.error) throw new Error(data.error || T(`the server answered ${res.status}`, `le serveur a répondu ${res.status}`))
    return data.models
  }

  // Modèles du fournisseur actif choisi dans Options : ceux du serveur, ou ceux du
  // fournisseur testé. Sans choix, ceux du serveur s'il en a. Le modèle du co-pilote
  // se choisit dans Options ; le panneau l'affiche.
  function fillModels() {
    const useServer = !browserKeys || settings.active === 'server' || (!settings.active && serverModels.length > 0)
    models = useServer ? serverModels.map((m) => ({ ...m, source: 'server' })) : userModels(settings)
    const has = (id) => id && models.some((m) => m.id === id)
    currentId = has(settings.defaultModel) ? settings.defaultModel : has(serverDefault) ? serverDefault : models[0]?.id || ''
    const model = currentModel()
    if (getActiveAi() === 'agent') {
      // Source MCP : le bouton affiche l'agent relié, ou « MCP » tant qu'aucun ne l'est.
      const badge = document.getElementById('mcp-status')
      const client = badge?.dataset.state === 'connected' ? badge.dataset.client : ''
      toggleModel.textContent = client ? `MCP · ${client}` : 'MCP'
      toggleModel.hidden = false
      toggle.classList.add('has-model')
      toggle.classList.toggle('mcp-live', badge?.dataset.state === 'connected')
      titleModel.textContent = toggleModel.textContent
      titleModel.hidden = false
      document.documentElement.classList.remove('copilot-ready')
      return
    }
    toggle.classList.remove('mcp-live')
    toggleModel.textContent = model ? model.label : ''
    toggleModel.hidden = !model
    toggle.classList.toggle('has-model', !!model)
    // Entrées du menu Expert qui passent par le Co-pilote (.copilot-only) : grisées sans modèle.
    // Coupées aussi quand l'agent MCP est l'IA active (src/active-ai.js).
    document.documentElement.classList.toggle('copilot-ready', !!model && getActiveAi() === 'copilot')
    // L'icône d'aide à côté de chacune dit pourquoi (index.html, .copilot-help).
    const simulating = document.getElementById('expert-menu')?.classList.contains('simulating')
    for (const entry of document.querySelectorAll('.copilot-only')) entry.disabled = !model || !!simulating
    // En-tête du panneau : « Co-pilote IA » seul. Le modèle est déjà dans le bouton de la barre
    // et dans la ligne de destination, au-dessus du champ.
    titleName.textContent = T('AI co-pilot', 'Co-pilote IA')
    titleModel.textContent = ''
    titleModel.hidden = true
    toggle.title = model ? T('Model: ', 'Modèle : ') + model.label + (model.providerLabel ? ` (${model.providerLabel})` : '') : T('Open or close the AI co-pilot', "Ouvrir ou fermer le co-pilote IA")
    showDestination(model)
  }

  // Bandeau au-dessus du champ : à qui partent le message, les pièces jointes et le diagramme.
  function showDestination(model) {
    destination.hidden = !model
    if (!model) return
    const provider = model.providerLabel || model.label
    const conn = model.source === 'user' ? connectionFor(model, settings) : null
    const local = conn ? isLocalAddress(conn.baseUrl) : !!model.local
    let text
    if (local) {
      text = mode === 'online' || !conn
        ? T(`Stays on your network: ${provider}, model ${model.label}`, `Reste sur votre réseau : ${provider}, modèle ${model.label}`)
        : T(`Relayed by your server to ${provider} on your network, model ${model.label}`, `Relayé par votre serveur vers ${provider} sur votre réseau, modèle ${model.label}`)
    } else if (mode === 'online') {
      text = T(`Sent from your browser to ${provider}, model ${model.label}`, `Envoyé depuis votre navigateur à ${provider}, modèle ${model.label}`)
    } else if (conn) {
      text = T(`Relayed by your server to ${provider}, model ${model.label}`, `Relayé par votre serveur vers ${provider}, modèle ${model.label}`)
    } else {
      text = T(`Sent by your server to ${provider}, model ${model.label}`, `Envoyé par votre serveur à ${provider}, modèle ${model.label}`)
    }
    destination.textContent = text
    destination.classList.toggle('local', local)
    destination.title = T(
      'Each message sends your text, the attached files and the diagram. The review and the automatic correction add requests to the same model.',
      'Chaque message envoie votre texte, les fichiers joints et le diagramme. La critique et l\'autocorrection ajoutent des requêtes au même modèle.',
    )
  }
  let serverDefault = null

  // Message d'accueil, ou marche à suivre si aucun modèle n'est disponible.
  function announce() {
    if (!models.length) {
      add(
        'notice',
        mode === 'online'
          ? T('To start, open Options and choose a provider: Anthropic, OpenAI, Mistral, xAI (Grok), Ollama or an OpenAI-compatible server.', 'Pour commencer, ouvrez Options et choisissez un fournisseur : Anthropic, OpenAI, Mistral, xAI (Grok), Ollama ou un serveur compatible OpenAI.')
          : browserKeys
            ? T('No provider set up: choose one in Options, or set ANTHROPIC_API_KEY, OPENAI_MODELS or MISTRAL_API_KEY on the server, then restart it.', 'Aucun fournisseur configuré : choisissez-en un dans Options, ou définissez ANTHROPIC_API_KEY, OPENAI_MODELS ou MISTRAL_API_KEY sur le serveur, puis redémarrez-le.')
            : T('No provider set up: set ANTHROPIC_API_KEY, OPENAI_MODELS or MISTRAL_API_KEY on the server, or BROWSER_KEYS=on to enter keys in Options, then restart it.', 'Aucun fournisseur configuré : définissez ANTHROPIC_API_KEY, OPENAI_MODELS ou MISTRAL_API_KEY sur le serveur, ou BROWSER_KEYS=on pour saisir des clés dans Options, puis redémarrez-le.'),
      ).classList.add('setup-hint')
      return
    }
    // Un fournisseur est maintenant réglé : la marche à suivre n'a plus lieu d'être.
    for (const hint of log.querySelectorAll('.setup-hint')) hint.remove()
    if (!log.querySelector('.chat-msg:not(.notice)') && !log.querySelector('.welcome')) {
      add('notice', T('Describe a process and I will draw it on the canvas. Changes can be undone with Ctrl+Z.', `Décrivez un processus et je le dessine sur le canevas. Les modifications s'annulent avec Ctrl+Z.`)).classList.add('welcome')
    }
  }
  function add(kind, text = '') {
    const el = document.createElement('div')
    el.className = `chat-msg ${kind}`
    el.textContent = text
    log.append(el)
    log.scrollTop = log.scrollHeight
    return el
  }

  function setBusy(busy) {
    sendButton.textContent = busy ? T('Stop', 'Arrêter') : T('Send', 'Envoyer')
    input.disabled = busy
  }

  // À l'ouverture : en mode server, demande au serveur ses modèles.
  async function checkServer() {
    checked = true
    if (mode === 'online') {
      fillModels()
      announce()
      return
    }
    try {
      const res = await fetch(chatUrl)
      const status = await res.json()
      serverModels = Array.isArray(status.models) ? status.models : []
      serverDefault = status.model
      browserKeys = status.relay !== false
      fillModels()
      announce()
    } catch {
      checked = false
      fillModels()
      add('notice', T('Server unreachable. Start it with: cd mcp && npm start', 'Serveur injoignable. Lancez-le avec : cd mcp && npm start'))
    }
  }

  // Dès le chargement, le bouton affiche le modèle choisi, sans attendre
  // l'ouverture du panneau (les messages d'accueil viennent à l'ouverture).
  async function showModelEarly() {
    if (mode !== 'online') {
      try {
        const status = await (await fetch(chatUrl)).json()
        if (checked) return
        serverModels = Array.isArray(status.models) ? status.models : []
        serverDefault = status.model
        browserKeys = status.relay !== false
      } catch { return }
    }
    fillModels()
  }
  showModelEarly()

  // Demande toute prête venue d'ailleurs (menu Expert) : le panneau s'ouvre et elle part,
  // sans critique préalable, puisque ce n'est pas une description de processus. La bulle montre
  // le libellé du bouton (detail.label) ; la consigne complète part au modèle sans s'afficher.
  window.addEventListener(COPILOT_ASK_EVENT, ({ detail }) => {
    if (!panel.classList.contains('open')) toggle.click()
    if (controller) {
      add('notice', T('The co-pilot is still answering: wait for the end of the reply, or stop it.', 'Le Co-pilote répond encore : attendez la fin de la réponse, ou arrêtez-la.'))
      return
    }
    if (!currentModel()) return
    send(String(detail?.text || ''), [], { critique: false, label: String(detail?.label || '') })
  })

  // Le canevas a changé de taille (panneau ouvert, fermé, agrandi, détaché) : le diagramme
  // est recadré s'il sort de la zone visible (src/main.js).
  const revealDiagram = () => requestAnimationFrame(() => {
    window.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new CustomEvent(REVEAL_EVENT, { detail: { layout: true } }))
  })

  toggle.addEventListener('click', () => {
    // Fenêtre détachée : le bouton la referme, et le panneau revient à sa place.
    if (pip) {
      pip.close()
      return
    }
    const open = panel.classList.toggle('open')
    toggle.classList.toggle('active', open)
    if (open) {
      trackOnce('assistant-ouvert')
      if (!checked) checkServer()
      input.focus()
    }
    revealDiagram()
  })

  // ── Agrandir : deux tiers de l'écran, un autre clic rend la largeur réglée ──
  const widen = panel.querySelector('#chat-widen')
  const setWide = (on) => {
    panel.classList.toggle('wide', on)
    widen.setAttribute('aria-pressed', String(on))
    widen.innerHTML = on ? NARROW_ICON : WIDEN_ICON
    const text = on ? T('Back to the usual width', 'Revenir à la largeur habituelle') : T('Widen the panel to two thirds of the screen (click again to go back)', "Agrandir le panneau aux deux tiers de l'écran (un autre clic le ramène)")
    widen.title = text
    widen.setAttribute('aria-label', on ? T('Back to the usual width', 'Revenir à la largeur habituelle') : T('Widen the panel', 'Agrandir le panneau'))
    revealDiagram()
  }
  widen.addEventListener('click', () => setWide(!panel.classList.contains('wide')))
  // Tirer la poignée reprend la main sur la largeur.
  resizer?.addEventListener('pointerdown', () => { if (panel.classList.contains('wide')) setWide(false) })

  // ── Détacher : le panneau passe dans une fenêtre à part (Document Picture-in-Picture,
  // Chrome et Edge), toujours relié au canevas puisque c'est le même élément de la même page.
  let pip = null
  const detach = panel.querySelector('#chat-detach')
  detach?.addEventListener('click', async () => {
    if (pip) {
      pip.close()
      return
    }
    let win
    try {
      win = await window.documentPictureInPicture.requestWindow({ width: Math.max(480, Math.round(panel.getBoundingClientRect().width) || 560), height: Math.max(560, window.innerHeight - 80) })
    } catch (err) {
      add('error', T(`The window could not open: ${err.message}`, `La fenêtre n'a pas pu s'ouvrir : ${err.message}`))
      return
    }
    pip = win
    track('copilote-detache')
    // Mêmes styles et même thème que la page.
    // Les règles sont recopiées telles quelles : une feuille liée ne se charge pas toujours
    // dans la fenêtre (document sans adresse propre). À défaut, le lien, avec son adresse complète.
    // Adresses relatives des feuilles (polices, icônes) : celles de la page.
    const base = win.document.createElement('base')
    base.href = document.baseURI
    win.document.head.append(base)
    for (const sheet of document.styleSheets) {
      let css = null
      try {
        css = [...sheet.cssRules].map((rule) => rule.cssText).join('\n')
      } catch {}
      if (css !== null) {
        const style = win.document.createElement('style')
        style.textContent = css
        win.document.head.append(style)
      } else if (sheet.href) {
        const link = win.document.createElement('link')
        link.rel = 'stylesheet'
        link.href = sheet.href
        win.document.head.append(link)
      }
    }
    const copyTheme = () => {
      for (const { name, value } of document.documentElement.attributes) win.document.documentElement.setAttribute(name, value)
    }
    copyTheme()
    const themeWatch = new MutationObserver(copyTheme)
    themeWatch.observe(document.documentElement, { attributes: true })
    win.document.title = T('AI co-pilot', 'Co-pilote IA')
    win.document.body.classList.add('chat-pip')
    const spot = document.createComment('chat-panel')
    panel.before(spot)
    if (resizer) resizer.hidden = true
    panel.classList.remove('wide')
    panel.classList.add('open', 'detached')
    toggle.classList.add('active')
    document.body.classList.add('chat-detached')
    win.document.body.append(panel)
    detach.setAttribute('aria-pressed', 'true')
    detach.title = T('Bring the panel back into the page', 'Ramener le panneau dans la page')
    revealDiagram()
    input.focus()
    win.addEventListener('pagehide', () => {
      themeWatch.disconnect()
      spot.replaceWith(panel)
      panel.classList.remove('detached')
      document.body.classList.remove('chat-detached')
      if (resizer) resizer.hidden = false
      detach.setAttribute('aria-pressed', 'false')
      detach.title = T('Detach into its own window, which can go on another screen (close it to bring the panel back)', "Détacher dans une fenêtre à part, à poser sur un autre écran (la fermer ramène le panneau)")
      pip = null
      revealDiagram()
    }, { once: true })
  })

  panel.querySelector('#chat-settings').addEventListener('click', () => options.open(settings, { server: serverModels, browserKeys }))

  panel.querySelector('#chat-reset').addEventListener('click', () => {
    controller?.abort()
    conversation = null
    resetTokens()
    log.replaceChildren()
    checked = false
    checkServer()
  })

  // Zone de saisie : grandit avec le texte jusqu'à la moitié du panneau.
  const MIN_INPUT = 72
  function fitInput() {
    input.style.height = 'auto'
    const max = Math.max(MIN_INPUT, Math.round(panel.clientHeight * 0.5))
    input.style.height = `${Math.min(Math.max(input.scrollHeight + 2, MIN_INPUT), max)}px`
    input.style.overflowY = input.scrollHeight + 2 > max ? 'auto' : 'hidden'
  }
  input.addEventListener('input', fitInput)

  // Grand éditeur, pour coller ou écrire un long message, ou l'ouvrir depuis un fichier.
  const editor = panel.querySelector('#chat-editor')
  addDialogClose(editor)
  const editorText = panel.querySelector('#chat-editor-text')
  const editorFile = panel.querySelector('#chat-editor-input')
  const editorCount = panel.querySelector('.chat-editor-count')
  const countChars = () => {
    const n = editorText.value.length
    editorCount.textContent = n
      ? T(`${num(n)} character${n > 1 ? 's' : ''}`, `${num(n)} caractère${n > 1 ? 's' : ''}`) +
        (n > MAX_MESSAGE ? T(`: too long, ${num(MAX_MESSAGE)} at most`, ` : trop long, ${num(MAX_MESSAGE)} au plus`) : '')
      : ''
    editorCount.classList.toggle('too-long', n > MAX_MESSAGE)
  }
  panel.querySelector('#chat-expand').addEventListener('click', () => {
    voice?.stop()
    editorText.value = input.value
    countChars()
    editor.showModal()
    editorText.focus()
    editorText.setSelectionRange(editorText.value.length, editorText.value.length)
  })
  editorText.addEventListener('input', countChars)
  editorText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      editor.close('send')
    }
  })
  panel.querySelector('#chat-editor-file').addEventListener('click', () => editorFile.click())
  editorFile.addEventListener('change', async () => {
    const file = editorFile.files[0]
    editorFile.value = ''
    if (!file) return
    if (!textFileKind(file)) {
      editorCount.textContent = T('Unsupported file type.', 'Type de fichier non pris en charge.')
      return
    }
    if (textFileKind(file) === 'text' && file.size > MAX_MESSAGE * 4) {
      editorCount.textContent = T('File too large.', 'Fichier trop volumineux.')
      return
    }
    let text
    try {
      text = await fileToText(file)
    } catch (err) {
      editorCount.textContent = T(`${file.name}: ${err.message}`, `${file.name} : ${readError(err)}`)
      return
    }
    const { selectionStart: a, selectionEnd: b, value } = editorText
    editorText.value = value.slice(0, a) + text + value.slice(b)
    countChars()
    editorText.focus()
  })
  editor.addEventListener('close', () => {
    editorVoice?.stop()
    input.value = editorText.value
    fitInput()
    if (editor.returnValue === 'send' && !input.disabled) form.requestSubmit()
    else input.focus()
  })

  // ── Pièces jointes : images, PDF et fichiers lus comme du texte ───────────
  // { kind: 'image' | 'pdf', mediaType, name, data, size, url } ou { kind: 'text', name, text, size }
  let pending = []
  const attachBox = panel.querySelector('#chat-attachments')
  const editorAttachBox = panel.querySelector('#chat-editor-attachments')
  const attachInput = panel.querySelector('#chat-attach-input')

  function attachmentChip(a, onRemove) {
    const chip = document.createElement('div')
    chip.className = 'chat-file'
    chip.title = `${a.name} (${sizeText(a.size)})`
    if (a.kind === 'image') {
      const img = document.createElement('img')
      img.src = a.url
      img.alt = ''
      chip.append(img)
    } else {
      const icon = document.createElement('span')
      icon.className = 'chat-file-pdf'
      icon.innerHTML = a.kind === 'text' ? DOC_ICON : PDF_ICON
      chip.append(icon)
    }
    const label = document.createElement('span')
    label.className = 'chat-file-name'
    label.textContent = a.name
    chip.append(label)
    if (onRemove) {
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'chat-file-remove'
      remove.textContent = '×'
      remove.title = T('Remove', 'Retirer')
      remove.setAttribute('aria-label', T(`Remove ${a.name}`, `Retirer ${a.name}`))
      remove.addEventListener('click', onRemove)
      chip.append(remove)
    }
    return chip
  }

  function renderAttachments() {
    attachBox.replaceChildren(
      ...pending.map((a, i) =>
        attachmentChip(a, () => {
          pending.splice(i, 1)
          renderAttachments()
          input.focus()
        }),
      ),
    )
    attachBox.hidden = !pending.length
    // Mêmes vignettes dans le grand éditeur, qui partage les pièces jointes du message.
    editorAttachBox.replaceChildren(
      ...pending.map((a, i) =>
        attachmentChip(a, () => {
          pending.splice(i, 1)
          renderAttachments()
          editorText.focus()
        }),
      ),
    )
    editorAttachBox.hidden = !pending.length
  }

  const textLength = () => withTextFiles('', pending.filter((a) => a.kind === 'text')).length

  // Erreur d'un fichier joint : dans le fil, et aussi sous le grand éditeur s'il est ouvert.
  const report = (kind, text) => {
    if (editor.open) editorCount.textContent = text
    add(kind, text)
  }

  async function addFiles(files) {
    for (const file of files) {
      const isPdf = file.type === PDF_TYPE || /\.pdf$/i.test(file.name)
      const isImage = file.type.startsWith('image/')
      const textKind = !isPdf && !isImage ? textFileKind(file) : null
      const name = file.name || (isPdf ? 'document.pdf' : isImage ? T('pasted image', 'image collée') : 'file')
      if (!isPdf && !isImage && !textKind) {
        report('error', T(`${name}: this type of file cannot be attached. Accepted: images, PDF, Word, Excel, PowerPoint, OpenDocument, and text files (TXT, Markdown, CSV, JSON, XML, BPMN, HTML, YAML…).`,
          `${name} : ce type de fichier ne peut pas être joint. Acceptés : images, PDF, Word, Excel, PowerPoint, OpenDocument, et fichiers texte (TXT, Markdown, CSV, JSON, XML, BPMN, HTML, YAML…).`))
        continue
      }
      if (pending.length >= MAX_ATTACHMENTS) {
        report('error', T(`${MAX_ATTACHMENTS} files at most per message.`, `${MAX_ATTACHMENTS} fichiers au plus par message.`))
        break
      }
      if (textKind) {
        if (textKind === 'text' && file.size > MAX_MESSAGE * 4) {
          report('error', T(`${name} is too large: ${num(MAX_MESSAGE)} characters at most per message.`, `${name} est trop volumineux : ${num(MAX_MESSAGE)} caractères au plus par message.`))
          continue
        }
        try {
          const text = await fileToText(file)
          if (!text) {
            report('error', T(`${name}: no text found in this file.`, `${name} : aucun texte trouvé dans ce fichier.`))
            continue
          }
          if (text.length + textLength() > MAX_MESSAGE) {
            report('error', T(`${name} is too long: ${num(MAX_MESSAGE)} characters at most per message, files included.`, `${name} est trop long : ${num(MAX_MESSAGE)} caractères au plus par message, fichiers compris.`))
            continue
          }
          pending.push({ kind: 'text', name, text, size: file.size })
        } catch (err) {
          report('error', T(`${name}: ${err.message}`, `${name} : ${readError(err)}`))
        }
        continue
      }
      try {
        const blob = isPdf ? file : await prepareImage(file)
        const max = isPdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES
        if (blob.size > max) {
          report('error', T(`${name} is too large: ${sizeText(max)} at most.`, `${name} est trop volumineux : ${sizeText(max)} au plus.`))
          continue
        }
        const total = pending.reduce((n, a) => n + (a.kind === 'text' ? 0 : a.size), 0) + blob.size
        if (total > MAX_TOTAL_BYTES) {
          report('error', T(`Attached files: ${sizeText(MAX_TOTAL_BYTES)} at most per message.`, `Fichiers joints : ${sizeText(MAX_TOTAL_BYTES)} au plus par message.`))
          continue
        }
        pending.push({
          kind: isPdf ? 'pdf' : 'image',
          mediaType: isPdf ? PDF_TYPE : blob.type,
          name,
          data: await blobToBase64(blob),
          size: blob.size,
          url: isPdf ? null : URL.createObjectURL(blob),
        })
      } catch (err) {
        report('error', T(`${name}: ${err.message}`, `${name} : ${err.message}`))
      }
    }
    renderAttachments()
  }

  panel.querySelector('#chat-attach').addEventListener('click', () => attachInput.click())
  panel.querySelector('#chat-editor-attach').addEventListener('click', () => attachInput.click())
  attachInput.addEventListener('change', () => {
    const files = [...attachInput.files]
    attachInput.value = ''
    addFiles(files).then(() => (editor.open ? editorText : input).focus())
  })
  // Coller une image (capture d'écran…) ou un fichier dans la zone de saisie ou le grand éditeur.
  for (const field of [input, editorText]) {
    field.addEventListener('paste', (e) => {
      const files = [...(e.clipboardData?.files || [])]
      if (!files.length) return
      e.preventDefault()
      addFiles(files)
    })
  }
  // Glisser sur le panneau : le fichier est joint au message, il n'ouvre pas de diagramme.
  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files')
  for (const type of ['dragenter', 'dragover']) {
    panel.addEventListener(type, (e) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      e.stopPropagation()
      document.body.classList.remove('drop-target')
      panel.classList.add('drop-files')
    })
  }
  panel.addEventListener('dragleave', (e) => {
    if (!panel.contains(e.relatedTarget)) panel.classList.remove('drop-files')
  })
  panel.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
    panel.classList.remove('drop-files')
    addFiles([...e.dataTransfer.files])
  })

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      form.requestSubmit()
    }
  })

  const micButton = panel.querySelector('#chat-mic')
  const voice = micButton && setupVoiceInput({
    button: micButton,
    input,
    interim: panel.querySelector('#chat-voice-interim'),
    notify: add,
    onText: fitInput,
    meter: panel.querySelector('#chat-voice-meter'),
  })
  if (micButton) panel.classList.add('has-mic')
  // Dictée dans le grand éditeur : même reconnaissance, texte ajouté à ce message, vu-mètre
  // à côté du micro pendant l'écoute.
  const editorMic = panel.querySelector('#chat-editor-mic')
  const editorVoiceMeter = panel.querySelector('#chat-editor-voice-meter')
  const editorVoiceInterim = panel.querySelector('#chat-editor-voice-interim')
  const editorVoice = editorMic && setupVoiceInput({
    button: editorMic,
    input: editorText,
    interim: editorVoiceInterim,
    notify: (kind, text) => { editorCount.textContent = text },
    onText: countChars,
    meter: editorVoiceMeter,
  })

  // Source du co-pilote : clé API (discussion dans ce panneau) ou agent MCP (vue d'état).
  const mcpView = panel.querySelector('#chat-mcp-view')
  const syncActiveAi = () => {
    const agent = getActiveAi() === 'agent'
    mcpView.hidden = !agent
    panel.classList.toggle('mcp-source', agent)
    fillModels()
  }
  panel.querySelector('.ai-source').addEventListener('click', (e) => {
    const value = e.target.closest('[data-ai]')?.dataset.ai
    if (value) setActiveAi(value)
  })
  window.addEventListener(ACTIVE_AI_EVENT, syncActiveAi)
  // Le bouton de la barre suit l'état de l'agent MCP (badge déplacé dans ce panneau).
  new MutationObserver(() => { if (getActiveAi() === 'agent') fillModels() })
    .observe(panel.querySelector('#chat-mcp-slot'), { subtree: true, childList: true, characterData: true, attributes: true })
  syncActiveAi()

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    if (controller) {
      controller.abort()
      return
    }
    let text = input.value.trim()
    if (!text && !pending.length) return
    if (!text) text = T('Draw the process shown in the attached file.', 'Dessine le processus du fichier joint.')
    if (text.length + textLength() > MAX_MESSAGE) {
      add('error', T(`Message too long: ${num(MAX_MESSAGE)} characters at most, attached text files included.`, `Message trop long : ${num(MAX_MESSAGE)} caractères au plus, fichiers texte joints compris.`))
      return
    }
    if (!currentModel()) {
      add('error', T('No model available: open Options to set up a provider.', 'Aucun modèle disponible : ouvrez Options pour régler un fournisseur.'))
      return
    }
    if (mode !== 'online' && !bridge.tabId) {
      add('error', T('The editor is not connected to the server (MCP badge offline).', "L'éditeur n'est pas relié au serveur (badge MCP hors ligne)."))
      return
    }
    const attachments = pending.slice()
    const model = currentModel()
    const caps = model.source === 'user' ? { format: model.format, providerId: model.providerId } : { format: model.provider === 'anthropic' ? 'anthropic' : 'openai', providerId: model.providerId || model.provider }
    if (attachments.some((a) => !supports(caps, a.kind))) {
      add('error', T(`${model.providerLabel || model.label} cannot read PDF files. Use an Anthropic, OpenAI or Mistral model, or paste the text of the document.`,
        `${model.providerLabel || model.label} ne sait pas lire les PDF. Utilisez un modèle Anthropic, OpenAI ou Mistral, ou collez le texte du document.`))
      return
    }
    // xAI n'accepte que les images PNG et JPEG.
    if (caps.providerId === 'xai' && attachments.some((a) => a.kind === 'image' && a.mediaType !== 'image/png' && a.mediaType !== 'image/jpeg')) {
      add('error', T(`${model.providerLabel || model.label} only reads PNG and JPEG images. Convert the image, or take a screenshot of it.`,
        `${model.providerLabel || model.label} ne lit que les images PNG et JPEG. Convertissez l'image, ou faites-en une capture d'écran.`))
      return
    }
    voice?.stop()
    input.value = ''
    fitInput()
    pending = []
    renderAttachments()
    send(text, attachments)
  })

  // Jetons de la discussion en cours, d'après les chiffres renvoyés par le fournisseur à chaque
  // appel (réponse, étapes d'outils, critique, relecture). Remis à zéro avec la discussion.
  const tokensLine = panel.querySelector('#chat-tokens')
  let tokens = null
  const formatCount = (n) => n.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB')
  function resetTokens() {
    tokens = null
    tokensLine.hidden = true
    tokensLine.textContent = ''
  }
  function addTokens(event) {
    tokens ??= { input: 0, output: 0, cached: 0, counted: 0, missing: 0 }
    if (event.missing) tokens.missing++
    else {
      tokens.input += event.input || 0
      tokens.output += event.output || 0
      tokens.cached += event.cached || 0
      tokens.counted++
    }
    renderTokens()
  }
  function renderTokens() {
    if (!tokens) return resetTokens()
    tokensLine.hidden = false
    if (!tokens.counted) {
      tokensLine.textContent = T('AI-model tokens: not reported by this provider', "Jetons du modèle IA : non communiqués par ce fournisseur")
      tokensLine.title = ''
      return
    }
    const partial = tokens.missing ? T(' (partial)', ' (partiel)') : ''
    tokensLine.replaceChildren(
      document.createTextNode(T('AI-model tokens: ', 'Jetons du modèle IA : ')),
      Object.assign(document.createElement('b'), { textContent: formatCount(tokens.input) }),
      document.createTextNode(T(' in · ', ' en entrée · ')),
      Object.assign(document.createElement('b'), { textContent: formatCount(tokens.output) }),
      document.createTextNode(T(' out', ' en sortie') + partial),
    )
    const lines = [
      T('AI-model tokens used in this conversation, as reported by the provider (not the tokens of the simulation).', 'Jetons consommés par le modèle d\'IA dans cette discussion, d\'après les chiffres du fournisseur (rien à voir avec les jetons de la simulation).'),
      T('In: what the model reads (request, history, tool results, attachments).', 'Entrée : ce que le modèle lit (demande, historique, résultats des outils, pièces jointes).'),
      T('Out: what it writes (reply, tool calls, reasoning).', 'Sortie : ce qu\'il écrit (réponse, appels d\'outils, réflexion).'),
    ]
    if (tokens.cached) lines.push(T(`Of the input, ${formatCount(tokens.cached)} read from the prompt cache.`, `Dont ${formatCount(tokens.cached)} en entrée lus depuis le cache.`))
    if (tokens.missing) lines.push(T('Some calls returned no count: the total is a minimum.', 'Certains appels n\'ont pas donné de chiffres : le total est un minimum.'))
    lines.push(T('Reset with New chat.', 'Remis à zéro par Nouvelle discussion.'))
    tokensLine.title = lines.join('\n')
  }

  // Mesure d'usage (version en ligne) : nombre de messages et d'appels d'outils de la
  // session, envoyés en une fois à la fermeture de la page. Jamais le texte ni les fichiers.
  const usage = { messages: 0, tools: 0 }
  onPageHide(() => { if (usage.messages) track('copilote-bilan', { messages: range(usage.messages), outils: range(usage.tools) }) })
  const fileType = (a) => (a.kind === 'text' ? (/\.([a-z0-9]{1,5})$/i.exec(a.name || '')?.[1] || 'texte').toLowerCase() : a.kind)

  // rewind : relance de la dernière demande, qui remplace son échange dans l'historique.
  // label : texte de la bulle quand la demande vient d'un bouton (la consigne reste cachée).
  // modelId : modèle choisi pour une relance, à la place de celui des Options.
  // Dernière réponse qui a changé le diagramme : grisée si Ctrl+Z annule ses changements.
  window.addEventListener(AI_ROUND_EVENT, ({ detail }) => {
    if (!roundReply?.isConnected) return
    const undone = detail?.state === 'undone'
    roundReply.classList.toggle('undone', undone)
    roundReply.querySelector('.chat-undone')?.remove()
    if (undone) {
      const tag = document.createElement('div')
      tag.className = 'chat-undone'
      tag.textContent = T('Undone: the diagram is back as it was before this reply. Redo (Ctrl+Y) brings the changes back.', "Annulé : le diagramme est revenu à l'état d'avant cette réponse. Rétablir (Ctrl+Y) ramène les changements.")
      roundReply.prepend(tag)
    }
  })

  async function send(text, attachments = [], { rewind = false, critique = true, label = '', modelId = '' } = {}) {
    if (getActiveAi() !== 'copilot') {
      add('notice', T('The co-pilot works with your MCP agent: pick "API key" at the top of this panel to write here.', "Le co-pilote fonctionne avec votre agent MCP : choisissez « Clé API » en haut de ce panneau pour écrire ici."))
      return
    }
    trackOnce('assistant-utilise')
    usage.messages++
    for (const type of new Set(attachments.map(fileType))) track('assistant-piece-jointe', { type })
    // Chaque réponse ne marque que ce qu'elle a changé.
    newAiRound()
    // Seule la dernière réponse se relance.
    for (const box of log.querySelectorAll('.chat-retry-row')) box.remove()
    const userMsg = add('user', label || text)
    if (label) {
      userMsg.classList.add('from-button')
      userMsg.dataset.ask = text
    }
    if (attachments.length) {
      const strip = document.createElement('div')
      strip.className = 'chat-msg-files'
      for (const a of attachments) strip.append(attachmentChip(a))
      userMsg.prepend(strip)
    }
    const reply = add('assistant')
    reply.hidden = true // affichée au premier texte ou au premier outil
    if (rewind) {
      const tag = document.createElement('div')
      tag.className = 'chat-relaunch'
      tag.textContent = T('Retry', 'Relance')
      reply.append(tag)
    }
    let tools = null // <details> des outils appelés
    const toolRuns = [] // { name, ok, error }
    let replyBody = null
    let committed = '' // texte gardé dans la réponse
    let segment = '' // texte écrit depuis le dernier outil
    let lastNote = '' // dernier texte de travail passé en ligne d'état
    let gotText = false
    let failed = false
    let errorText = ''
    let report = null
    let review = null
    let wrote = false
    let decisionId = ''
    let exported = null
    const onExport = ({ detail }) => { exported = detail }
    window.addEventListener(EXPORT_READY_EVENT, onExport)
    const assist = settings.assist !== false ? { critique, autocorrect: true, review: critique } : {}
    controller = new AbortController()
    setBusy(true)
    modelOverride = modelId

    // Ligne d'état sous la réponse : ce que fait le co-pilote et depuis combien de temps,
    // avec, en dessous, la phrase de travail du modèle entre deux outils.
    const status = document.createElement('div')
    status.className = 'chat-status'
    const statusLine = document.createElement('div')
    const statusNote = document.createElement('div')
    statusNote.className = 'chat-status-note'
    statusNote.hidden = true
    status.append(statusLine, statusNote)
    let statusText = T('sending', 'envoi')
    const started = Date.now()
    const renderStatus = () => {
      statusLine.textContent = `⏳ ${statusText}… ${Math.round((Date.now() - started) / 1000)} s`
    }
    renderStatus()
    log.append(status)
    const timer = setInterval(renderStatus, 1000)

    const renderReply = () => {
      const textNow = committed + (committed && segment ? '\n\n' : '') + segment
      if (!replyBody) {
        if (!textNow.trim()) return
        replyBody = document.createElement('div')
        replyBody.className = 'chat-md'
        if (tools) reply.insertBefore(replyBody, tools)
        else reply.append(replyBody)
      }
      replyBody.hidden = !textNow.trim()
      renderMarkdownInto(replyBody, textNow)
      decorateSeverities(replyBody)
    }
    // Texte d'avant un outil : court, il devient la ligne d'état ; long, il reste dans la réponse.
    const closeSegment = () => {
      const t = segment.trim()
      segment = ''
      if (!t) return
      if (t.length > WORK_NOTE_MAX) {
        committed += (committed ? '\n\n' : '') + t
        return
      }
      lastNote = t
      statusNote.textContent = t.replace(/[`*_#>]/g, '').replace(/\s+/g, ' ')
      statusNote.hidden = false
    }

    const model = currentModel()
    setChatModel(model?.label)
    const handle = (event) => {
      if (event.type === 'text') statusText = T('writing', 'rédige')
      if (event.type === 'conversation') {
        conversation = { kind: kindOf(model), id: event.id }
      } else if (event.type === 'text') {
        reply.hidden = false
        segment += event.text
        gotText = true
        renderReply()
      } else if (event.type === 'tool') {
        usage.tools++
        reply.hidden = false
        gotText = true
        closeSegment()
        renderReply()
        if (!tools) {
          tools = document.createElement('details')
          tools.className = 'chat-tools'
          reply.append(tools)
        }
        toolRuns.push({ name: event.name, ok: event.ok, error: event.error || '' })
        if (event.ok && WRITES.has(event.name)) wrote = true
        if (event.ok && event.decisionId) decisionId = event.decisionId
        renderTools(tools, toolRuns)
      } else if (event.type === 'critique') {
        reply.hidden = false
        gotText = true
        reply.prepend(critiqueBox(event))
      } else if (event.type === 'usage') {
        addTokens(event)
      } else if (event.type === 'review') {
        review = event
      } else if (event.type === 'report') {
        report = event
      } else if (event.type === 'status') {
        const name = PROGRESS_LABELS[event.tool] || TOOL_LABELS[event.tool] || event.tool
        if (event.phase === 'critique') statusText = T('reviewing the request', 'relecture de la demande')
        else if (event.phase === 'review') statusText = T('comparing the diagram with the request', 'comparaison du diagramme avec la demande')
        else if (event.phase === 'correcting') {
          // La réponse est écrite : la correction automatique ajoute sa phrase après.
          committed += (committed && segment ? '\n\n' : '') + segment
          segment = ''
          statusText = T(`automatic correction, round ${event.round}`, `autocorrection, tour ${event.round}`)
        } else if (event.phase === 'waiting')
          statusText = event.step ? T('the model reads the result', 'le modèle lit le résultat') : T('the model reads the request', 'le modèle lit la demande')
        else if (event.phase === 'thinking') statusText = T('thinking', 'réflexion')
        else if (event.phase === 'preparing' || event.phase === 'running') statusText = name
        renderStatus()
      } else if (event.type === 'error') {
        failed = true
        errorText = event.message || ''
        add('error', event.message)
      }
      log.scrollTop = log.scrollHeight
    }

    const conn = model.source === 'user' ? connectionFor(model, settings) : null
    const files = attachments.filter((a) => a.kind !== 'text')
    try {
      // Clé liée à une autre adresse : rien ne part tant que la fenêtre Options ne l'a pas confirmée.
      if (conn?.keyMismatch) {
        const host = (o) => o.replace(/^https?:\/\//, '')
        throw Object.assign(new Error(T(
          `Nothing was sent: the ${conn.label} key was entered for ${host(conn.keyMismatch.from)}, and the address is now ${host(conn.keyMismatch.to)}. Open Options and click Test to confirm the new address.`,
          `Rien n'est parti : la clé ${conn.label} a été saisie pour ${host(conn.keyMismatch.from)}, et l'adresse est maintenant ${host(conn.keyMismatch.to)}. Ouvrez Options et cliquez sur Tester pour confirmer la nouvelle adresse.`,
        )), { keyMismatch: true })
      }
      // Les fichiers lus comme du texte partent dans le message, les autres en pièces jointes.
      const fullText = withTextFiles(text, attachments.filter((a) => a.kind === 'text'))
      const payload = files.map(({ kind, mediaType, name, data }) => ({ kind, mediaType, name, data }))
      const request = { conn, model, text: fullText, attachments: payload, handle, signal: controller.signal, assist, rewind }
      // Les accords donnés au Co-pilote valent pour une réponse seulement.
      newCopilotTurn()
      if (mode === 'online') await sendLocal(request)
      else await sendServer(request)
    } catch (err) {
      failed = true
      errorText = err?.message || ''
      if (!controller.signal.aborted && !err?.keyMismatch) {
        // Classe d'erreur seulement : code HTTP par centaines, ou pas de réponse du serveur.
        const status = Number(err?.status)
        const classe = status === 401 || status === 403 || status === 429 ? String(status) : status >= 500 ? '5xx' : status >= 400 ? '4xx' : 'reseau'
        track('assistant-erreur', { fournisseur: conn?.provider || 'serveur', classe })
      }
      if (controller.signal.aborted) add('notice', T('Reply stopped.', 'Réponse interrompue.'))
      // Application ouverte hors connexion : l'éditeur marche, le fournisseur est hors de portée.
      else if (navigator.onLine === false) add('error', T(
        'You are offline. The AI co-pilot needs a connection to reach its provider. The editor itself still works.',
        "Vous êtes hors connexion. Le Co-pilote IA a besoin du réseau pour joindre son fournisseur. L'éditeur, lui, reste utilisable.",
      ))
      else if (err?.streamCut || err?.keyMismatch) add('error', err.message)
      else if (conn && mode === 'online') add('error', describeProviderError(err, { label: conn.label, providerId: conn.provider, browser: true, origin: location.origin, lang }))
      else add('error', T(`Sending failed: ${err.message}`, `Échec de l'envoi : ${err.message}`))
    } finally {
      clearInterval(timer)
      status.remove()
      window.removeEventListener(EXPORT_READY_EVENT, onExport)
      modelOverride = ''
      // Rien d'écrit après le dernier outil : la dernière phrase de travail sert de réponse.
      if (!segment.trim() && !committed.trim() && lastNote) segment = lastNote
      if (gotText) renderReply()
      if (!gotText) reply.remove()
      else {
        if (report) reply.append(reportBox(report))
        if (review) reply.append(reviewBox(review))
        const actions = replyActions({ decisionId, exported })
        if (actions) reply.append(actions)
        reply.append(traceLine({ model, started, text, attachments }))
        if (!controller.signal.aborted) reply.append(retryRow({ userMsg, text, attachments, label }))
        if (wrote) roundReply = reply
      }
      // Conseil général, sauf chez Claude (lit images et PDF) et quand l'erreur dit déjà la cause.
      const explained = /cannot read|ne sait pas lire|limits|limites|file format|format de fichier/i.test(errorText)
      if (failed && files.length && !controller.signal.aborted && !kindOf(model).endsWith(':anthropic') && !explained)
        add('notice', T('If the error is about the attached files, this model may not read images or PDF files: try another model.', "Si l'erreur porte sur les fichiers joints, ce modèle ne sait peut-être pas lire les images ou les PDF : essayez un autre modèle."))
      if (!gotText && !failed) add('notice', T('The model gave no answer. Check that it supports tool calls, or try another model.', "Le modèle n'a rien répondu. Vérifiez qu'il sait appeler des outils, ou essayez un autre modèle."))
      controller = null
      setChatModel('')
      setBusy(false)
      input.focus()
      // Le diagramme changé reste en vue, même à côté d'un panneau large.
      if (wrote) window.dispatchEvent(new CustomEvent(REVEAL_EVENT))
    }
  }

  // ── Sous chaque réponse : outils, critique, rapport de contrôle, traçabilité, relance ──

  // Une ligne qui résume les étapes ; le détail (et l'erreur technique) au clic.
  function renderTools(box, runs) {
    const groups = new Map()
    for (const run of runs) {
      const label = TOOL_LABELS[run.name] || run.name
      const g = groups.get(label) || { label, ok: 0, failed: 0 }
      if (run.ok) g.ok++
      else g.failed++
      groups.set(label, g)
    }
    // Étapes que la personne a refusées dans la fenêtre d'accord : dites à part, sans détail technique.
    const declined = runs.filter((r) => !r.ok && isDeclined(r.error))
    const refused = runs.filter((r) => !r.ok && !isDeclined(r.error))
    const fixed = refused.filter((r) => runs.slice(runs.lastIndexOf(r) + 1).some((later) => later.ok && later.name === r.name)).length
    const summary = document.createElement('summary')
    const steps = [...groups.values()].filter((g) => g.ok).map((g) => (g.ok > 1 ? `${g.label} ×${g.ok}` : g.label))
    const head = document.createElement('span')
    head.className = 'chat-tools-line'
    head.textContent = steps.join(' · ')
    summary.append(head)
    if (refused.length) {
      const warn = document.createElement('span')
      warn.className = 'chat-tools-refused'
      warn.textContent = refused.length === fixed
        ? T(`${refused.length} step${refused.length > 1 ? 's' : ''} refused by the editor, then fixed`, `${refused.length} étape${refused.length > 1 ? 's' : ''} refusée${refused.length > 1 ? 's' : ''} par l'éditeur, puis corrigée${refused.length > 1 ? 's' : ''}`)
        : T(`${refused.length} step${refused.length > 1 ? 's' : ''} refused by the editor`, `${refused.length} étape${refused.length > 1 ? 's' : ''} refusée${refused.length > 1 ? 's' : ''} par l'éditeur`)
      summary.append(warn)
    }
    if (declined.length) {
      const warn = document.createElement('span')
      warn.className = 'chat-tools-refused'
      warn.textContent = T(`${declined.length} step${declined.length > 1 ? 's' : ''} declined by you`, `${declined.length} étape${declined.length > 1 ? 's' : ''} refusée${declined.length > 1 ? 's' : ''} par vous`)
      summary.append(warn)
    }
    const list = document.createElement('ul')
    list.className = 'chat-tools-list'
    for (const run of runs) {
      const li = document.createElement('li')
      li.className = run.ok ? 'ok' : 'failed'
      li.textContent = `${run.ok ? '✓' : '✗'} ${TOOL_LABELS[run.name] || run.name}`
      if (!run.ok) {
        const why = document.createElement('div')
        why.className = 'chat-tools-why'
        if (isDeclined(run.error)) {
          why.textContent = T(`You declined this step (${TOOL_LABELS[run.name] || run.name}): nothing was changed.`, `Vous avez refusé cette étape (${TOOL_LABELS[run.name] || run.name}) : rien n'a changé.`)
          li.append(why)
        } else {
          why.textContent = toolFailure(run.name)
          const detail = document.createElement('div')
          detail.className = 'chat-tools-detail'
          detail.textContent = run.error
          li.append(why, detail)
        }
      }
      list.append(li)
    }
    const open = box.open
    box.replaceChildren(summary, list)
    box.open = open
    box.classList.toggle('has-failed', refused.length > fixed)
  }

  const SEVERITY = {
    blocking: T('To decide', 'À trancher'),
    major: T('Important', 'Important'),
    minor: T('Minor', 'Mineur'),
  }

  function critiqueBox({ issues, failed: unreadable }) {
    if (!issues.length) {
      const line = document.createElement('div')
      line.className = 'chat-critique none'
      line.textContent =
        unreadable === 'error'
          ? T('Review of the request unavailable: the call to the model failed.', "Critique de la demande indisponible : l'appel au modèle a échoué.")
          : unreadable
            ? T('Review of the request unavailable: the model gave no readable list.', "Critique de la demande indisponible : le modèle n'a pas rendu de liste lisible.")
            : T('Request reviewed: nothing to clarify.', 'Demande relue : rien à clarifier.')
      return line
    }
    // Repliée : une ligne qui dit combien de points, et lesquels sont à trancher.
    const box = document.createElement('details')
    box.className = 'chat-critique'
    const summary = document.createElement('summary')
    const toDecide = issues.filter((i) => i.severity === 'blocking').length
    const important = issues.filter((i) => i.severity === 'major').length
    const n = issues.length
    const detail = []
    if (toDecide) detail.push(T(`${toDecide} to decide`, `${toDecide} à trancher`))
    if (important) detail.push(T(`${important} important`, `${important} important${important > 1 ? 's' : ''}`))
    const line = document.createElement('span')
    line.textContent = T(`${n} point${n > 1 ? 's' : ''} to clarify`, `${n} point${n > 1 ? 's' : ''} à clarifier`) + (detail.length ? T(`, of which ${detail.join(' and ')}`, `, dont ${detail.join(' et ')}`) : '')
    const show = document.createElement('span')
    show.className = 'chat-critique-show'
    show.textContent = T('Show', 'Afficher')
    summary.append(line, show)
    box.addEventListener('toggle', () => { show.textContent = box.open ? T('Hide', 'Masquer') : T('Show', 'Afficher') })
    const list = document.createElement('ul')
    for (const issue of issues) {
      const li = document.createElement('li')
      const badge = document.createElement('span')
      badge.className = `chat-sev ${issue.severity}`
      badge.textContent = SEVERITY[issue.severity]
      li.append(badge, document.createTextNode(issue.question))
      if (issue.quote) {
        const quote = document.createElement('q')
        quote.textContent = issue.quote
        li.append(quote)
      }
      if (issue.assumption) {
        const kept = document.createElement('div')
        kept.className = 'chat-assumption'
        const head = document.createElement('strong')
        head.textContent = T('Assumption used: ', 'Hypothèse retenue : ')
        kept.append(head, issue.assumption)
        li.append(kept)
      }
      list.append(li)
    }
    const hint = document.createElement('p')
    hint.className = 'chat-critique-hint'
    hint.textContent = T('The diagram is drawn with the assumption of each point. Answer in your next message to change one.', "Le diagramme est dessiné avec l'hypothèse de chaque point. Répondez dans le message suivant pour en changer une.")
    box.append(summary, list, hint)
    return box
  }

  const REVIEW_KIND = {
    missing: T('Missing', 'Oublié'),
    invented: T('Not requested', 'Non demandé'),
    decision: T('Decision', 'Décision'),
    lane: T('Lane', 'Couloir'),
  }

  // Relecture du dessin par rapport aux mots de l'utilisateur (src/ai/assist.js, runReview).
  function reviewBox({ differences, failed: unreadable }) {
    if (!differences.length) {
      const line = document.createElement('div')
      line.className = 'chat-critique none'
      line.textContent =
        unreadable === 'error'
          ? T('Comparison with the request unavailable: the call to the model failed.', "Comparaison avec la demande indisponible : l'appel au modèle a échoué.")
          : unreadable
            ? T('Comparison with the request unavailable: the model gave no readable list.', "Comparaison avec la demande indisponible : le modèle n'a pas rendu de liste lisible.")
            : T('Diagram compared with the request: no difference found.', 'Diagramme comparé à la demande : aucun écart relevé.')
      return line
    }
    const box = document.createElement('details')
    box.className = 'chat-critique chat-review'
    box.open = true
    const summary = document.createElement('summary')
    summary.textContent = T(`Differences from the request (${differences.length})`, `Écarts avec la demande (${differences.length})`)
    const list = document.createElement('ul')
    for (const d of differences) {
      const li = document.createElement('li')
      const badge = document.createElement('span')
      badge.className = `chat-sev ${d.kind === 'missing' ? 'blocking' : d.kind === 'invented' ? 'major' : 'minor'}`
      badge.textContent = REVIEW_KIND[d.kind] || d.kind
      li.append(badge, document.createTextNode(d.detail))
      if (d.quote) {
        const quote = document.createElement('q')
        quote.textContent = d.quote
        li.append(quote)
      }
      list.append(li)
    }
    const hint = document.createElement('p')
    hint.className = 'chat-critique-hint'
    hint.textContent = T('A second reading by the same model, from your words only. Ask "fix the differences" to correct them.', 'Seconde lecture par le même modèle, à partir de vos seuls mots. Demandez « corrige les écarts » pour les corriger.')
    box.append(summary, list, hint)
    return box
  }

  // Libellé simple, puis le terme technique entre parenthèses.
  const CHECK_LABELS = {
    xml: T('Readable file (well-formed XML)', 'Fichier lisible (XML bien formé)'),
    metamodel: T('Valid BPMN elements (BPMN 2.0 metamodel)', 'Éléments BPMN valides (métamodèle BPMN 2.0)'),
    references: T('Links between elements (references and scopes)', 'Liens entre éléments (références et portées)'),
    di: T('Every element drawn (DI)', 'Chaque élément dessiné (DI)'),
    reimport: T('Opens again in the editor (bpmn-js reimport)', "Se rouvre dans l'éditeur (réimport bpmn-js)"),
    lint: T('Modeling rules (bpmnlint)', 'Règles de modélisation (bpmnlint)'),
    readability: T('Readable drawing (overlaps and labels)', 'Dessin lisible (chevauchements et étiquettes)'),
  }
  const COUNT_LABELS = [
    ['pools', T('pool', 'pool'), T('pools', 'pools')],
    ['lanes', T('lane', 'couloir'), T('lanes', 'couloirs')],
    ['activities', T('activity', 'activité'), T('activities', 'activités')],
    ['gateways', T('gateway', 'passerelle'), T('gateways', 'passerelles')],
    ['events', T('event', 'événement'), T('events', 'événements')],
    ['sequenceFlows', T('sequence flow', 'flux de séquence'), T('sequence flows', 'flux de séquence')],
    ['messageFlows', T('message flow', 'flux de messages'), T('message flows', 'flux de messages')],
    ['dataObjects', T('data object', 'donnée'), T('data objects', 'données')],
    ['annotations', T('annotation', 'annotation'), T('annotations', 'annotations')],
  ]

  // Élément cité, cliquable : le canevas le sélectionne et le montre.
  function elementLink(id, text) {
    const link = document.createElement('button')
    link.type = 'button'
    link.className = 'chat-element-link'
    link.textContent = text
    link.title = T('Show this element on the canvas', 'Montrer cet élément sur le canevas')
    link.addEventListener('click', () => window.dispatchEvent(new CustomEvent(SELECT_EVENT, { detail: { id } })))
    return link
  }

  function reportBox({ report: r, corrections }) {
    const checks = r.checks || []
    const passed = checks.filter((c) => c.ok).length
    const names = new Map((r.issues || []).filter((i) => i.name).map((i) => [i.id, i.name]))
    const warnings = (r.issues || []).filter((i) => i.category === 'warn')
    // Avertissements propres à un contrôle : bpmnlint (issues), lisibilité (c.warnings).
    const ownWarnings = (c) => (c.check === 'lint' ? warnings : c.warnings || [])
    const ownWarned = (c) => (c.check === 'lint' ? warnings.length : (c.warnings?.length || 0) + (c.moreWarnings || 0))
    const warned = r.warnings || checks.reduce((n, c) => n + ownWarned(c), 0)
    const box = document.createElement('details')
    box.className = 'chat-report' + (passed < checks.length ? ' fail' : warned ? ' warn' : '')
    const summary = document.createElement('summary')
    const parts = [
      passed === checks.length
        ? T(`${passed}/${checks.length} checks passed`, `${passed}/${checks.length} contrôles réussis`)
        : T(`${checks.length - passed} of ${checks.length} checks failed`, `${checks.length - passed} contrôle${checks.length - passed > 1 ? 's' : ''} sur ${checks.length} en échec`),
    ]
    if (warned) parts.push(T(`${num(warned)} warning${warned > 1 ? 's' : ''}`, `${num(warned)} avertissement${warned > 1 ? 's' : ''}`))
    if (corrections?.asked) {
      parts.push(T(
        `${corrections.asked} correction${corrections.asked > 1 ? 's' : ''} requested, ${corrections.kept} kept`,
        `${corrections.asked} correction${corrections.asked > 1 ? 's' : ''} demandée${corrections.asked > 1 ? 's' : ''}, ${corrections.kept} retenue${corrections.kept > 1 ? 's' : ''}`,
      ))
      // Une correction non retenue a été défaite : le texte de la réponse peut encore en parler.
      if (corrections.kept < corrections.asked) parts.push(T('the last one did not reduce the problems and was undone', "la dernière ne réduisait pas les problèmes et a été annulée"))
    }
    summary.textContent = `${passed < checks.length ? '✗' : warned ? '⚠' : '✓'} ${parts.join(' · ')}`
    box.append(summary)

    const counts = COUNT_LABELS.filter(([key]) => r.counts?.[key]).map(([key, one, many]) => `${num(r.counts[key])} ${r.counts[key] > 1 ? many : one}`)
    if (counts.length) {
      const line = document.createElement('p')
      line.className = 'chat-report-counts'
      line.textContent = counts.join(' · ')
      box.append(line)
    }
    const list = document.createElement('ul')
    for (const c of checks) {
      const li = document.createElement('li')
      const cWarned = c.ok ? ownWarned(c) : 0
      li.className = !c.ok ? 'fail' : cWarned ? 'warn' : 'ok'
      li.textContent = `${!c.ok ? '✗' : cWarned ? '⚠' : '✓'} ${CHECK_LABELS[c.check] || c.check}`
      if (cWarned) li.append(T(`: ${num(cWarned)} warning${cWarned > 1 ? 's' : ''}`, ` : ${num(cWarned)} avertissement${cWarned > 1 ? 's' : ''}`))
      // Erreurs du contrôle, puis ses avertissements (en orange) : bpmnlint, lisibilité.
      const shown = [...(!c.ok ? c.problems || [] : []), ...ownWarnings(c).map((w) => ({ ...w, warn: true }))].slice(0, 8)
      if (shown.length) {
        const problems = document.createElement('ul')
        for (const p of shown) {
          const item = document.createElement('li')
          if (p.warn) item.className = 'warn'
          const who = p.id ? names.get(p.id) || p.id : ''
          if (who) item.append(elementLink(p.id, who), ' : ')
          item.append(lintText(p.message))
          problems.append(item)
        }
        const more = (!c.ok ? (c.problems?.length || 0) + (c.more || 0) : 0) + ownWarned(c) - shown.length
        if (more > 0) {
          const item = document.createElement('li')
          item.textContent = T(`and ${more} more`, `et ${more} de plus`)
          problems.append(item)
        }
        li.append(problems)
      }
      list.append(li)
    }
    box.append(list)
    return box
  }

  // Boutons d'action sous la réponse : la table de décision écrite, le fichier exporté.
  function replyActions({ decisionId, exported }) {
    if (!decisionId && !exported) return null
    const row = document.createElement('div')
    row.className = 'chat-actions'
    if (decisionId) {
      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'btn'
      open.textContent = T('Open the table', 'Ouvrir la table')
      open.title = T('Open the decision table written by the co-pilot', 'Ouvrir la table de décision écrite par le Co-pilote')
      open.addEventListener('click', () => window.dispatchEvent(new CustomEvent(OPEN_DECISION_EVENT, { detail: { decisionId } })))
      row.append(open)
    }
    if (exported) {
      const get = document.createElement('button')
      get.type = 'button'
      get.className = 'btn primary'
      get.textContent = T(`Download ${exported.filename}`, `Télécharger ${exported.filename}`)
      get.title = T('The file is downloaded only when you click.', 'Le fichier ne se télécharge que si vous cliquez.')
      get.addEventListener('click', () => exported.download())
      row.append(get)
    }
    return row
  }

  function traceLine({ model, started, text, attachments }) {
    const line = document.createElement('div')
    line.className = 'chat-trace'
    const seconds = Math.max(1, Math.round((Date.now() - started) / 1000))
    const when = new Date(started).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB', { dateStyle: 'short', timeStyle: 'short' })
    const source = [T(`message of ${num(text.length)} characters`, `message de ${num(text.length)} caractères`)]
    if (attachments.length) source.push(attachments.map((a) => a.name).join(', '))
    line.textContent = [model.providerLabel, model.label, T(`${seconds} s`, `${seconds} s`), when].filter(Boolean).join(' · ')
    const src = document.createElement('div')
    src.textContent = T('Source: ', 'Source : ') + source.join(T(', files: ', ', fichiers : '))
    line.append(src)
    return line
  }

  // Relance : le modèle se choisit au moment de relancer, la nouvelle réponse porte « Relance ».
  function retryRow({ userMsg, text, attachments, label }) {
    const row = document.createElement('div')
    row.className = 'chat-retry-row'
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'btn chat-retry'
    button.textContent = T('Retry with', 'Relancer avec')
    button.title = T(
      'Puts the diagram back as it was before this reply, then sends the same request again, to the model chosen next to this button.',
      "Remet le diagramme dans l'état d'avant cette réponse, puis renvoie la même demande, au modèle choisi à côté de ce bouton.",
    )
    const pick = document.createElement('select')
    pick.className = 'chat-retry-model'
    pick.setAttribute('aria-label', T('Model for the retry', 'Modèle de la relance'))
    for (const m of models) {
      const option = document.createElement('option')
      option.value = m.id
      option.textContent = m.providerLabel && models.some((o) => o.providerLabel !== m.providerLabel) ? `${m.label} (${m.providerLabel})` : m.label
      pick.append(option)
    }
    pick.value = currentId
    pick.hidden = models.length < 2
    if (pick.hidden) button.textContent = T('Retry from the same source', 'Relancer depuis la même source')
    button.addEventListener('click', async () => {
      if (controller) return
      const undone = await undoAiRound()
      if (undone === 'cancelled') return
      // L'échange relancé quitte le fil : la nouvelle réponse le remplace.
      while (userMsg.nextSibling) userMsg.nextSibling.remove()
      userMsg.remove()
      const chosen = pick.hidden ? '' : pick.value
      send(text, attachments, { rewind: true, label, modelId: chosen && chosen !== currentId ? chosen : '' })
    })
    row.append(button, pick)
    return row
  }

  // Version docker : le serveur fait la boucle et renvoie un flux SSE.
  async function sendServer({ conn, model, text, attachments, handle, signal, assist, rewind }) {
    const body = { conversationId: conversation?.id, tabId: bridge.tabId, text, lang, assist, ...(rewind ? { rewind: true } : {}), ...(attachments.length ? { attachments } : {}) }
    if (conn) body.custom = conn
    else body.model = model.id
    // Type propre au chat : le serveur le lit avec une limite assez grande pour les pièces jointes.
    const res = await fetch(chatUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.bpmn-chat+json' },
      body: JSON.stringify(body),
      signal,
    })
    if (res.status === 413) throw new Error(T('the attached files are too large for the server', 'les fichiers joints sont trop volumineux pour le serveur'))
    // 429 (trop de requêtes) ou 503 (trop de conversations en cours) : le message du serveur.
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || T(`the server answered ${res.status}`, `le serveur a répondu ${res.status}`))
    // Flux SSE : des blocs « data: {json} » séparés par une ligne vide. Les blocs qui commencent
    // par « : » sont le signal de vie du serveur, sans contenu.
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    const opened = Date.now()
    let buffer = ''
    let finished = false // « done » ou « error » reçu : le serveur a fermé le tour lui-même
    for (;;) {
      let chunk
      try {
        chunk = await reader.read()
      } catch (err) {
        if (signal.aborted) throw err
        throw streamCut(opened)
      }
      if (chunk.done) break
      buffer += chunk.value
      let cut
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        if (block.startsWith(':')) continue
        const data = block.replace(/^data: /, '')
        let event
        try {
          event = JSON.parse(data)
        } catch (err) {
          console.warn('[chat] événement illisible :', data, err)
          continue
        }
        if (event.type === 'done' || event.type === 'error') finished = true
        handle(event)
      }
    }
    if (!finished && !signal.aborted) throw streamCut(opened)
  }

  // Connexion au serveur coupée en plein tour : un message qui dit quand et pourquoi, plutôt que
  // « network error ».
  function streamCut(opened) {
    const s = Math.round((Date.now() - opened) / 1000)
    const after = s < 120 ? `${s} s` : `${Math.round(s / 60)} min`
    const err = new Error(T(
      `Connection to the server cut after ${after}, reply incomplete (proxy or server stop). If the model is slow, choose a lighter one.`,
      `Connexion au serveur coupée après ${after}, réponse incomplète (proxy ou arrêt du serveur). Si le modèle est lent, choisissez-en un plus léger.`,
    ))
    err.streamCut = true
    return err
  }

  // Version en ligne : la boucle tourne ici, les outils agissent sur cette page.
  async function sendLocal({ conn, model, text, attachments, handle, signal, assist, rewind }) {
    const engine = await loadEngine()
    const kind = kindOf(model)
    if (!conversation || conversation.kind !== kind || !conversation.messages) conversation = { kind, messages: [] }
    const conv = conversation
    if (rewind) engine.rewindTurn(conv)
    const common = {
      model: conn.model,
      conv,
      text,
      attachments,
      toolSet: engine.toolSet,
      executeTool: async (name, args) => {
        const tool = tools[name]
        if (!tool) throw new Error(`Unknown tool: ${name}`)
        await guardTool(tools, name, args)
        return tool(args)
      },
      emit: handle,
      signal,
      log: (...args) => console.warn(...args),
      lang,
      assist,
    }
    if (conn.format === 'anthropic') {
      // Le SDK 1.12 enverrait la clé dans « Authorization: Bearer », que l'API refuse
      // dans certains cas (« x-api-key header is required ») : on la passe en x-api-key.
      const client = new engine.Anthropic({ apiKey: null, authToken: null, baseURL: conn.baseUrl, dangerouslyAllowBrowser: true, ...(conn.apiKey ? { defaultHeaders: { 'x-api-key': conn.apiKey } } : {}) })
      await engine.runAnthropicTurn({ ...common, client, APIError: engine.Anthropic.APIError })
    } else {
      const client = new engine.OpenAICompatClient({ baseUrl: conn.baseUrl, apiKey: conn.apiKey })
      await engine.runOpenAITurn({ ...common, client, providerId: conn.provider })
    }
  }
}

// Chargé au premier message seulement : le SDK et zod ne pèsent rien avant.
let enginePromise = null
function loadEngine() {
  enginePromise ??= Promise.all([
    import('@anthropic-ai/sdk'),
    import('zod/v4'),
    import('./ai/chat-loop.js'),
    import('./ai/openai-compat.js'),
  ]).then(([{ default: Anthropic }, z, loop, { OpenAICompatClient }]) => ({
    Anthropic,
    OpenAICompatClient,
    runAnthropicTurn: loop.runAnthropicTurn,
    runOpenAITurn: loop.runOpenAITurn,
    rewindTurn: loop.rewindTurn,
    toolSet: loop.createToolSet(z),
  }))
  enginePromise.catch(() => (enginePromise = null))
  return enginePromise
}
