import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripVTControlCharacters as plain } from 'node:util'
import { setImmediate as tick } from 'node:timers/promises'
import { makeApp } from './_harness.js'
import { turnOutcome } from '../../format/turn-outcome.js'
import { formatEventForScreenReader } from '../../screen-reader.js'
import type { VerificationMetadata } from '../../../tools/types.js'

test('a generic delivery caution on an entirely read-only answer does not create a review task', () => {
  const evidence = {
    verificationStatus: 'unverified' as const, filesModified: [], filesRead: ['app.ts'], verifications: [],
    gate: { state: 'YELLOW' as const, label: 'YELLOW', reason: 'No repository baseline' },
  }
  assert.equal(turnOutcome(evidence).label, '本轮结束')
  assert.equal(turnOutcome({ ...evidence, gate: { ...evidence.gate, blockingReason: 'specific' } }).status, 'blocked')
  assert.equal(turnOutcome({ ...evidence, impactedTests: ['app.test.ts'] }).status, 'blocked')
  assert.equal(turnOutcome({ ...evidence, filesModified: ['app.ts'] }).status, 'blocked')
})

test('settling an interrupted run clears the stopping prompt even with no draft or queue', async t => {
  const { app, out } = makeApp()
  t.after(() => app.dispose())
  let running = true
  app.setAgentRunningProbe(() => running)
  app.callbacks.onPhaseChange?.('working')
  app.callbacks.onAbort()
  await tick()
  assert.match(plain(out.chunks.join('')), /正在停止/)
  out.clear()
  running = false
  app.notifyRunSettled()
  await tick()
  const refreshed = plain(out.chunks.join(''))
  assert.match(refreshed, /历史|Ctrl\+O/)
  assert.doesNotMatch(refreshed, /正在停止/)
})

for (const renderer of ['classic', 'fullscreen'] as const) test(renderer + ' shows one clean command header with a useful failure excerpt and no spurious boundary', async t => {
  const { app } = makeApp({ renderer, cols: 80, rows: 24 })
  t.after(() => app.dispose())
  const front = (app as any).frontend
  await front.ready
  if (renderer === 'fullscreen') front.startFullscreen(false)
  assert.equal(front.isFullscreen, renderer === 'fullscreen')
  app.commitStatic('开始排查')
  const cb = app.callbacks
  cb.onToolUse('inspect', 'read_file', { file_path: 'a.ts' })
  cb.onToolResult('inspect', 'read_file', 'contents', false)
  cb.onToolUse('test', 'bash', { command: 'node test.js' })
  cb.onToolResult('test', 'bash', 'raw', false, undefined,
    '✗ node test.js (0.1s)\nExpected Escape key\nMore output', { command: 'node test.js', exitCode: 1 })
  cb.onTurnComplete({}, 1, true)
  await tick()
  await front.showHistory()
  const history = plain(front.renderHistory(80, 24).join('\n'))
  const frame = renderer === 'fullscreen' ? history : plain(app.getScrollbackContent())
  assert.equal(frame.split('node test.js').length - 1, 1, frame)
  assert.match(frame, /! 退出 1.*node test\.js/)
  assert.match(frame, /Expected Escape key/)
  assert.doesNotMatch(frame, /More output|Read.*· 完成/)
  assert.doesNotMatch(history, /会话边界/)
  assert.match(history, /开始排查/)
  app.markUIHistoryBoundary('压缩历史', 'compact')
  await front.showHistory()
  assert.match(plain(front.renderHistory(80, 24).join('\n')), /会话边界/)
})

test('one role marker per reply, one history hint per run and no duplicate command previews', async t => {
  const { app } = makeApp()
  t.after(() => app.dispose())
  const cb = app.callbacks
  cb.onTextDelta('第一段')
  cb.onTextDelta('。\n\n第二段。')
  cb.onTurnComplete({}, 1, false)
  await tick()
  for (const id of ['a', 'b']) {
    cb.onToolUse(id, 'bash', { command: 'node test.js' })
    cb.onToolResult(id, 'bash', '✗ node test.js (1s)', false, undefined, undefined, { exitCode: 1, command: 'node test.js' })
    cb.onTurnComplete({}, 2, false)
    await tick()
  }
  cb.onTextDelta('结束。')
  cb.onTurnComplete({}, 3, true)
  await tick()
  const text = plain(app.getScrollbackContent())
  assert.match(text, /[✦*] 第一段。/)
  assert.doesNotMatch(text, /[✦*] 第二段。/)
  assert.match(text, /[✦*] 结束。/)
  assert.equal(text.split('node test.js').length - 1, 2, text)
  assert.equal(text.split('/pager').length - 1, 1, text)
})

