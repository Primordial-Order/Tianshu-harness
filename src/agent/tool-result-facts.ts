import type { ToolDisplayEvidence } from './loop-types.js'
import { readOutcome } from '../tools/read-outcome.js'

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** Both public event transports use the same allowlist. Do not pass through tool-owned objects. */
export function projectToolFacts(evidence?: ToolDisplayEvidence): Pick<ToolDisplayEvidence, 'read' | 'verification'> {
  const facts: Pick<ToolDisplayEvidence, 'read' | 'verification'> = {}
  const read = evidence?.read
  if (read && count(read.total) && Array.isArray(read.items) && read.items.length === Math.min(64, read.total)
      && read.items.every(i => ['full', 'partial', 'failed', 'skipped'].includes(i))) {
    const copy = readOutcome([...read.items], read.total)
    if (copy.succeeded === read.succeeded && copy.failed === read.failed && copy.skipped === read.skipped) facts.read = copy
  }
  const checks = evidence?.verification
  if (checks && ['passed', 'failed', 'unknown'].includes(checks.outcome)) {
    facts.verification = { outcome: checks.outcome }
    if (count(checks.passed) && count(checks.failed)) {
      facts.verification.passed = checks.passed
      facts.verification.failed = checks.failed
      if (count(checks.skipped)) facts.verification.skipped = checks.skipped
    }
  }
  return facts
}

/** Keep a single receipt distinct from the public batch totals and omit untrustworthy counts. */
export function displayReceipt(check: import('../tools/types.js').VerificationMetadata): import('./loop-types.js').DisplayReceipt {
  const { status, scope, outcome, executionState, coverageStatus, attribution, kind, stale, exitCode, passed, failed, skipped } = check
  const reliable = check.countsReliable === true && count(passed) && count(failed)
    && executionState === 'exited' && coverageStatus === 'complete' && !stale
  return {
    status, scope, outcome, executionState, coverageStatus, attribution, kind, stale, exitCode,
    ...(reliable ? { passed, failed, ...(count(skipped) ? { skipped } : {}) } : {}),
  }
}
