import { resolveCockpitLang, type CockpitLang } from './cockpit/labels.js'

export type HomeLanguage = 'auto' | CockpitLang
export function homeLanguage(preference?: HomeLanguage): CockpitLang {
  return !preference || preference === 'auto' ? resolveCockpitLang() : preference
}

export const FONT_PRESETS = ['system', 'sarasa', 'jetbrains'] as const
export type FontPreset = typeof FONT_PRESETS[number]
export const FONT_HOSTS = ['vscode', 'iterm2', 'terminal', 'windows', 'wezterm'] as const
export type FontHost = typeof FONT_HOSTS[number]

export function isFontPreset(value: unknown): value is FontPreset {
  return FONT_PRESETS.some(preset => preset === value)
}
export function isFontHost(value: unknown): value is FontHost {
  return FONT_HOSTS.some(host => host === value)
}

export function detectFontHost(env: NodeJS.ProcessEnv = process.env): FontHost | undefined {
  switch (env.TERM_PROGRAM?.toLowerCase()) {
    case 'vscode': return 'vscode'
    case 'apple_terminal': return 'terminal'
    case 'iterm.app': return 'iterm2'
    case 'wezterm': return 'wezterm'
  }
  if (env.WT_SESSION) return 'windows'
  return undefined
}

// Never take font names or configuration syntax from the environment. The
// target profile can live on a different machine (SSH, WSL, remote IDEs).
export function fontFamilies(preset: FontPreset, platform = process.platform): string[] {
  const [mono, cjk] = platform === 'darwin' ? ['Menlo', 'Hiragino Sans GB']
    : platform === 'win32' ? ['Cascadia Mono', 'Microsoft YaHei']
      : ['DejaVu Sans Mono', 'Noto Sans Mono CJK SC']
  if (preset === 'sarasa') return ['Sarasa Fixed SC', mono, cjk]
  if (preset === 'jetbrains') return ['JetBrains Mono', 'Sarasa Fixed SC', mono, cjk]
  return [mono, cjk]
}

export function fontConfig(host: FontHost, preset: FontPreset, lang: CockpitLang = 'zh'): string {
  const mac = host === 'iterm2' || host === 'terminal'
  const platform = mac ? 'darwin' : host === 'windows' ? 'win32' : process.platform
  const families = fontFamilies(preset, platform)
  const latin = families[0]!, cjk = preset === 'sarasa' ? latin : families[1]!
  switch (host) {
    case 'vscode':
      return JSON.stringify({
        'terminal.integrated.fontFamily': [...families.slice(0, preset === 'sarasa' ? 1 : 2).map(f => `'${f}'`), 'monospace'].join(', '),
        'terminal.integrated.fontSize': 14,
        'terminal.integrated.lineHeight': 1.16,
        'terminal.integrated.letterSpacing': 0,
      }, null, 2).replace('"terminal.integrated.fontFamily": ', '"terminal.integrated.fontFamily":\n    ')
    case 'windows':
      return JSON.stringify({ font: { face: latin, size: 12 } }, null, 2)
    case 'wezterm':
      return [
        "local wezterm = require 'wezterm'",
        'return {',
        '  font = wezterm.font_with_fallback {',
        ...families.map(face => `    '${face}',`),
        '  },',
        '  font_size = 13.0,',
        '  line_height = 1.16,',
        '}',
      ].join('\n')
    case 'terminal':
      return [
        lang === 'en' ? 'Terminal > Settings > Profiles > Text > Font > Change'
          : '终端 > 设置 > 描述文件 > 文本 > 字体 > 更改',
        `${latin} Regular · 14 pt`,
        lang === 'en' ? 'macOS selects fallback glyphs.' : '缺少的中文字形由 macOS 补齐。',
      ].join('\n')
    case 'iterm2':
      return [
        'iTerm2 > Settings > Profiles > Text',
        `Font  ${latin} Regular · 14 pt`,
        `Non-ASCII Font  ${cjk} Regular · 14 pt`,
      ].join('\n')
  }
}

export const FONT_SPECIMEN = [
  '| 0123456789AB | 0O 1Il   []{}  !=  ->',
  '| 天枢中文排版 | 中文标点，。  English',
  '| Tianshu 编程 | ├─ src/  └─ main.ts',
]
