import type { ReadStream, WriteStream } from 'node:tty'
import { SETUP_THEMES, themeLabel } from '../tui/appearance-options.js'
import { FONT_PRESETS, fontFamilies, homeLanguage, type FontPreset, type HomeLanguage } from '../tui/font-presets.js'
import { getTheme, themePreview } from '../tui/theme.js'
import { renderThemePreview } from '../tui/format/theme-preview.js'
import { frameInset } from '../tui/format/overlay-frame.js'
import { latinMark } from '../tui/format/welcome-art.js'
import { color } from '../tui/engine/ansi.js'
import { InputHandler } from '../tui/engine/input-handler.js'
import { useAsciiBorders } from '../tui/term-caps.js'
import { ambiguousWideEnabled, displayWidth, truncateToDisplayWidth } from '../tui/width.js'

interface SetupPreferences { homeLanguage?: HomeLanguage; fontPreset?: FontPreset }
export interface AppearanceSetupResult extends SetupPreferences { themeName: string; usedDefault: boolean }
export class AppearanceSetupCancelled extends Error {}
export function shouldOfferAppearanceSetup(options: { existingConfig: boolean; completed: boolean; tty: boolean; screenReader: boolean; recovery: boolean }): boolean {
  return options.tty && !options.existingConfig && !options.completed && !options.screenReader && !options.recovery
}

export function renderAppearanceSetup(selected: number, width: number, height: number, preferences: SetupPreferences = {}): string[] {
  if (width <= 0 || height <= 0) return []
  const lang = homeLanguage(preferences.homeLanguage), en = lang === 'en'
  const preset = preferences.fontPreset ?? 'system'
  const index = Math.max(0, Math.min(selected, SETUP_THEMES.length - 1))
  const theme = getTheme(), sample = themePreview(SETUP_THEMES[index]!)!
  const inset = frameInset(width)
  const room = Math.max(1, Math.min(100, width - inset * 2))
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  const cells = (s: string) => displayWidth(s, opts)
  const fit = (s: string) => truncateToDisplayWidth(s, room, opts)
  const accent = (s: string) => color(s, theme.primary, { bold: true })
  const muted = (s: string) => color(s, theme.muted)
  const body = (s: string) => color(s, theme.assistantColor)
  const key = (k: string, s: string) => accent(k) + muted(' ' + s)
  const tight = room < 46
  const side = room >= 72 && height >= 14
  const title = color(en ? 'Tianshu' : '天枢  Tianshu', theme.assistantColor, { bold: true })
  const intro = en ? 'Choose your terminal appearance' : '选择终端外观'
  const hint = en ? 'Change later with /theme or /font' : '随时用 /theme 和 /font 调整'
  const lines: string[] = []

  const headings = [title, body(intro), muted(hint)]
  const remaining = room - Math.max(...headings.map(cells)) - 3
  const logo = height >= 18 && !opts.ambiguousAsWide && !useAsciiBorders() ? latinMark(theme, remaining < 33) : []
  if (logo.length && logo.every(row => cells(row) <= remaining)) {
    if (height >= 22) lines.push('')
    logo.forEach((row, i) => lines.push(row + '   ' + headings[i]))
  } else {
    lines.push(title + (tight ? '' : muted('   ' + intro)))
    if (height >= 16) lines.push(muted(hint))
  }
  if (height >= 14) lines.push('')

  const font = fontFamilies(preset)[0]!
  const meta = tight
    ? key('L', en ? '中文' : 'EN') + '   ' + key('F', font)
    : key('L', en ? '中文' : 'English') + '     ' + key('F', (en ? 'Font  ' : '字体  ') + font)
  const footer = [meta]
  if (height >= 17 && room >= 33) footer.push(muted('   天枢  Tianshu   0O 1Il   []  =>'))
  if (height >= 21 && room >= 46) footer.push(muted(en ? '   Current font shown. Apply the preset in your terminal.' : '   样张使用当前字体，预设请在终端中应用。'))
  if (height >= 14) footer.push('')
  const actions = tight
    ? (room >= 28 ? accent('↑↓') + '   ' : '') + key('Enter', en ? 'OK' : '确认') + '   ' + key('Esc', en ? 'Default' : '默认')
    : [key('↑↓', en ? 'Select' : '选择'), key('Enter', en ? 'Apply' : '确认'), key('Esc', en ? 'Default' : '默认'), key('Ctrl+C', en ? 'Exit' : '退出')].join(room < 54 ? '  ' : '    ')
  footer.push(actions)

  const budget = Math.max(1, height - lines.length - footer.length - (height >= 12 ? 1 : 0))
  const previewHeight = side ? Math.min(7, budget) : budget >= 8 && room >= 30 ? Math.min(6, budget - 5) : 0
  const listRows = Math.min(SETUP_THEMES.length, Math.max(1, budget - (!side && previewHeight ? previewHeight + 1 : 0)))
  const start = Math.max(0, Math.min(index - Math.floor(listRows / 2), SETUP_THEMES.length - listRows))
  const list = SETUP_THEMES.slice(start, start + listRows).map((name, i) => {
    const label = themeLabel(name, lang)
    return start + i === index ? accent((useAsciiBorders() ? '> ' : '❯ ') + label) : body('  ' + label)
  })
  const gutter = 28
  const preview = previewHeight ? renderThemePreview(sample, side ? room - gutter : room, previewHeight, sample.background, lang) : []
  if (side) {
    for (let i = 0; i < Math.max(list.length, preview.length); i++) {
      const left = list[i] ?? ''
      lines.push(left + ' '.repeat(Math.max(1, gutter - cells(left))) + (preview[i] ?? ''))
    }
  } else {
    lines.push(...list)
    if (preview.length) lines.push('', ...preview)
  }
  if (height >= 12) lines.push('')
  const result = [...lines, ...footer]
  return (result.length <= height ? result : [list[index - start]!, ...footer].slice(-height))
    .map(row => row ? ' '.repeat(inset) + fit(row) : '')
}

