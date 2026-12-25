import type { CommitVersion, VersionDiffKind } from './commit-version.js'
import { commitPaths, diffCommitVersion, stagedDeletionArgs } from './commit-version.js'
import { captureCommitVersionAsync, captureCommitVersionDetailed, type CommitVersionCapture } from './commit-version-async.js'
import { gitCommand } from '../tools/git-command.js'
import { withTemporaryGitIndex, type TemporaryGitIndex } from '../tools/spawn-git.js'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface ScopedCommitInput {
  cwd: string
  files: string[]
  message: string
  expectedVersion?: CommitVersion
  signal?: AbortSignal
  timeoutMs?: number
}

/** 失败归因码：让调用方不用匹配文案就能分支出下一步（issue #537 C 项）。 */
export type ScopedCommitReason =
  | 'empty-message'
  | 'empty-files'
  | 'all-stale'
  | 'version-unavailable'
  | 'head-changed'
  | 'index-changed'
  | 'files-changed'
  | 'index-unreadable'
  | 'partially-staged'
  | 'retry-head-changed'
  | 'retry-files-changed'
  | 'staging-head-changed'
  | 'staging-files-changed'
  | 'commit-interrupted'
  | 'commit-unverified'
  | 'nothing-to-commit'
  | 'git-add-failed'
  | 'git-commit-failed'

export interface ScopedCommitResult {
  ok: boolean
  output: string
  /** SHA printed by this git commit invocation, never inferred from a later HEAD. */
  commitSha?: string
  /** 可选：稳定的失败归因码。缺省表示未分类（调用方应回落到通用处理）。 */
  reason?: ScopedCommitReason
  /** 可选：人读补充，例如「哪个文件命中了敏感规则」。 */
  detail?: string
}

// ── Transient git lock retry ─────────────────────────────────────────
// index.lock contention is transient in multi-session workspaces (another
// git process exiting, a concurrent session mid-add). Bubbling it up to the
// LLM costs a full outer deliver_task retry (all pre-commit gates re-run,
// and the retried commit spawns a duplicate post-commit review worker).
// Retry in place with bounded backoff instead. The lock is NEVER deleted —
// it is likely held by a live process; on exhaustion the original error is
// returned unchanged.
const LOCK_RETRY_DELAYS_MS = [1000, 2000, 4000]

function isLockContention(output: string): boolean {
  const lower = output.toLowerCase()
  return lower.includes('index.lock') && (lower.includes('file exists') || lower.includes('another git process'))
}

/** A staged deletion remains in scope even if the worktree copy is absent. */
async function classifyStalePaths(cwd: string, files: string[], deleted: Set<string>, signal?: AbortSignal) {
  const addable: string[] = []
  const missing: string[] = []
  for (const f of files) {
    if (deleted.has(f) || existsSync(join(cwd, f))) addable.push(f)
    else missing.push(f)
  }
  if (missing.length === 0) return { addable, stale: [] }
  const ls = await runGit(cwd, ['--literal-pathspecs', 'ls-files', '-z', '--', ...missing], signal)
  if (!ls.ok) return
  const inIndex = new Set(ls.stdout?.split('\0').filter(Boolean))
  const stale: string[] = []
  for (const f of missing) {
    if (inIndex.has(f)) addable.push(f) // deletion not yet staged — git add stages it
    else stale.push(f)                  // gone from the index too — committed externally
  }
  return { addable, stale }
}

const rawDiff = ['--raw', '--no-renames', '--no-abbrev', '--no-relative', '-z']

