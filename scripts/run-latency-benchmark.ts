import { parseArgs } from 'node:util'
import { readFileSync, appendFileSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { gradeReadScenario, readScenarios, stageReadScenario } from '../src/benchmark/read-scenarios.js'
import { loadTaskSuite } from '../src/benchmark/task-suite.js'
import { createRivetCliBenchmarkExecutor } from '../src/benchmark/executor.js'
import { reasoningPairEligibility, type LatencyObservation } from '../src/benchmark/latency-comparison.js'

const { values } = parseArgs({ options: {
  offline: { type: 'boolean', default: false }, workspace: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' },
  experiment: { type: 'string', default: 'reasoning' }, run: { type: 'boolean', default: false },
  output: { type: 'string' }, 'agent-entry': { type: 'string', default: 'dist/main.js' },
} })
const reads = values.experiment === 'parallel' || values.experiment === 'batch'
if (!reads && !['reasoning', 'prompt'].includes(values.experiment!)) throw new Error('experiment must be reasoning, prompt, parallel or batch')
if (!reads && values.offline) throw new Error('--offline is available for read experiments only')
const suite = reads ? { tasks: readScenarios('preview').map(s => s.task) } : loadTaskSuite(resolve('benchmark/tasks/latency-readonly.json'))
const provider = values.offline ? 'deepseek' : values.provider
const model = values.offline ? 'deepseek-flash' : values.model
if (!values.run) {
  console.log(JSON.stringify({ experiment: values.experiment, mode: values.offline ? 'offline' : 'live', tasks: suite.tasks.length, repeats: 3, arms: 2, executions: 120,
    quality: 'requires independent per-task review; process exit is not a quality verdict', tasksByKind: { simple: 10, routine: 5, complex: 5 } }, null, 2))
} else {
  if (!provider || !model || !values.output || (!reads && !values.workspace))
    throw new Error('Provide --output, --provider and --model for live trials, plus --workspace for reasoning or prompt')
  if (!reads && resolve(values.workspace!) === process.cwd()) throw new Error('Use a separate benchmark checkout, not the shared development workspace')
  const output = resolve(values.output), runId = randomUUID()
  mkdirSync(dirname(output), { recursive: true })
  const entryPoint = resolve(values['agent-entry']!)
  const build = createHash('sha256').update(readFileSync(entryPoint)).digest('hex')
  for (let repeat = 0; repeat < 3; repeat++) for (const [index, task] of suite.tasks.entries()) {
    const fixture = reads ? readScenarios(runId + '/' + repeat)[index]! : undefined
    const snapshot = fixture && createHash('sha256').update(JSON.stringify(fixture)).digest('hex')
    const pair: Partial<Record<'baseline' | 'candidate', LatencyObservation[]>> = {}
    // Alternate order so warming and provider load do not always favour one arm.
    const order = reads ? index + repeat + parseInt(runId[0]!, 16) : repeat
    for (const arm of order % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      const root = join(dirname(output), `sessions-${runId}`, `${task.id}-${repeat}-${arm}`)
      const enabled = arm === 'candidate' ? '1' : '0'
      const cwd = fixture ? join(root, 'workspace') : resolve(values.workspace!)
      if (fixture) stageReadScenario(fixture, cwd)
      const env = values.offline ? {
        PATH: process.env.PATH, HOME: join(root, 'home'), RIVET_HOME: join(root, 'home', '.rivet'),
        SystemRoot: process.env.SystemRoot, NO_COLOR: '1', DEEPSEEK_API_KEY: 'offline-fixture', RIVET_OFFLINE_READING: '1',
        NODE_OPTIONS: '--import=' + new URL('./fixtures/read-experiment-offline.mjs', import.meta.url).href,
      } : process.env
      const executor = createRivetCliBenchmarkExecutor({ cwd, entryPoint, resultDetails: true,
        ...(fixture ? { grade: gradeReadScenario(fixture), expectPartial: !!fixture.missing } : {}),
        provider, model, sessionDataRoot: root, allowWriteTools: false,
        env: { ...env, RIVET_BENCH_READ_STRATEGY: reads && arm === 'candidate' ? values.experiment : 'default',
          RIVET_LATENCY_REASONING_EXPERIMENT: values.experiment === 'reasoning' ? enabled : '0',
          RIVET_LATENCY_PROMPT_EXPERIMENT: values.experiment === 'prompt' ? enabled : '0' } })
      const start = performance.now()
      const result = await executor.execute(task)
      const durationMs = performance.now() - start
      if (fixture) {
        // Keep stdout, error bodies and prompts out of aggregate reports.
        if (result.failures) result.failures = result.failures.map(f => ({ class: f.class, message: f.class }))
        if (result.verification?.source !== 'read-scenario' && result.verification) delete result.verification.reason
      }
      let observations: LatencyObservation[] = []
      if (result.session?.sessionId) {
        try {
          observations = readFileSync(join(root, task.id, result.session.sessionId, 'cache-log.jsonl'), 'utf8').trim().split('\n')
            .map(line => JSON.parse(line)).filter(row => row.event === undefined).map(row => ({
              ttftMs: row.ttftMs, firstTextMs: row.firstTextMs, runFirstTextMs: row.runFirstTextMs, preRequestMs: row.preRequestMs, requestDurationMs: row.requestDurationMs,
              input: row.input, cacheRead: row.cacheRead, model: row.model, provider: row.provider,
              effort: row.wire?.options?.reasoning_effort ?? row.wire?.options?.reasoning?.effort ?? row.wire?.options?.output_config?.effort,
              generationReason: row.continuity?.generationReason, cacheGenerationId: row.continuity?.cacheGenerationId,
            }))
        } catch { /* failed runs retain unknown observations */ }
      }
      appendFileSync(output, JSON.stringify({ runId, taskId: task.id, tags: task.tags, repeat, arm, experiment: values.experiment,
        provider, model, build, snapshot, durationMs, mode: values.offline ? 'offline' : 'live',
        result, observations, quality: 'unreviewed' }) + '\n', { mode: 0o600 })
      console.log(`${task.id} repeat=${repeat + 1} ${arm}: ${result.status}`)
      pair[arm as 'baseline' | 'candidate'] = observations
    }
    if (values.experiment === 'reasoning' && task.tags.includes('simple')
      && reasoningPairEligibility(pair.baseline ?? [], pair.candidate ?? []) !== 'eligible') {
      throw new Error('Reasoning experiment has no verified wire contrast; both runs are retained. Choose a provider with a distinct medium level; existing capability mappings were preserved.')
    }
  }
}
