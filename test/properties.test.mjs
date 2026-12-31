// Tests par propriétés (fast-check) des gardes du serveur MCP : noms de fichiers, identifiants
// de diagrammes et adresses refusées au relais. fast-check génère des centaines d'entrées au
// hasard, réduit tout contre-exemple au plus simple et affiche la graine pour le rejouer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BlockList } from 'node:net'
import { join, relative, isAbsolute, sep } from 'node:path'
import * as fc from 'fast-check'
import { safeBaseName } from '../mcp/files.js'
import { DiagramStore } from '../mcp/diagrams.js'
import { classifyAddress, isForbiddenAddress } from '../mcp/relay-guard.js'

const RUNS = { numRuns: 2000 }
const DIR = join('srv', 'data')

// Le fichier « name.ext » reste directement dans DIR.
function staysInDir(name, ext) {
  const rel = relative(DIR, join(DIR, `${name}.${ext}`))
  return rel !== '' && !isAbsolute(rel) && !rel.startsWith('..') && !rel.includes(sep)
}

// Texte qui mêle caractères piégés et Unicode quelconque.
const nastyText = fc.oneof(
  fc.string({ unit: 'binary' }),
  fc.array(
    fc.oneof(
      fc.constantFrom('.', '..', '/', '\\', ':', '*', '?', '"', '<', '>', '|', ' ', '-', '\u0000', '\u001f', '\u007f', '\u0085', 'é', '́', '😀', 'con', 'NUL', 'com1', 'LPT¹'),
      fc.string({ unit: 'grapheme' }),
    ),
    { maxLength: 80 },
  ).map((parts) => parts.join('')),
)

test('safeBaseName always gives a safe, visible file name', () => {
  fc.assert(
    fc.property(nastyText, (input) => {
      const name = safeBaseName(input)
      assert.ok(name.length > 0)
      assert.doesNotMatch(name, /[\u0000-\u001f\u007f-\u009f<>:"/\\|?*]/)
      assert.doesNotMatch(name, /^[.\s-]/, 'no hidden file, no leading dash')
      assert.doesNotMatch(name, /[.\s]$/, 'no trailing dot or space')
      assert.doesNotMatch(name.split('.')[0].trim(), /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i)
      // Le nom le plus long que le serveur écrit tient dans les 255 octets des systèmes de fichiers.
      assert.ok(Buffer.byteLength(`${name} (999).bpmn`) <= 255)
      assert.ok(staysInDir(name, 'bpmn'))
    }),
    RUNS,
  )
})

test('safeBaseName ignores values that are not strings', () => {
  fc.assert(
    fc.property(fc.anything().filter((v) => typeof v !== 'string'), (value) => {
      assert.equal(safeBaseName(value), 'diagram')
    }),
  )
})

test('validId accepts only ids that stay in the folder', () => {
  fc.assert(
    fc.property(fc.oneof(nastyText, fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,63}$/)), (id) => {
      if (!DiagramStore.validId(id)) return
      assert.match(id, /^[a-z0-9-]+$/)
      assert.ok(id.length <= 64)
      assert.ok(staysInDir(id, 'bpmn'))
    }),
    RUNS,
  )
})

test('validId accepts every id the server can create', () => {
  fc.assert(
    fc.property(fc.uuid(), (id) => {
      assert.equal(DiagramStore.validId(id), true)
    }),
  )
})

