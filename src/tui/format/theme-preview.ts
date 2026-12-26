import { ANSI, bg, color } from '../engine/ansi.js'
import type { RivetTheme } from '../theme.js'
import { ambiguousWideEnabled, displayWidth, truncateToDisplayWidth } from '../width.js'
import { renderCodeDiff } from './code-diff.js'

/** The setup wizard and /theme show the same edit the conversation renderer uses. */
export function renderThemePreview(theme: RivetTheme, width: number, height: number, background = theme.background ?? 'dark', lang: 'zh' | 'en' = 'zh'): string[] {
  if (width < 1 || height < 1) return []
  const light = background === 'light'
  const backdrop = bg(theme.primary.startsWith('#') ? (light ? '#f7f9fc' : '#151b24') : light ? 'white' : 'black')
  const text = lang === 'en' ? 'Greet the user in Chinese' : '把问候语改成中文'
  const task = color('❯ ', theme.userColor, { bold: true }) + color(text, theme.assistantColor)
  const action = color('Edit  ', theme.secondary, { bold: true }) + color('src/greet.ts', theme.assistantColor)
    + color('   +1', theme.success) + color(' -1', theme.error)
  const diff = renderCodeDiff('function greet() {\n  return "Hello"\n}', 'function greet() {\n  return "你好"\n}', width, theme, light)
  const rows = height < 4 ? [action, ...diff.slice(1, 3)]
    : [...(height >= 6 ? [task] : []), ...(height >= 7 ? [''] : []), action, ...diff]
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  return rows.slice(0, height).map(row => {
    const line = truncateToDisplayWidth(row, width, opts)
    if (/\x1b\[48;/.test(line)) return line + ANSI.RESET
    return backdrop + line.replaceAll(ANSI.RESET, ANSI.RESET + backdrop)
      + ' '.repeat(Math.max(0, width - displayWidth(line, opts))) + ANSI.RESET
  })
}
