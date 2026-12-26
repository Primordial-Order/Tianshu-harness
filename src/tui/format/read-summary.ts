import { historyText } from '../ui-history.js'
import { ambiguousWideEnabled, displayWidth } from '../width.js'

interface ReadCall { name?: string; input?: Record<string, unknown> }

/** A batch can cover several paths, and repeated reads of a path count only once.
 * Ambiguous/unknown inputs fall back to the caller's tool count. */
export function readSummary(calls: ReadCall[], cwd: string | undefined, budget: number): string | undefined {
  if (!calls.length) return
  const paths = new Set<string>()
  const root = cwd?.replace(/\\/g, '/').replace(/\/+$/, '')
  for (const call of calls) {
    if (call.name !== 'read_file' || !call.input) return
    const args = call.input
    const batch = args.file_paths ?? [args.file_path ?? args.path]
    if (!Array.isArray(batch) || !batch.length || batch.length > 256) return
    for (const value of batch) {
      if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f\x7f]/.test(value)) return
      const path = value.replace(/\\/g, '/')
      if (path.split('/').includes('..')) return
      const local = root && path.startsWith(root + '/') ? path.slice(root.length + 1) : path.replace(/^\.\//, '')
      if (!local || historyText(local) !== local || local.includes('***')) return
      paths.add(local)
    }
  }
  if (paths.size === 1 && calls.length === 1 && !Array.isArray(calls[0]?.input?.file_paths)) return
  const count = '已读 ' + paths.size + ' 个文件'
  const names = Array.from(paths).slice(0, 2)
  const fit = (s: string) => displayWidth(s, { ambiguousAsWide: ambiguousWideEnabled() }) <= budget
  if (paths.size === 1) {
    const reads = calls.length > 1 ? '阅读 ' + calls.length + ' 次' : count
    const label = calls.length > 1 ? reads + ' · 1 个文件' : count
    return [label + '  ' + names[0], label, reads].find(fit)
  }
  const detail = count + '  ' + names.join('、') + (paths.size > 2 ? ' 等' : '')
  const short = count + '  ' + names[0] + ' 等'
  return [detail, short, count].find(fit)
}
