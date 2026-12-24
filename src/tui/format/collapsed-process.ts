import type { RivetTheme } from '../theme.js'
import { color } from '../engine/ansi.js'
import { ambiguousWideEnabled, displayWidth } from '../width.js'
import { formatElapsed } from '../tool-elapsed.js'
import { useAsciiGlyphs } from '../term-caps.js'
import { collapsedTitleColumns, formatCollapsedToolDetailLine } from './tool-card.js'
import { formatCollapsedGroup, type CollapsedReadSearchGroup } from './collapsed-read-search.js'
import { formatCollapsedBashGroup, type CollapsedBashGroup } from './collapsed-bash.js'
import { EXPAND_HINT } from '../truncation-marker.js'

export type CollapsedProcessSegment =
  | { kind: 'read-search'; group: CollapsedReadSearchGroup }
  | { kind: 'bash'; group: CollapsedBashGroup }

export interface CollapsedProcessGroup {
  readGroups: CollapsedReadSearchGroup[]
  bashGroups: CollapsedBashGroup[]
  orderedGroups?: CollapsedProcessSegment[]
  startMs: number
  endMs?: number
}

export interface FormatCollapsedProcessInput {
  process: CollapsedProcessGroup
  cwd?: string
  theme: RivetTheme
  columns?: number
  expandHint?: string
}

export function collapsedProcessToolCount(process: CollapsedProcessGroup): number {
  return [...process.readGroups.flatMap(group => group.entries), ...process.bashGroups.flatMap(group => group.entries)]
    .filter(entry => entry.completed).length
}

export function formatCollapsedProcess(input: FormatCollapsedProcessInput): string[] {
  const { process, theme } = input
  if (process.readGroups.length + process.bashGroups.length === 1) {
    const options = { theme, cwd: input.cwd, columns: input.columns, expandHint: input.expandHint, endMs: process.endMs }
    if (process.readGroups.length === 1) {
      return formatCollapsedGroup({ group: process.readGroups[0]!, ...options })
    }
    return formatCollapsedBashGroup({ group: process.bashGroups[0]!, ...options })
  }

  let reads = 0, searches = 0, lists = 0, commands = 0
  for (const group of process.readGroups) {
    for (const entry of group.entries) {
      if (!entry.completed) continue
      if (entry.kind === 'read') reads++
      else if (entry.kind === 'search') searches++
      else lists++
    }
  }
  for (const group of process.bashGroups) commands += group.entries.filter(entry => entry.completed).length
  const tools = reads + searches + lists + commands
  if (!tools) return []
  const parts: string[] = []
  if (searches) parts.push(`搜索 ${searches}`)
  if (reads) parts.push(`阅读 ${reads}`)
  if (lists) parts.push(`列表 ${lists}`)
  if (commands) parts.push(`命令 ${commands}`)
  const elapsed = formatElapsed((process.endMs ?? Date.now()) - process.startMs)
  const glyph = useAsciiGlyphs() ? '+' : '✓'
  const hint = input.expandHint ?? EXPAND_HINT
  const counts = parts.join(' · ')
  const full = `执行过程 · ${tools} 工具 · ${counts} · ${elapsed}`
  // 列数不足时按信息层次精简，避免把「命令 6」裁成半句话。
  const width = collapsedTitleColumns(input.columns, hint) - 1
  const wide = { ambiguousAsWide: ambiguousWideEnabled() }
  const label = [full, `${counts} · ${elapsed}`, counts].find(
    text => displayWidth(`${glyph} ${text}`, wide) <= width,
  ) ?? `${tools} 项`
  const summary = color(glyph, theme.success) + ' ' + color(label, theme.muted)
  return [formatCollapsedToolDetailLine(summary, hint, theme, input.columns)]
}

export function formatCollapsedProcessDetails(input: FormatCollapsedProcessInput): string[] {
  const lines: string[] = []
  const groups = input.process.orderedGroups ?? [
    ...input.process.readGroups.map(group => ({ kind: 'read-search' as const, group })),
    ...input.process.bashGroups.map(group => ({ kind: 'bash' as const, group })),
  ].sort((a, b) => a.group.startMs - b.group.startMs)
  for (const segment of groups) {
    lines.push(...(segment.kind === 'read-search'
      ? formatCollapsedGroup({ group: segment.group, expanded: true, theme: input.theme, columns: input.columns })
      : formatCollapsedBashGroup({ group: segment.group, expanded: true, theme: input.theme, columns: input.columns })))
  }
  return lines
}
