import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripVTControlCharacters as plain } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync } from 'node:fs'
import type { DelegationActivity } from '../../../tools/types.js'
import { FleetRegistry } from '../../fleet-registry.js'
import { WorkerMirrorStore } from '../../worker-mirror.js'
import { JobRegistry } from '../../job-registry.js'
import { makeApp } from './_harness.js'
import type { FrontendSession } from '../frontend-session.js'
import type { LiveRegionLine } from '../live-engine.js'
import { handleTasksKey, selectedTask } from '../tasks-controller.js'
import type { OverlayNavState } from '../overlay-controller.js'
import { wrapCallbacksWithTuiApp } from '../bridge.js'

const worker = (id: string, status: DelegationActivity['status'], parent = 'batch'): DelegationActivity => ({
  workOrderId: id, parentToolId: parent, profile: 'reviewer', status,
})
const pathFor = () => join(mkdtempSync(join(tmpdir(), 'cli-history-')), 'reader.jsonl')

test('prioritize action, then active work, then finished tasks even within a batch, without moving the selection', t => {
  const { app } = makeApp()
  t.after(() => app.dispose())
  const event = (a: DelegationActivity) => app.callbacks.onDelegationActivity!(a)
  event(worker('done', 'completed'))
  event(worker('in-flight', 'running'))
  event(worker('blocked', 'blocked', 'sibling'))
  event(worker('failed', 'failed'))
  const ids = (filter: 'all' | 'needs-me') => app.getTasksData(filter).groups.flatMap(g => g.workers.map(w => w.workerId))
  assert.deepEqual(ids('all'), ['blocked', 'failed', 'in-flight', 'done'])
  assert.deepEqual(ids('needs-me'), ['blocked', 'failed'])
  const nav = { tasksIndex: 2 } as OverlayNavState
  assert.equal(selectedTask(app.getTasksData('all'), nav)?.workerId, 'in-flight')
  event(worker('attention', 'escalated'))
  assert.equal(selectedTask(app.getTasksData('all'), nav)?.workerId, 'in-flight')
  assert.equal(nav.tasksIndex, 3)
  const selected: string[] = []
  const data = app.getTasksData('all')
  for (const group of data.groups) group.workers = group.workers.filter(w => w.workerId !== 'in-flight')
  data.groups.push({ parentToolId: 'new', total: 1, running: 1, done: 0, failed: 0,
    workers: [{ workerId: 'replacement', owner: 'worker', status: 'running', elapsedMs: 1, shortLabel: 'replacement', profile: '' }] })
  nav.tasksIndex = 4
  handleTasksKey({ name: 'x', char: 'x' }, data, nav, {
    render: () => {}, open: () => {}, foreground: () => {}, stop: row => { selected.push(row.workerId) },
  })
  assert.deepEqual(selected, [], 'never retarget a stop command when its selected row disappears')
})

test('a pending main approval outranks a blocked worker and a failed job in both action lists', async t => {
  const { app, stdin } = makeApp()
  t.after(() => app.dispose())
  ;(app as any).currentTaskTitle = '审核修改'
  app.callbacks.onDelegationActivity!(worker('worker', 'blocked'))
  app.handleJobEvent({ kind: 'exit', job: {
    id: 'check', command: 'node test.js', status: 'exited', exitCode: 1, startedAt: 1, endedAt: 2, lastLine: '',
  } })
  const decision = app.callbacks.onApprovalRequired('approve', 'edit_file', { file_path: 'app.ts' })
  for (const filter of ['all', 'needs-me'] as const) {
    const rows = app.getTasksData(filter).groups.flatMap(g => g.workers)
    assert.deepEqual(rows.map(w => w.workerId), ['main', 'worker', 'job:check'])
    assert.equal(rows[0]?.status, 'awaiting-approval')
  }
  stdin.dataHandler!('n')
  assert.equal(await decision, false)
})

test('a stable attempt cannot resurrect after archive, double-count a terminal reply, or corrupt the retry', () => {
  const fleet = new FleetRegistry(), mirror = new WorkerMirrorStore()
  const first = { ...worker('logical', 'running'), attemptId: 'attempt-old' }
  const second = { ...first, attemptId: 'attempt-new' }
  const apply = (event: DelegationActivity) => { fleet.apply(event); mirror.apply(event) }
  apply(first)
  apply({ ...first, status: 'failed' })
  fleet.clearGroup('batch')
  apply(second)
  apply({ ...first, status: 'completed' })
  apply({ ...first, progressLine: 'stale', eventKind: 'text' })
  assert.equal(fleet.getWorkerById('attempt-old')?.status, 'failed')
  assert.deepEqual(fleet.getActiveWorkers().map(w => w.workerId), ['attempt-new'])
  assert.equal(fleet.getGroupProgress('batch').total, 1)
  assert.equal(mirror.getMessages('attempt-old').filter(x => x.kind === 'status').length, 1)
  assert.doesNotMatch(JSON.stringify(mirror.getMessages('attempt-old')), /stale/)
})

