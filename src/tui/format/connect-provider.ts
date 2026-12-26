import type { ConnectView } from '../connect-flow.js'
import type { CockpitLang } from '../cockpit/labels.js'
import type { RivetTheme } from '../theme.js'
import { color } from '../engine/ansi.js'
import { useAsciiBorders } from '../term-caps.js'
import { ambiguousWideEnabled, displayWidth, truncateToDisplayWidth } from '../width.js'
import { wrapConnectCopy } from './connect-controls.js'
import { frameHintRows, frameInset, frameLine, frameTop } from './overlay-frame.js'

/** Each provider keeps one list row. The focused endpoint has its own space
 * so changing the selection never reflows the rest of the list. */
export function renderProviderPicker(
  view: ConnectView, index: number, lang: CockpitLang, width: number, height: number, theme: RivetTheme,
): string[] {
  if (width < 1 || height < 1) return []
  const options = view.options ?? []
  const active = Math.max(0, Math.min(options.length - 1, index))
  const selected = options[active]
  const en = lang === 'en'
  const ascii = useAsciiBorders()
  const opts = { ambiguousAsWide: ambiguousWideEnabled() }
  const cells = (s: string) => displayWidth(s, opts)
  const room = Math.max(1, width - 2 * frameInset(width))
  const line = (s = '') => frameLine(s, width, theme)
  const muted = (s: string) => color(s, theme.muted)
  const counter = `${selected ? active + 1 : 0} / ${options.length}`
  const title = truncateToDisplayWidth(view.title, Math.max(0, room - cells(counter) - 2), opts)
  const heading = color(title, theme.assistantColor, { bold: true })
    + ' '.repeat(Math.max(0, room - cells(title + counter))) + muted(counter)
  const footer = frameHintRows(en
    ? [['↑↓', 'Move'], ['Enter', 'Select'], ['Esc', 'Cancel']]
    : [['↑↓', '选择'], ['Enter', '确认'], ['Esc', '取消']], width, theme)
  const header = height >= 10 ? [frameTop(width, theme), line(heading)] : [line(heading)]
  if (height >= 17 && view.subtitle && cells(view.subtitle) <= room) header.push(line(muted(view.subtitle)))
  if (height >= 14) header.push(line())

  const spare = Math.max(0, height - header.length - footer.length - 1)
  const detailRows = Math.min(spare, height >= 16 ? 3 : height >= 10 ? 2 : 0)
  const limit = Math.max(1, height - header.length - footer.length - detailRows)
  const start = Math.max(0, Math.min(options.length - limit, active - Math.floor(limit / 2)))
  const cursor = ascii ? '>' : '❯'
  const star = ascii ? '*' : '★'
  const rows = options.slice(start, start + limit).map((option, offset) => {
    const focused = start + offset === active
    const marker = focused ? color(cursor, theme.primary, { bold: true }) : ' '.repeat(cells(cursor))
    const badge = option.recommended ? color(star, theme.warning) : ' '.repeat(cells(star))
    return line(marker + ' ' + badge + ' ' + color(option.label, focused ? theme.primary : theme.assistantColor, { bold: focused }))
  })
  while (rows.length < limit) rows.push(line())
  const detail = selected?.description ?? ''
  const detailWidth = Math.max(1, room - 2)
  const detailLines = wrapConnectCopy(detail, detailWidth, detailRows).map(text => line('  ' + muted(text)))
  while (detailLines.length < detailRows) detailLines.unshift(line())

  // Extremely short panes still show the selected provider before any hints.
  if (height <= footer.length + 1) return [rows[0]!, ...footer].slice(0, height)
  return [...header, ...rows, ...detailLines, ...footer].slice(0, height)
}
