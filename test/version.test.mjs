import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

// Le serveur MCP annonce la version de mcp/package.json aux clients et aux annuaires :
// elle doit suivre celle de l'application à chaque release.
test('the MCP server version matches the application version', () => {
  const app = read('../package.json').version
  assert.equal(read('../mcp/package.json').version, app, 'set "version" in mcp/package.json')
  const lock = read('../mcp/package-lock.json')
  assert.equal(lock.version, app, 'run npm install in mcp/ to update mcp/package-lock.json')
  assert.equal(lock.packages[''].version, app, 'run npm install in mcp/ to update mcp/package-lock.json')
})

// Les deux fichiers compose prêts à l'emploi tirent les images de la version en cours.
test('the compose files use the images of the application version', () => {
  const app = read('../package.json').version
  for (const file of ['../docker-compose.image.yml', '../docker-compose.headless.yml']) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    const tags = [...text.matchAll(/ghcr\.io\/leylines-prism\/bpmn-pilot[a-z-]*:([^\s]+)/g)].map((m) => m[1])
    assert.ok(tags.length >= 2, `${file}: no image found`)
    for (const tag of tags) assert.equal(tag, app, `${file}: image tag ${tag} instead of ${app}`)
  }
})

// Le relais local de la version en ligne (paquet npm et extension Claude Desktop) porte aussi
// la version de l'application.
test('the local relay version matches the application version', () => {
  assert.equal(read('../relay/package.json').version, read('../package.json').version, 'set "version" in relay/package.json')
})

// npx lance le relais à une version fixée, celle de l'application : partout où le dépôt donne la
// commande (plugin Claude Code, README), un agent installe exactement le paquet de cette release.
test('every npx command for the local relay pins the application version', () => {
  const app = read('../package.json').version
  const files = [
    '../.claude-plugin/marketplace.json',
    '../README.md',
    '../README.fr.md',
    '../relay/README.md',
    '../mcp/README.md',
    '../mcp/README.fr.md',
  ]
  let seen = 0
  for (const file of files) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    for (const m of text.matchAll(/npx -y bpmn-pilot-mcp(@[^\s`"]*)?|"-y", "bpmn-pilot-mcp(@[^"]*)?"/g)) {
      seen++
      assert.equal(m[1] ?? m[2], `@${app}`, `${file}: "${m[0]}" must pin bpmn-pilot-mcp@${app}`)
    }
  }
  assert.ok(seen >= 7, 'npx commands for bpmn-pilot-mcp not found')
  // La fenêtre « Connecter un agent » lit la version dans relay/package.json.
  const connect = readFileSync(new URL('../src/mcp-connect-local.js', import.meta.url), 'utf8')
  assert.match(connect, /bpmn-pilot-mcp@\$\{RELAY_VERSION\}/)
  assert.match(connect, /import \{ version as RELAY_VERSION \} from '\.\.\/relay\/package\.json'/)
})
