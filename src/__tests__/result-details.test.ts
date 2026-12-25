import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseCliArgs, runHeadless } from '../headless.js'
import { READ_FILE_TOOL } from '../tools/read-file.js'
import type { AgentCallbacks } from '../agent/loop-types.js'
import type { SessionEvent } from '../server/protocol.js'

const cwd = mkdtempSync(join(tmpdir(), 'ts-result-'))
writeFileSync(join(cwd, 'ok.ts'), 'export const example = 1\n')
const batch = (file_paths: unknown[]) => READ_FILE_TOOL.execute({ input: { file_paths }, toolUseId: 'read', cwd })
const simulate = (run: (cb: AgentCallbacks) => void, details = true, events: SessionEvent[] = []) =>
  runHeadless({ prompt: 'fixture', json: true, streamJson: false, resultDetails: details, eventSink: e => { events.push(e) },
    createAgent: () => ({ run: async (_: string, cb: AgentCallbacks) => { run(cb) } }) })

test('batch read preserves positions, skips invalid and over-limit inputs, never observes missing files', async () => {
  const r = await batch(['ok.ts', '', 'missing.ts', 'ok.ts', null, 'extra.ts'])
  assert.equal(r.read?.total, 6)
  assert.deepEqual(r.read?.items, ['full', 'skipped', 'failed', 'full', 'skipped', 'skipped'])
  assert.equal(r.readPaths?.length, 2)
  assert.equal(r.fileStates?.length, 2)
  assert.equal(r.read?.succeeded, 2)
  assert.equal(r.read?.failed, 1)
  assert.equal(r.read?.skipped, 3)
  assert.match(r.uiContent!, /2\/6/)
  assert(!r.isError)
})

test('zero successes fail and partial reads survive event projection without exposing paths', async () => {
  for (const paths of [['missing1', 'missing2'], ['ok.ts', 'missing2']]) {
    const r = await batch(paths)
    const events: SessionEvent[] = []
    const outcome = (await simulate(cb => {
      cb.onToolResult('a', 'read_file', r.content, !!r.isError, undefined, r.uiContent, { read: r.read })
      cb.onTextDelta('summary')
    }, true, events))
    assert.equal(!!r.isError, paths[0] !== 'ok.ts')
    assert.equal(outcome.exitCode, 1)
    assert.equal(outcome.json?.outcome?.status, r.isError ? 'failed' : 'partial')
    assert.equal(outcome.json?.outcome?.answer, 'summary')
    assert.deepEqual((events.find(e => e.type === 'tool_result')?.data as any)?.read, r.read)
    assert(!JSON.stringify(r.read).includes('missing'))
  }
})

test('intermediate chunks do not settle a tool, a later unrelated success cannot clear errors', async () => {
  const r = await simulate(cb => {
    cb.onToolResult('one', 'read_file', 'not found', true)
    cb.onModelRetry?.({ attempt: 1, maxAttempts: 3 })
    cb.onToolResult('two', 'read_file', 'progress')
    cb.onToolResult('two', 'read_file', 'found', false)
    cb.onTextDelta('answer')
    cb.onTurnComplete({}, 2, true)
  })
  assert.equal(r.json?.outcome?.status, 'partial')
  assert.equal(r.json?.outcome?.failedTools, 1)
  assert.equal(r.json?.outcome?.completedTools, 1)
  assert.equal(r.json?.outcome?.modelRetries, 1)
  assert.equal(r.json?.outcome?.verification, 'unverified')
  assert.equal(r.exitCode, 1)
  const legacy = await simulate(cb => cb.onTextDelta('plain'), false)
  assert.deepEqual(legacy.json, { success: true, text: 'plain' })
})

test('stop reasons, thrown faults and unfinished steps stay visible in detailed results', async () => {
  assert.equal(parseCliArgs(['-p', 'x', '--result-details']).resultDetails, true)
  assert.equal(parseCliArgs(['-p', '--result-details']).resultDetails, undefined)
  const limit = await simulate(cb => {
    cb.onPhaseChange?.('stop-reason', { source: 'max-turns', voluntary: false })
    cb.onTextDelta('not finished')
    cb.onTurnComplete({}, 5, true)
  })
  assert.equal(limit.json?.outcome?.status, 'incomplete')
  assert.equal(limit.json?.outcome?.reason, 'max-turns')
  assert.equal(limit.exitCode, 1)
  const failed = await simulate(cb => { cb.onTextDelta('progress'); throw new Error('fixture failure') })
  assert.equal(failed.json?.outcome?.status, 'failed')
  assert.equal(failed.json?.outcome?.answer, 'progress')
  assert.equal(failed.exitCode, 1)
  const pending = await simulate(cb => { cb.onToolUse('t', 'read_file', {}) })
  assert.equal(pending.json?.outcome?.status, 'incomplete')
})

test('a failing finalization reaches both the detailed verdict and exit status', async () => {
  const result = await runHeadless({
    prompt: 'fixture', json: true, streamJson: false, resultDetails: true,
    createAgent: () => ({ run: async (_prompt: string, cb: AgentCallbacks) => { cb.onTextDelta('narrative') } }),
    finalize: () => ({ success: false, message: 'not archived' }),
  })
  assert.equal(result.exitCode, 1)
  assert.equal(result.json?.outcome?.status, 'failed')
  assert.equal(result.json?.outcome?.answer, 'narrative')
  assert.equal(result.json?.outcome?.reason, 'not archived')
})

test('only bounded, typed evidence is copied into session events', async () => {
  const events: SessionEvent[] = []
  const read = { total: 1, succeeded: 1, failed: 0, skipped: 0, items: ['full' as const], internal: 'omit me' }
  const verification = { outcome: 'passed' as const, passed: 2, failed: 0, internal: 'omit me' }
  await simulate(cb => cb.onToolResult('r', 'read_file', 'ok', false, undefined, undefined, { read, verification }), true, events)
  assert(!JSON.stringify(events).includes('omit me'))
})

test('cancel, explicit rejection and an unresolved goal never appear as verified success', async () => {
  assert.equal((await simulate(cb => cb.onAbort('cancel'))).json?.outcome?.status, 'cancelled')
  assert.equal((await simulate(cb => { void cb.onApprovalRequired('1', 'test', {}) })).json?.outcome?.status, 'blocked')
  const r = await runHeadless({ prompt: 'fixture', json: true, streamJson: false, resultDetails: true,
    goalAchieved: () => false, createAgent: () => ({ run: async () => {} }) })
  assert.equal(r.json?.outcome?.status, 'incomplete')
  assert.equal(r.exitCode, 1)
})