// commit --only re-reads the worktree, which undoes rm --cached (#580). Build
// HEAD + just the requested index entries instead. Hooks still run normally.
async function commitSelectedIndex(cwd: string, head: string, files: string[], message: string, expected: string, signal: AbortSignal) {
  const dir = await runGit(cwd, ['rev-parse', '--absolute-git-dir'], signal)
  if (!dir.ok || !dir.stdout || ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].some(name => existsSync(join(dir.stdout!.trim(), name)))) {
    return { ok: false, output: 'Cannot isolate a scoped index during an unfinished Git operation.' }
  }
  const tree = await runGit(cwd, ['write-tree'], signal)
  if (!tree.ok) return tree
  return withTemporaryGitIndex(async index => {
    const run = (args: string[]) => runGit(cwd, ['--literal-pathspecs', ...args], signal, index)
    const base = await run(['read-tree', head])
    if (!base.ok) return base
    const selected = await run(['restore', '--staged', '--source=' + tree.stdout!.trim(), '--', ...files])
    if (!selected.ok) return selected
    const diff = await run(['diff', '--cached', ...rawDiff, head])
    const current = await run(['rev-parse', 'HEAD'])
    if (!diff.ok || diff.stdout !== expected || !current.ok || current.stdout?.trim() !== head) {
      return { ok: false, output: 'Selected index or HEAD changed before commit. Inspect Git before retrying.' }
    }
    return run(['-c', 'core.abbrev=40', 'commit', '-m', message])
  })
}

function shortHash(hash: string): string {
  return hash.length > 12 ? hash.slice(0, 12) : hash
}

/** 把失配类型翻译成一句能指导下一步的话。 */
function describeVersionDiff(kind: VersionDiffKind, expected: CommitVersion, current: CommitVersion, phase?: string): string {
  const suffix = phase ? ` (${phase})` : ''
  if (kind === 'head-changed') return `HEAD moved during commit${suffix}: ${shortHash(expected.head)} → ${shortHash(current.head)}.`
  if (kind === 'index-changed') return `Git index changed during commit${suffix} (another process staged or unstaged files).`
  return `Selected file content changed after the preview was captured${suffix}.`
}

/**
 * 基准读不出来单独成类：这不是「HEAD 变了」，重试也不会变。
 * 旧实现把敏感文件 / 路径逃逸 / git 失败一律报成「HEAD or index changed」，
 * 使用者沿 HEAD 排查两轮才发现方向错了（issue #537）。
 */
function baselineUnavailable(capture: Extract<CommitVersionCapture, { ok: false }>): ScopedCommitResult {
  return {
    ok: false,
    reason: 'version-unavailable',
    detail: `${capture.code}: ${capture.detail}`,
    output: `Cannot read the commit baseline: ${capture.code} (${capture.detail}). No commit was attempted — retrying fails the same way; fix the baseline first.`,
  }
}

