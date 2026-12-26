import type { ThemePickerData } from './format/overlay.js'
import { homeLanguage, type HomeLanguage } from './font-presets.js'
import { getActiveThemeName, listCustomThemes, resolveThemeEntry, THEME_NAMES } from './theme.js'

export const SETUP_THEMES = [
  'auto', 'tianshu-dark', 'tianshu-light', 'graphite-accessible', 'paper-accessible', 'dark-ansi', 'light-ansi',
] as const

export function themeLabel(name: string, lang: 'zh' | 'en'): string {
  const en = lang === 'en'
  switch (name) {
    case 'auto': {
      const light = resolveThemeEntry('auto')?.background === 'light'
      return en ? `Automatic · ${light ? 'Light' : 'Dark'}` : `自动 · ${light ? '浅色' : '深色'}`
    }
    case 'tianshu-dark': return en ? 'Tianshu Dark' : '天枢深色'
    case 'tianshu-light': return en ? 'Tianshu Light' : '天枢浅色'
    case 'graphite-accessible': return en ? 'Dark · Blue & gold' : '深色 · 蓝黄'
    case 'paper-accessible': return en ? 'Light · Blue & gold' : '浅色 · 蓝黄'
    case 'dark-ansi': return en ? 'Dark · ANSI' : '深色 · ANSI'
    case 'light-ansi': return en ? 'Light · ANSI' : '浅色 · ANSI'
    default: return name
  }
}

export function themePickerData(defaultTheme = 'auto', preference?: HomeLanguage): ThemePickerData {
  const current = getActiveThemeName()
  const lang = homeLanguage(preference)
  const names = [...new Set([...SETUP_THEMES, ...THEME_NAMES, ...listCustomThemes().map(n => 'custom:' + n)])]
  const entries = names.map(name => {
    const theme = resolveThemeEntry(name)!
    const description = lang === 'zh'
      ? name === 'auto' ? '跟随终端背景，在天枢深色和浅色之间选择' : theme.description
      : name === 'auto' ? 'Choose Tianshu Dark or Light from the terminal background'
        : `${theme.background === 'light' ? 'Light' : 'Dark'} background · /theme ${name}`
    return { name, label: themeLabel(name, lang), current: name === current, isDefault: name === defaultTheme, description }
  })
  return { entries, selectedIndex: Math.max(0, names.indexOf(current)), lang }
}
