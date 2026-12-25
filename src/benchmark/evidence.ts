import type { StreamJsonEvent } from '../stream-json.js'
import type { TaskDefinition, Verification } from './types.js'

type EventOf<T extends StreamJsonEvent['type']> = Extract<StreamJsonEvent, { type: T }>

/** Keep only the recording for this execution. Non-protocol diagnostics are ignored. */
export function parseBenchmarkEvents(stdout: string): StreamJsonEvent[] {
  const events: StreamJsonEvent[] = []
  for (const line of stdout.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line)
      if (typeof event?.type === 'string') events.push(event)
    } catch { /* diagnostic */ }
  }
  return events
}

type ToolOutput = { call: EventOf<'tool_use'>; result: EventOf<'tool_result'> }
export type RecordingCheck = (outputs: ToolOutput[], end: EventOf<'result'>, events: StreamJsonEvent[]) => Verification

export function verifyRecording(events: StreamJsonEvent[], check?: TaskDefinition['check'], grade?: RecordingCheck): Verification {
  const source = check ?? 'events'
  const fail = (reason: string): Verification => ({ state: 'failed', source, reason })
  const missing = (reason: string): Verification => ({ state: 'unverified', source, reason })
  const pass: Verification = { state: 'passed', source }
  const start = events[0]
  const end = events.at(-1)
  if (start?.type !== 'system' || start.subtype !== 'init' || !start.session_id ||
      end?.type !== 'result' || end.session_id !== start.session_id ||
      events.filter(e => e.type === 'result' || e.type === 'system').length !== 2) {
    return fail('Missing, duplicate or mismatched run envelope')
  }
  const pending = new Map<string, EventOf<'tool_use'>>()
  const finished = new Set<string>()
  const outputs: ToolOutput[] = []
  for (const e of events) {
    if (e.type === 'tool_use') {
      if (!e.id || !e.name || pending.has(e.id) || finished.has(e.id)) return fail('Invalid or duplicate tool call')
      pending.set(e.id, e)
    } else if (e.type === 'tool_result') {
      const call = pending.get(e.id)
      if (!call || call.name !== e.name || typeof e.isError !== 'boolean' || typeof e.result !== 'string') {
        return fail('Tool result does not match the pending call')
      }
      pending.delete(e.id)
      finished.add(e.id)
      outputs.push({ call, result: e })
    }
  }
  if (pending.size) return fail('Missing tool result')
  if (grade) return grade(outputs, end, events)
  if (check === 'provider_error') {
    const errors = events.filter(e => e.type === 'error')
    return end.is_error && end.subtype === 'error' && errors.length === 1 &&
      errors[0]?.category === 'client_error' && errors[0]?.http_status === 400 && outputs.length === 0
      ? pass : missing('Requires an injected, structured HTTP 400 provider error')
  }
  if (check === 'test_diagnosis') {
    const failures = outputs.filter(o => o.result.isError || o.result.verification?.outcome === 'failed')
    const test = failures[0]?.result
    const facts = end.outcome
    if (!facts || !test?.verification) return missing('Requires a structured failing test result')
    const file = test.result.match(/[\w.-]+\.(?:test|spec)\.[\w]+/)?.[0]
    return failures.length === 1 && test.name === 'run_tests' && test.verification.outcome === 'failed' &&
      test.verification.failed && test.verification.failed > 0 && /AssertionError|assertion failed/i.test(test.result) &&
      !events.some(e => e.type === 'error') && end.is_error && end.subtype === 'error' &&
      (facts.status === 'failed' || facts.status === 'partial') && !facts.reason && facts.failedTools === 1 &&
      !facts.partialTools && /assert|断言/i.test(facts.answer) && file && facts.answer.includes(file)
      ? pass : fail('Requires a diagnosed assertion failure in the matching test')
  }
  if (end.is_error !== false || end.subtype !== 'success' || events.some(e => e.type === 'error')) return fail('Execution failed')
  if (end.outcome && end.outcome.status !== 'completed') return fail('Inconsistent end state')
  if (!check) return missing('No task verifier')
  const answer = typeof end.result === 'string' ? end.result.trim() : ''
  const text = events.flatMap(e => e.type === 'text_delta' ? [e.text] : []).join('').trim()
  const ok = (value: boolean, reason: string) => value ? pass : fail(reason)
  const turns = events.filter(e => e.type === 'turn_complete')
  const success = outputs.filter(({ result }) => !result.isError && result.result.trim() &&
    !result.read?.failed && !result.read?.skipped)
  const read = (path: string, marker?: RegExp) => success.some(({ call, result }) => {
    if (call.name !== 'read_file') return false
    const files = Array.isArray(call.input?.file_paths) ? call.input.file_paths : [call.input?.file_path]
    const index = files.findIndex(p => typeof p === 'string' && ('/' + p.replaceAll('\\', '/')).endsWith('/' + path))
    if (index < 0) return false
    const section = files.length === 1 ? result.result : result.result.split('── ' + path + ' ──\n')[1]?.split('\n── ')[0]
    return !!section && (!marker || marker.test(section))
  })
  switch (check) {
    case 'stream':
      return ok(text === 'STREAM_OK' && answer === text && !outputs.length, 'Missing or incorrect streamed response')
    case 'readme':
      return ok(read('README.md', /天枢|tianshu/i) && /天枢|tianshu/i.test(answer) && outputs.length === 1,
        'Expected project marker in a completed README.md read')
    case 'usage': {
      const u = end.usage
      if (!u || u.estimated || u.cacheCoverage?.unknown || u.input_tokens === undefined || u.output_tokens === undefined) {
        return missing('Provider usage unavailable')
      }
      return ok(!outputs.length && turns.length === 1 && Number.isSafeInteger(u.input_tokens) && Number.isSafeInteger(u.output_tokens) &&
        u.input_tokens > 0 && u.output_tokens > 0 &&
        turns[0]?.usage?.input_tokens === u.input_tokens && turns[0].usage.output_tokens === u.output_tokens &&
        text === 'USAGE_OK' && answer === text, 'Missing turn or inconsistent cumulative usage')
    }
    case 'cache': {
      if (turns.length !== 2 || !read('README.md')) return missing('Requires two comparable turns')
      const [a, b] = turns.map(t => t.usage)
      if (!a || !b || a.estimated || b.estimated || a.cacheCoverage?.unknown || b.cacheCoverage?.unknown ||
          a.cache_read_input_tokens === undefined || b.cache_read_input_tokens === undefined ||
          !a.input_tokens || !b.input_tokens || b.input_tokens <= a.input_tokens) return missing('Cache observation unavailable')
      if (answer !== 'CACHE_OK' || text !== answer || outputs.length !== 1) return fail('Incorrect cache probe')
      if (!end.usage || end.usage.input_tokens !== b.input_tokens || end.usage.cache_read_input_tokens !== b.cache_read_input_tokens)
        return missing('No matching final cache snapshot')
      if (![a.input_tokens, b.input_tokens, a.cache_read_input_tokens, b.cache_read_input_tokens].every(Number.isSafeInteger) ||
          a.cache_read_input_tokens < 0 || a.cache_read_input_tokens > a.input_tokens) return fail('Invalid cache measurement')
      const delta = b.cache_read_input_tokens - a.cache_read_input_tokens
      return delta <= 0 ? missing('No observed cache reuse') : ok(delta <= b.input_tokens - a.input_tokens, 'Inconsistent cache delta')
    }
    case 'stack':
      return ok(read('package.json') && /typescript/i.test(answer) && /tsup/i.test(answer) && /node:test|node --test/i.test(answer), 'Missing stack or package evidence')
    case 'definition':
      return ok(answer.includes('src/api/provider.ts') && answer.includes('resolveCapabilities') &&
        (read('src/api/provider.ts', /function resolveCapabilities/) ||
          success.some(x => ['grep', 'repo_map', 'repo_graph', 'ast_grep'].includes(x.call.name)
            && x.result.result.includes('src/api/provider.ts') && x.result.result.includes('function resolveCapabilities'))), 'Missing definition or location')
    case 'relations':
      return ok(['types', 'store', 'report'].every(s => read('src/benchmark/' + s + '.ts') && answer.includes(s))
        && answer.includes('benchmarkRunSchema') && answer.includes('readBenchmarkRuns'), 'Missing sources or schema/import facts')

  }
}
