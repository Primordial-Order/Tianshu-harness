import { formatPermissionChrome } from '../../agent/approval-vocabulary.js'
import { boxCharsFor } from '../box-chars.js'
import { color } from '../engine/ansi.js'
import { homeLanguage } from '../font-presets.js'
import type { CockpitLang } from '../cockpit/labels.js'
import { useAsciiBorders } from '../term-caps.js'
import type { RivetTheme } from '../theme.js'
import { sanitizeWelcomeText } from '../welcome-context.js'
import { ambiguousWideEnabled, displayWidth, truncateToDisplayWidth } from '../width.js'
import type { FormatWelcomeInput } from './welcome.js'
import { formatHome, workspacePath } from './welcome-home.js'

type Rgb = [number, number, number]

export const RELIEF_SHADOW_ROWS = [
  '████████╗██╗  █████╗ ███╗   ██╗███████╗██╗  ██╗██╗   ██╗',
  '╚══██╔══╝██║ ██╔══██╗████╗  ██║██╔════╝██║  ██║██║   ██║',
  '   ██║   ██║ ███████║██╔██╗ ██║███████╗███████║██║   ██║',
  '   ██║   ██║ ██╔══██║██║╚██╗██║╚════██║██║  ██║██║   ██║',
  '   ██║   ██║ ██║  ██║██║ ╚████║███████║██║  ██║╚██████╔╝',
  '   ╚═╝   ╚═╝ ╚═╝  ╚═╝╚═╝  ╚═══╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ',
] as const

const COMPACT_RELIEF_ROWS = [
  '▀█▀ █ ▄▀▄ █▄ █ ▄▀▀ █▄█ █ █',
  ' █  █ █▀█ █ ▀█ ▄██ █ █ ▀▄▀',
] as const

const SHADOW_WIDTH = 56
const COMPACT_LOGO_WIDTH = 26
const TAG_GAP = 6
const RAIL_STAR_RATIO = 0.36
const MISSION_ZH = '把星辰带给每一位开发者'
const MISSION_EN = 'Models as partners, not tools.'
const MISSION_EN_SHORT = 'Models as partners.'

const measure = (text: string): number => displayWidth(text, { ambiguousAsWide: ambiguousWideEnabled() })
const measureWide = (text: string): number => displayWidth(text, { ambiguousAsWide: true })
const fitCells = (text: string, cells: number): string =>
  truncateToDisplayWidth(text, Math.max(0, cells), { ambiguousAsWide: ambiguousWideEnabled() })