test('an approved edit follows its final parameters in the result, history and interruption note', async t => {
  const { app, stdin } = makeApp()
  t.after(() => app.dispose())
  const cb = app.callbacks
  const input = { file_path: 'before.ts', old_string: 'a', new_string: 'b' }
  cb.onToolUse('e', 'edit_file', input)
  const approval = cb.onApprovalRequired('e', 'edit_file', input)
  const updated = { ...input, file_path: 'after.ts' }
  stdin.dataHandler!('e')
  app.setInput(JSON.stringify(updated))
  for (const key of ['\r', 'y', '\r']) stdin.dataHandler!(key)
  assert.deepEqual(await approval, { approved: true, editedInput: updated })
  cb.onToolResult('e', 'edit_file', '@@ -2 +2 @@\n-a\n+b', false)
  cb.onAbort()
  const front = (app as any).frontend
  await front.showHistory()
  for (const text of [plain(app.getScrollbackContent()), plain(front.renderHistory(80, 24).join('\n'))]) {
    assert.match(text, /已修改.*after\.ts/)
    assert.doesNotMatch(text, /before\.ts/)
    assert.match(text, /已改 1 个文件.*已停止/)
  }
  assert.equal(input.file_path, 'before.ts')
})

test('a saved edit is counted exactly once on abort, a rejected or failed edit never counts', async t => {
  const { app } = makeApp()
  t.after(() => app.dispose())
  const alerts: string[] = []
  ;(app as any).emitTerminalNotify = (label: string) => alerts.push(label)
  const cb = app.callbacks
  for (const id of ['one', 'two', 'three']) {
    cb.onToolUse(id, 'edit_file', { file_path: id === 'three' ? 'b.ts' : 'a.ts' })
    cb.onToolResult(id, 'edit_file', 'result', id === 'three')
  }
  cb.onAbort()
  assert.match(plain(app.getScrollbackContent()), /已改 1 个文件.*已停止/)
  assert.match(alerts.at(-1)!, /已改 1 个文件.*已停止/)
  const front = (app as any).frontend
  await front.showHistory()
  assert.match(plain(front.renderHistory(80, 24).join('\n')), /已改 1 个文件.*已停止/)
})

test('an interrupted async completion cannot overwrite the stop or announce success later', async t => {
  const { app } = makeApp()
  t.after(() => app.dispose())
  const alerts: string[] = []
  ;(app as any).emitTerminalNotify = (label: string) => alerts.push(label)
  app.callbacks.onTurnComplete({}, 1, true, { verificationStatus: 'verified' })
  app.callbacks.onAbort()
  await tick()
  assert.equal(alerts.length, 1)
  assert.doesNotMatch(plain(app.getScrollbackContent()), /验证通过/)
})

test('a changed workspace expires the approval and its read-only detail before any key can authorize it', async t => {
  const { app, stdin } = makeApp()
  t.after(() => app.dispose())
  app.registerOverlays({})
  app.setCwd('/work/original')
  const choices: unknown[] = []
  void app.callbacks.onApprovalRequired('x', 'read_file', { file_path: '/work/original/src/some.ts' }).then(value => choices.push(value))
  stdin.dataHandler!('v')
  assert.equal(app.activeOverlayId(), 'pager')
  app.setCwd('/work/second')
  await tick()
  assert.deepEqual(choices, [false])
  assert.equal(app.activeOverlayId(), null)
  assert.match(plain(app.getScrollbackContent()), /已过期.*未执行.*src\/some.ts/)
})

test('a grant spanning multiple external directories is reviewable at 48×20 with session and persistent scopes', async t => {
  const { app, stdin, out } = makeApp({ cols: 48, rows: 20 })
  t.after(() => app.dispose())
  app.registerOverlays({})
  app.setCwd('/work/own')
  const file_paths = Array.from({ length: 8 }, (_, i) => '/elsewhere/dir-' + i + '/index.ts')
  const p = app.callbacks.onApprovalRequired('x', 'read_file', { file_paths })
  const ctrl = (app as any).approvalIntentController
  const send = (s: string) => stdin.dataHandler!(s)
  assert.ok(ctrl.confirmationBlocked)
  assert.match(plain(out.chunks.join('')), /v.*全文/)
  send('v')
  const page = plain((app as any).detailPager.content)
  assert.match(page, /当前会话目录树/)
  assert.match(page, /本工作区持久目录树/)
  for (const dir of file_paths) assert.ok(page.includes(dir))
  send('\x1b')
  assert.equal(ctrl.confirmationBlocked, false)
  send('n')
  assert.equal(await p, false)
})

