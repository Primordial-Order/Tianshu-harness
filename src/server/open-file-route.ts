import { spawn } from 'node:child_process'
import { realpathSync, statSync, type Stats } from 'node:fs'
import { posix, win32 } from 'node:path'
import { buildOpenPathCommand, buildRevealCommand, decideOpenAction, windowsFileHasHandler } from '../tools/open-path.js'
import { validatePath } from '../tools/path-validate.js'
import { isAuthorizedRequest } from './auth.js'
import type { RouteHandler } from './index.js'
import { isKnownWorkspace, UNKNOWN_WORKSPACE_ERROR } from './workspace-guard.js'

interface OpenFileDeps {
  platform: NodeJS.Platform
  knownWorkspaces: () => string[]
  validate: typeof validatePath
  realpath: (path: string) => string
  stat: (path: string) => Pick<Stats, 'isDirectory' | 'isFile' | 'mode'>
  hasHandler: typeof windowsFileHasHandler
  spawn: typeof spawn
}

// Only regular documents and media may reach a file association. Other files
// are selected in the file manager, including when Windows has a handler.
const OPENABLE_FILE = /\.(?:txt|md|markdown|log|json|csv|pdf|docx|xlsx|pptx|odt|ods|odp|png|jpe?g|gif|webp|bmp|mp3|mp4|wav|webm)$/i
const NETWORK_PATH = /^[\\/]{2}/

function contained(paths: typeof posix, root: string, file: string): boolean {
  const rel = paths.relative(root, file)
  return !paths.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + paths.sep)
}

/** Open a local path from the desktop file tree or viewer. */
export function buildOpenFileRoute(apiToken?: string, overrides: Partial<OpenFileDeps> = {}): Record<string, RouteHandler> {
  const deps: OpenFileDeps = {
    platform: process.platform, knownWorkspaces: () => [], validate: validatePath, realpath: realpathSync, stat: statSync,
    hasHandler: windowsFileHasHandler, spawn, ...overrides,
  }
  return {
    'POST /open-file': async (body, _params, headers) => {
      if (!isAuthorizedRequest({ body, headers }, apiToken)) {
        return { status: 401, body: { error: 'Unauthorized' } }
      }
      const input = body as Record<string, unknown> | undefined
      const filePath = input?.path
      const cwd = input?.cwd
      const paths = deps.platform === 'win32' ? win32 : posix
      if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')
        || typeof cwd !== 'string' || cwd.includes('\0') || !paths.isAbsolute(cwd)) {
        return { status: 400, body: { error: 'An absolute workspace root and a path are required' } }
      }
      const denied = { status: 403, body: { error: 'File path not allowed' } }
      // Reject network paths before any filesystem lookup, including workspace canonicalization.
      if (NETWORK_PATH.test(cwd) || NETWORK_PATH.test(filePath)) return denied
      if (!isKnownWorkspace(cwd, deps.knownWorkspaces().filter(p => !NETWORK_PATH.test(p)))) {
        return { status: 403, body: { error: UNKNOWN_WORKSPACE_ERROR } }
      }
      const target = paths.resolve(cwd, filePath)
      let root: string
      let resolved: string
      let info: ReturnType<OpenFileDeps['stat']>
      try {
        root = deps.realpath(paths.resolve(cwd))
        if (NETWORK_PATH.test(root) || (!contained(paths, cwd, target) && !contained(paths, root, target))) return denied
        // validatePath also honors general read grants. Here only this specific root is allowed.
        const checked = deps.validate(cwd, target, 'read')
        resolved = deps.realpath(checked)
        if (NETWORK_PATH.test(resolved) || !contained(paths, root, resolved)) return denied
        info = deps.stat(resolved)
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? { status: 404, body: { error: 'Path not found' } }
          : denied
      }
      const isDir = info.isDirectory()
      if (!isDir && !info.isFile()) return denied
      const canOpen = isDir
        ? deps.platform !== 'darwin' || !paths.extname(resolved)
        : OPENABLE_FILE.test(resolved) && (deps.platform === 'win32' || !(info.mode & 0o111))
      const action = input?.reveal === true || !canOpen ? 'reveal' : decideOpenAction({
        platform: deps.platform,
        isDirectory: isDir,
        hasHandler: isDir ? undefined : deps.hasHandler(resolved, deps.platform),
      })
      // xdg-open reveals by opening the parent. Stay at the root when selecting the root itself.
      const selectRoot = resolved === root && deps.platform !== 'win32' && deps.platform !== 'darwin'
      const command = action === 'reveal' && !selectRoot
        ? buildRevealCommand(resolved, deps.platform)
        : deps.platform === 'win32'
          ? { cmd: 'explorer.exe', args: [resolved.replace(/\//g, '\\')] }
          : buildOpenPathCommand(resolved, deps.platform)
      try {
        await new Promise<void>((resolve, reject) => {
          // windowsHide also sets SW_HIDE for GUI apps. Only suppress helper
          // consoles; Explorer itself must be allowed to show its window.
          const child = deps.spawn(command.cmd, command.args, {
            detached: true, stdio: 'ignore', windowsHide: command.cmd !== 'explorer.exe',
          })
          child.on('error', reject)
          child.on('spawn', () => { child.unref(); resolve() })
        })
        return action === 'reveal'
          ? { status: 200, body: { opened: false, revealed: true, path: resolved } }
          : { status: 200, body: { opened: resolved } }
      } catch (err) {
        console.error(`[open-file] spawn failed: ${command.cmd} ${command.args.join(' ')} → ${(err as Error).message}`)
        return { status: 500, body: { error: `启动失败: ${(err as Error).message}` } }
      }
    },
  }
}
