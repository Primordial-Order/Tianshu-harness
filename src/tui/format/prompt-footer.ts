/**
 * T9 格式化函数 — 输入框下方键位提示行（prompt footer）。
 *
 * 至多三个当前可执行的动作；窄屏逐项收起，审批由决策区显示自己的提示。
 */

import { color } from '../engine/ansi.js'
import { formatPermissionChrome } from '../../agent/approval-vocabulary.js'
import { historyText } from '../ui-history.js'
import { truncateToDisplayWidth, displayWidth, ambiguousWideEnabled } from '../width.js'
import { getKeybindingRows, keybindingLabel } from '../keybindings.js'
import type { FrontendPreferences } from '../frontend-preferences.js'
import type { RivetTheme } from '../theme.js'

export interface PromptFooterInput {
  /** 终端宽度 */
  width: number
  /** 粘滞换行模式：Enter 换行，Ctrl+X Enter 发送。 */
  newlineMode?: boolean
  /** agent 运行中：提示打断键 */
  agentBusy?: boolean
  /** 审批挂起：提示审批动作 */
  approvalPending?: boolean
  /** kitty keyboard protocol 能力回包确认后，可以提示 Ctrl+Enter 发送。 */
  shiftEnterAvailable?: boolean
  keymap?: 'standard' | 'legacy'
  renderer?: 'classic' | 'fullscreen'
  stashedDraft?: boolean
  bindings?: FrontendPreferences['bindings']
  lang?: 'zh' | 'en'
  workspace?: string
  vimMode?: string
}

/**
 * 提示从后往前逐项收起；权限与模式由独立工作区行负责。
 */
function frontendKeyLabels(input: PromptFooterInput) {
  const prefs = { keymap: input.keymap ?? 'legacy', bindings: input.bindings ?? {} } as FrontendPreferences
  const rows = getKeybindingRows(prefs)
  return (action: 'history' | 'tasks' | 'stash') => {
    const row = rows.find(row => row.action === action)!
    return keybindingLabel(row)
  }
}

interface RuntimeFooterInput extends PromptFooterInput {
  home?: boolean
  shortWorkspace?: string
  drafting?: boolean
  model: string
  approval: string
  plan: boolean
  ask: boolean
  pressure?: number
  autoApproveSeconds?: number | null
  todo?: { done: number; total: number }
  effort?: string
  busySettling?: boolean
}

/** Fit whole actions, never truncate a permission or a key combination. */
export function promptPlaceholder(lang: 'zh' | 'en', room: number): string {
  const candidates = lang === 'en'
    ? ['Describe a task or type / for commands', 'Ask a question or type /', 'Ask or type /']
    : ['描述任务，或输入 / 查看命令', '描述任务，或输入 /', '输入 /']
  const wide = { ambiguousAsWide: ambiguousWideEnabled() }
  return candidates.find(text => displayWidth(text, wide) <= room) ?? ''
}

function shortcut(theme: RivetTheme, key: string, label: string): string {
  return color(key, theme.muted) + color(' ' + label, theme.dim)
}

/** Align the status with the first editable cell. The last column stays clear. */
function footerRow(left: string, right: string, limit: number): string {
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  const used = displayWidth(left, opts)
  const indent = used + 2 <= limit ? '  ' : ''
  const gap = limit - used - indent.length - displayWidth(right, opts)
  if (right && gap >= 2) return indent + left + ' '.repeat(gap) + right
  return indent + truncateToDisplayWidth(left, limit, opts)
}

