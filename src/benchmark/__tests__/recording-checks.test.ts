import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyRecording } from '../evidence.js'
import type { StreamJsonEvent as E } from '../../stream-json.js'
import type { TaskDefinition } from '../types.js'

const init: E = { type: 'system', subtype: 'init', session_id: 'a', cwd: '.', model: 'm' }
const end: Extract<E, { type: 'result' }> = { type: 'result', subtype: 'success', session_id: 'a', result: 'Tianshu', is_error: false }
const turn = (input: number, read: number): Extract<E, { type: 'turn_complete' }> => ({
  type: 'turn_complete', usage: { input_tokens: input, output_tokens: 5, cache_read_input_tokens: read },
})
const delta = (text: string): E => ({ type: 'text_delta', text })
const read = (file: string, result: string): E[] => [
  { type: 'tool_use', id: file, name: 'read_file', input: { file_path: file } },
  { type: 'tool_result', id: file, name: 'read_file', result, isError: false },
]
const a = turn(50, 0), b = turn(130, 48)
const project = read('README.md', '# 天枢')
const response = (result: string): E => ({ ...end, result })
const failed: E = { ...end, subtype: 'error', is_error: true, result: 'bad request' }
const provider: E = { type: 'error', error: 'bad request', category: 'client_error', http_status: 400 }
const good: Array<[TaskDefinition['check'], E[]]> = [
  ['stream', [delta('STREAM_'), delta('OK'), response('STREAM_OK')]],
  ['readme', [...project, end]],
  ['usage', [delta('USAGE_OK'), a, { ...end, result: 'USAGE_OK', usage: a.usage }]],
  ['cache', [...project, a, delta('CACHE_OK'), b, { ...end, result: 'CACHE_OK', usage: b.usage }]],
  ['provider_error', [provider, failed]],
  ['definition', [...read('src/api/provider.ts', 'function resolveCapabilities()'), response('src/api/provider.ts resolveCapabilities')]],
  ['stack', [...read('package.json', 'tsup typescript node --test'), response('TypeScript tsup node:test')]],
  ['relations', [...read('src/benchmark/types.ts', 'benchmarkRunSchema'), ...read('src/benchmark/store.ts', 'readBenchmarkRuns'),
    ...read('src/benchmark/report.ts', 'readBenchmarkRuns'), response('types benchmarkRunSchema store readBenchmarkRuns report')]],
]
for (const [key, events] of good) test('recording verifier ' + key + ' requires positive evidence', () => {
  assert.equal(verifyRecording([init, ...events], key).state, 'passed')
  assert.notEqual(verifyRecording([init, end], key).state, 'passed')
  assert.notEqual(verifyRecording([init, ...events.slice(1)], key).state, 'passed')
  assert.notEqual(verifyRecording([init, ...events, end], key).state, 'passed')
})
test('facts cannot be borrowed from another tool, incomplete cache observations or malformed numbers', () => {
  assert.notEqual(verifyRecording([init, ...read('README.md', 'unknown'), ...read('other.md', 'Tianshu'), end], 'readme').state, 'passed')
  assert.notEqual(verifyRecording([init, ...project, a, b, response('WRONG')], 'cache').state, 'passed')
  assert.notEqual(verifyRecording([init, ...project, a, turn(130, 99), response('CACHE_OK')], 'cache').state, 'passed')
  assert.notEqual(verifyRecording([init, { ...provider, http_status: 401 }, failed], 'provider_error').state, 'passed')
})
test('a diagnosed assertion can be an expected failure, a different failure cannot', () => {
  const outcome = { status: 'failed', failedTools: 1, completedTools: 0, partialTools: 0, modelRetries: 0,
    verification: 'failed', answer: 'AssertionError in math.test.ts' } as const
  const events: E[] = [init, { type: 'tool_use', name: 'run_tests', id: 'r', input: {} },
    { type: 'tool_result', name: 'run_tests', id: 'r', result: 'math.test.ts AssertionError', isError: true,
      verification: { outcome: 'failed', failed: 1, passed: 0 } }, { ...failed, outcome }]
  assert.equal(verifyRecording(events, 'test_diagnosis').state, 'passed')
  assert.notEqual(verifyRecording([...events.slice(0, -1), { ...failed, outcome: { ...outcome, reason: 'timeout' } }], 'test_diagnosis').state, 'passed')
  assert.notEqual(verifyRecording([init, end], 'test_diagnosis').state, 'passed')
})
