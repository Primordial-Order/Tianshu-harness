import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRivetCliBenchmarkExecutor, summarizeStreamJson } from '../executor.js'
import { computeMatrixRow, generateMarkdownReport } from '../report.js'
import { loadTaskSuite } from '../task-suite.js'
import type { BenchmarkRun, TaskDefinition } from '../types.js'

const cwd = mkdtempSync(join(tmpdir(), 'ts-evidence-'))
const init = { type: 'system', subtype: 'init', session_id: 'test' }
const end = { type: 'result', subtype: 'success', session_id: 'test', is_error: false, result: 'No work performed.' }
const requests = loadTaskSuite('benchmark/tasks/provider-conformance.json').tasks
function fixture(events: unknown[]) {
  const entryPoint = join(cwd, 'answer.mjs')
  writeFileSync(entryPoint, events.map(event => `console.log(` + JSON.stringify(JSON.stringify(event)) + `)`).join('\n'))
  return createRivetCliBenchmarkExecutor({ cwd, entryPoint })
}

test('a zero-work CLI cannot pass any bundled task without setup or an explicit verifier', async () => {
  const cli = fixture([init, end])
  const tasks = [...requests, ...loadTaskSuite('benchmark/tasks/r1-local-coding-smoke.json').tasks]
    .filter(t => !t.setupCommands.length && !t.successCommands.length)
  assert.equal(tasks.length, 8)
  for (const task of tasks) assert.notEqual((await cli.execute(task)).status, 'passed', task.id)
})

test('requires a single final envelope and a matching tool result with real evidence', async () => {
  const task = requests.find(t => t.id === 'pc-tool-calling')!
  const call = { type: 'tool_use', id: 't', name: 'read_file', input: { file_path: 'README.md' } }
  const ok = { type: 'tool_result', name: 'read_file', id: 't', isError: false, result: '# 天枢' }
  for (const events of [[init, call, end], [init, call, ok, end, end], [init, call, ok],
    [init, call, { ...ok, id: 'other' }, end], [init, call, { ...ok, isError: true }, end]]) {
    assert.notEqual((await fixture(events).execute(task)).status, 'passed')
  }
  assert.equal((await fixture([init, call, ok, { ...end, result: '天枢' }]).execute(task)).verification?.state, 'passed')
})

test('missing oracle and missing metrics stay unknown', async () => {
  const task: TaskDefinition = { ...requests[0]!, check: undefined }
  const result = await fixture([init, end]).execute(task)
  assert.equal(result.verification?.state, 'unverified')
  assert.equal(summarizeStreamJson(JSON.stringify(end)).metrics.retries, undefined)
  const row = (costUsd?: number) => ({ status: 'passed', metrics: { turns: 1, toolCalls: 0, costUsd } } as BenchmarkRun)
  const stats = computeMatrixRow([row(1), row()], 'p', 'm', 's')
  assert.equal(stats.averageCostUsd, 1)
  assert.equal(stats.pricedRuns, 1)
  assert.match(generateMarkdownReport([stats], 's'), /1\/2/)
  assert.equal(computeMatrixRow([row()], 'p', 'm', 's').averageCostUsd, null)
})
