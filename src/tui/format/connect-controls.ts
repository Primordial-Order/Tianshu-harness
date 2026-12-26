import { stripVTControlCharacters } from 'node:util'
import type { ConnectStepKind } from '../connect-flow.js'
import { ambiguousWideEnabled, displayWidth, hardWrapToDisplayWidth, truncateToDisplayWidth } from '../width.js'
import { color } from '../engine/ansi.js'
import type { RivetTheme } from '../theme.js'
import { frameInset } from './overlay-frame.js'

export function connectHints(kind: ConnectStepKind, en: boolean): [string, string][] {
  const cancel: [string, string] = ['Esc', en ? 'Cancel' : '取消']
  const confirm: [string, string] = ['Enter', en ? 'Confirm' : '确认']
  switch (kind) {
    case 'choice': return [['↑↓', en ? 'Move' : '选择'], confirm, cancel]
    case 'multi-choice': return en
      ? [['↑↓', 'Move'], ['Space', 'Toggle'], ['Type', 'Search'], ['Ctrl+A', 'All'], confirm, cancel]
      : [['↑↓', '移动'], ['空格', '勾选'], ['输入', '搜索'], ['Ctrl+A', '全选'], confirm, cancel]
    case 'busy': return [cancel]
    case 'form': return en
      ? [['↑↓', 'Field'], ['←→', 'Move'], ['Space', 'Toggle'], confirm, ['Esc', 'Back']]
      : [['↑↓', '选字段'], ['←→', '移光标'], ['空格', '切换'], confirm, ['Esc', '返回']]
    case 'input': return [['←→', en ? 'Move' : '移动'], ['Enter', en ? 'Submit' : '提交'], cancel]
  }
}

/** Keep words intact, splitting long URLs and unspaced CJK at grapheme boundaries. */
export function wrapConnectCopy(text: string, width: number, maxLines: number): string[] {
  if (width < 1 || maxLines < 1) return []
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  const result: string[] = []
  let line = ''
  for (const word of stripVTControlCharacters(text).trim().split(/\s+/)) {
    const joined = line ? line + ' ' + word : word
    if (displayWidth(joined, opts) <= width) { line = joined; continue }
    if (line) result.push(line)
    const parts = hardWrapToDisplayWidth(word, width, opts)
    line = parts.pop() ?? ''
    for (const part of parts) {
      if (result.length >= maxLines) break
      result.push(part)
    }
    if (result.length >= maxLines) {
      const room = Math.max(0, width - displayWidth('…', opts))
      result[maxLines - 1] = truncateToDisplayWidth(result[maxLines - 1]!, room, opts).trimEnd() + '…'
      return result
    }
  }
  if (line) result.push(line)
  return result
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Position the hardware caret using the same columns as the visible text.
 * Mask before measuring, clipping or composing a visible substring. */
export function connectInput(
  width: number, theme: RivetTheme, value: string, pos: number, placeholder = '', masked = false, suffix = '',
): { text: string; column: number } {
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  const cells = (s: string) => displayWidth(s, opts)
  const inset = frameInset(width)
  const prefix = ' '.repeat(Math.max(0, 2 - inset)) + color('>', theme.primary, { bold: true }) + ' '
  const start = inset + cells(prefix)
  const available = Math.max(1, width - inset - start - cells(suffix))
  const show = (s: string) => masked ? '•'.repeat([...s].length) : stripVTControlCharacters(s).replace(/[\r\n\t]/g, ' ')
  const cursor = Math.min(Math.max(0, pos), value.length)
  let left = show(value.slice(0, cursor))
  const right = show(value.slice(cursor))
  if (cells(left) >= available) {
    const marker = '…'
    const limit = Math.max(0, available - cells(marker) - 1)
    const segments = segmenter.segment(left)
    let from = left.length, used = 0
    while (from > 0) {
      const previous = segments.containing(from - 1)!
      used += cells(previous.segment)
      if (used > limit) break
      from = previous.index
    }
    left = marker + left.slice(from)
  }
  const visible = truncateToDisplayWidth(value ? left + right : placeholder, available, opts)
  return {
    text: prefix + color(visible, value ? theme.secondary : theme.dim) + suffix,
    column: Math.min(width, start + cells(left) + 1),
  }
}
