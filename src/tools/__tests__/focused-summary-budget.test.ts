import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarizeFileContent } from '../../artifact/summarize.js'
import { buildFocusedReadView } from '../focused-read.js'

test('summary-only reads skip unused sections and preserve the original summary and artifact ranges', () => {
  const code = "import { a } from './file'\nexport const hi = '中文'\nexport class Example {\n}\nexport function run() {}"
  const before = summarizeFileContent(code, 'sample.ts')
  assert.equal(before.sections.length, 4)
  const light = summarizeFileContent(code, 'sample.ts', { summaryOnly: true })
  assert.equal(light.summary, before.summary)
  assert.deepEqual(light.sections, [])
  assert.deepEqual(summarizeFileContent(code, 'sample.ts'), before)
  const focus = buildFocusedReadView({ content: code, filePath: 'sample.ts', focus: 'example', maxChars: 7500 })
  assert(focus.content.includes(before.summary))
  assert(focus.matched)
})