export function formatRuntimeFooter(input: RuntimeFooterInput, theme: RivetTheme): string {
  const wide = { ambiguousAsWide: ambiguousWideEnabled() }
  const width = (s: string) => displayWidth(s, wide)
  const limit = Math.max(0, input.width - 1)
  const room = Math.max(0, limit - 2)
  const en = input.lang === 'en'
  const key = frontendKeyLabels(input)
  const warning = input.approval === 'dangerously-skip-permissions'
  const quietHome = input.home && !input.drafting && !warning && !input.plan && !input.ask && !input.agentBusy &&
    !input.busySettling && !input.approvalPending && !input.newlineMode && !input.stashedDraft && !input.autoApproveSeconds &&
    (input.pressure ?? 0) < 0.75 && (!input.todo || input.todo.done >= input.todo.total)
  const mode = formatPermissionChrome(input.approval, input.lang)
  const tint = warning ? theme.error : input.plan || input.ask || input.approval === 'manual' ? theme.warning : theme.muted
  const sep = color(' · ', theme.dim)
  let left = quietHome ? '' : color([input.plan ? 'plan mode' : input.ask ? 'ask mode' : '', mode].filter(Boolean).join(' · '), tint)
  const add = (part: string, gap = sep, max = room) => {
    const next = left ? left + gap + part : part
    if (width(next) > max) return false
    left = next
    return true
  }
  const action = (keys: string, label: string) => add(shortcut(theme, keys, label), '   ')
  if (input.vimMode) add(color(input.vimMode, theme.primary))
  if (input.busySettling) add(color(en ? 'Stopping' : '正在停止', theme.warning))
  else if (input.agentBusy) action('Esc', en ? 'Stop' : '停止')
  if (input.autoApproveSeconds != null && input.autoApproveSeconds > 0) {
    add(color(`${en ? 'Auto-approve' : '自动批准'} ${input.autoApproveSeconds}s`, theme.warning))
  }
  if ((input.pressure ?? 0) >= 0.75) {
    const percent = Math.round(input.pressure! * 100) + '%'
    if (!add(color((en ? 'Context ' : '上下文 ') + percent, theme.warning))) add(color(percent, theme.warning))
  }
  if (input.newlineMode) {
    action(input.shiftEnterAvailable ? 'Ctrl+Enter' : 'Ctrl+X Enter', en ? 'Send' : '发送')
    action('Enter', en ? 'Newline' : '换行')
  } else if (input.agentBusy && !input.busySettling && input.width >= 48) {
    action('Enter', en ? 'Queue' : '排队')
    action('Alt+Enter', en ? 'Steer' : '插队')
  }
  if (input.stashedDraft) add(color(key('stash') + (en ? ' Restore draft' : ' 恢复草稿'), theme.secondary))
  if (input.todo && input.todo.done < input.todo.total) add(color(`≡${input.todo.done}/${input.todo.total}`, theme.muted))

  // Reserve the active domain and the model before offering optional keyboard hints.
  // Expand the project path last, so a long branch can never crowd out the controls.
  const model = input.home ? '' : historyText(input.model).replace(/\s+/g, ' ')
  const available = room - width(left) - 3
  const compact = input.shortWorkspace ?? ''
  const domain = width(compact) <= available ? compact : ''
  const modelRoom = Math.min(input.width >= 80 ? 26 : 19, available - (domain ? width(domain) + 2 : 0))
  let detail = ''
  if (model && modelRoom >= 8) {
    detail = color(width(model) <= modelRoom ? model : truncateToDisplayWidth(model, modelRoom - width('…'), wide) + '…', theme.muted)
    if (input.effort && input.effort !== 'off') {
      const pair = detail + sep + color('◎' + input.effort, theme.dim)
      if (width(pair) <= modelRoom) detail = pair
    }
  }
  const context = (label: string) => [label, detail].filter(Boolean).join('  ')
  let right = context(domain)
  if (!input.agentBusy && !input.busySettling && !input.newlineMode && !input.approvalPending && !input.vimMode) {
    const max = room - (right ? width(right) + 3 : 0)
    const hint = (keys: string, label: string) => add(shortcut(theme, keys, label), '   ', max)
    if (input.drafting) {
      if (hint('Ctrl+J', en ? 'Newline' : '换行') && !input.stashedDraft) hint(key('stash'), en ? 'Stash' : '暂存')
    } else if (hint(key('history'), en ? 'History' : '历史')) {
      hint(key('tasks'), en ? 'Tasks' : '任务')
    }
  }
  if (input.workspace) {
    const full = context(input.workspace)
    if (width(full) + width(left) + 3 <= room) right = full
  }
  return footerRow(left, right, limit)
}

