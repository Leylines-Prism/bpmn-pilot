// Plugin Claude Code : la skill est à jour (scripts/build-skill.mjs), elle ne cite que des
// outils et des prompts qui existent, et la marketplace pointe vers le dossier du plugin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import * as z from 'zod'
import { PRACTICES_PATH, SKILL_PATH, practicesText, skillText } from '../scripts/build-skill.mjs'
import { buildTools } from '../src/ai/tools.js'
import { buildPrompts } from '../src/ai/prompts.js'

const root = new URL('..', import.meta.url)

test('the skill file is up to date with the shared prompt texts', () => {
  assert.equal(readFileSync(SKILL_PATH, 'utf8'), skillText(), 'run node scripts/build-skill.mjs')
  assert.equal(readFileSync(PRACTICES_PATH, 'utf8'), practicesText(), 'run node scripts/build-skill.mjs')
})

test('the skill points to its modeling guide, which cites its source', () => {
  assert.match(skillText(), /\]\(modeling-practices\.md\)/)
  assert.match(practicesText(), /Camunda Best Practices[\s\S]*CC BY-SA/)
})

test('the skill names only tools and prompts the MCP server has', () => {
  const known = new Set([...buildTools(z).map((t) => t.name), ...buildPrompts(z).map((p) => p.name)])
  const named = [...(skillText() + practicesText()).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1])
  assert.ok(named.length > 5)
  for (const name of named) assert.ok(known.has(name), name)
})

test('the marketplace lists both plugins, with the skill and one MCP server each', () => {
  const market = JSON.parse(readFileSync(new URL('.claude-plugin/marketplace.json', root), 'utf8'))
  assert.deepEqual(market.plugins.map((p) => p.name), ['bpmn-pilot', 'bpmn-pilot-docker'])
  for (const p of market.plugins) {
    assert.ok(existsSync(new URL(`${p.source}/skills/bpmn-pilot/SKILL.md`, root)), p.name)
    assert.deepEqual(Object.keys(p.mcpServers), ['bpmn-pilot'], p.name)
  }
  const [online, docker] = market.plugins
  // Version du relais fixée, égale à celle de l'application (voir test/version.test.mjs).
  const app = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).version
  assert.deepEqual(online.mcpServers['bpmn-pilot'].args, ['-y', `bpmn-pilot-mcp@${app}`])
  assert.equal(docker.mcpServers['bpmn-pilot'].url, '${user_config.url}')
  assert.equal(docker.userConfig.token.sensitive, true)
})
