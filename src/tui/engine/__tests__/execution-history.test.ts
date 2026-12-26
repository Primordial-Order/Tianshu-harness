import test from 'node:test'
import assert from 'node:assert/strict'
import { stripVTControlCharacters as plain } from 'node:util'
import type { WriteStream } from 'node:tty'
import { makeApp, MockOut } from './_harness.js'
import { ConversationViewport } from '../conversation-viewport.js'
import { FrontendSession } from '../frontend-session.js'
import { UIHistory } from '../../ui-history.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { readHistorySource } from '../../history-source.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const tick = () => new Promise(r => setTimeout(r, 10))
const key = (char: string) => ({ name: 'unknown' as const, char, raw: char, ctrl: false, meta: false, shift: false })

for (const renderer of ['classic', 'fullscreen'] as const) for (const cols of [48, 80, 142]) test(renderer + ' exploration keeps a single hint and stable history segments at ' + cols, async t => {
  const { app } = makeApp({ cols, rows: 24, renderer })
  t.after(() => app.dispose())
  app.registerOverlays({})
  app.setCwd('/work/demo')
  await tick()
  const frontend = (app as any).frontend as FrontendSession
  await frontend.ready
  if (renderer === 'fullscreen') { frontend.startFullscreen(false); (app as any).overlay.setBorrowed(true) }
  assert.equal(frontend.isFullscreen, renderer === 'fullscreen')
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

for (const renderer of ['classic', 'fullscreen'] as const) for (const batch of [5, 35]) {
  test(`${renderer} splits 35 parallel reads at tool boundaries even in reversed batches of ${batch}`, async t => {
    const { app } = makeApp({ renderer, cols: 80 })
    t.after(() => app.dispose())
    const front = (app as any).frontend as FrontendSession
    await front.ready
    await app.setUIHistorySession(join(mkdtempSync(join(tmpdir(), 'parallel-groups-')), 'history.jsonl'))
    if (renderer === 'fullscreen') front.startFullscreen(false)
    assert.equal(front.isFullscreen, renderer === 'fullscreen')
    for (let start = 0; start < 35; start += batch) {
      const ids = Array.from({ length: batch }, (_, i) => String(i + start))
      for (const id of ids) app.callbacks.onToolUse(id, 'read_file', { file_path: 'src/visit' + id + '.ts' })
      for (const id of ids.reverse()) app.callbacks.onToolResult(id, 'read_file', 'body ' + id, false)
      app.callbacks.onTurnComplete({}, start / batch + 1, false)
      await tick()
    }
    app.callbacks.onTextDelta('已读完这批文件。')
    app.callbacks.onTurnComplete({}, 9, true)
    await tick()
    await front.showHistory()
    const scroll = plain(app.getScrollbackContent())
    const screen = plain(front.renderHistory(80, 24).join('\n'))
    for (const body of [screen, scroll]) {
      assert.deepEqual([...body.matchAll(/已读 (\d+) 个文件/g)].map(m => Number(m[1])), [16, 16, 3], body)
      assert.match(body, /visit0\.ts[^]*visit16\.ts[^]*visit32\.ts/)
    }
    assert.equal(scroll.match(/[✓+] 已读 /g)?.length, 3, 'all settled groups use the same success marker')
    const records = (await front.history.page(0, 40)).filter(item => item.kind === 'tool')
    assert.deepEqual(records.map(item => Number(item.toolId)), Array.from({ length: 35 }, (_, i) => i))
    assert.deepEqual(records.flatMap((item, index) => item.segmentStart ? [index] : []), [0, 16, 32])
    const latest = (app as any).toolGroupController.takeLatestToolDetail()
    assert.deepEqual(latest?.group.readGroups.flatMap((g: any) => g.entries.map((e: any) => e.id)), ['32', '33', '34'])
    assert.equal((app as any).toolGroupController.takeLatestToolDetail(), null)
  })
}

function liveHistory() {
  const out = new MockOut(80, 24)
  return new FrontendSession(out as unknown as WriteStream, () => ({ cols: 80, rows: 24 }), () => {}, () => {})
}

test('opening full history waits for a slow live page and realigns the entire tool batch', async t => {
  const front = liveHistory()
  await front.ready
  front.startFullscreen(false)
  t.after(() => front.stopFullscreen())
  for (let i = 0; i < 35; i++) front.toolUse(String(i), 'read_file', { file_path: 'src/visit' + i + '.ts' })
  for (let i = 34; i >= 0; i--) front.toolResult(String(i), 'read_file', 'body ' + i)
  front.record({ kind: 'notice', text: 'TURN COMPLETE' })

  let begin!: () => void, resume!: () => void, reads = 0
  const started = new Promise<void>(resolve => { begin = resolve })
  const paused = new Promise<void>(resolve => { resume = resolve })
  const page = front.history.page.bind(front.history)
  front.history.page = async (...args) => {
    const result = await page(...args)
    if (++reads === 1) { begin(); await paused }
    return result
  }
  front.viewport.render(80, 1)
  await started
  const opening = front.showHistory()
  await new Promise<void>(resolve => setImmediate(resolve))
  const inFlight = reads
  resume()
  await opening
  await front.viewport.settled()
  const screen = plain(front.renderHistory(80, 24).join('\n'))
  assert.deepEqual([...screen.matchAll(/已读 (\d+) 个文件/g)].map(m => Number(m[1])), [16, 16, 3], screen)
  assert.match(screen, /TURN COMPLETE/)
  assert.equal(inFlight, 1, 'opening history must share the existing page read')
  assert.equal(front.history.count, 36)
})

test('a one-line live tail expands to the full history height when following the end', async t => {
  const front = liveHistory()
  await front.ready
  front.startFullscreen(false)
  t.after(() => front.stopFullscreen())
  for (let i = 0; i < 35; i++) {
    front.toolUse(String(i), 'read_file', { file_path: 'src/visit' + i + '.ts' })
    front.toolResult(String(i), 'read_file', 'body')
  }
  front.record({ kind: 'notice', text: 'TURN COMPLETE' })
  await front.viewport.prepare(80, 1)
  assert.equal(front.viewport.anchor.recordIndex, 35)
  await front.showHistory()
  const screen = plain(front.renderHistory(80, 24).join('\n'))
  assert.deepEqual([...screen.matchAll(/已读 (\d+) 个文件/g)].map(m => Number(m[1])), [16, 16, 3], screen)
  assert.match(screen, /TURN COMPLETE/)
})

test('opening full history preserves an explicit reading anchor and still counts new arrivals', async t => {
  const front = liveHistory()
  await front.ready
  front.startFullscreen(false)
  t.after(() => front.stopFullscreen())
  for (let i = 0; i < 50; i++) front.record({ kind: 'assistant', text: 'Line ' + i })
  await front.viewport.prepare(80, 10)
  front.viewport.selectRecord(4)
  await front.viewport.settled()
  await front.showHistory()
  front.record({ kind: 'assistant', text: 'arrived while reading' })
  assert.equal(front.viewport.anchor.recordIndex, 4)
  assert.equal(front.viewport.newRecords, 1)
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
  await frontend.ready
  const path = join(mkdtempSync(join(tmpdir(), 'history-segments-')), 'history.jsonl')
  await frontend.setSession(path)
  for (let i = 0; i < 61; i++) frontend.record({ kind: 'notice', text: 'old' })
  for (let i = 0; i < 35; i++) {
    frontend.toolUse('t' + i, 'read_file', { file_path: 'r' + i })
    frontend.toolResult('t' + i, 'read_file', 'ok')
  }
  const reopened = await UIHistory.open(path)
  const rows = await reopened.page(61, 35)
  assert.deepEqual(rows.flatMap((row, index) => row.segmentStart ? [index] : []), [0, 16, 32])
  assert.equal(rows[3]?.segmentStart, false, 'the first record on disk page 2 continues the previous group')
  await frontend.showHistory()
  frontend.viewport.selectRecord(70)
  await frontend.viewport.settled()
  for (const width of [80, 48, 142]) {
    await frontend.viewport.prepare(width, 16)
    assert.equal(frontend.viewport.anchor.recordIndex, 61)
    assert.match(plain(frontend.renderHistory(width, 18).join('\n')), /已读 16 个文件/)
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


for (const renderer of ['classic', 'fullscreen'] as const) test(renderer + ' keeps a safe per-file reason through projection and expansion', async t => {
  const { app } = makeApp({ renderer })
  t.after(() => app.dispose())
  app.registerOverlays({})
  const frontend = (app as any).frontend as FrontendSession
  await frontend.ready
  if (renderer === 'fullscreen') frontend.startFullscreen(false)
  assert.equal(frontend.isFullscreen, renderer === 'fullscreen')
  app.callbacks.onToolUse('r', 'read_file', { file_paths: ['a.ts', 'b.ts'] })
  app.callbacks.onToolResult('r', 'read_file', 'not-for-history', false, undefined, 'Read 1/2 files', {
    read: { total: 2, succeeded: 1, failed: 1, skipped: 0, items: ['full', 'failed'] },
    readDiagnostics: [{ index: 1, code: 'ENOENT' }],
  })
  await frontend.showHistory()
  frontend.handleHistoryKey(key('!'))
  await frontend.viewport.settled()
  const lines = plain(frontend.renderHistory(80, 24).join('\n'))
  assert.match(lines, /b\.ts.*ENOENT/)
  assert.match(lines, /仅摘要/)
  assert.doesNotMatch(lines, /not-for-history/)
})

test('new messages never remove the return or jump-to-latest controls at 48 columns', async t => {
  const { app } = makeApp({ cols: 48, rows: 20 })
  t.after(() => app.dispose())
  const front = (app as any).frontend as FrontendSession
  await front.ready
  front.record({ kind: 'assistant', text: 'first' })
  await front.showHistory()
  for (let i = 0; i < 20; i++) front.record({ kind: 'assistant', text: 'new' + i })
  await front.viewport.settled()
  const footer = plain(front.renderHistory(48, 20).at(-1)!)
  assert.match(footer, /Esc 返回/)
  assert.match(footer, /20.*G 回底/)
  assert.equal(front.handleHistoryKey(key('G')), true)
  await front.viewport.settled()
  assert.equal(front.viewport.newRecords, 0)
  assert.match(plain(front.renderHistory(48, 20).join('\n')), /new19/)
})


test('only actually skipped surfaces of this project share one trust notice per delivery', async t => {
  const { notifyUntrustedOnce, notifyProjectSafetyKeysIgnored } = await import('../../../config/project-trust.js')
  const { app } = makeApp()
  t.after(() => app.dispose())
  const cwd = '/work/notice-example'
  app.setCwd(cwd)
  notifyUntrustedOnce('project-instructions', cwd)
  await tick() // Startup checks straddle async configuration and hook loading.
  notifyUntrustedOnce('hooks', cwd)
  app.callbacks.onTextDelta('answer')
  app.callbacks.onTurnComplete({}, 1, true)
  const first = plain(app.getScrollbackContent())
  assert.match(first, /未授信.*已跳过.*项目指令.*hooks.*\/trust/)
  assert.equal(first.split('/trust').length - 1, 1, first)
  assert.doesNotMatch(first, /项目状态|技能/)
  notifyUntrustedOnce('project-state', cwd)
  app.callbacks.onTurnComplete({}, 2, true)
  assert.match(plain(app.getScrollbackContent()), /未授信.*项目状态.*\/trust/)
  notifyProjectSafetyKeysIgnored(cwd, ['approvalMode'])
  notifyUntrustedOnce('hooks', '/work/another-project')
  await tick()
  const messages = plain(app.getScrollbackContent())
  assert.match(messages, /approvalMode/)
  assert.match(messages, /another-project/)
})

for (const renderer of ['classic', 'fullscreen'] as const) test(renderer + ' counts distinct files, retains distinguishing directories and actual call count', async t => {
  const { app } = makeApp({ renderer, cols: 110 })
  t.after(() => app.dispose())
  app.setCwd('/work/repo')
  const front = (app as any).frontend as FrontendSession
  await front.ready
  if (renderer === 'fullscreen') front.startFullscreen(false)
  assert.equal(front.isFullscreen, renderer === 'fullscreen')
  for (const [i, paths] of [['src/a.ts', 'lib/a.ts', 'b.ts'], ['b.ts', 'c.ts', 'd.ts']].entries()) {
    app.callbacks.onToolUse(String(i), 'read_file', { file_paths: paths.map(path => '/work/repo/' + path) })
    app.callbacks.onToolResult(String(i), 'read_file', 'ok', false)
    app.callbacks.onTurnComplete({}, i, false)
  }
  app.callbacks.onTurnComplete({}, 3, true)
  await front.showHistory()
  for (const lines of [app.getScrollbackContent(), front.renderHistory(110, 24).join('\n')]) {
    assert.match(plain(lines), /已读 5 个文件.*src\/a.ts.*lib\/a.ts/)
    assert.doesNotMatch(plain(lines), /\/work\/repo/)
  }
})

for (const renderer of ['classic', 'fullscreen'] as const) {
  test(renderer + ' shows the actual file count for one batch and repeated reads of one file', async t => {
    const { app } = makeApp({ renderer, cols: 80 })
    t.after(() => app.dispose())
    app.setCwd('/work/repo')
    const front = (app as any).frontend as FrontendSession
    await front.ready
    if (renderer === 'fullscreen') front.startFullscreen(false)
    assert.equal(front.isFullscreen, renderer === 'fullscreen')
    app.callbacks.onToolUse('batch', 'read_file', { file_paths: ['/work/repo/src/a.ts', '/work/repo/lib/a.ts', 'src/a.ts'] })
    app.callbacks.onToolResult('batch', 'read_file', 'ok', false)
    app.callbacks.onTurnComplete({}, 1, false)
    app.callbacks.onTextDelta('继续读同一个文件。')
    for (let i = 0; i < 2; i++) {
      app.callbacks.onToolUse(String(i), 'read_file', { file_path: i ? '/work/repo/src/a.ts' : 'src/a.ts' })
      app.callbacks.onToolResult(String(i), 'read_file', 'ok', false)
    }
    app.callbacks.onTurnComplete({}, 2, true)
    await tick()
    await front.showHistory()
    for (const rows of [app.getScrollbackContent(), front.renderHistory(80, 24).join('\n')]) {
      const body = plain(rows)
      assert.match(body, /已读 2 个文件.*src\/a\.ts、lib\/a\.ts/, body)
      assert.match(body, /阅读 2 次 · 1 个文件.*src\/a\.ts/, body)
      assert.doesNotMatch(body, /\/work\/repo/)
    }
  })
}

test('following the tail paints a late verdict even if the page is refreshed while positioning', async () => {
  const history = await UIHistory.open()
  for (let i = 0; i < 24; i++) history.append({ kind: 'assistant', text: '回答 ' + i })
  let screen = ''
  const paint = () => { screen = plain(viewport.render(48, 17).join('\n')) }
  const viewport = new ConversationViewport(history, paint)
  const page = history.page.bind(history)
  let inserted = false, loads = 0
  history.page = async (...args) => {
    loads++
    const records = await page(...args)
    if (!inserted) {
      inserted = true
      history.append({ kind: 'notice', name: 'turn-complete', text: '! 已改 1 个文件 · 待验证' })
      paint()
    }
    return records
  }
  paint()
  await viewport.settled()
  assert.match(screen, /已改 1 个文件 · 待验证$/, screen)
  assert.equal(viewport.visibleCells.at(-1)?.recordIndex, history.count - 1)
  assert.ok(loads <= 2, 'a new tail must reuse the refreshed page')
})

test('a quoted command argument spanning source pages remains masked in the details pager', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'history-pages-')), 'command.log')
  writeFileSync(path, 'x'.repeat(16380) + ' --password "fake-value ' + 'fake-value '.repeat(4000) + '" --label public')
  let page = readHistorySource(path, 0)
  let text = page.text
  while (page.more) {
    page = readHistorySource(path, page.next)
    text += page.text
  }
  assert.doesNotMatch(text, /fake-value/)
  assert.match(text, /--password "\*\*\*" --label public/)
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
