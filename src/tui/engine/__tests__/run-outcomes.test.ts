import test from 'node:test'
import assert from 'node:assert/strict'
import { stripVTControlCharacters as plain } from 'node:util'
import { makeApp } from './_harness.js'
import type { FrontendSession } from '../frontend-session.js'
import { executionFact } from '../../format/execution-facts.js'

const key = (char: string) => ({ name: 'unknown' as const, char, raw: char, ctrl: false, meta: false, shift: false })
const tick = () => new Promise<void>(resolve => setImmediate(resolve))

async function setup(t: import('node:test').TestContext, renderer: 'classic' | 'fullscreen' = 'classic') {
  const { app, stdin } = makeApp({ cols: 80, rows: 24, renderer })
  t.after(() => app.dispose())
  const frontend = (app as any).frontend as FrontendSession
  await frontend.ready
  if (renderer === 'fullscreen') {
    frontend.startFullscreen(false)
    ;(app as any).overlay.setBorrowed(true)
  }
  assert.equal(frontend.isFullscreen, renderer === 'fullscreen')
  app.registerOverlays({})
  const notices: string[] = []
  ;(app as any).emitTerminalNotify = (title: string) => notices.push(title)
  ;(app as any).currentTaskTitle = '修复弹窗'
  return { app, stdin, frontend, notices, cb: app.callbacks, scroll: () => plain(app.getScrollbackContent()),
    history: () => plain(frontend.renderHistory(80, 24).join('\n')) }
}

for (const renderer of ['classic', 'fullscreen'] as const) {
  test(renderer + ' keeps an unclassified nonzero exit navigable even after exit 0', async t => {
    const { cb, frontend, history, scroll, notices, app } = await setup(t, renderer)
    for (const code of [1, 0]) {
      cb.onToolUse('run' + code, 'bash', { command: 'node test.js' })
      cb.onToolResult('run' + code, 'bash', 'PASS (output is not evidence) ' + code, false, undefined, undefined, { exitCode: code })
    }
    cb.onTurnComplete({ input_tokens: 77777, output_tokens: 2222 }, 2, true, { filesModified: ['src/dialog.ts'], verificationStatus: 'unverified' })
    await tick()
    assert.match(scroll(), /退出 1.*node test\.js/)
    assert.match(scroll(), /退出 0/)
    assert.doesNotMatch(scroll(), /✓ Run|验证通过|77\.8k/)
    assert.match(scroll(), /已改 1 个文件.*待验证/)
    assert.match(notices.at(-1)!, /待验证/)
    assert.equal(app.getTasksData('all').groups[0]?.workers[0]?.status, 'blocked')
    await frontend.showHistory()
    assert.equal(frontend.history.latestAttention, 0)
    frontend.handleHistoryKey(key('!'))
    await frontend.viewport.settled()
    assert.match(history(), /退出 1/)
    assert.match(history(), /output is not evidence\) 1/)
    assert.match(history(), /待验证/)
  })

  test(renderer + ' keeps private parameters out of command results and expanded history', async t => {
    const { cb, app, history, scroll } = await setup(t, renderer)
    const command = 'demo --password "demo hidden" --label ok'
    cb.onToolUse('safe-copy', 'bash', { command })
    cb.onToolResult('safe-copy', 'bash', 'note --password demo-hidden-next', false, undefined, undefined, { command, exitCode: 1 })
    await tick()
    const view = renderer === 'classic' ? scroll() : history()
    assert.match(view, /退出 1.*--password \*\*\*.*--label ok/)
    assert.doesNotMatch(view, /demo hidden|demo-hidden-next/)
    const detail = (app as any).toolGroupController.takeLatestToolDetail()
    if (detail) assert.doesNotMatch(JSON.stringify(detail), /demo hidden|demo-hidden-next/)
  })

  test(renderer + ' archives a decision once and removes waiting text, including cancellation', async t => {
    const { cb, stdin, frontend, history, scroll, notices } = await setup(t, renderer)
    cb.onToolUse('a', 'edit_file', { file_path: 'a.ts' })
    const first = cb.onApprovalRequired('a', 'edit_file', { file_path: 'a.ts', new_string: 'do-not-archive' })
    const second = cb.onApprovalRequired('b', 'read_file', { file_path: 'b.ts' })
    stdin.dataHandler!('n')
    assert.equal(await first, false)
    cb.onToolResult('a', 'edit_file', 'already refused', true, undefined, undefined, { disposition: 'denied' })
    cb.onTurnComplete({}, 1, true, { verificationStatus: 'unverified' })
    assert.equal(await second, false)
    await tick()
    await frontend.showHistory()
    const text = history()
    assert.equal(text.split('已拒绝').length - 1, 1, text)
    assert.match(text, /已取消/)
    assert.doesNotMatch(text + scroll(), /等待审批|already refused|do-not-archive/)
    assert.doesNotMatch(notices.join(''), /任务完成/)
  })
}

