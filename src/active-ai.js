// Source du Co-pilote IA : une clé API (modèle appelé par la page, ou modèles du serveur) ou un
// agent MCP (l'assistant de l'utilisateur, qui appelle les outils de l'éditeur). Une seule agit
// à la fois : le panneau du co-pilote la choisit, le navigateur retient ce choix. Avec l'agent,
// la discussion du panneau est coupée ; avec la clé API, les appels de l'agent sont refusés.

import { T } from './i18n/lang.js'

const KEY = 'bpmn-editor-active-ai'
export const ACTIVE_AI_EVENT = 'bpmn-active-ai'
const VALUES = ['copilot', 'agent']

let fallback = 'copilot'
let current = null

function read() {
  try {
    const value = localStorage.getItem(KEY)
    return VALUES.includes(value) ? value : null
  } catch {
    return null
  }
}

export function getActiveAi() {
  return current || read() || fallback
}

export function setActiveAi(value) {
  if (!VALUES.includes(value) || value === getActiveAi()) return
  current = value
  try { localStorage.setItem(KEY, value) } catch { /* stockage indisponible : le choix vaut pour cette page */ }
  apply()
  window.dispatchEvent(new CustomEvent(ACTIVE_AI_EVENT, { detail: value }))
}

function apply() {
  const value = getActiveAi()
  document.documentElement.classList.toggle('ai-agent', value === 'agent')
  document.documentElement.classList.toggle('ai-copilot', value === 'copilot')
  for (const button of document.querySelectorAll('.ai-source [data-ai]')) {
    button.setAttribute('aria-checked', String(button.dataset.ai === value))
  }
}

// Message renvoyé à un agent MCP quand le Co-pilote est l'IA active.
export const agentRefusal = () => T(
  'In this BPMN Pilot tab, the AI co-pilot works with an API key, so MCP agents are turned off. Ask the user to open the AI co-pilot panel and pick "MCP agent" as its source, then call again.',
  "Dans cet onglet de BPMN Pilot, le Co-pilote IA travaille par clé API : les agents MCP y sont coupés. Demandez à l'utilisateur d'ouvrir le panneau Co-pilote IA et d'y choisir « Agent MCP » comme source, puis rappelez.")

// Source du Co-pilote IA, choisie dans son panneau (src/chat-panel.js) : clé API ou agent MCP.
// defaultAi : choix sans réglage enregistré ; forced : choix imposé (onglet invisible du mode
// sans écran). Le badge MCP quitte la barre d'outils pour le panneau du co-pilote : un seul
// bouton, Co-pilote IA, pour les deux façons de faire travailler une IA.
export function setupActiveAi({ defaultAi = 'copilot', forced = null } = {}) {
  fallback = defaultAi
  if (forced) current = forced
  apply()
  const badge = document.getElementById('mcp-status')
  const slot = document.getElementById('chat-mcp-slot')
  if (badge && slot) {
    badge.style.marginLeft = ''
    slot.append(badge)
  }
  window.dispatchEvent(new CustomEvent(ACTIVE_AI_EVENT, { detail: getActiveAi() }))
}
