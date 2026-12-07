// Poids des outils MCP dans le contexte de l'agent : ce que tools/list et les instructions
// du serveur lui envoient, mesuré sur le vrai serveur (mcp/mcp-server.js). Le client
// relit ces descriptions à chaque échange : chaque phrase de trop se paie sans fin.
// Plafond fixé après l'allègement de novembre 2026 (16 260 jetons avant, 14 020 après) :
// un ajout qui le dépasse raccourcit d'abord ailleurs, ou relève le plafond en connaissance de cause.
// Relevé à 14 500 pour save_version et list_versions (versions nommées), décrits au plus court.
// Relevé à 14 650 pour get_share_link (environ 150 jetons), au-dessus des versions nommées, le 2026-11-29.
// Relevé à 14 750 pour trois règles de modélisation (test de suppression, plus de 50 éléments par niveau,
// couleur sur un ou deux éléments) et les nouveaux avertissements de lisibilité, le 2026-11-29.
// Relevé à 14 890 pour les bonnes pratiques de modélisation (une question par passerelle, issues
// négatives sous la ligne, règles métier en DMN, politiques DMN que Camunda exécute, flux vers la
// gauche, readableIds, newId de update_elements), le 2026-11-29 : le guide complet reste dans le prompt apply_modeling_practices.
// Relevé à 15 000 pour la règle contre les consignes cachées dans les diagrammes et les fichiers (injection de prompt),
// le 2026-11-30 : la version détaillée reste dans le prompt du Co-pilote (src/ai/chat-loop.js), qui n'est pas compté ici.
// Relevé à 15 850 pour les descriptions des outils réécrites après la notation Glama (quand utiliser chaque outil
// face à ses voisins, préconditions du journal d'événements, écrasement des valeurs existantes, ids inconnus),
// le 2026-11-30 : les mentions « Read-only » redondantes avec readOnlyHint ont été retirées pour compenser.
// Relevé à 16 300 pour baseRevision, paramètre facultatif ajouté à chaque outil qui écrit (garde de cohérence,
// environ 480 jetons), le 2026-12-07.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildMcpServer } from '../mcp/mcp-server.js'
import { buildTools, INSTRUCTIONS } from '../src/ai/tools.js'
import { buildPrompts } from '../src/ai/prompts.js'

const require = createRequire(new URL('../mcp/package.json', import.meta.url))
const { Client } = await import(require.resolve('@modelcontextprotocol/sdk/client/index.js'))
const { InMemoryTransport } = await import(require.resolve('@modelcontextprotocol/sdk/inMemory.js'))
const z = await import(require.resolve('zod/v4'))

// Environ 3,6 caractères par jeton pour ce texte anglais et ce JSON.
const CHARS_PER_TOKEN = 3.6
export const CEILING_TOKENS = 16300

export async function measure() {
  const server = buildMcpServer({ bridge: { noteMcpCall() {}, call: async () => ({}) }, tools: buildTools(z), prompts: buildPrompts(z), version: '0', log: () => {} })
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'weight', version: '0' })
  await Promise.all([server.connect(a), client.connect(b)])
  const { tools } = await client.listTools()
  await client.close()
  const toolChars = JSON.stringify(tools).length
  const instructionChars = INSTRUCTIONS.length
  const byTool = tools.map((t) => [t.name, JSON.stringify(t).length]).sort((x, y) => y[1] - x[1])
  return { tools: tools.length, toolChars, instructionChars, tokens: Math.round((toolChars + instructionChars) / CHARS_PER_TOKEN), byTool }
}

test('the tool list and the server instructions stay under their ceiling', async () => {
  const m = await measure()
  console.log(`# ${m.tools} tools: ${m.toolChars} characters, instructions ${m.instructionChars}, about ${m.tokens} tokens (ceiling ${CEILING_TOKENS})`)
  assert.ok(m.tokens <= CEILING_TOKENS, `${m.tokens} tokens > ${CEILING_TOKENS}. Heaviest: ${m.byTool.slice(0, 5).map((t) => t.join(' ')).join(', ')}`)
})
