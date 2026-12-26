/** Prefer COLORFGBG, then briefly query OSC 11 before the TUI owns stdin. */
export type TerminalBackground = 'dark' | 'light'

/** 解析 OSC 11 响应中的 rgb 载荷 → 感知亮度 [0,1]。无法解析返回 null。 */
export function parseOsc11Luminance(response: string): number | null {
  // 形如 rgb:dcdc/dcdc/dcdc（每分量 1-4 位十六进制，按位宽归一化）
  const m = response.match(/rgb:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/)
  if (!m) return null
  const norm = (s: string): number => parseInt(s, 16) / (16 ** s.length - 1)
  const r = norm(m[1]!), g = norm(m[2]!), b = norm(m[3]!)
  // ITU-R BT.601 感知亮度
  return 0.299 * r + 0.587 * g + 0.114 * b
}

/** COLORFGBG 兜底解析（如 "15;0" / "0;15" / "12;8"）。无法判断返回 null。 */
export function parseColorFgBg(env: string | undefined): TerminalBackground | null {
  if (!env) return null
  const parts = env.split(';')
  const bgRaw = parts[parts.length - 1]?.trim()
  if (!bgRaw || !/^\d+$/.test(bgRaw)) return null
  const bgIndex = Number(bgRaw)
  // ANSI 索引 7（白）/ 15（亮白）为亮背景；其余按暗处理。
  return bgIndex === 7 || bgIndex === 15 ? 'light' : 'dark'
}

export interface DetectBackgroundOptions {
  /** OSC 11 响应等待上限（毫秒）。默认 100。 */
  timeoutMs?: number
  /** 注入的 stdin/stdout（测试用）。默认 process 全局流。 */
  stdin?: NodeJS.ReadStream
  stdout?: NodeJS.WriteStream
  env?: NodeJS.ProcessEnv
}

/**
 * 检测终端背景明暗。见模块头注释的检测链。
 * 任何异常（raw mode 失败、流关闭…）都吞掉并落到兜底，绝不让主题检测拦死启动。
 */
export async function detectTerminalBackground(opts: DetectBackgroundOptions = {}): Promise<TerminalBackground> {
  const stdin = opts.stdin ?? process.stdin
  const stdout = opts.stdout ?? process.stdout
  const env = opts.env ?? process.env
  const timeoutMs = opts.timeoutMs ?? 100
  const known = parseColorFgBg(env.COLORFGBG)
  if (known) return known
  if (!stdin.isTTY || !stdout.isTTY || stdin.readableFlowing || stdin.listenerCount('data') ||
    env.TERM === 'dumb' || env.NO_COLOR || env.FORCE_COLOR === '0') return 'dark'

  const wasRaw = stdin.isRaw === true
  return new Promise<TerminalBackground>(resolve => {
    // Preserve input bytes across chunk boundaries. A user can type or paste
    // before the terminal answers, including on the same read as the OSC.
    let pending = ''
    const finish = (result: TerminalBackground): void => {
      clearTimeout(timer)
      stdin.off('data', onData)
      stdin.pause()
      try { if (!wasRaw) stdin.setRawMode(false) } catch { /* stream closed */ }
      if (pending && !stdin.destroyed && !stdin.readableEnded) stdin.unshift(Buffer.from(pending, 'latin1'))
      resolve(result)
    }
    const onData = (chunk: Buffer | string): void => {
      pending += Buffer.from(chunk).toString('latin1')
      const match = /\x1b\]11;rgb:[\da-f]{1,4}\/[\da-f]{1,4}\/[\da-f]{1,4}(?:\x07|\x1b\\)/i.exec(pending)
      if (match) {
        pending = pending.slice(0, match.index) + pending.slice(match.index + match[0].length)
        finish((parseOsc11Luminance(match[0]) ?? 0) > 0.5 ? 'light' : 'dark')
      } else if (pending.length > 8192) {
        finish('dark')
      }
    }
    const timer = setTimeout(() => finish('dark'), timeoutMs)
    try {
      if (!wasRaw) stdin.setRawMode(true)
      stdin.on('data', onData)
      stdin.resume()
      stdout.write('\x1B]11;?\x07')
    } catch {
      finish('dark')
    }
  })
}

export function autoThemeFor(background: TerminalBackground): 'tianshu-dark' | 'tianshu-light' {
  return background === 'light' ? 'tianshu-light' : 'tianshu-dark'
}
