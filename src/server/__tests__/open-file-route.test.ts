import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess, SpawnOptions, spawn } from 'node:child_process'
import { test } from 'node:test'
import { buildOpenFileRoute } from '../open-file-route.js'
import { createRouter } from '../index.js'
import { registeredWorkspaces } from '../workspace-guard.js'

function fixture(options: { platform?: NodeJS.Platform; isDirectory?: boolean; hasHandler?: boolean; missing?: boolean; error?: boolean; roots?: string[]; realFs?: boolean } = {}) {
  const launches: { cmd: string; args: readonly string[]; options: SpawnOptions }[] = []
  const route = createRouter(buildOpenFileRoute('fixture-auth', {
    platform: options.platform ?? 'win32',
    knownWorkspaces: () => options.roots ?? ['D:\\work', '/work'],
    ...(!options.realFs && {
      validate: (_cwd: string, path: string) => path,
      realpath: (path: string) => path,
      stat: () => {
        if (options.missing) throw Object.assign(new Error('Missing file'), { code: 'ENOENT' })
        return { isDirectory: () => options.isDirectory ?? true, isFile: () => options.isDirectory === false, mode: 0o644 }
      },
    }),
    hasHandler: () => options.hasHandler,
    spawn: ((cmd: string, args: readonly string[], spawnOptions: SpawnOptions) => {
      launches.push({ cmd, args, options: spawnOptions })
      const child = Object.assign(new EventEmitter(), { unref() {} })
      queueMicrotask(() => options.error ? child.emit('error', new Error('launch failed')) : child.emit('spawn'))
      return child as ChildProcess
    }) as typeof spawn,
  }))
  return {
    launches,
    call: (body: unknown, authenticated = true) => route('POST', '/open-file', body,
      authenticated ? { authorization: 'Bearer fixture-auth' } : {}),
  }
}

test('Windows folder opening launches a visible Explorer with the exact target', async () => {
  for (const [cwd, path, expected] of [
    ['D:\\项目 & 报表', 'docs', 'D:\\项目 & 报表\\docs'],
    ['D:/项目/报表', 'docs', 'D:\\项目\\报表\\docs'],
    ['D:\\', '.', 'D:\\'],
  ] as const) {
    const { call, launches } = fixture({ roots: [cwd] })
    const response = await call({ cwd, path })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body, { opened: expected })
    assert.equal(launches.length, 1)
    assert.deepEqual(launches[0], {
      cmd: 'explorer.exe', args: [expected],
      options: { detached: true, stdio: 'ignore', windowsHide: false },
    }, 'the actual spawn call must not request SW_HIDE for Explorer')
  }
})

test('associated Windows files also open visibly, while reveal suppresses only the helper console', async () => {
  const file = fixture({ isDirectory: false, hasHandler: true })
  await file.call({ cwd: 'D:\\work', path: 'D:\\work\\report.docx' })
  assert.equal(file.launches[0]?.cmd, 'explorer.exe')
  assert.equal(file.launches[0]?.options.windowsHide, false)

  for (const request of [{ path: 'report.docx', reveal: true }, { path: 'report.docx' }]) {
    const reveal = fixture({ isDirectory: false, hasHandler: false })
    const response = await reveal.call({ cwd: 'D:\\work', ...request })
    assert.equal(response.status, 200)
    assert.equal((response.body as { revealed: boolean }).revealed, true)
    assert.equal(reveal.launches[0]?.cmd, 'powershell.exe')
    assert.equal(reveal.launches[0]?.options.windowsHide, true)
  }
})

test('authentication, missing input and nonexistent targets cannot launch an opener', async () => {
  const normal = fixture()
  assert.equal((await normal.call({ path: 'D:\\work' }, false)).status, 401)
  for (const body of [undefined, {}, { path: '' }, { path: 123 }, { path: 'file.txt' }, { cwd: '.', path: 'file.txt' }]) {
    assert.equal((await normal.call(body)).status, 400)
  }
  assert.equal(normal.launches.length, 0)
  const missing = fixture({ missing: true })
  assert.equal((await missing.call({ cwd: 'D:\\work', path: 'missing' })).status, 404)
  assert.equal(missing.launches.length, 0)
})

test('launch failures are reported instead of returning opened', async () => {
  const { call } = fixture({ error: true })
  const response = await call({ cwd: 'D:\\work', path: '.' })
  assert.equal(response.status, 500)
  assert.match((response.body as { error: string }).error, /launch failed/)
})

test('macOS and Linux keep their existing open and reveal commands', async () => {
  for (const [platform, cmd, args] of [
    ['darwin', 'open', ['/work/docs']], ['linux', 'xdg-open', ['/work/docs']],
  ] as const) {
    const { call, launches } = fixture({ platform })
    assert.equal((await call({ cwd: '/work', path: 'docs' })).status, 200)
    assert.equal(launches[0]?.cmd, cmd)
    assert.deepEqual(launches[0]?.args, args)
  }
})

