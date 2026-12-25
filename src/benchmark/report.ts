import type { BenchmarkRun, CapabilityMatrixRow } from './types.js'
import { readBenchmarkRuns } from './store.js'

/**
 * Compute a single capability matrix row from a set of runs for the same
 * (provider, model, suiteId) combination.
 */
export function computeMatrixRow(
  runs: BenchmarkRun[],
  provider: string,
  model: string,
  suiteId: string,
): CapabilityMatrixRow {
  const legacy = runs.every(r => !r.verification)
  const passed = runs.filter(r => r.status === 'passed' && (legacy || r.verification?.state === 'passed')).length
  const failed = runs.filter(r => r.status === 'failed').length
  const blocked = runs.filter(r => r.status === 'blocked').length
  const total = runs.length

  // median turns: sort the turns values, pick middle
  const turns = runs
    .map(r => r.metrics.turns)
    .sort((a, b) => a - b)
  const medianTurns = computeMedian(turns)

  // median tool calls
  const toolCalls = runs
    .map(r => r.metrics.toolCalls)
    .sort((a, b) => a - b)
  const medianToolCalls = computeMedian(toolCalls)

  // average cost
  const costs = runs.flatMap(r => r.metrics.costUsd === undefined ? [] : [r.metrics.costUsd])
  const averageCostUsd = costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : null

  return {
    provider,
    model,
    suiteId,
    runs: total,
    passed,
    failed,
    blocked,
    passRate: total > 0 ? passed / total : 0,
    medianTurns,
    medianToolCalls,
    averageCostUsd: averageCostUsd === null ? (total ? null : 0) : Math.round(averageCostUsd * 1000000) / 1000000,
    pricedRuns: costs.length, legacy,
    executions: runs.filter(r => r.executed).length,
    unverified: runs.filter(r => r.verification?.state === 'unverified' && r.executed).length,
  }
}

function computeMedian(sorted: number[]): number {
  if (sorted.length === 0) return 0
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 0) {
    return Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 100) / 100
  }
  return sorted[mid]!
}

/**
 * Generate a Markdown capability matrix report from a store file.
 */
export function generateReportFromStore(
  storeFile: string,
  suiteId: string,
): string {
  const runs = readBenchmarkRuns(storeFile, { suiteId })

  // Group runs by (provider, model)
  const groups = new Map<string, BenchmarkRun[]>()
  for (const run of runs) {
    const key = `${run.provider}\x00${run.model}\x00${run.verification ? 'verified' : 'legacy'}`
    const existing = groups.get(key)
    if (existing) {
      existing.push(run)
    } else {
      groups.set(key, [run])
    }
  }

  const rows: CapabilityMatrixRow[] = []
  for (const [key, groupRuns] of groups) {
    const [provider, model] = key.split('\x00') as [string, string]
    rows.push(computeMatrixRow(groupRuns, provider!, model!, suiteId))
  }

  return generateMarkdownReport(rows, suiteId) + renderSessionSections(runs)
}

/**
 * Session-telemetry sections (2026-08-07 测量回路 Phase 1)：speculation observe
 * 各臂命中率 + provider 维度缓存对照。runs 里没有 session 数据时输出空串——
 * 旧报告字节不变。
 */
