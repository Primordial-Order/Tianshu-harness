import { historyText } from '../ui-history.js'
import type { ToolDisplayEvidence } from '../../agent/loop-types.js'
import { hasReadGaps, readDiagnostic } from '../../tools/read-outcome.js'
import { isCollapsibleBashCommand } from './collapsed-bash.js'

export type ExecutionFact = {
  label: string
  status: 'failed' | 'partial' | 'passed' | 'exit' | 'empty' | 'launched' | 'attention'
}

const validCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0

/** Skip the UI's echoed command. This excerpt never determines success, failure or counts. */
export function executionExcerpt(content: string, input?: Record<string, unknown>): string | undefined {
  const command = typeof input?.command === 'string' ? historyText(input.command).trim() : ''
  return historyText(content.slice(0, 2048)).split('\n').find(line => {
    const text = line.trim()
    if (!text) return false
    return !command || text.replace(/^[✗✓×!·+x*-]\s+/, '').replace(/\s+\([\d.]+s\)$/, '') !== command
  })?.trim()
}

export function incompleteReceipt(check: NonNullable<ToolDisplayEvidence['receipt']>): boolean {
  return check.status === 'blocked' || check.attribution === 'opaque' || check.scope === 'unknown'
    || (check.executionState !== undefined && check.executionState !== 'exited')
    || check.coverageStatus === 'partial'
    || (check.kind === 'test' && check.coverageStatus !== 'complete')
}

/** Only runtime receipts supply counts. Never infer outcomes or counts from the output text. */
export function executionFact(evidence?: ToolDisplayEvidence, input?: Record<string, unknown>, isError = false): ExecutionFact | undefined {
  const read = evidence?.read
  if (read && hasReadGaps(read) && read.total > 1) {
    const bits = [`读取 ${read.succeeded}/${read.total}`]
    if (read.failed) bits.push(`${read.failed} 项失败`)
    if (read.skipped) bits.push(`${read.skipped} 项跳过`)
    const index = read.items.indexOf('failed')
    const path = Array.isArray(input?.file_paths) && index >= 0 ? input.file_paths[index] : undefined
    const filename = typeof path === 'string' ? historyText(path).split(/[\\/]/).at(-1)?.replace(/\s+/g, ' ').trim() : ''
    if (filename) bits.push(filename)
    const reason = evidence?.readDiagnostics?.find(item => item.index === index)
    if (index >= 0 && reason && readDiagnostic(index, reason)) bits.push(reason.code)
    return { label: bits.join(' · '), status: read.succeeded && !isError ? 'partial' : 'failed' }
  }
  if (!evidence) return
  const check = evidence.receipt
  const checks = check ? [check, ...evidence.additionalReceipts ?? []] : evidence.additionalReceipts ?? []
  // A multi-batch tool copies its first result. That code/command isn't the whole run.
  const batch = checks.length > 1
  const rawCode = batch ? undefined : evidence.exitCode ?? check?.exitCode
  const code = Number.isSafeInteger(rawCode) ? rawCode : undefined
  const exit = code === undefined ? '' : ' · 退出 ' + code
  const cmd = batch ? undefined : evidence.command ?? input?.command
  const command = typeof cmd === 'string' ? historyText(cmd).replace(/\s+/g, ' ').trim() : ''
  const commandFact = (status: ExecutionFact['status'], label: string): ExecutionFact =>
    ({ status, label: command ? label + '  ' + command : label })
  if (evidence.disposition === 'blocked') return commandFact('failed', '策略阻止 · 未执行')
  if (evidence.disposition === 'denied') return commandFact('attention', '未获批准 · 未执行')
  if (evidence.backgroundJobId && !isError) {
    return commandFact('launched', '后台任务已启动 · ' + historyText(evidence.backgroundJobId))
  }
  if (evidence.commandState === 'yielded') return commandFact('attention', '已让出')
  if (evidence.searchOutcome && !isError) {
    const pattern = typeof input?.pattern === 'string' ? '  ' + historyText(input.pattern).replace(/\s+/g, ' ').trim() : ''
    return evidence.searchOutcome === 'empty'
      ? { status: 'empty', label: '无匹配' + pattern }
      : { status: 'partial', label: '搜索不完整' + pattern }
  }
  if (evidence.commandState === 'cancelled' || check?.executionState === 'cancelled') return commandFact('attention', '已中止')
  if (check?.executionState === 'timed_out' || evidence.errorClass === 'timeout' || code === -1) return commandFact('failed', '已超时')
  if (check?.executionState === 'failed_to_start' || evidence.errorClass === 'environment' || code === 126 || code === 127) {
    return commandFact('failed', '启动失败' + exit)
  }
  if (checks.some(c => c.stale)) return commandFact('partial', '验证已过期' + exit)
  const tests = evidence.verification ?? checks[0]
  if (tests) {
    const counts = (!batch || !!evidence.verification) && validCount(tests.passed) && validCount(tests.failed)
    const failed = isError || tests.outcome === 'failed'
      || (evidence.exitCode !== undefined && evidence.exitCode !== 0) || (counts && tests.failed! > 0)
      || checks.some(c => c.status === 'failed' || c.outcome === 'failed'
        || (c.exitCode !== undefined && c.exitCode !== 0) || (c.failed ?? 0) > 0)
    const incomplete = (batch && !evidence.verification) || checks.some(c =>
      incompleteReceipt(c) || c.outcome === 'unknown' || c.passed === 0)
    if (!failed && (incomplete || tests.outcome !== 'passed' || (counts && tests.passed === 0))) {
      return commandFact('partial', (checks.some(c => c.status === 'blocked') ? '验证受阻' : '验证未确认') + exit)
    }
    const targeted = checks.length > 0 && checks.every(c => c.scope === 'targeted')
    const bits = [failed ? '验证失败' : targeted ? '定向验证通过' : '验证通过']
    if (counts && !(failed && !tests.failed)) {
      bits.push(`${tests.passed} 项通过`, `${tests.failed} 项失败`)
      if (tests.skipped && validCount(tests.skipped)) bits.push(`${tests.skipped} 项跳过`)
    }
    if (code !== undefined) bits.push('退出 ' + code)
    return commandFact(failed ? 'failed' : 'passed', bits.join(' · '))
  }
  if (code === undefined) return
  // Successful exploration can be grouped. Nonzero is a fact, not necessarily a tool failure.
  if (!isError && code === 0 && /^(?:rg|grep|ls|cat|head|tail|find|pwd|wc|git (?:status|log|diff|show))(?:\s|$)/.test(command)
      && !/[\n;&|<>$\x60]/.test(String(cmd)) && isCollapsibleBashCommand(command)) return
  return commandFact(isError ? 'failed' : code === 0 ? 'exit' : 'attention', (isError ? '执行失败 · ' : '') + '退出 ' + code)
}