interface BackgroundFacts {
  jobs: number
  workers: number
  attention?: { status: string; name: string }
}

export function formatBackgroundActivity(facts: BackgroundFacts, input: PromptFooterInput, theme: RivetTheme): string | undefined {
  const { workers, jobs, attention } = facts
  if (!attention && !jobs && !workers) return
  const key = frontendKeyLabels(input)('tasks')
  const label = attention?.status === 'blocked' ? '受阻' : attention?.status === 'escalated' ? '待处理' : '失败'
  const suffix = [workers ? `并行 ${workers}` : '', jobs ? `⚙ ${jobs} 后台` : '', key + ' 任务'].filter(Boolean).join(' · ')
  if (!attention) return color(suffix, theme.muted)
  const head = '子任务' + label
  const wide = { ambiguousAsWide: ambiguousWideEnabled() }
  const room = input.width - 1 - displayWidth(head + '  · ' + suffix, wide)
  const name = historyText(attention.name).replace(/\s+/g, ' ')
  if (room < 3) return color(head + ' · ' + key, theme.warning)
  const short = displayWidth(name, wide) <= room ? name : truncateToDisplayWidth(name, room - displayWidth('…', wide), wide) + '…'
  return color(head + ' ' + short, theme.warning) + color(' · ' + suffix, theme.muted)
}

export function formatQueuePeek(entry: { text: string; priority: string }, count: number, settling: boolean, canRecover: boolean, columns: number, theme: RivetTheme): string {
  const status = settling ? '未发出' : entry.priority === 'later' ? '已排队' : '插队待送达'
  const lead = status + (count > 1 ? ' ' + count : '')
  const hint = canRecover ? ' · ↑ 取回编辑' : ''
  const wide = { ambiguousAsWide: ambiguousWideEnabled() }
  const budget = columns - 1 - displayWidth(lead + '  ' + hint, wide)
  const preview = historyText(entry.text.slice(0, 512)).replace(/\s+/g, ' ').trim()
  const clipped = displayWidth(preview, wide) > budget || entry.text.length > 512
  const show = budget < 3 ? '' : '  ' + (clipped ? truncateToDisplayWidth(preview, budget - displayWidth('…', wide), wide) + '…' : preview)
  return color(lead, settling ? theme.warning : theme.secondary) + color(show + hint, theme.muted)
}

export function formatPromptFooter(input: PromptFooterInput, theme: RivetTheme): string[] {
  if (input.approvalPending) return []
  const key = frontendKeyLabels(input)
  const hints = input.lang === 'en'
    ? input.newlineMode
      ? ['Enter Newline', input.shiftEnterAvailable ? 'Ctrl+Enter Send' : 'Ctrl+X Enter Send', `${key('history')} History`]
      : input.agentBusy
        ? ['Esc Stop', 'Enter Queue', 'Alt+Enter Steer', 'Ctrl+J Newline']
        : [input.stashedDraft ? `${key('stash')} Restore draft` : 'Enter Send', 'Ctrl+J Newline', `${key('history')} History`]
    : input.newlineMode
    ? ['Enter 换行', input.shiftEnterAvailable ? 'Ctrl+Enter 发送' : 'Ctrl+X Enter 发送', `${key('history')} 历史`]
    : input.agentBusy
      ? ['Esc 停止', 'Enter 排队', 'Alt+Enter 插队', 'Ctrl+J 换行']
      : [input.stashedDraft ? `${key('stash')} 恢复草稿` : 'Enter 发送', 'Ctrl+J 换行', `${key('history')} 历史`]
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  const limit = input.width - 1
  const badge = input.vimMode ? color(input.vimMode, theme.primary) : ''
  const space = limit - displayWidth(badge, opts) - (badge ? 3 : 0) - (input.workspace ? 2 : 0)
  while (hints.length && displayWidth(hints.join(' · '), opts) > space) hints.pop()
  const left = [badge, hints.length ? color(hints.join(' · '), theme.muted) : ''].filter(Boolean).join('   ')
  if (!left) return []
  return [input.workspace ? footerRow(left, input.workspace, limit) : left]
}
