import test from 'node:test'
import assert from 'node:assert/strict'
import { fileContent } from '../src/ai/file-result.js'

test('the text part of a file result is compact JSON', () => {
  const content = fileContent({ file: { name: 'a.bpmn', mimeType: 'application/xml', text: '<x/>' }, saved: true, note: 'ok' })
  const text = content.at(-1).text
  assert.ok(!text.includes('\n'), 'no line breaks or indentation')
  assert.deepEqual(JSON.parse(text), { saved: true, note: 'ok', fileName: 'a.bpmn' })
})
