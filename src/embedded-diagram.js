// Images « modifiables » : les exports PNG et SVG portent le fichier .bpmn complet, et
// BPMN Pilot le relit quand on ouvre l'image. L'idée vient de draw.io, qui range son
// diagramme dans ses PNG et SVG ; le rangement ici suit seulement les formats eux-mêmes :
//   - PNG : un bloc iTXt (texte UTF-8 non compressé) de mot-clé « bpmn », placé avant IEND,
//     que les visionneuses ignorent (spécification PNG, 11.3.4.5) ;
//   - SVG : un élément <metadata> (SVG 1.1, 21) qui contient le XML échappé.
// L'image s'affiche comme avant partout ailleurs.

import { crc32, escapeXml } from './zip-write.js'

const KEYWORD = 'bpmn'
const NS = 'https://bpmn.leylines.fr/schema/bpmn-pilot/1.0'

// ── SVG ────────────────────────────────────────────────────────────────────────────────────

export function embedInSvg(svg, xml) {
  const open = svg.match(/<svg\b[^>]*>/)
  if (!open) return svg
  const at = open.index + open[0].length
  const meta = `<metadata><bpmnpilot:diagram xmlns:bpmnpilot="${NS}">${escapeXml(xml)}</bpmnpilot:diagram></metadata>`
  return svg.slice(0, at) + meta + svg.slice(at)
}

export function extractFromSvg(svg) {
  const m = String(svg).match(/<bpmnpilot:diagram\b[^>]*>([\s\S]*?)<\/bpmnpilot:diagram>/)
  if (!m) return null
  return m[1].replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e])
}

// ── PNG ────────────────────────────────────────────────────────────────────────────────────

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0))

function isPng(bytes) {
  return bytes.length > 8 && SIGNATURE.every((b, i) => bytes[i] === b)
}

function u32(bytes, at) {
  return ((bytes[at] << 24) >>> 0) + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3]
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(ascii(type), 4)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

// bytes : Uint8Array du PNG. Rend un nouveau Uint8Array, avec le bloc juste avant IEND.
export function embedInPng(bytes, xml) {
  if (!isPng(bytes)) return bytes
  const text = new TextEncoder().encode(xml)
  // mot-clé, 0, indicateur de compression 0, méthode 0, langue vide, 0, mot-clé traduit vide, 0, texte
  const head = ascii(`${KEYWORD}\0\0\0\0\0`)
  const data = new Uint8Array(head.length + text.length)
  data.set(head)
  data.set(text, head.length)
  const block = chunk('iTXt', data)
  let at = 8
  while (at + 12 <= bytes.length) {
    const length = u32(bytes, at)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    if (type === 'IEND') break
    at += 12 + length
  }
  const out = new Uint8Array(bytes.length + block.length)
  out.set(bytes.subarray(0, at))
  out.set(block, at)
  out.set(bytes.subarray(at), at + block.length)
  return out
}

export function extractFromPng(bytes) {
  if (!isPng(bytes)) return null
  let at = 8
  while (at + 12 <= bytes.length) {
    const length = u32(bytes, at)
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8))
    if (type === 'IEND') break
    if (type === 'iTXt') {
      const data = bytes.subarray(at + 8, at + 8 + length)
      const end = data.indexOf(0)
      if (end > 0 && String.fromCharCode(...data.subarray(0, end)) === KEYWORD && data[end + 1] === 0) {
        // Après le mot-clé : indicateur, méthode, puis langue et mot-clé traduit terminés par 0.
        let p = end + 3
        p = data.indexOf(0, p) + 1
        p = data.indexOf(0, p) + 1
        if (p > 0) return new TextDecoder().decode(data.subarray(p))
      }
    }
    at += 12 + length
  }
  return null
}