test('a clipped edit needs the full facts before confirmation, including one long line', async t => {
  const { app, stdin } = makeApp({ cols: 80, rows: 35 })
  t.after(() => app.dispose())
  app.registerOverlays({})
  const send = (s: string) => stdin.dataHandler!(s)
  for (const old_string of [Array(70).fill('before').join('\n'), '前'.repeat(200)]) {
    const pending = app.callbacks.onApprovalRequired('x', 'edit_file', { file_path: 'a.ts', old_string, new_string: 'after' })
    send('y')
    send('\r')
    assert.ok((app as any).approvalIntentController.approvalPending)
    send('v')
    send('\x1b')
    send('y')
    send('\r')
    assert.deepEqual(await pending, { approved: true })
  }
})

test('reader mode speaks one approval and one outcome without stale or redundant event announcements', async t => {
  const { app, stdin, out } = makeApp()
  t.after(() => app.dispose())
  app.setScreenReader(true)
  const p = app.callbacks.onApprovalRequired('x', 'edit_file', { file_path: 'a.ts', old_string: 'old', new_string: 'new' })
  ;(app as any).renderLive()
  const approval = plain(out.chunks.join(''))
  assert.equal(approval.match(/等待审批/g)?.length, 1)
  assert.match(approval, /Enter 确认/)
  stdin.dataHandler!('n')
  assert.equal(await p, false)
  app.callbacks.onTurnComplete({}, 1, true)
  await tick()
  assert.equal(plain(out.chunks.join('')).match(/有操作未执行/g)?.length, 1)
  for (const type of ['approval_required', 'turn_complete', 'error', 'status'] as const) {
    const event = { seq: 1, ts: 0, type, data: { isFinal: true, status: 'aborted' } }
    assert.equal(formatEventForScreenReader(event, 'tui'), null)
  }
})

test('coverage, scope, supersession and stale results constrain the final label', () => {
  const pass: VerificationMetadata = {
    command: 'node --test a.js', kind: 'test', status: 'passed', scope: 'targeted',
    executionState: 'exited', outcome: 'passed', coverageStatus: 'complete', targetFiles: ['a.js'], exitCode: 0,
  }
  const fail: VerificationMetadata = { ...pass, status: 'failed', outcome: 'failed', exitCode: 1 }
  const outcome = (...verifications: VerificationMetadata[]) => turnOutcome({
    verificationStatus: 'verified', filesModified: ['a.ts'], gate: { state: 'GREEN', label: '' }, verifications,
  })
  assert.match(outcome(fail, pass).label, /定向验证通过/)
  assert.equal(outcome(fail, { ...pass, targetFiles: ['b.js'], command: 'node --test b.js' }).status, 'failed')
  for (const partial of [{ stale: true }, { attribution: 'opaque' }, { coverageStatus: 'partial' }, { outcome: 'unknown' }] as const) {
    assert.doesNotMatch(outcome({ ...pass, ...partial }).label, /通过/)
  }
  assert.match(turnOutcome({ filesModified: ['a.ts'], verificationStatus: 'unverified', gate: { state: 'YELLOW', label: '' } }).label, /待验证/)
})

test('single reads and patches use workspace-relative display paths in the narrow viewport', async t => {
  const { app } = makeApp({ cols: 48, rows: 20 })
  t.after(() => app.dispose())
  const workspace = '/work/' + 'a'.repeat(52)
  app.setCwd(workspace)
  const input = { file_path: workspace + '/src/dialog.ts' }
  app.callbacks.onToolUse('r', 'read_file', input)
  app.callbacks.onToolResult('r', 'read_file', 'first', false)
  app.callbacks.onToolUse('e', 'edit_file', input)
  app.callbacks.onToolResult('e', 'edit_file', '@@ -2 +2 @@\n-old\n+new', false)
  const front = (app as any).frontend
  await front.showHistory()
  const history = plain(front.renderHistory(48, 20).join('\n'))
  assert.equal(history.match(/src\/dialog.ts/g)?.length, 2, history)
  assert.doesNotMatch(history, /\/work\//)
})