test('interrupted output, verification receipts and gate state agree with the task and notification', async t => {
  const { cb, notices, scroll, app } = await setup(t)
  for (const [summary, stop, expected, status] of [
    [{ verificationStatus: 'verified' }, 'max_tokens', /截断/, 'stopped'],
    [{ verificationStatus: 'failed' }, undefined, /验证失败/, 'failed'],
    [{ verificationStatus: 'verified', gate: { state: 'RED' } }, undefined, /受阻/, 'blocked'],
    [{ verificationStatus: 'verified', gate: { state: 'GREEN' }, filesModified: ['a.ts'] }, undefined, /验证通过/, 'completed'],
    [{ verificationStatus: 'unverified', filesRead: ['a.ts'] }, undefined, /本轮结束/, 'completed'],
  ] as const) {
    cb.onTurnComplete({}, 1, true, summary, undefined, stop)
    await tick()
    assert.match(notices.at(-1)!, expected)
    assert.match(scroll(), expected)
    assert.equal(app.getTasksData('all').groups[0]?.workers[0]?.status, status)
  }
})

test('each verification receipt constrains a batch, and counts come only from the combined report', () => {
  const verification = { outcome: 'passed' as const, passed: 4, failed: 0 }
  const receipt = { status: 'passed' as const, outcome: 'passed' as const, scope: 'targeted' as const, passed: 2, failed: 0 }
  const batch = { receipt, verification, exitCode: 0 }
  const settled = executionFact({ ...batch, additionalReceipts: [receipt] })!
  assert.match(settled.label, /定向验证通过.*4 项通过/)
  assert.doesNotMatch(settled.label, /退出 0|6 项通过/)
  for (const issue of [{ stale: true }, { scope: 'unknown' }, { attribution: 'opaque' }, { outcome: 'unknown' }] as const) {
    const partial = executionFact({ ...batch, additionalReceipts: [{ ...receipt, ...issue }] })!
    assert.equal(partial.status, 'partial')
    assert.doesNotMatch(partial.label, /通过/)
  }
  assert.equal(executionFact({ ...batch, additionalReceipts: [{ ...receipt, exitCode: 1 }] })?.status, 'failed')
  assert.equal(executionFact({ ...batch, receipt: { ...receipt, outcome: 'failed' } })?.status, 'failed')
  assert.equal(executionFact({ ...batch, receipt: { ...receipt, exitCode: 1 } })?.status, 'failed')
  assert.equal(executionFact({ ...batch, receipt: { ...receipt, failed: 2 } })?.status, 'failed')
})

test('a background launch shows a single start and no completion until the job exits', async t => {
  const { cb, app, scroll, history, frontend } = await setup(t)
  const command = 'node check.js'
  const job = { id: 'bg1', command, status: 'running' as const, startedAt: Date.now(), lastLine: '' }
  cb.onToolUse('launch', 'bash', { command, run_in_background: true })
  app.handleJobEvent({ kind: 'started', job })
  cb.onToolResult('launch', 'bash', 'done', false, undefined, undefined, { command, backgroundJobId: job.id })
  await frontend.showHistory()
  for (const body of [scroll(), history()]) {
    assert.equal((body.match(/后台任务已启动/g) ?? []).length, 1, body)
    assert.match(body, /bg1.*node check/)
    assert.doesNotMatch(body, /✓|完成|验证通过/)
  }
  app.handleJobEvent({ kind: 'exit', job: { ...job, status: 'exited', exitCode: 1, endedAt: Date.now() } })
  assert.match(scroll(), /退出 1|失败/)
})

