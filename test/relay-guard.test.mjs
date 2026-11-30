// Garde du relais des fournisseurs (mcp/relay-guard.js).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import {
  RelayBlockedError,
  checkRelayUrl,
  classifyAddress,
  createRelayFetch,
  findRelayBlocked,
  isForbiddenAddress,
  relayBlockedMessage,
  relayPolicyFromEnv,
} from '../mcp/relay-guard.js'

const policy = (env = {}) => relayPolicyFromEnv(env)
const blocked = (reason) => (err) => err instanceof RelayBlockedError && err.reason === reason

// Petit serveur HTTP sur 127.0.0.1 : compte les requêtes, garde l'en-tête Host reçu.
async function localServer(handler = (req, res) => res.end(JSON.stringify({ data: [{ id: 'm' }] }))) {
  const hits = []
  const server = createServer((req, res) => {
    hits.push({ url: req.url, host: req.headers.host })
    handler(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: server.address().port, hits, close: () => new Promise((resolve) => server.close(resolve)) }
}

test('link-local and metadata addresses are forbidden in every notation', () => {
  for (const address of [
    '169.254.169.254',
    'fe80::1',
    '[fe80::1%eth0]',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '[::ffff:a9fe:a9fe]',
    '0:0:0:0:0:ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '2002:a9fe:a9fe::1',
    'fd00:ec2::254',
    '0.0.0.0',
    '::',
    '224.0.0.1',
    '255.255.255.255',
    'ff02::1',
    'not an address',
  ]) {
    assert.equal(isForbiddenAddress(address), true, address)
  }
})

test('the machine, private networks and container addresses are internal', () => {
  for (const address of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:7f00:1', '10.1.2.3', '172.17.0.2', '172.31.255.1', '192.168.1.10', '100.101.1.2', 'fd12:3456::1', 'fc00::1', '64:ff9b::a00:1', '2002:c0a8:101::1']) {
    assert.equal(classifyAddress(address), 'internal', address)
  }
  for (const address of ['8.8.8.8', '172.32.0.1', '192.0.3.1', '203.0.114.1', '2606:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(classifyAddress(address), 'public', address)
  }
})

test('special-purpose ranges of the IANA registries are never public', () => {
  // Documentation, bancs d'essai, ancien relais 6to4, attributions de l'IETF, NAT64 local, SRv6.
  for (const address of ['192.0.2.10', '198.51.100.7', '203.0.113.5', '198.19.255.1', '192.88.99.1', '2001:db8::1', '3fff:abc::1', '2001::1', '2001:1ff::1', '64:ff9b:1::a00:1', '5f00::1', '::ffff:203.0.113.5']) {
    assert.equal(classifyAddress(address), 'internal', address)
  }
  assert.equal(classifyAddress('100::1'), 'forbidden')
  assert.throws(() => checkRelayUrl('https://203.0.113.5/v1', policy()), blocked('private'))
  assert.doesNotThrow(() => checkRelayUrl('https://203.0.113.5/v1', policy({ RELAY_ENDPOINTS: '203.0.113.5:443' })))
})

test('RELAY_ENDPOINTS and RELAY_MODE are read from the environment', () => {
  const p = policy({ RELAY_ENDPOINTS: ' Ollama:11434, http://192.168.1.20:8000/v1 ; [::1]:4000,api.mistral.ai', RELAY_MODE: 'Strict' })
  assert.equal(p.strict, true)
  assert.deepEqual([...p.endpoints].sort(), ['192.168.1.20:8000', '[::1]:4000', 'api.mistral.ai:443', 'ollama:11434'])
  assert.equal(policy({}).strict, false)
  assert.equal(policy({}).endpoints.size, 0)
})

test('addresses written as IPs: local and private refused unless declared', () => {
  const open = policy()
  for (const url of ['http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1', 'http://192.168.1.20:11434/v1', 'http://172.18.0.5:11434/v1', 'https://10.0.0.5/v1', 'https://[fd00::5]/v1']) {
    assert.throws(() => checkRelayUrl(url, open), blocked('private'), url)
  }
  const declared = policy({ RELAY_ENDPOINTS: '127.0.0.1:11434,[::1]:11434,192.168.1.20:11434,172.18.0.5:11434' })
  for (const url of ['http://127.0.0.1:11434/v1', 'http://[::1]:11434/v1', 'http://192.168.1.20:11434/v1', 'http://172.18.0.5:11434/v1']) {
    assert.deepEqual(checkRelayUrl(url, declared).listed, true, url)
  }
  // Déclarer un hôte ne vaut pas pour un autre port.
  assert.throws(() => checkRelayUrl('http://127.0.0.1:22/', declared), blocked('private'))
})

test('metadata addresses stay refused even when declared', () => {
  const declared = policy({ RELAY_ENDPOINTS: '169.254.169.254:80,metadata.google.internal:80' })
  assert.throws(() => checkRelayUrl('http://169.254.169.254/latest/meta-data/', declared), blocked('forbidden'))
  assert.throws(() => checkRelayUrl('http://metadata.google.internal/', declared), blocked('forbidden'))
  assert.throws(() => checkRelayUrl('http://metadata.google.internal./', declared), blocked('forbidden'))
  assert.throws(() => checkRelayUrl('http://[::ffff:169.254.169.254]/', declared), blocked('forbidden'))
})

test('HTTPS is required for an address that is not declared', () => {
  assert.throws(() => checkRelayUrl('http://api.example.com/v1', policy()), blocked('http'))
  assert.throws(() => checkRelayUrl('ftp://api.example.com/', policy()), blocked('forbidden'))
  assert.throws(() => checkRelayUrl('https://user:pass@api.example.com/', policy()), blocked('forbidden'))
  assert.equal(checkRelayUrl('https://api.example.com/v1', policy()).listed, false)
  assert.equal(checkRelayUrl('http://ollama:11434/v1', policy({ RELAY_ENDPOINTS: 'ollama:11434' })).listed, true)
})

test('strict mode only reaches the declared addresses', () => {
  const strict = policy({ RELAY_MODE: 'strict', RELAY_ENDPOINTS: 'api.mistral.ai:443,ollama:11434' })
  assert.throws(() => checkRelayUrl('https://api.openai.com/v1', strict), blocked('not-listed'))
  assert.equal(checkRelayUrl('https://api.mistral.ai/v1', strict).listed, true)
  assert.equal(checkRelayUrl('http://ollama:11434/v1', strict).listed, true)
})

test('a name resolving to a private address is refused at connection time', async () => {
  const relayFetch = createRelayFetch({ policy: policy(), resolve: async () => [{ address: '192.168.1.20', family: 4 }] })
  try {
    await assert.rejects(relayFetch('https://llm.example.com/v1/models'), blocked('private'))
  } finally {
    await relayFetch.close()
  }
})

test('a name with a public A record and a private AAAA record is refused', async () => {
  const resolve = async () => [{ address: '8.8.8.8', family: 4 }, { address: 'fd00::5', family: 6 }]
  const relayFetch = createRelayFetch({ policy: policy(), resolve })
  try {
    await assert.rejects(relayFetch('https://dual.example.com/v1/models'), blocked('private'))
  } finally {
    await relayFetch.close()
  }
})

test('a name resolving to a metadata address is refused even when declared', async () => {
  const resolve = async () => [{ address: '169.254.169.254', family: 4 }]
  const relayFetch = createRelayFetch({ policy: policy({ RELAY_ENDPOINTS: 'meta.example.com:80' }), resolve })
  try {
    await assert.rejects(relayFetch('http://meta.example.com/latest/meta-data/'), blocked('forbidden'))
  } finally {
    await relayFetch.close()
  }
})

test('DNS rebinding: the connection goes to the checked address, never to a second answer', async () => {
  // Le DNS répond d'abord une adresse publique (vérifiée et acceptée), puis l'adresse du
  // service interne. Une garde qui résout pour vérifier puis laisse fetch résoudre à nouveau
  // se connecterait au service interne.
  const internal = await localServer()
  const answers = ['8.8.8.8', '127.0.0.1']
  const calls = []
  const resolve = async (name) => {
    calls.push(name)
    return [{ address: answers[Math.min(calls.length - 1, answers.length - 1)], family: 4 }]
  }
  const relayFetch = createRelayFetch({ policy: policy(), resolve })
  try {
    // L'adresse publique est acceptée, mais ne répond pas sur ce port : l'appel échoue (délai ou
    // refus), sans être bloqué par la garde et sans toucher au service interne.
    await assert.rejects(relayFetch(`https://rebind.example.com:${internal.port}/v1/models`, { signal: AbortSignal.timeout(800) }), (err) => !findRelayBlocked(err))
    assert.equal(internal.hits.length, 0)
    assert.equal(calls.length, 1, 'one resolution per connection, the one that was checked')
    // Connexion suivante : le DNS donne maintenant l'adresse interne, refusée à son tour.
    await assert.rejects(relayFetch(`https://rebind.example.com:${internal.port}/v1/models`), blocked('private'))
    assert.equal(internal.hits.length, 0)
  } finally {
    await relayFetch.close()
    await internal.close()
  }
})

test('a declared local endpoint is reached, with its name kept in the Host header', async () => {
  const ollama = await localServer()
  const relayFetch = createRelayFetch({
    policy: policy({ RELAY_ENDPOINTS: `ollama:${ollama.port}` }),
    resolve: async () => [{ address: '127.0.0.1', family: 4 }],
  })
  try {
    const res = await relayFetch(`http://ollama:${ollama.port}/v1/models`, { headers: { Authorization: 'Bearer x' } })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { data: [{ id: 'm' }] })
    assert.deepEqual(ollama.hits, [{ url: '/v1/models', host: `ollama:${ollama.port}` }])
  } finally {
    await relayFetch.close()
    await ollama.close()
  }
})

test('redirects are not followed, whatever their target', async () => {
  for (const target of ['http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1:22/']) {
    const server = await localServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(302, { Location: target })
        return res.end()
      }
      res.end('internal')
    })
    const relayFetch = createRelayFetch({
      policy: policy({ RELAY_ENDPOINTS: `local.test:${server.port}` }),
      resolve: async () => [{ address: '127.0.0.1', family: 4 }],
    })
    try {
      const res = await relayFetch(`http://local.test:${server.port}/v1/models`)
      assert.equal(res.status, 302, target)
      assert.equal(server.hits.length, 1, target)
    } finally {
      await relayFetch.close()
      await server.close()
    }
  }
})

test('the refusal tells the administrator what to set', () => {
  const err = new RelayBlockedError('private', 'ollama:11434')
  assert.match(relayBlockedMessage(err, 'fr'), /RELAY_ENDPOINTS.*ollama:11434|ollama:11434.*RELAY_ENDPOINTS/)
  assert.match(relayBlockedMessage(err, 'en'), /RELAY_ENDPOINTS/)
  assert.match(relayBlockedMessage(new RelayBlockedError('http', 'api.example.com:80'), 'en'), /HTTPS/)
})
