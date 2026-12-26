/** Stable persisted identifiers, also accepted by RIVET_WELCOME_LOGO. */
export const WELCOME_STYLES = [
  { id: 'full', label: '定盘星 · 浮雕巨幕' },
  { id: 'compact', label: '紧凑 · TIANSHU' },
  { id: 'workspace', label: '项目面板' },
  { id: 'dipper', label: '北斗星图' },
  { id: 'pilot', label: '小航天员' },
  { id: 'hanzi', label: '天枢字标' },
] as const

export type WelcomeStyle = typeof WELCOME_STYLES[number]['id']

export function isWelcomeStyle(value: unknown): value is WelcomeStyle {
  return WELCOME_STYLES.some(style => style.id === value)
}