function hexToRgb(hex: string): Rgb | null {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex)
  if (!m) return null
  return [Number.parseInt(m[1]!, 16), Number.parseInt(m[2]!, 16), Number.parseInt(m[3]!, 16)]
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`
}

function mixHex(a: Rgb, b: Rgb, weightB: number): string {
  const t = Math.max(0, Math.min(1, weightB))
  return toHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)
}

export interface ReliefPalette {
  fills: string[]
  bevel: string
  rail: string
  isHex: boolean
}

export function deriveReliefPalette(theme: RivetTheme): ReliefPalette {
  const brand = hexToRgb(theme.brandColor)
  if (!brand) {
    return {
      fills: Array.from({ length: 6 }, () => theme.brandColor),
      bevel: theme.dim,
      rail: theme.dim,
      isHex: false,
    }
  }
  const quiet = hexToRgb(theme.pulseQuiet)
  const sec = hexToRgb(theme.secondary)
  if (theme.background === 'light') {
    const inkAnchor: Rgb = [16, 24, 38]
    const stoneAnchor: Rgb = quiet ?? [168, 178, 194]
    return {
      fills: [
        mixHex(brand, inkAnchor, 0.24),
        mixHex(brand, inkAnchor, 0.12),
        toHex(...brand),
        mixHex(brand, [255, 255, 255], 0.08),
        mixHex(brand, [255, 255, 255], 0.16),
        toHex(...brand),
      ],
      bevel: mixHex(brand, stoneAnchor, 0.62),
      rail: theme.pulseQuiet,
      isHex: true,
    }
  }
  const deepAnchor: Rgb = [18, 30, 48]
  const techTail = theme.voice === 'tech' && sec ? sec : null
  return {
    fills: [
      mixHex(brand, [255, 255, 255], 0.52),
      mixHex(brand, [255, 255, 255], 0.26),
      toHex(...brand),
      techTail ? mixHex(brand, techTail, 0.36) : mixHex(brand, deepAnchor, 0.20),
      techTail ? mixHex(brand, techTail, 0.68) : mixHex(brand, deepAnchor, 0.36),
      mixHex(brand, deepAnchor, 0.42),
    ],
    bevel: mixHex(brand, quiet ?? [20, 28, 42], 0.64),
    rail: theme.pulseQuiet,
    isHex: true,
  }
}

/**
 * Dual-channel 3D relief shading for ANSI Shadow wordmark rows:
 * solid faces (`█`) receive vertical starlight gradient while double-line
 * shadow edges (`╔╗╚╝═║`) receive low-luminance metallic bevel shading.
 */
export function colorizeReliefRow(rawRow: string, rowIndex: number, theme: RivetTheme, palette = deriveReliefPalette(theme)): string {
  const fillCol = palette.fills[Math.min(rowIndex, palette.fills.length - 1)]!
  const segments = rawRow.match(/█+|[╔╗╚╝═║]+|[^█╔╗╚╝═║]+/g) ?? [rawRow]
  return segments.map(seg => {
    if (seg[0] === '█') return color(seg, fillCol, { bold: true })
    if (/[╔╗╚╝═║]/.test(seg[0]!)) return color(seg, palette.bevel)
    return seg
  }).join('')
}

export function brandGradientWord(text: string, brandColor: string): string {
  const rgb = hexToRgb(brandColor)
  if (!rgb) return color(text, brandColor, { bold: true })
  const chars = [...text]
  return chars.map((ch, i) => {
    const t = chars.length > 1 ? i / (chars.length - 1) : 0
    const mixed = mixHex(rgb, [255, 255, 255], (1 - t) * 0.45)
    return color(ch, mixed, { bold: true })
  }).join('')
}

function padRight(text: string, targetCells: number): string {
  const w = measure(text)
  return w >= targetCells ? fitCells(text, targetCells) : text + ' '.repeat(targetCells - w)
}

function clampSafeWidth(line: string, maxCells: number): string {
  if (measure(line) <= maxCells && measureWide(line) <= maxCells) return line
  let target = maxCells
  let out = fitCells(line, target)
  while (target > 0 && measureWide(out) > maxCells) {
    target--
    out = fitCells(line, target)
  }
  return out
}

function alignEnds(left: string, right: string, totalCells: number): string {
  const rightW = measure(right)
  if (!right || rightW + 2 >= totalCells) return fitCells(left, totalCells)
  const leftBudget = totalCells - rightW - 2
  const leftTrunc = measure(left) > leftBudget ? fitCells(left, Math.max(1, leftBudget - 1)) + '…' : left
  const gap = Math.max(2, totalCells - measure(leftTrunc) - rightW)
  return leftTrunc + ' '.repeat(gap) + right
}

function renderDatumRail(theme: RivetTheme, width: number, separator: string | undefined, railColor: string): string {
  const h = boxCharsFor(separator ?? 'thin').h
  const star = '✦'
  const cell = Math.max(1, measureWide(h))
  const leftCells = Math.max(1, Math.floor(width * RAIL_STAR_RATIO))
  const rightCells = Math.max(0, width - leftCells - 1)
  const seg = (cells: number) => h.repeat(Math.floor(cells / cell)) + ' '.repeat(cells % cell)
  return color(seg(leftCells), railColor) + color(star, theme.brandColor, { bold: true }) + color(seg(rightCells), railColor)
}

function formatBrandSuffix(version: string, lang: CockpitLang, room: number, theme: RivetTheme): string | null {
  const ver = version ? `v${version}` : ''
  const star = color('✦', theme.brandColor, { bold: true })
  const dot = color(' ∙ ', theme.dim)
  if (lang === 'en') {
    const fullPlain = ver ? `✦ Tianshu CLI ∙ ${ver}` : '✦ Tianshu CLI'
    if (measureWide(fullPlain) <= room) {
      return `${star} ${brandGradientWord('Tianshu', theme.brandColor)} ${color('CLI', theme.muted)}${ver ? dot + color(ver, theme.dim) : ''}`
    }
    const shortPlain = ver ? `✦ Tianshu ∙ ${ver}` : '✦ Tianshu'
    if (measureWide(shortPlain) <= room) {
      return `${star} ${brandGradientWord('Tianshu', theme.brandColor)}${ver ? dot + color(ver, theme.dim) : ''}`
    }
    return null
  }
  const fullPlain = ver ? `✦ 天枢 ∙ Tianshu CLI ${ver}` : '✦ 天枢 ∙ Tianshu CLI'
  if (measureWide(fullPlain) <= room) {
    return `${star} ${brandGradientWord('天枢', theme.brandColor)}${dot}${color('Tianshu CLI', theme.muted)}${ver ? ' ' + color(ver, theme.dim) : ''}`
  }
  const midPlain = ver ? `✦ 天枢 ∙ ${ver}` : '✦ 天枢'
  if (measureWide(midPlain) <= room) {
    return `${star} ${brandGradientWord('天枢', theme.brandColor)}${ver ? dot + color(ver, theme.dim) : ''}`
  }
  return null
}

function formatInlineMission(lang: CockpitLang, room: number, theme: RivetTheme): string | null {
  if (lang === 'en') {
    if (measureWide(MISSION_EN) <= room) return color(MISSION_EN, theme.muted)
    if (measureWide(MISSION_EN_SHORT) <= room) return color(MISSION_EN_SHORT, theme.muted)
    return null
  }
  const both = `${MISSION_ZH} ∙ ${MISSION_EN_SHORT}`
  if (measureWide(both) <= room) return `${color(MISSION_ZH, theme.muted)}${color(' ∙ ', theme.dim)}${color(MISSION_EN_SHORT, theme.dim)}`
  if (measureWide(MISSION_ZH) <= room) return color(MISSION_ZH, theme.muted)
  return null
}

function formatStandaloneMission(lang: CockpitLang, width: number, theme: RivetTheme): string | null {
  if (lang === 'en') {
    const plain = `   ${MISSION_EN}`
    return measureWide(plain) <= width ? `   ${color(MISSION_EN, theme.muted)}` : null
  }
  const full = `   ${MISSION_ZH} · ${MISSION_EN}`
  if (measureWide(full) <= width) {
    return `   ${color(MISSION_ZH, theme.muted)}${color(' · ', theme.dim)}${color(MISSION_EN, theme.dim)}`
  }
  const zhOnly = `   ${MISSION_ZH}`
  return measureWide(zhOnly) <= width ? `   ${color(MISSION_ZH, theme.muted)}` : null
}

function buildLeftCockpitRows(input: FormatWelcomeInput, theme: RivetTheme, colW: number, lang: CockpitLang, includeHelpFallback: boolean): string[] {
  const en = lang === 'en'
  const dot = color(' ∙ ', theme.dim)
  const modelKey = color(en ? 'Model ' : '模型  ', theme.dim)
  const dirKey = color(en ? 'Dir   ' : '目录  ', theme.dim)
  const envKey = color(en ? 'Env   ' : '环境  ', theme.dim)
  const keyW = measure(modelKey)
  const valBudget = Math.max(8, colW - keyW)

  // Row 1: Model + effort + permission (permission NEVER clipped)
  const rawModel = sanitizeWelcomeText(input.modelName)
  const effort = sanitizeWelcomeText(input.reasoningEffort ?? '')
  const risk = input.approvalMode === 'dangerously-skip-permissions'
  const permLabel = formatPermissionChrome(input.approvalMode, lang)
  const permStyled = color(
    permLabel,
    risk ? theme.error : input.approvalMode === 'manual' ? theme.warning : theme.success,
    { bold: risk },
  )
  const effortText = effort && effort !== 'off' ? ` ▸${effort}` : ''
  const permPlainW = measure(' ∙ ' + permLabel)
  const availForModel = valBudget - permPlainW
  let row1Body: string
  if (!rawModel || availForModel < 4) {
    row1Body = permStyled
  } else {
    const withEffortW = measure(rawModel + effortText)
    if (withEffortW <= availForModel) {
      row1Body = color(rawModel, theme.assistantColor, { bold: true })
        + (effortText ? color(effortText, theme.brandColor) : '')
        + dot + permStyled
    } else {
      const shortModel = measure(rawModel) > availForModel
        ? fitCells(rawModel, Math.max(1, availForModel - 1)).trimEnd() + '…'
        : rawModel
      row1Body = color(shortModel, theme.assistantColor, { bold: true }) + dot + permStyled
    }
  }

  // Row 2: Workspace directory + optional git branch
  const branch = sanitizeWelcomeText(input.environment?.gitBranch ?? '')
  const branchSuffix = branch && valBudget >= 22 && measure(` (${branch})`) + 12 <= valBudget ? ` (${branch})` : ''
  const pathCells = Math.max(6, valBudget - measure(branchSuffix))
  const shortPath = workspacePath(input.cwd, pathCells, '…')
  const row2Body = color(shortPath, theme.muted) + (branchSuffix ? color(branchSuffix, theme.dim) : '')

  // Row 3: Live environment probes (AGENTS.md / domain / MCP / Skills / /help fallback)
  const env = input.environment
  const chips: Array<{ plain: string; styled: string }> = []
  if (env?.instructions) {
    const file = env.instructions.fileName ?? 'AGENTS.md'
    if (env.instructions.state === 'loaded') {
      chips.push({ plain: `▪ ${file}`, styled: `${color('▪', theme.success)} ${color(file, theme.muted)}` })
    } else if (env.instructions.state === 'untrusted') {
      const txt = en ? `${file} (/trust)` : `${file} 待授信`
      chips.push({ plain: `◦ ${txt}`, styled: `${color('◦', theme.warning)} ${color(txt, theme.warning)}` })
    } else {
      const txt = en ? '/init guide' : '/init 项目说明'
      chips.push({ plain: `◦ ${txt}`, styled: `${color('◦', theme.dim)} ${color(txt, theme.muted)}` })
    }
  }
  if (env?.domainName && !en) {
    chips.push({ plain: env.domainName, styled: color(env.domainName, theme.brandColor) })
  }
  if (typeof env?.mcpConnected === 'number' && env.mcpConnected > 0) {
    const label = `${env.mcpConnected} MCP`
    chips.push({ plain: label, styled: color(label, theme.muted) })
  }
  if (typeof env?.skillCount === 'number' && env.skillCount > 0) {
    const label = `${env.skillCount} Skills`
    chips.push({ plain: label, styled: color(label, theme.muted) })
  }
  if (includeHelpFallback || chips.length === 0) {
    chips.push({
      plain: en ? '/help commands' : '/help 命令',
      styled: `${color('/help', theme.brandColor)} ${color(en ? 'commands' : '命令', theme.muted)}`,
    })
  }
  if (chips.length === 1 && !env) {
    chips.unshift({
      plain: en ? '/model switch' : '/domain 星域',
      styled: `${color(en ? '/model' : '/domain', theme.brandColor)} ${color(en ? 'switch' : '星域', theme.muted)}`,
    })
  }

  let accW = 0
  const fitted: string[] = []
  for (const chip of chips) {
    const sepW = fitted.length > 0 ? 3 : 0
    if (accW + sepW + measure(chip.plain) > valBudget) {
      if (fitted.length === 0) fitted.push(fitCells(chip.styled, valBudget))
      break
    }
    accW += sepW + measure(chip.plain)
    fitted.push(chip.styled)
  }
  const row3Body = fitted.join(dot)

  return [
    fitCells(modelKey + row1Body, colW),
    fitCells(dirKey + row2Body, colW),
    fitCells(envKey + row3Body, colW),
  ]
}

function buildRightCockpitRows(input: FormatWelcomeInput, theme: RivetTheme, colW: number, lang: CockpitLang): string[] {
  const en = lang === 'en'
  const sessions = input.recentSessions?.filter(s => s.turnCount > 0) ?? []
  const dot = color(' ∙ ', theme.dim)

  if (sessions.length > 0 && !input.guide) {
    const headLeft = color(en ? 'Recent sessions' : '最近会话', theme.muted)
    const headRight = `${color('/resume', theme.brandColor)}${colW >= 34 ? dot + color('/help', theme.brandColor) : ''}`
    const rows: string[] = [alignEnds(headLeft, headRight, colW)]

    for (const s of sessions.slice(0, 2)) {
      const title = sanitizeWelcomeText(s.title) || `#${sanitizeWelcomeText(s.id).slice(0, 8)}`
      const metaPlain = en ? `${s.ageEn} ∙ ${s.turnCount}t` : `${s.ageZh} ∙ ${s.turnCount}轮`
      const metaStyled = color(sanitizeWelcomeText(metaPlain), theme.dim)
      const leftStyled = `${color('∙', theme.brandColor)} ${color(title, theme.assistantColor)}`
      rows.push(alignEnds(leftStyled, metaStyled, colW))
    }

    if (rows.length < 3) {
      const tip = en
        ? `${color('/handoff', theme.brandColor)} ${color('at 60% ctx keeps cache warm', theme.dim)}`
        : `${color('/handoff', theme.brandColor)} ${color('满60%交接可保持高缓存命中', theme.dim)}`
      rows.push(fitCells(tip, colW))
    }
    return rows.slice(0, 3)
  }

  const head = alignEnds(
    color(en ? 'Quick start' : '快速开始', theme.muted),
    color('/help', theme.brandColor),
    colW,
  )
  if (input.guide) {
    const ex1 = en ? 'Find the project entry points' : '梳理这个项目的入口和核心模块'
    const ex2 = en ? 'Review changes and flag missing tests' : '检查当前改动，列出需要补的测试'
    return [
      head,
      fitCells(`${color('›', theme.brandColor)} ${color(ex1, theme.assistantColor)}`, colW),
      fitCells(`${color('›', theme.brandColor)} ${color(ex2, theme.assistantColor)}`, colW),
    ]
  }
  const cmdRow1 = en
    ? `${color('/model', theme.brandColor)} ${color('switch model', theme.muted)}${dot}${color('@file', theme.brandColor)} ${color('cite file', theme.muted)}`
    : `${color('/domain', theme.brandColor)} ${color('切换星域', theme.muted)}${dot}${color('@file', theme.brandColor)} ${color('引用文件', theme.muted)}`
  const cmdRow2 = en
    ? `${color('/team', theme.brandColor)} ${color('parallel agents', theme.muted)}${dot}${color('/handoff', theme.brandColor)} ${color('60% ctx', theme.muted)}`
    : `${color('/team', theme.brandColor)} ${color('并行协同', theme.muted)}${dot}${color('/handoff', theme.brandColor)} ${color('满60%交接', theme.muted)}`
  return [head, fitCells(cmdRow1, colW), fitCells(cmdRow2, colW)]
}

