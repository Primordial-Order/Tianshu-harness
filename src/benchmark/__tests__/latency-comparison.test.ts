import { test } from 'node:test'
import assert from 'node:assert/strict'
import { observeReads } from '../exploration.js'
import { reasoningPairEligibility, summarizeLatencyTrials, type LatencyTrial } from '../latency-comparison.js'

function complete(): LatencyTrial[] {
  return Array.from({ length: 20 }, (_, task) => Array.from({ length: 3 }, (_, repeat) => (['baseline', 'candidate'] as const).map(arm => ({
    runId: 'run', taskId: `task-${task}`, repeat, arm, experiment: 'reasoning', model: 'm', provider: 'p',
    tags: [task < 10 ? 'simple' : task < 15 ? 'routine' : 'complex'], quality: 'passed' as const, result: { status: 'passed' },
    observations: [{ cacheGenerationId: 'g1', effort: arm === 'baseline' ? 'high' : 'medium', runFirstTextMs: arm === 'baseline' ? 1000 : 700, input: 100, cacheRead: 0 },
      { cacheGenerationId: 'g1', input: 100, cacheRead: 98 }],
  })))).flat(2)
}

test('read gates need repeatable verified gains and cannot promote offline, incomplete or mismatched pairs', () => {
  const rows: LatencyTrial[] = complete()
  for (const row of rows) {
    row.experiment = 'parallel'
    row.mode = 'live'
    row.snapshot = row.taskId + row.repeat
    row.build = 'build-a'
    row.durationMs = 1500
    if (row.tags.includes('simple')) row.tags.push('independent')
    if (row.arm === 'baseline') row.observations.push({ ...row.observations[1]! }, { ...row.observations[1]! })
    row.result = { status: 'passed', verification: { source: 'read-scenario', state: 'passed' },
      metrics: { costUsd: 0.01, retries: 0, exploration: { ...observeReads([], ''), readCalls: 3, knownFiles: 3 } },
      session: { model: row.model, cache: { requests: row.observations.length } } }
  }
  const summary = summarizeLatencyTrials(rows)
  assert.deepEqual(summary.reasons, [])
  assert.equal(summary.reads?.candidate.passAll3, 20)
  assert.equal(summary.reads?.candidate.passAt3, 20)
  assert.equal(summary.reads?.requestReduction, 0.5)
  assert.equal(summary.reads?.candidate.priced, 60)
  const candidate = rows.find(r => r.arm === 'candidate')!
  candidate.mode = 'offline'
  assert.equal(summarizeLatencyTrials(rows).eligibleForDefault, false)
  candidate.mode = 'live'
  candidate.snapshot = 'different'
  assert.ok(summarizeLatencyTrials(rows).reasons.includes('read_pair_mismatch'))
  candidate.result.verification!.state = 'unverified'
  candidate.result.metrics!.exploration!.writes++
  const rejected = summarizeLatencyTrials(rows)
  assert.ok(rejected.reasons.includes('read_evidence_incomplete'))
  assert.equal(rejected.reads?.candidate.passAll3, 19)
  assert.equal(rejected.reads?.candidate.passAt3, 20)
  assert.ok(rejected.reasons.includes('read_stability_regression'))
  for (const r of rows) if (r.arm === 'candidate') {
    r.observations.push({ ...r.observations[1]! }, { ...r.observations[1]! })
    r.result.session!.cache!.requests = 4
  }
  assert.ok(summarizeLatencyTrials(rows).reasons.includes('request_reduction_below_25_percent'))
})

test('only a complete reviewed trial with genuine wire contrast can meet the release gates', () => {
  assert.equal(reasoningPairEligibility([{ effort: 'high' }], [{ effort: 'high' }]), 'wire_equivalent')
  assert.equal(reasoningPairEligibility([], []), 'unknown')
  const rows = complete(), result = summarizeLatencyTrials(rows)
  assert.equal(result.eligibleForDefault, true)
  assert.equal(result.firstTextImprovement, 0.3)
  assert.equal(result.candidateCache.totalInput, 12000, 'cold input remains in totals')
  assert.equal(result.candidateCache.steadyHitRate, 0.98)
  const unreviewed = rows.map(r => ({ ...r, quality: 'unreviewed' as const }))
  assert.equal(summarizeLatencyTrials(unreviewed).eligibleForDefault, false)
  assert.equal(summarizeLatencyTrials(rows.slice(1)).eligibleForDefault, false)
})

test('wire-equivalent effort and mixed model runs cannot manufacture a speed win', () => {
  const rows = complete()
  for (const r of rows) r.observations[0]!.effort = 'high'
  assert.ok(summarizeLatencyTrials(rows).reasons.includes('no_effective_reasoning_contrast'))
  rows[0]!.model = 'other'
  assert.ok(summarizeLatencyTrials(rows).reasons.includes('requires_one_run_model_provider_experiment'))
  assert.equal(summarizeLatencyTrials([...rows, rows[1]!]).eligibleForDefault, false)
})

test('a new image-budget generation is cold, never counted as steady cached input', () => {
  const rows = complete()
  for (const r of rows) r.observations.push({ cacheGenerationId: 'g2', input: 10_000, cacheRead: 0, generationReason: 'image_budget' })
  const report = summarizeLatencyTrials(rows)
  assert.equal(report.candidateCache.steadyHitRate, 0.98)
  assert.equal(report.candidateCache.coldOrTransitionRequests, 120)
  assert.equal(report.candidateCache.totalInput, 612000)
  for (const r of rows) delete r.observations[1]!.cacheGenerationId
  assert.ok(summarizeLatencyTrials(rows).reasons.includes('cache_observations_incomplete'))
})

test('release gates reject uneven repeat coverage even when all 60 pairs exist', () => {
  const rows = complete()
  for (const row of rows) if (row.taskId === 'task-18' && row.repeat === 2) {
    row.taskId = 'task-19'; row.repeat = 3
  }
  assert.equal(summarizeLatencyTrials(rows).eligibleForDefault, false)
})

test('release gates reject invalid latency and cache observations instead of reporting artificial wins', () => {
  const latency = complete()
  for (const row of latency) if (row.arm === 'candidate') row.observations[0]!.runFirstTextMs = -1
  assert.equal(summarizeLatencyTrials(latency).eligibleForDefault, false)
  const cache = complete()
  for (const row of cache) row.observations[1]!.cacheRead = 200
  assert.equal(summarizeLatencyTrials(cache).eligibleForDefault, false)
})
