import test from 'node:test'
import assert from 'node:assert/strict'
import { stripVTControlCharacters as plain } from 'node:util'
import { makeApp } from './_harness.js'
import type { FrontendSession } from '../frontend-session.js'
import { UIHistory } from '../../ui-history.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tick = () => new Promise(r => setTimeout(r, 10))
const key = (char: string) => ({ name: 'unknown' as const, char, raw: char, ctrl: false, meta: false, shift: false })

for (const cols of [48, 80, 142]) test('exploration keeps a single hint and stable history segments at ' + cols, async t => {
  const { app } = makeApp({ cols, rows: 24 })
  t.after(() => app.dispose())
  app.registerOverlays({})
  app.setCwd('/work/demo')
  await tick()
  const frontend = (app as any).frontend as FrontendSession
  for (let i = 0; i < 35; i++) {
    const tool = i % 2 ? 'read_file' : 'bash'
    app.callbacks.onToolUse(String(i), tool, i % 2 ? { file_path: `/work/demo/src/server/f` + i + '.ts' } : { command: 'grep -n word src/server/a.ts' })
    app.callbacks.onToolResult(String(i), tool, 'item ' + i, false)
    app.callbacks.onTurnComplete({}, i + 1, false)
  }
  app.callbacks.onTextDelta('final answer')
  app.callbacks.onTurnComplete({}, 36, true)
  await tick()
  const lines = plain(app.getScrollbackContent())
  assert.equal(lines.split('/pager').length - 1, 1)
  if (cols >= 80) assert.match(lines, /src\/server/)
  await frontend.showHistory()
  const body = plain(frontend.renderHistory(cols, 24).join('\n'))
  assert.equal(body.split('16 工具').length - 1, 2, body)
  assert.match(body, /3 工具/)
  assert.equal(frontend.handleHistoryKey(key('[')), true)
  await frontend.viewport.settled()
  assert.equal(frontend.viewport.anchor.recordIndex, 32)
  frontend.handleHistoryKey(key('['))
  await frontend.viewport.settled()
  assert.equal(frontend.viewport.anchor.recordIndex, 16)
  frontend.handleHistoryKey(key(']'))
  await frontend.viewport.settled()
  assert.equal(frontend.viewport.anchor.recordIndex, 32)
})

test('partial read and verification failures are visible and navigable without touching the original transcript', async t => {
  const { app } = makeApp({ cols: 80, rows: 24 })
  t.after(() => app.dispose())
  app.registerOverlays({})
  await tick()
  const frontend = (app as any).frontend as FrontendSession
  app.callbacks.onToolUse('a', 'read_file', { file_paths: ['a.ts', 'b.ts'] })
  app.callbacks.onToolResult('a', 'read_file', 'full result', false, undefined, 'Read 1/2 files', {
    read: { total: 2, succeeded: 1, failed: 1, skipped: 0, items: ['full','failed'] },
  })
  app.callbacks.onToolUse('b', 'run_tests', {})
  app.callbacks.onToolResult('b', 'run_tests', 'line 84', true, undefined, undefined,
    { verification: { outcome: 'failed', passed: 11, failed: 1 } })
  app.callbacks.onTurnComplete({}, 1, true, { verificationStatus: 'failed' })
  await tick()
  const lines = plain(app.getScrollbackContent())
  assert.match(lines, /读取 1\/2.*b\.ts/)
  assert.match(lines, /11 项通过.*1 项失败/)
  assert.doesNotMatch(lines, /完成 ·/)
  await frontend.showHistory()
  assert.equal(frontend.handleHistoryKey(key('!')), true)
  await frontend.viewport.settled()
  assert.equal(frontend.viewport.anchor.recordIndex, 1)
  assert.match(plain(frontend.renderHistory(80, 24).join('\n')), /line 84/)
  assert.equal(plain(app.getScrollbackContent()), lines)
})

test('a marked segment stays together across a 64-record disk page and after resize', async t => {
  const { app } = makeApp({ cols: 80, rows: 24 })
  t.after(() => app.dispose())
  app.registerOverlays({})
  await tick()
  const frontend = (app as any).frontend as FrontendSession
  for (let i = 0; i < 61; i++) frontend.record({ kind: 'notice', text: 'old' })
  for (let i = 0; i < 16; i++) {
    frontend.toolUse('t' + i, 'read_file', { file_path: 'r' + i })
    frontend.toolResult('t' + i, 'read_file', 'ok')
  }
  await frontend.showHistory()
  frontend.viewport.selectRecord(70)
  await frontend.viewport.settled()
  for (const width of [80, 48, 142]) {
    await frontend.viewport.prepare(width, 16)
    assert.equal(frontend.viewport.anchor.recordIndex, 61)
    assert.match(plain(frontend.renderHistory(width, 18).join('\n')), /16 工具/)
  }
})

test('summary-only detail is marked and navigation keys remain text in search', async t => {
  const { app } = makeApp({ cols: 80, rows: 24 })
  t.after(() => app.dispose())
  app.registerOverlays({})
  await tick()
  const frontend = (app as any).frontend as FrontendSession
  app.callbacks.onToolUse('t', 'read_file', { file_paths: ['a', 'b'] })
  app.callbacks.onToolResult('t', 'read_file', 'unavailable body', false, undefined, 'Read 1/2 files', {
    read: { total: 2, succeeded: 1, failed: 1, skipped: 0, items: ['full', 'failed'] },
  })
  await frontend.showHistory()
  frontend.handleHistoryKey(key('!'))
  await frontend.viewport.settled()
  assert.match(plain(frontend.renderHistory(80, 24).join('\n')), /仅摘要/)
  frontend.handleHistoryKey(key('/'))
  for (const c of '![]') frontend.handleHistoryKey(key(c))
  assert.equal(frontend.viewport.searchState.query, '![]')
})

test('reopened history locates attention, session boundaries invalidate previous locations', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'history-index-')), 'history.jsonl')
  const h = await UIHistory.open(path)
  h.append({ kind: 'tool', name: 'read_file', text: 'x', partial: true })
  for (let i = 0; i < 200; i++) h.append({ kind: 'assistant', text: 'answer' })
  const recovered = await UIHistory.open(path)
  assert.equal(recovered.latestAttention, 0)
  recovered.append({ kind: 'boundary', text: 'static notice' })
  assert.equal(recovered.latestAttention, 0)
  recovered.append({ kind: 'boundary', boundary: 'resume', text: 'new' })
  assert.equal(recovered.latestAttention, undefined)
})
