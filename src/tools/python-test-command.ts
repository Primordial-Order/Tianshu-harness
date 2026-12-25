import { statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { canonicalTestPath, insideTestRoot } from './test-workspaces.js'
import { validatePathSafe } from './path-validate.js'
import { shellWord } from './test-command-words.js'
import type { RunnableTestCommand } from './run-tests.js'

/** The delivery planner and the actual runner must agree on the exact pytest argv. */
export function pythonTestCommand(cwd: string, files: readonly string[]): RunnableTestCommand | undefined {
  if (!files.length) return
  const root = canonicalTestPath(cwd)
  const args = [...new Set(files)]
  for (const file of args) {
    if (!/\.py$/i.test(file) || /^[-@]|[\0\r\n]/.test(file) || win32.isAbsolute(file) || posix.isAbsolute(file)) return
    const check = validatePathSafe(cwd, file, 'read')
    if (!check.ok || !insideTestRoot(root, canonicalTestPath(check.path))) return
    try { if (!statSync(check.path).isFile()) return } catch { return }
  }
  const display = 'pytest ' + args.map(file => /^[\w./-]+$/.test(file) ? file : shellWord(file)).join(' ')
  return { type: 'run', command: 'pytest', args, display, runner: 'pytest', scope: 'targeted', targetFiles: args }
}
