export type ReadItem = 'full' | 'partial' | 'failed' | 'skipped'

/** Positions refer to the original arguments. No file content or paths travel in this record. */
export type ReadDiagnostic = { index: number; code: 'ENOENT' | 'EACCES' | 'EPERM' | 'EISDIR' | 'ENOTDIR' | 'IGNORED' }

/** Never transfer exception strings, absolute paths, or file bodies to the UI history. */
export function readDiagnostic(index: number, error: unknown): ReadDiagnostic | undefined {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  switch (code) {
    case 'ENOENT': case 'EACCES': case 'EPERM': case 'EISDIR': case 'ENOTDIR': case 'IGNORED': return { index, code }
    default: return undefined
  }
}

export interface ReadOutcome {
  total: number
  succeeded: number
  failed: number
  skipped: number
  items: ReadItem[]
}

export function readOutcome(items: ReadItem[], total = items.length): ReadOutcome {
  const succeeded = items.filter(i => i === 'full' || i === 'partial').length
  const failed = items.filter(i => i === 'failed').length
  return { total, succeeded, failed, skipped: total - succeeded - failed, items }
}

/** A bounded view is still a successful read of the requested range. */
export function hasReadGaps(read?: ReadOutcome): boolean {
  return !!read && (!read.succeeded || read.failed > 0 || read.skipped > 0)
}