/**
 * 「定盘星 · 浮雕进化」主渲染器：
 * - 双通道 3D 金属浮雕 TIANSHU 字标（实体块垂直星光渐变 + 暗钢蓝双线阴影）
 * - 全幅黄金比星轨基准线
 * - 无外框双栏呼吸驾驶舱（左：模型/目录/环境就绪；右：最近会话或快速开始）
 */
export function formatReliefWelcome(input: FormatWelcomeInput, theme: RivetTheme): string[] {
  const cols = input.columns > 0 ? input.columns : 80
  const width = Math.max(1, cols - 1)
  const rows = Math.max(0, Math.floor(input.availableRows ?? (input.rows && input.rows > 0 ? input.rows - 5 : 18)))
  if (rows <= 0 || cols <= 0) return []

  if (input.priorMsgCount > 0 || input.screenReader || useAsciiBorders()) {
    return formatHome(input, theme, 'compact')
  }
  if (rows < 6 || width < 35) {
    return formatHome(input, theme, 'compact')
  }

  const lang = homeLanguage(input.preferences?.homeLanguage)
  const version = sanitizeWelcomeText(input.version ?? '').replace(/^v/, '')
  const palette = deriveReliefPalette(theme)

  // Tier 3: Compact dual-tone relief header (narrow 35..57 cols or mid-height 6..9 rows)
  if (width < 58 || rows < 10) {
    const out: string[] = []
    if (rows >= 7 && COMPACT_LOGO_WIDTH <= width) {
      const sideRoom = width - COMPACT_LOGO_WIDTH - 3
      const suffix = sideRoom >= 12 ? formatBrandSuffix(version, lang, sideRoom, theme) : null
      out.push(
        color(COMPACT_RELIEF_ROWS[0], palette.fills[0]!, { bold: true }) + (suffix ? '   ' + suffix : ''),
        color(COMPACT_RELIEF_ROWS[1], palette.fills[2]!, { bold: true }),
      )
    } else {
      const brand = formatBrandSuffix(version, lang, width, theme)
        ?? color(lang === 'en' ? '✦ Tianshu' : '✦ 天枢 Tianshu', theme.brandColor, { bold: true })
      out.push(brand)
    }
    out.push(renderDatumRail(theme, width, input.separator, palette.rail))
    out.push(...buildLeftCockpitRows(input, theme, width, lang, true))
    if (input.guide && rows - out.length >= 2) {
      const prompt = lang === 'en' ? 'Find the project entry points' : '梳理这个项目的入口和核心模块'
      if (measure(`› ${prompt}`) <= width) {
        out.push('', `${color('›', theme.brandColor)} ${color(prompt, theme.assistantColor)}`)
      }
    }
    return out.slice(0, rows).map(line => clampSafeWidth(line, width))
  }

  // Tier 1 (>=75 cols, two-column cockpit) & Tier 2 (58..74 cols, single-column cockpit)
  const rightRoom = width - SHADOW_WIDTH - TAG_GAP
  const inlineBrand = rightRoom >= 12 ? formatBrandSuffix(version, lang, rightRoom, theme) : null
  const inlineMission = rightRoom >= 28 ? formatInlineMission(lang, rightRoom, theme) : null

  const wordmark = RELIEF_SHADOW_ROWS.map((raw, idx) => {
    let line = colorizeReliefRow(raw, idx, theme, palette)
    if (idx === 1 && inlineBrand) line += ' '.repeat(TAG_GAP) + inlineBrand
    else if (idx === 3 && inlineMission) line += ' '.repeat(TAG_GAP) + inlineMission
    return line
  })

  const out: string[] = []
  if (rows >= 13) out.push('')
  out.push(...wordmark)

  if (!inlineBrand) {
    const fallbackBrand = formatBrandSuffix(version, lang, width - 3, theme)
    if (fallbackBrand && out.length + 5 <= rows) out.push('   ' + fallbackBrand)
  } else if (!inlineMission && rows >= 12) {
    const standaloneMission = formatStandaloneMission(lang, width, theme)
    if (standaloneMission && out.length + 5 <= rows) out.push(standaloneMission)
  }

  out.push(renderDatumRail(theme, width, input.separator, palette.rail))

  const twoColumn = width >= 75
  if (twoColumn) {
    const leftW = Math.floor((width - 5) * 0.48)
    const rightW = width - leftW - 5
    const divider = `  ${color(boxCharsFor(input.separator ?? 'thin').v, palette.rail)}  `
    const leftRows = buildLeftCockpitRows(input, theme, leftW, lang, false)
    const rightRows = buildRightCockpitRows(input, theme, rightW, lang)
    for (let i = 0; i < 3; i++) {
      out.push(padRight(leftRows[i] ?? '', leftW) + divider + (rightRows[i] ?? ''))
    }
  } else {
    out.push(...buildLeftCockpitRows(input, theme, width, lang, true))
    if (input.guide && rows - out.length >= 2) {
      const ex1 = lang === 'en' ? 'Find the project entry points' : '梳理这个项目的入口和核心模块'
      const ex2 = lang === 'en' ? 'Review changes and flag missing tests' : '检查当前改动，列出需要补的测试'
      out.push(`${color('›', theme.brandColor)} ${color(ex1, theme.assistantColor)}`)
      if (rows - out.length >= 1) out.push(`${color('›', theme.brandColor)} ${color(ex2, theme.assistantColor)}`)
    }
  }

  return out.slice(0, rows).map(line => clampSafeWidth(line, width))
}