export async function promptAppearanceSetup(options: {
  stdin: ReadStream; stdout: WriteStream; defaultTheme: string; preferences?: SetupPreferences
}): Promise<AppearanceSetupResult> {
  const { stdin, stdout, defaultTheme, preferences } = options
  const initial = { homeLanguage: preferences?.homeLanguage ?? 'auto', fontPreset: preferences?.fontPreset ?? 'system' }
  const draft = { ...initial }
  let selected = Math.max(0, SETUP_THEMES.findIndex(name => name === defaultTheme))
  const wasRaw = stdin.isRaw, flowing = stdin.readableFlowing
  const paint = () => {
    const lines = renderAppearanceSetup(selected, Math.max(1, stdout.columns - 1), Math.max(1, stdout.rows - 1), draft)
    stdout.write('\x1b[H\x1b[2J' + lines.join('\r\n'))
  }
  const input = new InputHandler({ stdin, mode: 'overlay' })
  try {
    stdout.write('\x1b[?1049h\x1b[?25l\x1b[?2004h')
    paint()
    return await new Promise<AppearanceSetupResult>((resolve, reject) => {
      input.onAnyKey(key => {
        if (key.name === 'ctrl_c') reject(new AppearanceSetupCancelled('外观选择已取消'))
        else if (key.name === 'escape') resolve({ themeName: defaultTheme, ...initial, usedDefault: true })
        else if (key.name === 'return' || key.name === 'ctrl_j') resolve({ themeName: SETUP_THEMES[selected]!, ...draft, usedDefault: false })
        else {
          if (key.name === 'up' || key.name === 'down') {
            selected = (selected + (key.name === 'up' ? -1 : 1) + SETUP_THEMES.length) % SETUP_THEMES.length
          } else if (key.char.toLowerCase() === 'l') draft.homeLanguage = homeLanguage(draft.homeLanguage) === 'en' ? 'zh' : 'en'
          else if (key.char.toLowerCase() === 'f') draft.fontPreset = FONT_PRESETS[(FONT_PRESETS.indexOf(draft.fontPreset) + 1) % FONT_PRESETS.length]!
          else return
          paint()
        }
      })
      stdout.on('resize', paint)
    })
  } finally {
    stdout.off('resize', paint)
    input.dispose()
    if (wasRaw) stdin.setRawMode(true)
    if (flowing) stdin.resume()
    stdout.write('\x1b[?2004l\x1b[0m\x1b[?25h\x1b[?1049l')
  }
}
