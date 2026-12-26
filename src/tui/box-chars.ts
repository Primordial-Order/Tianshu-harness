/** 欢迎页与面板的闭合框样式。开放式输入区的几何见 format/input-frame.ts。 */

import { useAsciiBorders } from './term-caps.js'

export interface BoxCharSet { tl: string; tr: string; bl: string; br: string; h: string; v: string; m: string }

/** 按主题共享字符集，避免每帧重新创建。 */
export const INPUT_BOX_CHARS = {
  thin:  { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│', m: '┬' },
  thick: { tl: '┏', tr: '┓', bl: '┗', br: '┛', h: '━', v: '┃', m: '┳' },
  dots:  { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '┄', v: '┊', m: '┬' },
  /** Kimi 风格的线框与 thin 共用相同字形。 */
  kimi:  { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│', m: '┬' },
  /**
   * legacy conhost 降级档：GBK 点阵字体把框线字符按 2 列渲染（或缺字形出
   * tofu），边框行实际宽度超过 cols → 折行 → LiveEngine 回顶欠擦 → 输入框
   * 逐帧重影。ASCII 字符宽度确定为 1 列，任何字体/代码页下都不折行。
   */
  ascii: { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|', m: '+' },
} as const

/**
 * 按 separator 取线框字符集，未知 separator 回退到 thin。返回值确定非空。
 * legacy conhost（useAsciiBorders）下无条件走 ascii 档。
 */
export function boxCharsFor(separator: string): BoxCharSet {
  if (useAsciiBorders()) return INPUT_BOX_CHARS.ascii
  switch (separator) {
    case 'thick': return INPUT_BOX_CHARS.thick
    case 'dots': return INPUT_BOX_CHARS.dots
    case 'kimi': return INPUT_BOX_CHARS.kimi
    default: return INPUT_BOX_CHARS.thin
  }
}

/**
 * 框内内容区宽度（不含 `│ ` 与 ` │`）。欢迎框的内外宽度均从此处计算。
 *
 * 硬约束：框体外宽 = inner + 4（`│ ` + inner + ` │`）必须 ≤ columns，否则
 * 右边线折到下一行。故 inner 上限 = columns - 4。
 *
 * - columns >= 26：`columns - 6`（在上限内再留 2 列呼吸）—— 正常终端
 * - columns < 26：`columns - 4`（框体顶满，外宽 = columns，贴右边界不超出）
 * - 下限 0：columns < 4 时框体无法成立，返回 0 让上层降级（极罕见）
 *
 * 此前固定下限 20 会让 < 26 列终端的框体外宽(24)超出边界、右边线折行。
 */
export function boxInnerWidth(columns: number): number {
  if (columns >= 26) return columns - 6
  return Math.max(0, columns - 4)
}

/**
 * 框体外宽（含左右边线）。顶/底框 = tl + h×(inner+2) + tr，
 * 内容行 = `│ ` + inner + ` │`，两者恒等于 inner + 4。
 */
export function boxOuterWidth(columns: number): number {
  return boxInnerWidth(columns) + 4
}
