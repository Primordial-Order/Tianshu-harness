import { color } from '../engine/ansi.js'
import type { RivetTheme } from '../theme.js'
import type { WelcomeStyle } from '../welcome-styles.js'

// Terminal cells are roughly twice as tall as they are wide. Half blocks give
// each stroke a square pixel without depending on fonts or graphics protocols.
export function latinMark(theme: RivetTheme, small = false): string[] {
  const letters = small ? [
    '▀█▀ █ ▄▀▄ █▄  █ ▄▀▀ █ █ █ █',
    ' █  █ █▄█ █ ▀▄█ ▀▀▄ █▀█ █ █',
    ' █  █ █ █ █   █ ▄▄▀ █ █ ▀▄▀',
  ] : [
    '▀▀█▀▀ █ ▄▀▀▄ █▄  █ ▄▀▀▀ █  █ █  █',
    '  █   █ █▄▄█ █ ▀▄█ ▀▀▀▄ █▀▀█ █  █',
    '  █   █ █  █ █   █ ▄▄▄▀ █  █ ▀▄▄▀',
  ]
  return letters.map(row => color(row, theme.brandColor))
}

export function welcomeArtwork(style: WelcomeStyle, theme: RivetTheme, cells: number): string[] {
  switch (style) {
    case 'hanzi': return hanziMark(theme)
    case 'dipper': return dipperMark(theme, cells < 54)
    case 'pilot': return pilotMark(theme)
    default: return []
  }
}

function hanziMark(theme: RivetTheme): string[] {
  const tian = [
    '  ██████████',
    '      ██',
    '██████████████',
    '     ▄██▄',
    '   ▄██▀▀██▄',
    ' ▄██▀    ▀██▄',
    '██▀        ▀██',
  ]
  const shu = [
    '   ██   ██████████',
    '▄▄▄██▄▄ ██',
    '▀▀▀██▀▀ ██ ██   ██',
    '  ▄██▄  ██  ▀███▀',
    '▄█▀██▀█ ██  ▄███▄',
    '▀  ██   ██ ▀▀   ▀▀',
    '   ██   ██████████',
  ]
  return tian.map((row, i) => color(row.padEnd(17), theme.brandColor) + color(shu[i]!, theme.inlineCode))
}

/** The four stars of the bowl and the three of the handle. The leader to
 * the title starts at the highlighted corner of the bowl (天枢). */
function dipperMark(theme: RivetTheme, small: boolean): string[] {
  const sky = small ? [
    '   ✦────✦',
    '  ╱      ╲',
    ' ╱        ✦──────────★',
    '✦          ╲        ╱',
    '            ╲      ╱',
    '             ✦────✦',
  ] : [
    '   ✦──────✦',
    '  ╱        ╲',
    ' ╱          ✦─────────────★',
    '✦            ╲           ╱',
    '              ╲         ╱',
    '               ✦───────✦',
  ]
  return sky.map(row => row.split(/(✦|★)/u).filter(Boolean).map(part =>
    color(part, part === '★' ? theme.warning : part === '✦' ? theme.brandColor : theme.dim),
  ).join(''))
}

function pilotMark(theme: RivetTheme): string[] {
  const suit = (s: string) => color(s, theme.assistantColor)
  const glass = (s: string) => color(s, theme.brandColor)
  const gold = (s: string) => color(s, theme.warning)
  return [
    suit('     ▄████████▄') + gold('     ✦'),
    suit('   ▄██▀▀▀▀▀▀▀▀██▄'),
    suit('  ▐██    ') + glass('▄  ▄') + suit('   ██▌'),
    gold(' ▐▌') + suit('██▌   ') + glass('█  █') + suit('   ▐██') + gold('▐▌'),
    suit('  ▀██▄         ▄██▀'),
    glass('   ▄▀') + suit('██████████') + glass('▀▄'),
    glass(' ▄██') + suit('╭──────────╮') + glass('██▄'),
    suit(' ▀██│    ') + gold('>_') + suit('    │██▀'),
    glass('  ──┴──────────┴──'),
  ]
}