export async function commitScopedFiles(input: ScopedCommitInput): Promise<ScopedCommitResult> {
  const signal = AbortSignal.any([AbortSignal.timeout(input.timeoutMs ?? 120_000), ...(input.signal ? [input.signal] : [])])
  signal.throwIfAborted()
  if (!input.message.trim()) return { ok: false, reason: 'empty-message', output: 'Commit message is required.' }

  const files = normalizeFiles(input.cwd, input.files)
  if (files.length === 0) return { ok: false, reason: 'empty-files', output: 'No owned files to commit.' }

  // Hash the full preview scope throughout, even if a stale path will be
  // skipped during staging. Rebaselining a subset would lose index drift.
  const expectedCapture: CommitVersionCapture = input.expectedVersion
    ? { ok: true, version: input.expectedVersion }
    : await captureCommitVersionDetailed(input.cwd, files, { signal })
  if (!expectedCapture.ok) return baselineUnavailable(expectedCapture)
  const expected = expectedCapture.version
  const removed = await runGit(input.cwd, stagedDeletionArgs(files), signal)
  if (!removed.ok) return { ok: false, reason: 'index-unreadable', output: removed.output }
  const deleted = new Set(removed.stdout?.split('\0').filter(Boolean))
  if ([...deleted].some(path => !files.includes(path))) {
    return { ok: false, reason: 'index-unreadable', output: 'Select individual files for staged deletions.' }
  }
  const scope = await classifyStalePaths(input.cwd, files, deleted, signal)
  if (!scope) return { ok: false, reason: 'index-unreadable', output: 'Cannot inspect missing paths in the index.' }
  const { addable, stale } = scope
  const toStage = addable.filter(file => !deleted.has(file))
  if (addable.length === 0) {
    return {
      ok: false,
      reason: 'all-stale',
      output: `No owned files to commit: every owned path is stale — already deleted and committed by another session: ${stale.join(', ')}. Refresh the owned set before retrying.`,
    }
  }
  const staleNote = stale.length > 0
    ? `⚠ Skipped ${stale.length} stale path(s) already committed externally: ${stale.join(', ')}\n`
    : ''

  const currentCapture = await captureCommitVersionDetailed(input.cwd, files, { signal })
  if (!currentCapture.ok) return baselineUnavailable(currentCapture)
  const versionDiff = diffCommitVersion(expected, currentCapture.version)
  if (versionDiff) {
    return { ok: false, reason: versionDiff, output: describeVersionDiff(versionDiff, expected, currentCapture.version) }
  }
  const staged = await runGit(input.cwd, ['--literal-pathspecs', 'diff', '--cached', '--no-renames', '--name-only', '-z', '--', ...addable], signal)
  const unstaged = await runGit(input.cwd, ['--literal-pathspecs', 'diff', '--name-only', '-z', '--', ...addable], signal)
  if (!staged.ok || !unstaged.ok) return { ok: false, reason: 'index-unreadable', output: 'Cannot verify selected index contents.' }
  const unstagedPaths = new Set((unstaged.stdout ?? '').split('\0').filter(Boolean))
  if ((staged.stdout ?? '').split('\0').some(file => unstagedPaths.has(file))) {
    return { ok: false, reason: 'partially-staged', output: 'Selected file is partially staged. Separate its hunks or explicitly commit the reviewed index in Git; no files were staged.' }
  }

  let expectedIndex = expected.index
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    const retryCapture = await captureCommitVersionDetailed(input.cwd, files, { signal })
    if (!retryCapture.ok) return baselineUnavailable(retryCapture)
    const retryVersion = retryCapture.version
    if (retryVersion.index !== expectedIndex) return { ok: false, reason: 'index-changed', output: 'Index changed before staging. Inspect Git before retrying.' }
    if (retryVersion.head !== expected.head || retryVersion.files !== expected.files) {
      const retryKind = retryVersion.head !== expected.head ? 'retry-head-changed' : 'retry-files-changed'
      const baseKind: VersionDiffKind = retryVersion.head !== expected.head ? 'head-changed' : 'files-changed'
      return { ok: false, reason: retryKind, output: describeVersionDiff(baseKind, expected, retryVersion, 'during retry') }
    }
    // add is idempotent — safe to re-run when the commit step hit a lock.
    // add/commit 的 pathspec 一律字面解释（--literal-pathspecs，全局选项放子
    // 命令前）：归属文件名本身可能含 glob/magic 字符（如 `foo*`、`:(exclude)`），
    // 不加会被 git 当模式展开，暂存/提交范围就超出归属集合（实证：`git add --
    // 'foo*'` 会连 foo1.txt、foo2.txt 一并暂存）。与 git.ts 的 git 工具同口径。
    const add = toStage.length ? await runGit(input.cwd, ['--literal-pathspecs', 'add', '--', ...toStage], signal) : undefined
    if (add && !add.ok) {
      const delay = LOCK_RETRY_DELAYS_MS[attempt]
      if (delay !== undefined && isLockContention(add.output)) {
        await delayWait(delay, signal)
        continue
      }
      return { ok: false, reason: 'git-add-failed', output: add.output }
    }

    const readyCapture = await captureCommitVersionDetailed(input.cwd, files, { signal })
    if (!readyCapture.ok) return baselineUnavailable(readyCapture)
    const ready = readyCapture.version
    expectedIndex = ready.index
    if (ready.head !== expected.head || ready.files !== expected.files) {
      const stagingKind = ready.head !== expected.head ? 'staging-head-changed' : 'staging-files-changed'
      const baseKind: VersionDiffKind = ready.head !== expected.head ? 'head-changed' : 'files-changed'
      return {
        ok: false,
        reason: stagingKind,
        output: `${describeVersionDiff(baseKind, expected, ready, 'during staging')} Changes remain available for review.`,
      }
    }
    // core.abbrev=40（而非 64）：64 只在 SHA-256 仓库合法，SHA-1 仓库上 git
    // 直接报 `abbrev length out of range`、整次提交失败（本机 git 2.43 实证）。
    // 40 是 SHA-1 的满长，在 SHA-256 上也是合法缩写，提交输出的哈希仍满足
    // 下方 commitSha 正则的 40–64 位要求。
    const planned = await runGit(input.cwd, ['--literal-pathspecs', 'diff', '--cached', ...rawDiff, '--', ...addable], signal)
    if (!planned.ok) return { ok: false, reason: 'index-unreadable', output: planned.output }
    if (deleted.size) {
      const current = await runGit(input.cwd, stagedDeletionArgs(files), signal)
      const stillDeleted = new Set(current.stdout?.split('\0'))
      if (!current.ok || [...deleted].some(file => !stillDeleted.has(file))) {
        return { ok: false, reason: 'index-changed', output: 'Selected index deletions changed during staging. Inspect Git before retrying.' }
      }
    }
    const commit: Awaited<ReturnType<typeof runGit>> = deleted.size
      ? await commitSelectedIndex(input.cwd, ready.head, addable, input.message, planned.stdout!, signal)
      : await runGit(input.cwd, ['--literal-pathspecs', '-c', 'core.abbrev=40', 'commit', '-m', input.message, '--only', '--', ...addable], signal)
    if (!commit.ok && commit.interrupted) {
      const observed = await captureCommitVersionAsync(input.cwd, addable)
      return {
        ok: false,
        reason: 'commit-interrupted',
        output: observed?.head !== expected.head ? 'Commit outcome uncertain: HEAD changed. Inspect Git before retrying.' : 'Commit interrupted; inspect Git before retrying.',
      }
    }
    if (!commit.ok) {
      const delay = LOCK_RETRY_DELAYS_MS[attempt]
      if (delay !== undefined && isLockContention(commit.output)) {
        await delayWait(delay, signal)
        continue
      }
      // Provide friendlier error for common "nothing changed" case
      const lower = commit.output.toLowerCase()
      if (lower.includes('nothing to commit') || lower.includes('no changes')) {
        return {
          ok: false,
          reason: 'nothing-to-commit',
          output: `No changes in owned files to commit (${addable.join(', ')}). Files may have been committed already or not modified.`,
        }
      }
      return { ok: false, reason: 'git-commit-failed', output: commit.output }
    }
    const commitSha = [...(commit.stdout ?? '').matchAll(/^\[[^\]\r\n]+ ([a-f0-9]{40,64})\]/gm)].at(-1)?.[1]
    const actual = commitSha && !signal.aborted
      ? await runGit(input.cwd, ['diff-tree', '--root', '-r', '--no-commit-id', ...rawDiff, commitSha], signal).catch(() => undefined)
      : undefined
    if (!actual?.ok || actual.stdout !== planned.stdout) {
      return { ok: false, reason: 'commit-unverified', commitSha,
        output: `Git created a commit (${commitSha ?? 'SHA unknown'}), but its actual changes could not be matched to the selected index. Inspect the commit. Do not retry.\n${commit.output}` }
    }
    return { ok: true, output: staleNote + commit.output, commitSha }
  }
}

function normalizeFiles(cwd: string, files: string[]): string[] {
  const normalized = commitPaths(files)
    .map(file => {
      const resolved = resolve(cwd, file)
      const rel = relative(cwd, resolved)
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
      return rel.split(sep).join('/')
    })
    .filter((file): file is string => file !== null)
  return [...new Set(normalized)].sort((a, b) => a.localeCompare(b))
}

async function delayWait(ms: number, signal: AbortSignal): Promise<void> { await delay(ms, undefined, { signal }) }

async function runGit(cwd: string, args: string[], signal?: AbortSignal, index?: TemporaryGitIndex): Promise<ScopedCommitResult & { interrupted?: boolean; stdout?: string }> {
  const result = await gitCommand(cwd, args, { signal, index })
  const output = `${result.stdout}${result.stderr}`.trim()
  return { ok: result.status === 0, output: output || (result.status === 0 ? '' : `git ${args[0] ?? 'command'} failed`), stdout: result.stdout, interrupted: result.interrupted }
}
