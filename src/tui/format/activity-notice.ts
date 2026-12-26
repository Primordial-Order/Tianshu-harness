import type { FleetWorkerView } from '../fleet-registry.js'
import type { JobRow } from '../job-registry.js'
import { historyText } from '../ui-history.js'
import { formatElapsed } from '../tool-elapsed.js'
import { profileLabel, authorityStarName } from './profile-labels.js'
import { formatTokenCount } from './spinner-status.js'

export function formatElapsedShort(ms: number): string {
  if (ms < 60000) return `${Math.floor(ms / 1000)}s`
  const mins = Math.floor(ms / 60000)
  const secs = Math.floor((ms % 60000) / 1000)
  return `${mins}m${secs}s`
}

/** Terminal notifications can appear outside the terminal. Keep commands and objectives in the TUI. */
export interface ActivityNotice {
  line: string
  title: string
  body: string
  ok: boolean
}

export function workerNotice(w: FleetWorkerView): ActivityNotice {
  const star = authorityStarName(w.authority)
  const label = star ? `${star} · ${profileLabel(w.profile)}` : profileLabel(w.profile)
  const stats: string[] = []
  if (w.toolUseCount > 0) stats.push(`${w.toolUseCount} 工具`)
  if (w.tokenCount > 0) stats.push(`${formatTokenCount(w.tokenCount)} tok`)
  const elapsed = formatElapsed(w.elapsedMs)
  if (elapsed) stats.push(elapsed)
  const statsStr = stats.length > 0 ? `  ${stats.join(' · ')}` : ''
  const ok = w.status === 'completed'
  const glyph = ok ? '✓' : w.status === 'failed' ? '✗' : '⊗'
  const detail = historyText(w.contract?.objective || w.activity || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const verb = ok ? '完成' : w.status === 'failed' ? '失败' : w.status === 'blocked' ? '受阻' : '升级'
  const title = '子代理' + verb + ' ' + label
  return { line: ' ' + glyph + ' ' + title + (detail ? '  ' + detail : '') + statsStr, title, body: statsStr.trim() || label, ok }
}

export function jobNotice(row: JobRow): ActivityNotice {
  const ok = row.status === 'exited' && row.exitCode === 0
  const glyph = ok ? '✓' : row.status === 'killed' ? '⊗' : '✗'
  const verb = ok ? '完成' : row.status === 'killed' ? '已停止' : '退出'
  const cmd = historyText(row.command).replace(/\s+/g, ' ').trim().slice(0, 50)
  const elapsed = formatElapsedShort(row.endedAt ? row.endedAt - row.startedAt : 0)
  const code = row.status === 'exited' && row.exitCode !== undefined ? ' · 退出 ' + row.exitCode : ''
  const title = '后台任务' + verb
  return { line: ` ${glyph} ${title} · ${cmd}${code} · ${elapsed}`, title, body: row.id + code + ' · ' + elapsed, ok }
}
