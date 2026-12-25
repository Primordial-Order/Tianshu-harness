import { historyText } from '../ui-history.js'
import type { ToolDisplayEvidence } from '../../agent/loop-types.js'
import { hasReadGaps } from '../../tools/read-outcome.js'

export interface ExecutionFact {
  label: string
  status: 'failed' | 'partial' | 'passed'
}

/** Only runtime receipts supply counts. Never infer test results from the output text. */
export function executionFact(evidence?: ToolDisplayEvidence, input?: Record<string, unknown>): ExecutionFact | undefined {
  const read = evidence?.read
  if (read && hasReadGaps(read) && read.total > 1) {
    const bits = [`读取 ${read.succeeded}/${read.total}`]
    if (read.failed) bits.push(`${read.failed} 项失败`)
    if (read.skipped) bits.push(`${read.skipped} 项跳过`)
    const index = read.items.indexOf('failed')
    const path = Array.isArray(input?.file_paths) && index >= 0 ? input.file_paths[index] : undefined
    const filename = typeof path === 'string' ? historyText(path).split(/[\\/]/).at(-1)?.replace(/\s+/g, ' ').trim() : ''
    if (filename) bits.push(filename)
    return { label: bits.join(' · '), status: read.succeeded ? 'partial' : 'failed' }
  }
  const tests = evidence?.verification
  if (tests && tests.outcome !== 'unknown') {
    const bits = [tests.outcome === 'passed' ? '验证通过' : '验证失败']
    if (tests.passed !== undefined && tests.failed !== undefined) {
      bits.push(`${tests.passed} 项通过`, `${tests.failed} 项失败`)
      if (tests.skipped) bits.push(`${tests.skipped} 项跳过`)
    }
    return { label: bits.join(' · '), status: tests.outcome }
  }
}
