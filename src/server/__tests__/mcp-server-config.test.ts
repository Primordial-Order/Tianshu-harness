import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildMcpRoutes, detectStrippedProjectMcp } from '../mcp-api.js'
import { createRouter } from '../index.js'

function withTempHome(fn: (home: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-config-'))
  const prev = process.env.RIVET_HOME
  const prevStore = process.env.RIVET_TOKEN_STORE
  process.env.RIVET_HOME = dir
  process.env.RIVET_TOKEN_STORE = 'local-key'
  return fn(dir).finally(() => {
    if (prev === undefined) delete process.env.RIVET_HOME
    else process.env.RIVET_HOME = prev
    if (prevStore === undefined) delete process.env.RIVET_TOKEN_STORE
    else process.env.RIVET_TOKEN_STORE = prevStore
    rmSync(dir, { recursive: true, force: true })
  })
}

const AUTH = { authorization: 'Bearer tok' }

test('MCP server IDs are validated before registration persists a config', async () => {
  await withTempHome(async home => {
    const router = createRouter(buildMcpRoutes(() => null, 'tok'))
    for (const serverId of ['bad name', 'one/two', 'one\\two', '.', '..', 'a..b', 'file:', 'CON', 'NUL.json', 'a'.repeat(201), 42]) {
      const res = await router('POST', '/mcp/servers', { serverId, command: 'fixture', disabled: true }, AUTH)
      assert.equal(res.status, 400, String(serverId))
    }
    assert.equal(existsSync(join(home, 'config.json')), false)
    const serverId = 'Example.io_v1-2'
    const added = await router('POST', '/mcp/servers', { serverId, command: 'fixture', disabled: true }, AUTH)
    assert.equal(added.status, 200)
    assert.equal((await router('GET', '/mcp/servers/' + serverId, {}, AUTH)).status, 200)
  })
})

for (const method of ['GET', 'DELETE']) {
  test('MCP OAuth ' + method + ' checks the server ID after authentication', async () => {
    await withTempHome(async () => {
      const router = createRouter(buildMcpRoutes(() => null, 'tok'))
      const path = (id: string) => '/mcp/servers/' + id + (method === 'GET' ? '/oauth/status' : '/oauth')
      assert.equal((await router(method, path('one\\two'), {}, {})).status, 401)
      for (const id of ['one\\two', 'one%5Ctwo', 'a..b']) {
        const res = await router(method, path(id), {}, AUTH)
        assert.equal(res.status, 400)
      }
      assert.equal((await router(method, path('Example.io_v1-2'), {}, AUTH)).status, 200)
    })
  })
}

test('all MCP server routes reject invalid IDs before consulting a manager', async () => {
  await withTempHome(async () => {
    const routes = buildMcpRoutes(() => { throw new Error('unexpected manager access') }, 'tok')
    for (const [route, handler] of Object.entries(routes)) {
      if (!route.includes('/mcp/servers/:id')) continue
      const res = await handler({ clientId: 'fixture' }, { id: 'invalid id' }, AUTH)
      assert.equal(res.status, 400, route)
    }
  })
})

test('MCP status still lists legacy IDs without authorizing them for OAuth', async () => {
  await withTempHome(async home => {
    const servers = { 'old name': { command: 'fixture' }, current: { command: 'fixture' } }
    writeFileSync(join(home, 'config.json'), JSON.stringify({ mcp: { servers } }))
    const router = createRouter(buildMcpRoutes(() => null, 'tok'))
    const res = await router('GET', '/mcp/status?cwd=' + encodeURIComponent(home), {}, AUTH)
    assert.equal(res.status, 200)
    const entries = (res.body as { servers: Array<{ serverId: string }> }).servers
    assert.deepEqual(entries.map(s => s.serverId).sort(), ['current', 'old name'])
    assert.equal((await router('GET', '/mcp/servers/old%20name/oauth/status', {}, AUTH)).status, 400)
  })
})

/** Seed a config with one stdio server + one url server, return the routes. */
async function setupWithServers() {
  const routes = buildMcpRoutes({ getMcpManager: () => null, apiToken: 'tok' })
  const add = (body: Record<string, unknown>) =>
    routes['POST /mcp/servers']!(body, undefined, AUTH, undefined)
  const r1 = await add({ serverId: 'local', command: 'npx', args: ['-y', '@x/server', 'C:\\My Documents\\dir'], env: { KEY: 'val' } })
  const r2 = await add({ serverId: 'remote', url: 'https://mcp.example.com/sse', transportHint: 'sse' })
  assert.equal(r1.status, 200)
  assert.equal(r2.status, 200)
  return routes
}

test('GET /mcp/servers/:id returns the full stored config (issue #63 edit prefill)', async () => {
  await withTempHome(async () => {
    const routes = await setupWithServers()
    const res = await routes['GET /mcp/servers/:id']!({}, { id: 'local' }, AUTH, undefined)
    assert.equal(res.status, 200)
    const body = res.body as {
      serverId: string
      command?: string
      args?: string[]
      env?: Record<string, string>
    }
    assert.equal(body.serverId, 'local')
    assert.equal(body.command, 'npx')
    // args round-trip exactly — the edit form re-joins this into one line
    assert.deepEqual(body.args, ['-y', '@x/server', 'C:\\My Documents\\dir'])
    assert.deepEqual(body.env, { KEY: 'val' })

    const res2 = await routes['GET /mcp/servers/:id']!({}, { id: 'remote' }, AUTH, undefined)
    assert.equal(res2.status, 200)
    const body2 = res2.body as { serverId: string; url?: string; transportHint?: string }
    assert.equal(body2.url, 'https://mcp.example.com/sse')
    assert.equal(body2.transportHint, 'sse')
  })
})

test('GET /mcp/servers/:id returns 404 for an unknown id', async () => {
  await withTempHome(async () => {
    const routes = await setupWithServers()
    const res = await routes['GET /mcp/servers/:id']!({}, { id: 'nope' }, AUTH, undefined)
    assert.equal(res.status, 404)
  })
})

test('GET /mcp/servers/:id is auth-gated (fail-closed)', async () => {
  await withTempHome(async () => {
    const routes = await setupWithServers()
    const res = await routes['GET /mcp/servers/:id']!({}, { id: 'local' }, {}, undefined)
    assert.equal(res.status, 401)
  })
})

// ── 项目 MCP 在桌面端不可见的解释（终端用户反馈「MCP 全都没了」但 UI 无解释）──
// 桌面端不加载项目级 MCP（与授信无关）：未授信是「被信任门剥离」，已授信是
// 「同样不加载」——两种情形都要报出，面板才能解释空列表（2026-10-05 修订）。

/** 在临时目录造一个带 mcp.servers 的项目配置，并在给定信任态下回调。 */
async function withProjectConfig(
  servers: Record<string, unknown> | undefined,
  trusted: boolean,
  fn: (projectDir: string) => void | Promise<void>,
): Promise<void> {
  await withTempHome(async () => {
    const projectDir = mkdtempSync(join(tmpdir(), 'untrusted-mcp-proj-'))
    writeFileSync(
      join(projectDir, '.rivet-config.json'),
      JSON.stringify(servers === undefined ? { agent: { approval: 'auto' } } : { mcp: { enabled: true, servers } }),
    )
    const prev = process.env.RIVET_TRUST_PROJECT
    process.env.RIVET_TRUST_PROJECT = trusted ? '1' : '0'
    try {
      await fn(projectDir)
    } finally {
      if (prev === undefined) delete process.env.RIVET_TRUST_PROJECT
      else process.env.RIVET_TRUST_PROJECT = prev
      rmSync(projectDir, { recursive: true, force: true })
    }
  })
}

test('detectStrippedProjectMcp：未授信项目 + 项目级 MCP → 报出实情（含条数与路径）', async () => {
  await withProjectConfig(
    { local: { command: 'npx' }, remote: { url: 'https://mcp.example.com/sse' } },
    false,
    (projectDir) => {
      const hit = detectStrippedProjectMcp(projectDir)
      assert.ok(hit, '未授信项目里的项目级 MCP 被剥离时必须报出，否则 UI 只能是空列表')
      assert.equal(hit.serverCount, 2)
      assert.ok(hit.projectPath.endsWith('.rivet-config.json'), `projectPath 应指向项目配置：${hit.projectPath}`)
    },
  )
})

test('detectStrippedProjectMcp：已授信项目 → 依然报出（桌面端不加载项目级 MCP，与授信无关）', async () => {
  await withProjectConfig(
    { local: { command: 'npx' } },
    true,
    (projectDir) => {
      const hit = detectStrippedProjectMcp(projectDir)
      assert.ok(hit, '已授信同样要报——桌面端无论授信与否都不从项目层加载 MCP，空列表需要解释')
      assert.equal(hit.serverCount, 1)
    },
  )
})

test('detectStrippedProjectMcp：项目配置里没有 mcp 段 → null（无可剥离内容）', async () => {
  await withProjectConfig(undefined, false, (projectDir) => {
    assert.equal(detectStrippedProjectMcp(projectDir), null)
  })
})

test('detectStrippedProjectMcp：没有项目配置 → null', async () => {
  await withTempHome(async () => {
    const bare = mkdtempSync(join(tmpdir(), 'no-project-config-'))
    try {
      assert.equal(detectStrippedProjectMcp(bare), null)
    } finally {
      rmSync(bare, { recursive: true, force: true })
    }
  })
})

test('GET /mcp/status 带上 configStripped 字段（桌面端据此解释空列表）', async () => {
  await withProjectConfig(
    { local: { command: 'npx' } },
    false,
    async (projectDir) => {
      const routes = buildMcpRoutes({ getMcpManager: () => null, apiToken: 'tok' })
      // cwd 走 query 传入——sidecar 进程的 cwd 未必是用户项目。
      const res = await routes['GET /mcp/status']!({}, { cwd: projectDir }, AUTH, undefined)
      assert.equal(res.status, 200)
      const body = res.body as { configStripped?: { serverCount: number } | null }
      assert.ok(body.configStripped, '未授信项目下应带上剥离实情')
      assert.equal(body.configStripped.serverCount, 1)
    },
  )
})
