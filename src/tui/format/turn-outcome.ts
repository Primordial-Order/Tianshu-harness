import type { EvidenceSummary } from '../../agent/evidence-types.js'
import { verificationReceiptKey } from '../../agent/verification-attribution.js'
import type { VerificationMetadata } from '../../tools/types.js'
import { incompleteReceipt } from './execution-facts.js'

export interface TurnOutcome {
  status: 'completed' | 'blocked' | 'failed' | 'stopped'
  label: string
}

/** Keep the complete receipts (including coverage) but use the ledger's exact replacement key. */
function currentChecks(history: VerificationMetadata[]): VerificationMetadata[] {
  const checks = new Map<string, VerificationMetadata>()
  for (const check of history) {
    if (!check.stale) checks.set(verificationReceiptKey(check), check)
  }
  return [...checks.values()]
}

/** A command ending is not a verification receipt. A warning or incomplete evidence can only
 * downgrade the agent's final verdict. No command output or model text contributes to it. */
export function turnOutcome(summary: Partial<EvidenceSummary> | undefined, stopReason?: string, unexecuted = false): TurnOutcome {
  const modified = new Set(summary?.filesModified ?? []).size
  const prefix = modified ? `已改 ${modified} 个文件 · ` : ''
  const gate = summary?.gate?.state
  const result = summary?.verificationStatus
  if (stopReason === 'max_tokens') return { status: 'stopped', label: prefix + '输出已截断' }
  if (stopReason === 'aborted' || stopReason === 'cancelled') return { status: 'stopped', label: prefix + '已停止' }
  if (stopReason === 'max-turns') return { status: 'stopped', label: prefix + '已达轮次上限' }
  if (stopReason === 'wedged-loop') return { status: 'stopped', label: prefix + '重复失败 · 已停止' }
  if (stopReason === 'no-answer' || stopReason === 'no_answer') return { status: 'failed', label: prefix + '未收到有效回答' }
  if (stopReason === 'error') return { status: 'failed', label: prefix + '任务失败' }
  const history = summary?.verifications ?? []
  const checks = currentChecks(history)
  if (result === 'failed' || checks.some(c => c.status === 'failed' || c.outcome === 'failed')) {
    return { status: 'failed', label: prefix + '验证失败' }
  }
  if (result === 'blocked' || gate === 'RED' || gate === 'error' || checks.some(c => c.status === 'blocked')) {
    return { status: 'blocked', label: prefix + '验证受阻' }
  }
  if (unexecuted) return { status: 'blocked', label: prefix + '有操作未执行' }
  const uncertain = history.length > 0 && (!checks.length || checks.some(c =>
    c.status !== 'passed' || c.outcome === 'unknown' || incompleteReceipt(c)
    || (c.exitCode !== undefined && c.exitCode !== 0) || (c.countsReliable && (!!c.failed || c.passed === 0))))
  if (uncertain || (result !== 'verified' && (modified || history.length))) {
    return { status: 'blocked', label: prefix + '待验证' }
  }
  if (gate === 'YELLOW' || gate === 'warn') {
    // A read-only conversation can inherit a repository-level caution without having a verification task.
    const readOnly = result === 'unverified' && !modified && !history.length
      && !summary?.impactedTests?.length && !summary?.impactedFiles?.length
      && !summary?.gate?.blockingReason && !summary?.gate?.nextAction
    if (!readOnly) return { status: 'blocked', label: prefix + '需复核' }
  }
  if (result === 'verified') {
    const targeted = checks.length > 0 && checks.every(c => c.scope === 'targeted')
    return { status: 'completed', label: prefix + (targeted ? '定向验证通过' : '验证通过') }
  }
  return { status: 'completed', label: '本轮结束' }
}
