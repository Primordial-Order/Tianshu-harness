import { homedir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import { formatPermissionChrome } from '../../agent/approval-vocabulary.js'
import { color } from '../engine/ansi.js'
import { homeLanguage } from '../font-presets.js'
import { useAsciiBorders } from '../term-caps.js'
import type { WelcomeStyle } from '../welcome-styles.js'
import { latinMark, welcomeArtwork } from './welcome-art.js'
import type { RivetTheme } from '../theme.js'
import { historyText } from '../ui-history.js'
import { ambiguousWideEnabled, displayWidth, truncateToDisplayWidth } from '../width.js'
import type { FormatWelcomeInput } from './welcome.js'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const width = (text: string) => displayWidth(text, { ambiguousAsWide: ambiguousWideEnabled() })
const fit = (text: string, cells: number) => truncateToDisplayWidth(text, cells, { ambiguousAsWide: ambiguousWideEnabled() })
const singleLine = (text: string) => historyText(stripVTControlCharacters(text))
  .replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim()

export function tildify(cwd: string): string {
  const home = homedir()
  if (!home || !cwd.startsWith(home)) return cwd
  const suffix = cwd.slice(home.length)
  return !suffix || /^[\\/]/.test(suffix) ? '~' + suffix : cwd
}

// Remove complete parent directories before shortening the project name.
// The last component often distinguishes worktrees with a common prefix.
export function workspacePath(cwd: string, cells: number, dots: string): string {
  const path = singleLine(tildify(cwd))
  if (width(path) <= cells) return path
  const slash = path.includes('\\') ? '\\' : '/'
  const parts = path.split(slash).filter(Boolean)
  const name = parts.pop() ?? ''
  const root = /^(?:~|[A-Za-z]:)?[\\/]/.exec(path)?.[0] ?? ''
  const shortened = dots + slash + name
  if (width(shortened) <= cells) {
    let tail = name
    while (parts.length > 1 && width(root + dots + slash + parts.at(-1) + slash + tail) <= cells) {
      tail = parts.pop()! + slash + tail
    }
    const result = root + dots + slash + tail
    return width(result) <= cells ? result : shortened
  }
  if (width(name) <= cells) return name
  let suffix = ''
  for (const { segment } of [...graphemes.segment(name)].reverse()) {
    if (width(dots + segment + suffix) > cells) break
    suffix = segment + suffix
  }
  return fit(dots + suffix, cells)
}

interface Wordmark { art: string[]; zh: string; en: string }

function homeText(input: FormatWelcomeInput, theme: RivetTheme) {
  const lang = homeLanguage(input.preferences?.homeLanguage), en = lang === 'en'
  const ascii = useAsciiBorders(), sep = ascii ? ' / ' : ' · ', dots = ascii ? '...' : '…'
  const muted = (s: string) => color(s, theme.muted)
  const strong = (s: string) => color(s, theme.assistantColor, { bold: true })
  const name = strong(en ? 'Tianshu' : '天枢')
  const model = singleLine(input.modelName)
  const version = singleLine(input.version ?? '').replace(/^v/, '')
  const risk = input.approvalMode === 'dangerously-skip-permissions'
  const mode = color(formatPermissionChrome(input.approvalMode, lang),
    risk ? theme.error : input.approvalMode === 'manual' ? theme.warning : theme.assistantColor, { bold: risk })
  const effort = singleLine(input.reasoningEffort ?? '')
  const path = (room: number) => muted(workspacePath(input.cwd, room, dots))
  const title = (room: number, help = true, mission?: string) => {
    let line = mission ? strong(mission) : name
    const append = (s: string) => { if (width(line + s) <= room) line += s }
    if (!mission && !en && room >= 22) append(color('  Tianshu', theme.assistantColor))
    if (version) append(muted('  v' + version))
    if (help) append(muted(!en && width(line) + 14 <= room ? '    /help 帮助' : '  /help'))
    return fit(line, room)
  }
  const modelLine = (room: number, includeMode: boolean) => {
    const gap = width(model + sep + mode) <= room ? muted(sep) : ' '
    const suffix = includeMode ? gap + mode : ''
    const available = room - width(suffix)
    if (!model || available < 4) return includeMode ? mode : fit(model, room)
    const short = width(model) > available ? fit(model, available - width(dots)).trimEnd() + dots : model
    const line = color(short, theme.primary) + suffix
    const extra = effort && effort !== 'off' && effort !== 'auto' ? muted(sep + effort) : ''
    return width(line + extra) <= room ? line + extra : line
  }
  const summary = (room: number, mission?: string) => [title(room, true, mission), modelLine(room, true), path(room)]
  const fields = (room: number) => {
    const tight = room < 25
    const label = (zh: string, english: string) => muted(en ? english.padEnd(tight ? 7 : 10) : zh + '  ')
    const modelKey = label('模型', 'Model')
    const folderKey = label('目录', 'Folder')
    return [
      folderKey + path(room - width(folderKey)),
      modelKey + modelLine(room - width(modelKey), false),
      label('审批', tight ? 'Access' : 'Approval') + mode,
    ]
  }
  return { lang, en, ascii, sep, muted, name, model, mode, title, summary, fields }
}

type HomeText = ReturnType<typeof homeText>
const pad = (s: string, cells: number) => s + ' '.repeat(Math.max(0, cells - width(s)))

function projectPanel(text: HomeText, theme: RivetTheme, cells: number, rows: number): string[] {
  const { en, muted } = text
  const frame = (s: string) => color(s, theme.pulseQuiet)
  const side = cells >= 61 ? 24 : 0
  const main = Math.min(cells, 92) - 2 - (side ? side + 1 : 0)
  const heading = (content: string, room: number) =>
    frame('─ ') + content + frame(' ' + '─'.repeat(room - width(content) - 3))
  const top = frame('╭') + heading(text.title(main - 4, !side), main)
    + (side ? frame('┬') + heading(muted(en ? 'Commands' : '常用命令'), side) : '') + frame('╮')
  const bottom = frame('╰' + '─'.repeat(main) + (side ? '┴' + '─'.repeat(side) : '') + '╯')
  const row = (left = '', right = '') => frame('│') + pad('  ' + left, main)
    + (side ? frame('│') + pad('  ' + right, side) : '') + frame('│')
  const commands = [
    ['/resume', en ? 'Recent chats' : '继续会话'],
    ['/model', en ? 'Switch model' : '切换模型'],
    ['/help', en ? 'All commands' : '命令帮助'],
  ] as const
  const body = text.fields(main - 4).map((value, i) => {
    const [command, label] = commands[i]!
    return row(value, color(command.padEnd(9), theme.primary) + muted(label))
  })
  return rows >= 7 ? [top, row(), ...body, row(), bottom] : [top, ...body, bottom]
}

function illustratedHome(style: WelcomeStyle, text: HomeText, theme: RivetTheme, cells: number, rows: number): string[] | undefined {
  const { en, title, fields, summary, muted } = text
  if (style === 'workspace') return cells >= 34 && rows >= 5 ? projectPanel(text, theme, cells, rows) : undefined
  const art = welcomeArtwork(style, theme, cells)
  if (!art.length) return undefined
  const span = Math.max(...art.map(width))
  if (span > cells || rows < art.length) return undefined

  const gutter = span + (style === 'dipper' ? 5 : 4)
  const room = cells - gutter
  // In split panes stack a complete mark above the summary, or step down to
  // the three-line layout. Never put the access mode beyond the right edge.
  if (style === 'dipper') {
    const star = art.findIndex(line => line.includes('★'))
    const leader = color(' ──  ', theme.warning)
    if (room < 22 || rows < star + 5) {
      if (rows < art.length + 3 || room < width(text.name)) return undefined
      art[star] += leader + title(room)
      return [...art, '', ...summary(cells).slice(1)]
    }
    const [heading, runtime, folder] = summary(room)
    const caption = en ? 'AI coding agent' : '把星辰带给每一位开发者'
    const right = [heading, muted(caption), '', runtime, folder]
    return Array.from({ length: star + right.length }, (_, i) => {
      const line = art[i] ?? '', label = right[i - star]
      if (i === star) return line + leader + label
      return label ? pad(line, gutter) + label : line
    })
  }
  if (room < 22) return rows >= art.length + 4 ? [...art, '', ...summary(cells)] : undefined
  const greeting = style === 'pilot' ? [muted(en ? 'What shall we build?' : '今天想一起做点什么？')] : []
  const right = ['', title(room), ...greeting, '', ...fields(room)]
  return art.map((line, i) => right[i] ? pad(line, gutter) + right[i] : line)
}

export function formatHome(input: FormatWelcomeInput, theme: RivetTheme, style: WelcomeStyle, wordmark?: Wordmark): string[] {
  const cells = Math.max(0, (input.columns > 0 ? input.columns : 80) - 1)
  const rows = Math.max(0, Math.floor(input.availableRows ?? input.rows ?? 10))
  if (!rows || !cells) return []
  const text = homeText(input, theme)
  const { lang, en, name, muted, mode, model, sep, ascii } = text
  if (input.priorMsgCount > 0) {
    const n = input.priorMsgCount
    const status = en ? `Resumed · ${n} ${n === 1 ? 'message' : 'messages'}` : `已恢复会话 · ${n} 条消息`
    return [fit(color(status, theme.primary) + muted(sep + model), cells)]
  }
  if (rows < 3) {
    const small = name + muted(sep) + mode
    if (rows === 1) return [width(small) <= cells ? small : fit(mode, cells)]
    return [fit(name + muted('  ' + model), cells), fit(mode, cells)]
  }

  const indent = cells >= 39 && !input.screenReader ? '  ' : ''
  const available = cells - indent.length
  const graphics = !ascii && !input.screenReader && !ambiguousWideEnabled()
  const expanded = wordmark && rows >= wordmark.art.length + (input.guide ? 8 : 4)
    && wordmark.art.every(line => width(line) <= available) ? wordmark : undefined
  let output = graphics ? illustratedHome(style, text, theme, available, rows) : undefined
  if (!output) {
    const mark = graphics && !expanded && available >= 49 ? latinMark(theme, available < 62) : []
    const gutter = mark.length ? width(mark[0]!) + (available < 62 ? 2 : 3) : 0
    const info = text.summary(available - gutter, expanded?.[lang])
    output = info.map((line, i) => (mark[i] ? pad(mark[i]!, gutter) : '') + line)
    if (expanded) output.unshift(...expanded.art.map(row => color(row, theme.brandColor)), '')
  }
  if (input.guide && rows - output.length >= 3 && cells >= 33) {
    const examples = en
      ? ['Find the project entry points', 'Review changes and flag missing tests']
      : ['梳理这个项目的入口和核心模块', '检查当前改动，列出需要补的测试']
    const lead = input.screenReader ? '' : color(ascii ? '> ' : '› ', theme.primary)
    const tasks = examples.map(s => lead + color(s, theme.assistantColor))
    if (tasks.every(task => width(task) <= available)) {
      output.push('')
      if (rows - output.length >= 3) output.push(muted(en ? 'Try asking' : '可以这样开始'))
      output.push(...tasks)
    }
  }
  return output.map(line => line ? indent + fit(line, available) : '')
}
