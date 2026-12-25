import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { spawnGitSync } from '../tools/spawn-git.js'
import { detectSensitiveFileOnDisk } from '../tools/sensitive-file-detector.js'
import { normalizeEolBytes } from '../utils/eol-bytes.js'
import { stagedDeletionArgs } from './commit-version.js'

/** Identity of exactly the tree that deliver_task(files=...) would commit. */
export function candidateSnapshotRef(cwd: string, files: readonly string[]): string | null {
  return candidateTreeState(cwd, files)?.ref ?? null
}

export function candidateTreeState(cwd: string, files: readonly string[]): { ref: string; deleted: Set<string> } | null {
  if (files.length === 0 || files.some(file => typeof file !== 'string' || !file.trim() || file.includes('\0'))) return null
  let root: string
  try { root = realpathSync(cwd) } catch { return null }
  const head = spawnGitSync(['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 })
  if (head.status !== 0 || typeof head.stdout !== 'string') return null
  const revision = head.stdout.trim()
  if (!/^[a-f0-9]{40,64}$/i.test(revision)) return null
  const hash = createHash('sha256').update(revision)
  const removed = spawnGitSync(stagedDeletionArgs(files), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 })
  if (removed.status !== 0) return null
  const deleted = new Set(removed.stdout.split('\0').filter(Boolean))
  for (const input of [...new Set(files)].sort()) {
    const path = resolve(root, input)
    const rel = relative(root, path).replaceAll('\\', '/')
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('../') || detectSensitiveFileOnDisk(path).sensitive) return null
    hash.update(rel)
    if (deleted.has(rel)) {
      hash.update('deleted')
      continue
    }
    try {
      const stat = lstatSync(path)
      const actual = realpathSync(path)
      const inside = relative(root, actual)
      if (isAbsolute(inside) || inside === '..' || inside.startsWith(`..${sep}`)) return null
      if (!stat.isFile()) return null
      hash.update(String(stat.mode & 0o111))
      // 行尾归一化：快照由 worktree 检出（LF），工作区可能被编辑器存成 CRLF。
      // 两者语义相同，按原始字节比会让 ref 永远不等（issue #537 A 项）。
      hash.update(normalizeEolBytes(readFileSync(path)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null
      hash.update('deleted')
    }
  }
  return { ref: `${revision.slice(0, 12)}+${hash.digest('hex').slice(0, 12)}`, deleted }
}