test('never marks contradictory or incomplete evidence green', () => {
  assert.equal(executionFact({ verification: { outcome: 'passed' }, exitCode: 1 })?.status, 'failed')
  assert.equal(executionFact({ exitCode: 0, receipt: { status: 'passed', stale: true } })?.status, 'partial')
  assert.equal(executionFact({ exitCode: 0, receipt: { status: 'passed', coverageStatus: 'partial' } })?.status, 'partial')
  assert.match(executionFact({ exitCode: 0, receipt: { status: 'passed', attribution: 'opaque' } })!.label, /未确认.*退出 0/)
  assert.match(executionFact({ exitCode: -1 })!.label, /超时/)
  assert.match(executionFact({ exitCode: 127 })!.label, /启动失败/)
  assert.doesNotMatch(executionFact({ exitCode: 1 }, { command: 'grep x file' })!.label, /验证失败|通过|无匹配/)
})

test('forced termination from the phase callback outranks a later normal-looking final callback', async t => {
  const { cb, notices, scroll, app } = await setup(t)
  for (const [source, code, expected, status] of [
    ['no-answer', 'no_answer', /未收到有效回答/, 'failed'],
    ['max-turns', undefined, /轮次上限/, 'stopped'],
    ['wedged-loop', undefined, /重复失败/, 'stopped'],
  ] as const) {
    cb.onPhaseChange?.('stop-reason', { source, voluntary: false })
    cb.onTurnComplete({}, 2, true, { verificationStatus: 'verified' }, undefined, code)
    await tick()
    assert.match(notices.at(-1)!, expected)
    assert.match(scroll(), expected)
    assert.equal(app.getTasksData('all').groups[0]?.workers[0]?.status, status)
  }
  cb.onTurnComplete({}, 3, true)
  await tick()
  assert.match(notices.at(-1)!, /本轮结束/)
})

test('cancelled and yielded commands and incomplete searches never become green results', async t => {
  const { cb, frontend, scroll } = await setup(t)
  cb.onToolUse('empty', 'grep', { pattern: 'missing' })
  cb.onToolResult('empty', 'grep', 'arbitrary', false, undefined, undefined, { searchOutcome: 'empty' })
  assert.match(scroll(), /无匹配.*missing/)
  assert.equal(frontend.history.latestAttention, undefined)
  cb.onToolUse('short', 'grep', { pattern: 'truncated' })
  cb.onToolResult('short', 'grep', 'empty', false, undefined, undefined, { searchOutcome: 'incomplete' })
  assert.match(scroll(), /搜索不完整.*truncated/)
  assert.equal(frontend.history.latestAttention, 1)
  for (const commandState of ['cancelled', 'yielded'] as const) {
    cb.onToolUse(commandState, 'bash', { command: 'node example.js' })
    cb.onToolResult(commandState, 'bash', '', false, undefined, undefined, { commandState })
  }
  assert.match(scroll(), /已中止.*example\.js/)
  assert.match(scroll(), /已让出.*example\.js/)
  assert.doesNotMatch(scroll(), /[✓+] Run|验证通过/)
  assert.equal(executionFact({ exitCode: 1 }, { command: 'rg needle' })?.status, 'attention')
})

test('a preflight notice is an intermediate message and a lookalike output cannot masquerade as one', async t => {
  const { cb, frontend, scroll } = await setup(t)
  const label = 'Sensitive-area preflight required.'
  cb.onToolUse('w', 'edit_file', { file_path: 'file.ts' })
  cb.onToolResult('w', 'edit_file', label, undefined, undefined, undefined, { notice: 'sensitive-preflight' })
  assert.match(scroll(), /preflight required/)
  cb.onToolResult('w', 'edit_file', '@@ -1 +1 @@\n-old\n+new', false)
  assert.match(scroll(), /已修改.*file\.ts/)
  assert.equal(frontend.history.count, 2)
  cb.onToolUse('c', 'bash', { command: 'node check.js' })
  cb.onToolResult('c', 'bash', label, false, undefined, undefined, { exitCode: 1 })
  assert.match(scroll(), /退出 1.*check\.js/)
  assert.equal(frontend.history.latestAttention, 2)
})

test('a repeated terminal callback and its late stream are ignored in both views', async t => {
  const { cb, scroll, frontend } = await setup(t)
  cb.onToolUse('a', 'bash', { command: 'node test.js' })
  cb.onToolResult('a', 'bash', 'first', false, undefined, undefined, { exitCode: 1 })
  cb.onToolResult('a', 'bash', 'late', false, undefined, undefined, { exitCode: 0 })
  assert.match(scroll(), /退出 1/)
  assert.doesNotMatch(scroll(), /退出 0|late/)
  assert.equal(frontend.history.count, 1)
})
