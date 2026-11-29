// Rejoue les cas de evals/cases.json avec un vrai modèle, dans le vrai éditeur, et note
// chaque diagramme (evals/score.mjs). À lancer à la main avant une release : chaque cas
// coûte des appels au modèle.
//
//   ANTHROPIC_API_KEY=… node scripts/eval-copilot.mjs [--model claude-sonnet-5-5] [--case achat-fr] [--no-assist]
//
// Le script lance le serveur MCP (mcp/server.js, avec la clé, côté serveur) et l'éditeur
// (vite), ouvre l'éditeur dans Chromium (Playwright), envoie chaque demande au Co-pilote IA,
// attend la fin de la réponse, lit le diagramme par le serveur MCP (get_shapes) et le note.
// Il écrit evals/results/<date>.json et affiche un tableau. Rien n'est envoyé ailleurs.
// Dépendances : celles du dépôt et de mcp/ (npm ci dans les deux), et Playwright.

import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { scoreDiagram } from '../evals/score.mjs'

const root = new URL('..', import.meta.url).pathname
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null }
const model = arg('model') || 'claude-sonnet-5-5'
const only = arg('case')
const assist = !process.argv.includes('--no-assist')
const MCP_PORT = 3333
const EDITOR_PORT = 5173
const TURN_TIMEOUT = 6 * 60 * 1000

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Set ANTHROPIC_API_KEY: the server-side chat uses it for the evaluation.')
  process.exit(1)
}

const require = createRequire(new URL('../mcp/package.json', import.meta.url))
const { Client } = await import(require.resolve('@modelcontextprotocol/sdk/client/index.js'))
const { StreamableHTTPClientTransport } = await import(require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js'))
const { chromium } = createRequire(import.meta.url)('playwright')

const { cases } = JSON.parse(readFileSync(new URL('../evals/cases.json', import.meta.url), 'utf8'))
const selected = cases.filter((c) => !only || c.id === only)
if (!selected.length) throw new Error(`Unknown case: ${only}`)

const children = []
function start(cmd, args, opts) {
  const child = spawn(cmd, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], ...opts })
  children.push(child)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${cmd} ${args.join(' ')} did not start`)), 60000)
    const onData = (chunk) => {
      if (opts.ready.test(chunk.toString())) { clearTimeout(timer); resolve(child) }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.on('exit', (code) => reject(new Error(`${cmd} exited (${code})`)))
  })
}
const stopAll = () => { for (const c of children) c.kill() }
process.on('exit', stopAll)

await start('node', ['mcp/server.js'], {
  env: { ...process.env, MCP_PORT: String(MCP_PORT), ANTHROPIC_MODELS: `${model}=${model}`, BPMN_EDITOR_ORIGINS: `http://localhost:${EDITOR_PORT}` },
  ready: /prêt sur|ready on/i,
})
await start('npx', ['vite', '--port', String(EDITOR_PORT), '--strictPort'], { env: process.env, ready: /Local:/ })

async function shapesOfOpenTab() {
  const client = new Client({ name: 'eval-copilot', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${MCP_PORT}/mcp`)))
  const result = await client.callTool({ name: 'get_shapes', arguments: {} })
  await client.close()
  return JSON.parse(result.content.find((c) => c.type === 'text').text)
}

const browser = await chromium.launch()
const results = []
for (const c of selected) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  await context.addInitScript((on) => {
    localStorage.setItem('bpmn-editor-ai-settings', JSON.stringify({ assist: on, active: 'server' }))
  }, assist)
  const page = await context.newPage()
  const started = Date.now()
  let entry
  try {
    await page.goto(`http://localhost:${EDITOR_PORT}/`)
    await page.click('#btn-chat')
    await page.fill('#chat-input', c.request)
    await page.click('#chat-send')
    // Fin du tour : la ligne de traçabilité sous la réponse, ou un message d'erreur.
    const end = await page.waitForSelector('.chat-trace, .chat-msg.error', { timeout: TURN_TIMEOUT })
    if (await end.evaluate((el) => el.classList.contains('error'))) throw new Error((await end.textContent()).trim())
    const differences = await page.locator('.chat-review li').count()
    const score = scoreDiagram(await shapesOfOpenTab(), c.expect)
    entry = { id: c.id, passed: score.passed, failed: score.checks.filter((k) => !k.ok), reviewDifferences: differences, seconds: Math.round((Date.now() - started) / 1000) }
  } catch (err) {
    entry = { id: c.id, passed: false, error: err.message, seconds: Math.round((Date.now() - started) / 1000) }
  }
  results.push(entry)
  console.log(`${entry.passed ? 'PASS' : 'FAIL'} ${c.id} (${entry.seconds} s)${entry.error ? ` ${entry.error}` : ''}${entry.failed?.length ? ` missing: ${entry.failed.map((k) => `${k.what} [${k.detail}]`).join('; ')}` : ''}`)
  await context.close()
}
await browser.close()

const passed = results.filter((r) => r.passed).length
console.log(`\n${passed}/${results.length} cases passed with ${model}${assist ? '' : ' (no review or self-correction)'}`)
mkdirSync(new URL('../evals/results/', import.meta.url), { recursive: true })
const file = new URL(`../evals/results/${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`, import.meta.url)
writeFileSync(file, JSON.stringify({ model, assist, passed, total: results.length, results }, null, 2))
console.log(`Written: ${file.pathname}`)
stopAll()
