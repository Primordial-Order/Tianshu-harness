import { color } from './ansi.js'
import type { LiveRegionLine } from './live-engine.js'
import type { ApprovalIntentController } from './approval-intent-controller.js'
import { formatApprovalFacts, approvalGrantFacts, formatApprovalPromptLayout } from '../format/approval-renderers.js'
import { displayToolInput, historyText } from '../ui-history.js'
import type { RivetTheme } from '../theme.js'
import { formatElapsed } from '../tool-elapsed.js'
import { ambiguousWideEnabled, displayWidth, truncateToDisplayWidth } from '../width.js'

function approvalPreview(ctrl: ApprovalIntentController): Record<string, unknown> {
  const runtimePreview = ctrl.approvalPending?.runtimeContext
  return runtimePreview ? displayToolInput({ ...ctrl.preview, runtimePreview }) : ctrl.preview
}

export function approvalDetail(ctrl: ApprovalIntentController, workspace: string | undefined, theme: RivetTheme): string {
  const request = ctrl.approvalPending!
  const data = approvalPreview(ctrl)
  // Pager owns wrapping and resize anchors. Preserve full paths and arguments here.
  const details = formatApprovalFacts(request.name, data, Number.MAX_SAFE_INTEGER, theme)
  details.unshift(...approvalGrantFacts(ctrl.pathGrant, ctrl.showRememberOption).map(historyText))
  if (ctrl.riskExplanation) details.push(...ctrl.riskExplanation.lines.map(historyText))
  if (ctrl.masked) details.unshift('敏感参数已隐藏 · 仅显示脱敏副本')
  if (workspace) details.unshift('工作区  ' + historyText(workspace))
  return details.join('\n')
}

interface ApprovalSurface {
  cols: number
  rows: number
  theme: RivetTheme
  workspace?: string
  screenReader: boolean
}

export function focusedApproval(ctrl: ApprovalIntentController, surface: ApprovalSurface): {
  lines: LiveRegionLine[]
  confirmationBlocked: boolean
} {
  const { cols, rows, theme, screenReader } = surface
  const p = ctrl.approvalPending!
  const waitMs = Date.now() - p.startMs
  const extra = !screenReader && waitMs >= 60_000
  const prompt = formatApprovalPromptLayout({
    toolName: p.name,
    input: approvalPreview(ctrl),
    masked: ctrl.masked,
    workspace: surface.workspace && historyText(surface.workspace),
    columns: cols,
    selectedIndex: ctrl.approvalOptionIndex,
    risk: ctrl.riskExplanation,
    riskPending: ctrl.riskExplainPending,
    riskError: ctrl.riskExplainError,
    rememberOption: ctrl.showRememberOption,
    pathGrant: ctrl.pathGrant,
    reviewed: ctrl.reviewed,
    rows: rows - Number(extra),
  }, theme)
  const badge = ctrl.position ? ' ' + ctrl.position : ''
  const title = `等待审批${badge} ${p.name}`
  const rest = ctrl.approvalCount > 1 ? ` · 还有 ${ctrl.approvalCount - 1} 项待审批` : ''
  const timer = screenReader || waitMs < 1000 ? '' : ' · ' + formatElapsed(waitMs)
  const header = [title + timer + rest, title + timer, title].find(line => displayWidth(line, { ambiguousAsWide: ambiguousWideEnabled() }) < cols) ?? title
  prompt.lines[0] = color(header, theme.warning, { bold: true })
  if (extra) prompt.lines.push(color('审批等待不会超时 · 会话已暂停，等你决定', theme.muted))
  const tooSmall = cols < 30 || rows < 8 || prompt.lines.length > rows
  const confirmationBlocked = tooSmall || prompt.requiresReview
  const rowsToShow = tooSmall
    ? [prompt.lines[0]!, color('请扩窗查看授权范围', theme.warning), 'v 全文 · Esc/n 拒绝']
    : prompt.lines
  const lines: LiveRegionLine[] = rowsToShow.map((line, i) => ({
    text: truncateToDisplayWidth(line, Math.max(1, cols - 1), { ambiguousAsWide: ambiguousWideEnabled() }),
    decisionPart: i === 0 ? 'title' : i === rowsToShow.length - 1 ? 'footer' : i < prompt.choiceRows[0]! ? 'fact' : 'action',
  }))
  return { lines, confirmationBlocked }
}