// Listes de référence, tenues par Node, des adresses que le relais refuse toujours (forbidden)
// ou seulement quand elles ne sont pas déclarées (internal). Chaque plage IPv4 vaut aussi dans
// ses écritures IPv6 : ::ffff:a.b.c.d, ::a.b.c.d, NAT64 64:ff9b::a.b.c.d et 6to4 2002:abcd:efgh::.
const FORBIDDEN_V4 = [['0.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]]
const INTERNAL_V4 = [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['192.0.0.0', 24], ['198.18.0.0', 15]]
function referenceList(v4Ranges, v6Ranges) {
  const list = new BlockList()
  for (const [net, bits] of v4Ranges) {
    const [a, b, c, d] = net.split('.').map(Number)
    const hex = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
    list.addSubnet(net, bits, 'ipv4')
    list.addSubnet(`::ffff:${hex}`, 96 + bits, 'ipv6')
    list.addSubnet(`::${hex}`, 96 + bits, 'ipv6')
    list.addSubnet(`64:ff9b::${hex}`, 96 + bits, 'ipv6')
    list.addSubnet(`2002:${hex}::`, 16 + bits, 'ipv6')
  }
  for (const [net, bits] of v6Ranges) list.addSubnet(net, bits, 'ipv6')
  return list
}
const forbiddenList = referenceList(FORBIDDEN_V4, [['fe80::', 10], ['ff00::', 8], ['fd00:ec2::254', 128]])
const internalList = referenceList(INTERNAL_V4, [['fc00::', 7], ['fec0::', 10]])
const loopbackV6 = new BlockList()
loopbackV6.addAddress('::1', 'ipv6')
function referenceClass(ip, family) {
  if (family === 'ipv6' && loopbackV6.check(ip, 'ipv6')) return 'internal' // ::1, avant ::0.0.0.0/104
  if (forbiddenList.check(ip, family)) return 'forbidden'
  return internalList.check(ip, family) ? 'internal' : 'public'
}

const privateV4 = fc.constantFrom('127', '10', '172.20', '192.168', '100.100', '169.254', '0', '224', '198.19')
  .chain((prefix) => fc.array(fc.nat(255), { minLength: 4 - prefix.split('.').length, maxLength: 4 - prefix.split('.').length }).map((rest) => [prefix, ...rest].join('.')))
const anyV4 = fc.oneof(fc.ipV4(), privateV4)

test('classifyAddress matches the reference lists for any IPv4 address', () => {
  fc.assert(
    fc.property(anyV4, (ip) => {
      assert.equal(classifyAddress(ip), referenceClass(ip, 'ipv4'), ip)
      assert.equal(isForbiddenAddress(ip), referenceClass(ip, 'ipv4') === 'forbidden', ip)
    }),
    RUNS,
  )
})

test('classifyAddress matches the reference lists for any IPv6 address', () => {
  const special = fc
    .tuple(fc.constantFrom(0xfe80, 0xfebf, 0xfc00, 0xfd12, 0xff02, 0xfec0, 0x2002), fc.array(fc.nat(0xffff), { minLength: 7, maxLength: 7 }))
    .map(([first, rest]) => [first, ...rest].map((g) => g.toString(16)).join(':'))
  fc.assert(
    fc.property(fc.oneof(fc.ipV6(), special), (ip) => {
      assert.equal(classifyAddress(ip), referenceClass(ip, 'ipv6'), ip)
    }),
    RUNS,
  )
})

test('isForbiddenAddress gives the same answer in every notation of an IPv4 address', () => {
  fc.assert(
    fc.property(anyV4, fc.boolean(), (ip, upper) => {
      const [a, b, c, d] = ip.split('.').map(Number)
      const hex = `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
      const expected = classifyAddress(ip)
      const forms = [`::ffff:${ip}`, `::ffff:${hex}`, `[::ffff:${hex}]`, `0:0:0:0:0:ffff:${hex}`, `64:ff9b::${hex}`, `64:ff9b::${ip}`, `2002:${hex}::1`]
      // ::a.b.c.d : sauf ::0.0.0.0 (« :: ») et ::0.0.0.1 (« ::1 »), qui ont leur propre sens en IPv6.
      if (a !== 0) forms.push(`::${ip}`)
      for (let form of forms) {
        if (upper) form = form.toUpperCase()
        assert.equal(classifyAddress(form), expected, form)
      }
    }),
    RUNS,
  )
})
