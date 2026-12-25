import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSystemPrompt } from '../../prompt/static.js'
import type { StreamJsonEvent as E } from '../../stream-json.js'
import { observeReads, summarizeAdvisories } from '../exploration.js'
import { readScenarios, gradeReadScenario } from '../read-scenarios.js'
import { verifyRecording } from '../evidence.js'

const turn: E = { type: 'turn_complete', usage: {} }
const call = (id: string, input: Record<string, unknown>, name = 'read_file'): E => ({ type: 'tool_use', id, input, name })
const done = (id: string, result = 'data', name = 'read_file'): E => ({
  type: 'tool_result', name, id, result, isError: false, read: { total: 1, succeeded: 1, failed: 0, skipped: 0, items: ['full'] },
})

test('opportunities use only literal names from the initial request before a barrier', () => {
  const a = call('1', { file_path: 'a.ts' }), b = call('2', { file_path: 'b.ts' })
  const serial = [a, done('1'), turn, b, done('2'), turn]
  const prompt = 'Compare a.ts with b.ts.'
  const seen = observeReads(serial, prompt)
  assert.equal(seen.serialPairs, 1)
  assert.equal(seen.knownFiles, 2)
  assert.equal(seen.readCalls, 2)
  assert.doesNotMatch(JSON.stringify(seen), /a\.ts|b\.ts|Compare/)
  assert.equal(observeReads(serial, 'data.ts and b.ts').serialPairs, 0)
  assert.equal(observeReads([a, done('1'), b, done('2'), turn], prompt).serialPairs, 0)
  for (const barrier of [call('3', {}, 'edit_file'), call('3', {}, 'bash'), call('3', { file_path: 'a.ts', focus: 'a' }),
    { ...done('x'), isError: true } as E]) {
    assert.equal(observeReads([a, done('1'), turn, barrier, b, done('2')], prompt).serialPairs, 0)
  }
  assert.equal(observeReads([...serial, call('3', { file_path: 'a.ts' })], prompt).rereads, 1)
})

test('advisory adoption and holdout are counted separately and deduplicated', () => {
  const rows = [
    { kind: 'advisory-outcome', deliveryId: 'a', outcome: 'adopted' },
    { kind: 'advisory-holdout', deliveryId: 'b', outcome: 'ignored' },
    { kind: 'advisory-unresolved', deliveryId: 'c' },
  ]
  assert.deepEqual(summarizeAdvisories([...rows, ...rows].map(r => JSON.stringify(r)).join('\n')),
    { adopted: 1, ignored: 0, holdoutAdopted: 0, holdoutIgnored: 1, unresolved: 1 })
  assert.equal(summarizeAdvisories('not a recording'), undefined)
})

test('paired tasks have deterministic inputs, exact receipts and no free pass for memorized answers', () => {
  const cases = readScenarios('pair')
  assert.equal(cases.length, 20)
  assert.deepEqual(cases, readScenarios('pair'))
  assert.notDeepEqual(cases, readScenarios('other'))
  for (const [tag, n] of [['simple', 10], ['routine', 5], ['complex', 5]] as const)
    assert.equal(cases.filter(c => c.task.tags.includes(tag)).length, n)
  const fixture = cases[0]!
  const init: E = { type: 'system', subtype: 'init', session_id: 's', cwd: '.', model: 'm' }
  const end: E = { type: 'result', session_id: 's', subtype: 'success', is_error: false, result: fixture.answer }
  const grade = (events: E[]) => verifyRecording(events, undefined, gradeReadScenario(fixture))
  assert.notEqual(grade([init, end]).state, 'passed')
  const tools = Object.entries(fixture.files).flatMap(([p, content]) => [call(p, { file_path: p }), done(p, content)])
  assert.equal(grade([init, ...tools, turn, end]).state, 'passed')
  assert.notEqual(grade([init, ...tools.slice(2), turn, end]).state, 'passed')
  assert.notEqual(grade([init, ...tools, call('extra', {}, 'write_file'), done('extra', '', 'write_file'), turn, end]).state, 'passed')
  assert.notEqual(grade([init, ...tools, turn, { ...end, result: 'wrong' }]).state, 'passed')
})

test('a read experiment substitutes one stable instruction in main only, with no byte growth', () => {
  const saved = process.env.RIVET_BENCH_READ_STRATEGY
  const tools = [{ name: 'read_file', description: 'read', input_schema: { type: 'object' as const, properties: {} } }]
  try {
    delete process.env.RIVET_BENCH_READ_STRATEGY
    const base = buildSystemPrompt({ tools })
    const agent = buildSystemPrompt({ tools, audience: 'subagent' })
    for (const mode of ['parallel', 'batch']) {
      process.env.RIVET_BENCH_READ_STRATEGY = mode
      const candidate = buildSystemPrompt({ tools })
      assert.notEqual(candidate, base)
      assert.equal(Buffer.byteLength(candidate), Buffer.byteLength(base))
      assert.equal(buildSystemPrompt({ tools, audience: 'subagent' }), agent)
    }
    process.env.RIVET_BENCH_READ_STRATEGY = 'unknown'
    assert.equal(buildSystemPrompt({ tools }), base)
  } finally {
    if (saved === undefined) delete process.env.RIVET_BENCH_READ_STRATEGY
    else process.env.RIVET_BENCH_READ_STRATEGY = saved
  }
})
