import { color } from '../engine/ansi.js'
import { useAsciiBorders } from '../term-caps.js'
import type { RivetTheme } from '../theme.js'
import { ambiguousWideEnabled, ambiguousWidthMode, truncateToDisplayWidth } from '../width.js'

/** Keep the final terminal column free of auto-wrap and leave a cell for the end caret. */
export function inputFrame(columns: number, screenReader: boolean, theme: RivetTheme, lang: 'zh' | 'en') {
  const ascii = screenReader || useAsciiBorders() || ambiguousWidthMode() === 'full'
  const width = Math.max(1, columns - 2)
  const rule = screenReader || columns < 4 ? '' : color((ascii ? '-' : '─').repeat(columns - 1), theme.dim)
  const marker = color(ascii ? '>' : '❯', theme.userColor, { bold: true }) + ' '
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  return {
    width, rule,
    overflowHint(count: number, side: 'above' | 'below') {
      const message = lang === 'zh'
        ? `${side === 'above' ? '上方' : '下方'}还有 ${count} 行`
        : `${count} ${count === 1 ? 'line' : 'lines'} ${side}`
      return color((ascii ? '... ' : '… ') + message, theme.dim)
    },
    row(content: string, first: boolean) {
      return truncateToDisplayWidth((first ? marker : '  ') + content, width, opts)
    },
  }
}
