// Serveur MCP commun au serveur de l'image docker (server.js) et au relais local de la version
// en ligne (relay.js) : chaque outil est relayé à l'onglet de l'éditeur par le pont.

import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { fileContent, isFileResult } from '../src/ai/file-result.js'
import { imageCaption, isImageResult } from '../src/ai/image-result.js'
import { INSTRUCTIONS } from '../src/ai/tools.js'

const BASE_REVISION = z.number().optional().describe('Revision last seen')

// tools, prompts : définitions de src/ai (buildTools, buildPrompts). before() : vérification
// faite avant chaque appel (le relais y signale un port déjà pris).
export function buildMcpServer({ bridge, tools, prompts, version, log, before = () => {} }) {
  const server = new McpServer({ name: 'bpmn-pilot', version }, { instructions: INSTRUCTIONS })
  for (const tool of tools) {
    // Les outils qui écrivent acceptent une garde de cohérence facultative (src/revision.js).
    const inputSchema = tool.annotations?.readOnlyHint ? tool.inputSchema : { ...tool.inputSchema, baseRevision: BASE_REVISION }
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema, annotations: tool.annotations },
      async (args) => {
        try {
          before()
          bridge.noteMcpCall()
          const data = await bridge.call(tool.name, args ?? {}, { from: 'mcp' })
          if (isFileResult(data)) return { content: fileContent(data) }
          if (isImageResult(data)) {
            return {
              content: [
                { type: 'image', data: data.image.data, mimeType: data.image.mediaType },
                { type: 'text', text: imageCaption(data.image) },
              ],
            }
          }
          const text = typeof data === 'string' ? data : JSON.stringify(data)
          return { content: [{ type: 'text', text }] }
        } catch (err) {
          log(`[mcp] ${tool.name} : ${err.message}`)
          return { content: [{ type: 'text', text: `Erreur : ${err.message}` }], isError: true }
        }
      },
    )
  }
  for (const prompt of prompts) {
    server.registerPrompt(
      prompt.name,
      { title: prompt.title, description: prompt.description, argsSchema: prompt.argsSchema },
      (args) => ({ messages: [{ role: 'user', content: { type: 'text', text: prompt.text(args ?? {}) } }] }),
    )
  }
  return server
}
