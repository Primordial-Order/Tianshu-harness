import type { RivetTheme } from '../theme.js'
import { color } from '../engine/ansi.js'
import { ambiguousWideEnabled, displayWidth } from '../width.js'
import { formatElapsed } from '../tool-elapsed.js'
import { useAsciiGlyphs } from '../term-caps.js'
import { collapsedTitleColumns, formatCollapsedToolDetailLine } from './tool-card.js'
import { formatCollapsedGroup, type CollapsedReadSearchGroup } from './collapsed-read-search.js'
import { formatCollapsedBashGroup, type CollapsedBashGroup } from './collapsed-bash.js'
import { readSummary } from './read-summary.js'
import { EXPAND_HINT } from '../truncation-marker.js'

export const PROCESS_TOOL_LIMIT = 16

/** Count individual results in launch order, independent of parallel batch or paint boundaries. */
export class ProcessWindow {
  private count = 0
  private chars = 0

  get empty(): boolean { return this.count === 0 }
  reset(): void { this.count = 0; this.chars = 0 }

  /** Returns true when this result closes a segment. */
  append(content?: string): boolean {
    this.count++
    this.chars += content?.length ?? 0
    if (this.count < PROCESS_TOOL_LIMIT && this.chars < 256 * 1024) return false
    this.reset()
    return true
  }
}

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

function sharedDirectory(process: CollapsedProcessGroup, cwd?: string): string | undefined {
  const root = cwd?.replace(/\\/g, '/').replace(/\/+$/, '')
  let dir: string | undefined
  for (const entry of process.readGroups.flatMap(g => g.entries)) {
    if (!entry.completed || entry.kind !== 'read') continue
    const paths = entry.input.file_paths ?? [entry.input.file_path]
    if (!Array.isArray(paths)) return
    for (const item of paths) {
      if (typeof item !== 'string' || /[\x00-\x1f\x7f]/.test(item)) return
      const path = item.replace(/\\/g, '/')
      const local = root && path.startsWith(root + '/') ? path.slice(root.length + 1) : path.replace(/^\.\//, '')
      if (/^(?:\/|[a-z]:)/i.test(local) || local.split('/').includes('..') || !local.includes('/')) return
      const next = local.slice(0, local.lastIndexOf('/'))
      if (dir !== undefined && dir !== next) return
      dir = next
    }
  }
  return dir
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
  const dir = sharedDirectory(process, input.cwd)
  const read = reads === tools ? readSummary(process.readGroups.flatMap(g => g.entries)
    .filter(entry => entry.completed).map(entry => ({ name: entry.toolName, input: entry.input })), input.cwd, width - 3) : undefined
  const label = read ?? [...(dir ? [full + ' · ' + dir] : []), full, `${counts} · ${elapsed}`, counts].find(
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
