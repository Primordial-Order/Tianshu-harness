import type { ToolDetailTarget } from '../engine/tool-group-controller.js'
import type { RivetTheme } from '../theme.js'
import { historyText } from '../ui-history.js'
import { formatCollapsedProcessDetails } from './collapsed-process.js'
import { formatCollapsedGroup } from './collapsed-read-search.js'
import { formatCollapsedBashGroup } from './collapsed-bash.js'
import { formatToolCard, toolCardTitle } from './tool-card.js'

/** Details use the result already in memory. A displayed path never grants access to a file. */
export function formatToolDetail(target: ToolDetailTarget, columns: number, theme: RivetTheme): [string, string] {
  const opts = { columns, theme, expanded: true }
  if (target.kind === 'process') {
    return ['执行过程 · 工具详情', formatCollapsedProcessDetails({ columns, theme, process: target.group }).join('\n')]
  }
  if (target.kind === 'read-search') {
    return ['工具详情 · Read/Search', formatCollapsedGroup({ ...opts, group: target.group }).join('\n')]
  }
  if (target.kind === 'bash') {
    return ['工具详情 · Bash', formatCollapsedBashGroup({ ...opts, group: target.group }).join('\n')]
  }
  const t = target.tool
  const rows = formatToolCard({ ...t, columns, content: historyText(t.content), expanded: true }, theme)
  if (t.fact) rows[0] = t.fact.label
  return ['工具详情 · ' + historyText(toolCardTitle(t.toolName, t.toolInput, t.rawPath)), rows.join('\n')]
}