export function renderSessionSections(runs: BenchmarkRun[]): string {
  const parts: string[] = []

  const measured = runs.filter(r => r.verification && r.verification.source !== 'dry-run')
  if (measured.length) {
    const retries = measured.flatMap(r => r.metrics.retries ?? [])
    const cache = measured.flatMap(r => r.session?.cache ?? [])
    const reads = measured.flatMap(r => r.metrics.exploration ?? [])
    const advice = measured.flatMap(r => r.session?.advisories ?? [])
    const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
    const total = (values: number[]) => values.length ? sum(values) : '—'
    parts.push('', '## Execution observations', '',
      '- Model retries ' + total(retries) + ' (coverage ' + retries.length + '/' + measured.length + ')')
    if (cache.length) parts.push('- Main requests ' + total(cache.map(c => c.requests)) +
      ', side paths ' + total(cache.flatMap(c => c.sidePathRequests ?? [])) +
      ', retry rows ' + total(cache.flatMap(c => c.retryRequests ?? [])) + ' (logs ' + cache.length + '/' + measured.length + ')')
    if (reads.length) parts.push('- Read calls ' + sum(reads.map(r => r.readCalls)) +
      ', consecutive known-path pairs ' + sum(reads.map(r => r.serialPairs)) + ', rereads ' + sum(reads.map(r => r.rereads)) +
      ', failed items ' + sum(reads.map(r => r.failedItems)) + ', skipped ' + sum(reads.map(r => r.skippedItems)) +
      ', missing receipts ' + sum(reads.map(r => r.missingReceipts)) + ' (events ' + reads.length + '/' + measured.length + ')')
    if (advice.length) {
      const adopted = sum(advice.map(a => a.adopted)), holdout = sum(advice.map(a => a.holdoutAdopted))
      parts.push('- Delivered prompts with matching follow-up ' + adopted + '/' + (adopted + sum(advice.map(a => a.ignored))) +
        ', holdout ' + holdout + '/' + (holdout + sum(advice.map(a => a.holdoutIgnored))) +
        ', unresolved ' + sum(advice.map(a => a.unresolved)) + ' (observational, sessions ' + advice.length + '/' + measured.length + ')')
    }
  }

  // ── Speculation observe：按 provider×model×arm 聚合 would-hit 率 ──
  const armGroups = new Map<string, { enqueued: number; hits: number }>()
  for (const run of runs) {
    for (const [arm, stats] of Object.entries(run.session?.speculationStats ?? {})) {
      if (stats.enqueued === 0 && stats.hits === 0) continue
      const key = `${run.provider}\x00${run.model}\x00${arm}`
      const acc = armGroups.get(key) ?? { enqueued: 0, hits: 0 }
      acc.enqueued += stats.enqueued
      acc.hits += stats.hits
      armGroups.set(key, acc)
    }
  }
  if (armGroups.size > 0) {
    parts.push(
      '',
      '## Speculation Observe (would-hit / enqueued)',
      '',
      '| Provider | Model | Arm | Enqueued | Would-Hit | Rate |',
      '|----------|-------|-----|----------|-----------|------|',
    )
    for (const [key, { enqueued, hits }] of [...armGroups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const [provider, model, arm] = key.split('\x00') as [string, string, string]
      const rate = enqueued > 0 ? `${(hits / enqueued * 100).toFixed(1)}%` : '—'
      parts.push(`| ${provider} | ${model} | ${arm} | ${enqueued} | ${hits} | ${rate} |`)
    }
  }

  // ── Provider-dimension cache：spark 与官方同 wire 模型 id 的对照主体 ──
  const cacheGroups = new Map<string, { requests: number; input: number; cacheRead: number }>()
  for (const run of runs) {
    for (const bucket of run.session?.cache?.byProviderModel ?? []) {
      const key = `${bucket.provider ?? '(unknown)'}\x00${bucket.model}`
      const acc = cacheGroups.get(key) ?? { requests: 0, input: 0, cacheRead: 0 }
      acc.requests += bucket.requests
      acc.input += bucket.input
      acc.cacheRead += bucket.cacheRead
      cacheGroups.set(key, acc)
    }
  }
  if (cacheGroups.size > 0) {
    parts.push(
      '',
      '## Session Cache by Provider (main-turn rows)',
      '',
      '| Provider | Model | Requests | Input | Cache Read | Hit Rate |',
      '|----------|-------|----------|-------|------------|----------|',
    )
    for (const [key, { requests, input, cacheRead }] of [...cacheGroups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const [provider, model] = key.split('\x00') as [string, string]
      const rate = input > 0 ? `${(cacheRead / input * 100).toFixed(1)}%` : '—'
      parts.push(`| ${provider} | ${model} | ${requests} | ${input} | ${cacheRead} | ${rate} |`)
    }
  }

  if (parts.length === 0) return ''
  return '\n' + parts.join('\n') + '\n'
}

/**
 * Generate a Markdown capability matrix report from pre-computed rows.
 */
export function generateMarkdownReport(
  rows: CapabilityMatrixRow[],
  suiteId: string,
): string {
  const parts: string[] = [
    `# Benchmark Report: ${suiteId}`,
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
  ]

  if (rows.length === 0) {
    parts.push('No benchmark runs recorded for this suite.')
    return parts.join('\n')
  }

  parts.push(
    '| Provider | Model | Runs | Passed | Failed | Blocked | Pass Rate | Median Turns | Median Tool Calls | Avg Cost (USD) |',
    '|----------|-------|------|--------|--------|---------|-----------|--------------|-------------------|----------------|',
  )

  for (const row of rows) {
    const passRatePct = (row.passRate * 100).toFixed(1)
    const model = row.legacy ? `${row.model} (legacy)` : row.model
    const cost = row.averageCostUsd === null ? '—' : String(row.averageCostUsd)
    const coverage = row.pricedRuns === undefined ? '' : ` (${row.pricedRuns}/${row.runs})`
    parts.push(
      `| ${row.provider} | ${model} | ${row.runs} | ${row.passed} | ${row.failed} | ${row.blocked} | ${passRatePct}% | ${row.medianTurns} | ${row.medianToolCalls} | ${cost}${coverage} |`,
    )
  }

  parts.push('')
  for (const row of rows) {
    if (row.legacy || row.executions === undefined) continue
    parts.push(`- ${row.provider} / ${row.model} · executed ${row.executions}/${row.runs} · verified ${row.passed}/${row.runs} · unverified executions ${row.unverified}`)
  }
  parts.push('Costs include priced samples only (coverage in parentheses). Blocked includes missing evidence. Legacy pass rates predate independent verification.')

  return parts.join('\n')
}