test('Linux reveal of the workspace root does not open its parent', async () => {
  const { call, launches } = fixture({ platform: 'linux' })
  assert.equal((await call({ cwd: '/work', path: '.', reveal: true })).status, 200)
  assert.deepEqual(launches[0]?.args, ['/work'])
})

test('extra roots are registered for file opening without broadening project administration', t => {
  const home = mkdtempSync(join(tmpdir(), 'open-file-roots-'))
  const prev = process.env.RIVET_HOME
  process.env.RIVET_HOME = home
  t.after(() => {
    if (prev === undefined) delete process.env.RIVET_HOME
    else process.env.RIVET_HOME = prev
    rmSync(home, { recursive: true, force: true })
  })
  const sessions = { listSessions: () => [{ cwd: '/one', workspaceRoots: ['/one', '/two'], worktreePath: '/tree' }] }
  const scoped = registeredWorkspaces(sessions, { includeSessionRoots: true })
  for (const path of ['/two', '/tree']) {
    assert.ok(scoped.includes(path))
    assert.ok(!registeredWorkspaces(sessions).includes(path))
  }
})

test('only registered local roots and contained paths reach the opener, even for reveal', async () => {
  const cwd = 'D:\\work'
  const remote = '\\\\server\\share\\project'
  const { call, launches } = fixture({ roots: [cwd, remote] })
  for (const input of [
    { cwd: 'D:\\other', path: '.' },
    { cwd: remote, path: 'file.txt' },
    { cwd, path: remote },
    { cwd, path: '//server/share/file.txt' },
    { cwd, path: 'E:\\other\\file.txt' },
    { cwd, path: 'D:\\work-other\\file.txt' },
    { cwd, path: '..\\outside.txt' },
  ]) {
    for (const reveal of [true, false]) assert.equal((await call({ ...input, reveal })).status, 403)
  }
  assert.deepEqual(launches, [])
})

test('unlisted files and application bundles are only revealed even with a system handler', async () => {
  for (const path of ['tool.EXE', 'job.cmd', 'task.ps1', 'build.js', 'link.lnk', 'unknown.zzq', 'run']) {
    const { call, launches } = fixture({ isDirectory: false, hasHandler: true })
    const result = await call({ cwd: 'D:\\work', path })
    assert.equal(result.status, 200)
    assert.equal((result.body as { revealed: boolean }).revealed, true)
    assert.match(launches[0]!.args.at(-1)!, /explorer \/select,/)
  }
  const mac = fixture({ platform: 'darwin' })
  await mac.call({ cwd: '/work', path: 'Example.app' })
  assert.deepEqual(mac.launches[0]?.args, ['-R', '/work/Example.app'])
})

test('the filesystem check uses the canonical target and a fresh registration on every request', async t => {
  const base = mkdtempSync(join(tmpdir(), 'open-file-'))
  t.after(() => rmSync(base, { force: true, recursive: true }))
  const cwd = join(base, 'project')
  mkdirSync(cwd)
  const roots = [cwd]
  const { call, launches } = fixture({ realFs: true, roots, platform: process.platform, hasHandler: true })
  writeFileSync(join(cwd, 'note.txt'), 'fixture')
  writeFileSync(join(base, 'example.txt'), 'fixture')
  symlinkSync(base, join(cwd, 'alias'), 'junction')
  for (const path of ['../example.txt', '../missing.txt', 'alias/example.txt', 'alias/missing.txt']) {
    assert.equal((await call({ cwd, path })).status, 403, path)
  }
  assert.equal((await call({ cwd, path: 'missing.txt' })).status, 404)
  assert.deepEqual(launches, [])
  assert.deepEqual((await call({ cwd, path: 'note.txt' })).body, { opened: realpathSync(join(cwd, 'note.txt')) })
  roots.length = 0
  assert.equal((await call({ cwd, path: 'note.txt' })).status, 403)
  assert.equal(launches.length, 1)
})

test('the real file type controls opening through a workspace alias', { skip: process.platform === 'win32' }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'open-file-type-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const { call, launches } = fixture({ realFs: true, roots: [cwd], platform: process.platform })
  writeFileSync(join(cwd, 'fixture.sh'), '')
  symlinkSync('fixture.sh', join(cwd, 'note.txt'))
  writeFileSync(join(cwd, 'marked.txt'), '', { mode: 0o755 })
  for (const path of ['note.txt', 'marked.txt']) {
    const response = await call({ cwd, path })
    assert.equal((response.body as { revealed?: boolean }).revealed, true)
  }
  assert.equal(launches.length, 2)
})

test('serve mounts the open-file route with live workspace registration', () => {
  const source = readFileSync(new URL('../serve.ts', import.meta.url), 'utf8')
  assert.match(source, /buildOpenFileRoute\(apiToken, \{ knownWorkspaces: \(\) => registeredWorkspaces\(sharedRuntime\.sessions/)
  assert.doesNotMatch(source, /routes\['POST \/open-file'\] =/)
})
