import type { FleetWorkerView } from '../fleet-registry.js'
import { historyText } from '../ui-history.js'
import type { TasksData, TasksGroup, TasksWorkerRow, TasksWorkerStatus } from '../format/overlay.js'

export function groupFleet(workers: FleetWorkerView[], filter: TasksData['filter']): TasksData {
  const byParent = new Map<string, TasksWorkerRow[]>()
  for (const worker of workers) {
    const { workerId, shortLabel, profile, authority, status, activity, elapsedMs, toolUseCount, tokenCount, failureReason } = worker
    const rows = byParent.get(worker.parentToolId) ?? []
    rows.push({
      workerId, shortLabel, profile, authority, status, activity, elapsedMs, toolUseCount, tokenCount,
      objective: worker.contract?.objective, unread: worker.unread && worker.terminal, failureReason,
    })
    byParent.set(worker.parentToolId, rows)
  }
  return {
    groups: Array.from(byParent, ([id, rows]) => group(id, rows)), filter,
    completedCount: workers.filter(w => w.terminal).length,
  }
}

export interface UnifiedTaskFacts {
  main?: { active: boolean; title: string; outcome?: string; status: 'running' | 'awaiting-input' | 'awaiting-approval' | 'stopping' | 'stopped' | 'completed' | 'failed' | 'blocked'; elapsedMs: number }
  jobs?: Array<{ id: string; command: string; status: string; startedAt: number; endedAt?: number; exitCode?: number }>
  now?: number
}

const TERMINAL = new Set<TasksWorkerStatus>(['completed', 'failed', 'stopped', 'blocked', 'escalated', 'exited'])
const NEEDS_ME = new Set<TasksWorkerStatus>(['awaiting-input', 'awaiting-approval', 'blocked', 'escalated', 'failed'])
const SUPPLIED_STATES = new Set<TasksWorkerStatus>(['queued', 'running', 'awaiting-input', 'awaiting-approval', 'completed', 'failed', 'stopping', 'stopped', 'blocked', 'escalated'])

function isTerminal(row: TasksWorkerRow): boolean { return row.terminal ?? TERMINAL.has(row.status) }

function priority(row: TasksWorkerRow): number {
  if (row.status === 'awaiting-approval' || row.status === 'awaiting-input') return 0
  if (row.status === 'blocked' || row.status === 'escalated') return 1
  if (row.status === 'failed') return 2
  return isTerminal(row) ? 4 : 3
}

function group(parentToolId: string, workers: TasksWorkerRow[], title?: string): TasksGroup {
  return { parentToolId, title, workers, total: workers.length, done: workers.filter(row => row.status === 'completed').length, failed: workers.filter(row => row.status === 'failed').length, running: workers.filter(row => row.status === 'running').length }
}

/** Union supplied foreground, worker and job facts before applying the UI filter. */
export function projectUnifiedTasks(base: TasksData, facts: UnifiedTaskFacts): TasksData {
  const groups: TasksGroup[] = []
  const main = facts.main
  if (main && (main.active || main.status !== 'running')) {
    groups.push(group('main', [{ workerId: 'main', owner: 'main', shortLabel: main.title, profile: '', status: main.status, objective: main.title, activity: main.outcome, elapsedMs: main.elapsedMs, terminal: TERMINAL.has(main.status) }], '主任务'))
  }
  for (const source of base.groups) {
    const workers = source.workers.map(row => ({ ...row, owner: row.owner ?? 'worker' as const }))
    if (workers.length) groups.push(group(source.parentToolId, workers, source.title))
  }
  const now = facts.now ?? Date.now()
  const jobs = (facts.jobs ?? []).map(job => {
    const status: TasksWorkerStatus = job.status === 'killed' ? 'stopped'
      : job.status === 'exited' ? job.exitCode === undefined ? 'exited' : job.exitCode === 0 ? 'completed' : 'failed'
        : SUPPLIED_STATES.has(job.status as TasksWorkerStatus) ? job.status as TasksWorkerStatus : 'unknown'
    const terminal = TERMINAL.has(status) || job.endedAt !== undefined
    const end = terminal ? job.endedAt : now
    return { workerId: `job:${job.id}`, owner: 'job' as const, shortLabel: job.id, profile: '', status, rawStatus: job.status, activity: historyText(job.command), elapsedMs: end === undefined ? 0 : Math.max(0, end - job.startedAt), elapsedKnown: end !== undefined, terminal, exitCode: job.exitCode }
  })
  if (jobs.length) groups.push(group('jobs', jobs, '后台任务'))
  const completedCount = groups.reduce((count, current) => count + current.workers.filter(isTerminal).length, 0)
  // Split mixed batches by urgency, retaining parent identity and stable dispatch order.
  const buckets: TasksGroup[][] = Array.from({ length: 5 }, () => [])
  for (const current of groups) {
    const byPriority = new Map<number, TasksWorkerRow[]>()
    for (const row of current.workers) {
      if (base.filter === 'running' && row.status !== 'running') continue
      if (base.filter === 'needs-me' && !NEEDS_ME.has(row.status)) continue
      if (base.filter === 'completed' && !isTerminal(row)) continue
      const rank = priority(row)
      const matching = byPriority.get(rank) ?? []
      matching.push(row)
      byPriority.set(rank, matching)
    }
    for (const [rank, rows] of byPriority) buckets[rank]!.push(group(current.parentToolId, rows, current.title))
  }
  const visible = buckets.flat()
  return { groups: visible, filter: base.filter, completedCount }
}
