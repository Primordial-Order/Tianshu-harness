import type { DeliveryVerificationStatus } from '../agent/evidence-types.js'
import type { ToolDisplayEvidence } from '../agent/loop-types.js'
import { hasReadGaps } from '../tools/read-outcome.js'

export interface RunOutcome {
  status: 'completed' | 'partial' | 'failed' | 'cancelled' | 'blocked' | 'incomplete'
  answer: string
  completedTools: number
  failedTools: number
  partialTools: number
  modelRetries: number
  verification: DeliveryVerificationStatus
  reason?: string
}

/** Run-local facts. A later unrelated success never cancels an earlier failure. */
export class RunFacts {
  completedTools = 0
  failedTools = 0
  partialTools = 0
  modelRetries = 0
  cancelled = false
  blocked = false
  incomplete = false
  stopReason?: string
  verification: DeliveryVerificationStatus = 'unverified'
  private pending = new Set<string>()

  start(id: string): void { this.pending.add(id) }

  settle(id: string, isError: boolean, evidence?: ToolDisplayEvidence): void {
    this.pending.delete(id)
    if (isError || evidence?.verification?.outcome === 'failed') this.failedTools++
    else if (hasReadGaps(evidence?.read)) this.partialTools++
    else this.completedTools++
  }

  finish(answer: string, fatal?: string, goalAchieved?: boolean): RunOutcome {
    const status = this.cancelled ? 'cancelled'
      : this.blocked || this.verification === 'blocked' ? 'blocked'
      : fatal || this.verification === 'failed' ? 'failed'
      : goalAchieved === false || this.incomplete || this.pending.size ? 'incomplete'
      : this.failedTools && !this.completedTools && !this.partialTools ? 'failed'
      : this.failedTools || this.partialTools ? 'partial'
      : 'completed'
    return {
      status, answer, verification: this.verification,
      completedTools: this.completedTools, failedTools: this.failedTools,
      partialTools: this.partialTools, modelRetries: this.modelRetries,
      ...(fatal || this.stopReason ? { reason: fatal ?? this.stopReason } : {}),
    }
  }
}
