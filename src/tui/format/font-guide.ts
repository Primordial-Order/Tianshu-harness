import type { CockpitLang } from '../cockpit/labels.js'
import { color } from '../engine/ansi.js'
import { detectFontHost, fontFamilies, FONT_HOSTS, FONT_SPECIMEN, type FontPreset } from '../font-presets.js'
import { getTheme } from '../theme.js'

export function fontGuide(preset: FontPreset, lang: CockpitLang, host = detectFontHost()): string {
  const en = lang === 'en', theme = getTheme()
  const families = fontFamilies(preset, host === 'windows' ? 'win32' : undefined)
  const selected = preset === 'sarasa' ? families.slice(0, 1) : families.slice(0, 2)
  const accent = (text: string) => color(text, theme.primary, { bold: true })
  const muted = (text: string) => color(text, theme.muted)
  const command = (name: FontPreset, label: string) => {
    const text = '/font ' + name
    return (name === preset ? accent(text) : color(text, theme.assistantColor))
      + ' '.repeat(17 - text.length) + muted(label)
  }

  return [
    muted(en ? 'Selected  ' : '已选预设  ') + accent(preset),
    color(selected.join(' + '), theme.assistantColor),
    '',
    ...FONT_SPECIMEN.map(row => row.replaceAll('|', accent('|'))),
    '',
    muted(en ? 'Current font · Check the bar alignment.' : '当前字体样张 · 检查三行竖线是否对齐。'),
    muted(en ? 'Apply the preset in your terminal.' : '请在终端中应用预设，天枢不会安装字体。'),
    '',
    command('system', en ? 'System monospace' : '系统等宽'),
    command('sarasa', 'Sarasa Fixed SC'),
    command('jetbrains', 'JetBrains + Sarasa'),
    '',
    ...(host ? [accent('/font ' + host) + muted(en ? '  · Detected terminal' : '  · 当前终端')] : []),
    '/font ' + FONT_HOSTS.filter(h => h !== host).join(' | '),
    '',
    muted(en ? 'Print a template in your shell' : '在终端命令行导出配置示例'),
    color(`tianshu --font-config ${host ?? 'vscode'} ${preset}`, theme.primary),
  ].join('\n')
}