test('a late progress event cannot reopen a terminal job', () => {
  const jobs = new JobRegistry()
  const job = { id: 'a', command: 'demo', startedAt: 5, lastLine: '' }
  jobs.apply({ kind: 'started', job: { ...job, status: 'running' } })
  jobs.apply({ kind: 'exit', job: { ...job, status: 'exited', exitCode: 1, endedAt: 10 } })
  jobs.apply({ kind: 'started', job: { ...job, status: 'running' } })
  assert.equal(jobs.get('a')?.status, 'exited')
  assert.equal(jobs.runningCount(), 0)
})

test('one parallel status line prioritizes unread failures with a real tasks shortcut', t => {
  const { app } = makeApp({ cols: 80 })
  t.after(() => app.dispose())
  for (let n = 0; n < 8; n++) app.callbacks.onDelegationActivity!(worker('id-' + n, 'running'))
  app.callbacks.onDelegationActivity!(worker('id-4', 'failed'))
  let frame: LiveRegionLine[] = []
  const ui = app as any
  ui.live.render = (lines: LiveRegionLine[]) => { frame = lines }
  ui.renderLive()
  const rows = frame.map(l => plain(l.text)).filter(x => /并行|子任务/.test(x))
  assert.equal(rows.length, 1)
  assert.match(rows[0]!, /失败.*id-4.*7.*Ctrl\+T/)
  ui.fleet.markSeen('id-4')
  ui.renderLive()
  assert.doesNotMatch(frame.map(x => plain(x.text)).join('\n'), /失败/)
})

test('history buffers stay bounded through 1,000 events while a disk session retains the complete stream', async t => {
  const { app } = makeApp()
  t.after(() => app.dispose())
  const front = (app as any).frontend as FrontendSession
  await front.ready
  for (let i = 0; i < 1000; i++) front.record({ kind: 'assistant', text: 'early ' + i })
  assert.ok((front as any).initialRecords.length <= 128)
  assert.ok(front.history.cachedRecords <= 128)
  await front.setSession(pathFor())
  const offset = front.history.count
  assert.ok(offset <= 129)
  assert.match((await front.history.page(0, 1))[0]!.text, /未保存|仅保留/)
  for (let i = 0; i < 1000; i++) front.record({ kind: 'assistant', text: 'line-' + i })
  for (const index of [0, 115, 601, 919, 999]) assert.equal((await front.history.page(offset + index, 1))[0]?.text, 'line-' + index)
  assert.ok(front.history.cachedRecords <= 320)
})

test('parallel read results return to launch order and duplicate callbacks settle once', async t => {
  const { app } = makeApp()
  t.after(() => app.dispose())
  const front = (app as any).frontend as FrontendSession
  await front.ready
  for (const id of ['a', 'b', 'c']) app.callbacks.onToolUse(id, 'read_file', { file_path: id })
  for (const id of ['c', 'a', 'c', 'b']) app.callbacks.onToolResult(id, 'read_file', 'body ' + id, false)
  app.callbacks.onTurnComplete({}, 1, false)
  const rows = (await front.history.page(0, 10)).filter(row => row.kind === 'tool')
  assert.deepEqual(rows.map(row => row.text), ['body a', 'body b', 'body c'])
})

test('session changes revoke active decisions, late callbacks and stale tool detail targets', async t => {
  const { app, stdin } = makeApp()
  t.after(() => app.dispose())
  await app.setUIHistorySession(pathFor())
  const old = wrapCallbacksWithTuiApp(app)
  old.onToolUse('a', 'read_file', { file_path: 'old.ts' })
  old.onToolResult('a', 'read_file', 'from-previous-session', false)
  const decisions: unknown[] = []
  void old.onApprovalRequired('approval', 'bash', { command: 'demo' }).then(r => decisions.push(r))
  await app.setUIHistorySession(pathFor())
  assert.deepEqual(decisions, [false])
  old.onToolResult('b', 'bash', 'late-result', true)
  const front = (app as any).frontend as FrontendSession
  assert.equal(front.history.count, 0)
  assert.equal((app as any).toolGroupController.takeLatestToolDetail(), null)
  stdin.dataHandler!('\r')
  assert.deepEqual(decisions, [false])
})
