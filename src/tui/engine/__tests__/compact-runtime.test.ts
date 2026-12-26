import test from 'node:test'
import assert from 'node:assert/strict'
import { stripVTControlCharacters as plain } from 'node:util'
import { makeApp } from './_harness.js'
import type { LiveRegionLine } from '../live-engine.js'
import { displayWidth } from '../../width.js'
import { DEFAULT_FRONTEND_PREFERENCES as defaults } from '../../frontend-preferences.js'
import { isReducedMotion, setReducedMotion } from '../../format/spinner-status.js'
import { formatWelcome } from '../../format/welcome.js'
import { getTheme } from '../../theme.js'
import { getPaletteCommands } from '../../command-palette.js'
import { filterSlashCommands, formatSlashMenu } from '../../format/slash-hint.js'

function capture(app: ReturnType<typeof makeApp>['app']) {
  const ui = app as any
  let frame: LiveRegionLine[] = []
  const method = ui.frontend.isFullscreen ? ui.frontend : ui.live
  const original = method.render.bind(method)
  method.render = (lines: LiveRegionLine[], ...args: unknown[]) => {
    frame = lines.slice()
    original(lines, ...args)
  }
  return () => {
    ui.renderLive()
    const lines = frame.map(l => plain(l.text).trimEnd())
    return { lines, body: lines.join('\n'), caret: frame.findIndex(line => line.caretCol !== undefined) }
  }
}

for (const renderer of ['classic', 'fullscreen'] as const) {
  for (const [cols, rows] of [[48, 20], [80, 24], [110, 30], [142, 38]] as const) {
    test(renderer + ' ' + cols + ' columns uses 4/5/6 rows and shows the entry that up retrieves', async t => {
      const { app, stdin } = makeApp({ cols, rows, modelName: 'deepseek-v4-flash', renderer })
      t.after(() => app.dispose())
      const ui = app as any
      await ui.frontend.ready
      if (renderer === 'fullscreen') ui.frontend.startFullscreen(false)
      assert.equal(ui.frontend.isFullscreen, renderer === 'fullscreen')
      app.setCwd('/work/demo')
      const frame = capture(app)
      const check = (expected: number) => {
        const { lines, body, caret } = frame()
        assert.equal(lines.length, expected, body)
        assert.equal(caret, expected - 3)
        assert.match(body, /自动/)
        assert.ok(lines.every(line => displayWidth(line) < cols), body)
        return body
      }
      const idle = check(4)
      assert.match(idle, /deepseek/)
      if (cols >= 80) { assert.match(idle, /Ctrl\+O 历史/); assert.match(idle, /Ctrl\+T 任务/) }
      ui.agentBusy = true
      app.callbacks.onPhaseChange?.('working')
      const busy = check(5)
      assert.match(busy, /Esc 停止/)
      assert.match(busy, /Enter 排队/)
      if (cols >= 80) assert.match(busy, /Alt\+Enter 插队/)
      app.steerBuffer.push('first')
      app.steerBuffer.push('第二条 🧭' + '很长的内容'.repeat(25))
      const queued = check(6)
      assert.match(queued, /已排队.*第二条.*取回|已排队.*取回.*第二条/)
      assert.doesNotMatch(queued, /first|已送达/)
      stdin.dataHandler!('\x1b[A')
      assert.ok(app.getInputValue().startsWith('第二条 🧭'))
      assert.ok(frame().lines.filter(line => line.includes('很长的内容')).length <= Math.floor(rows / 3))
      assert.match(frame().body, /first/)
      app.setInput('')
      app.steerBuffer.pushNow('stop preview')
      assert.match(check(6), /插队.*待送达|等待插队/)
    })
  }
}

test('compact composition honors legacy and remapped keys, and shows context pressure only when elevated', t => {
  const { app } = makeApp({ cols: 110 })
  t.after(() => app.dispose())
  const frame = capture(app)
  for (const keymap of ['legacy', 'standard'] as const) {
    const bindings = keymap === 'legacy' ? {} : { history: 'alt_h', tasks: 'alt_t' }
    app.setFrontendPreferences({ ...defaults, keymap, renderer: 'classic', bindings })
    const body = frame().body
    assert.match(body, keymap === 'legacy' ? /\/pager 历史.*\/tasks 任务/ : /Alt\+H 历史.*Alt\+T 任务/)
    assert.doesNotMatch(body, /Ctrl\+O 历史|Ctrl\+T 任务/)
  }
  let estimated = 200
  app.setMetricsProvider(() => ({ estimatedTokens: estimated, conversationTokens: estimated, lastRealPromptTokens: estimated, maxTokens: 1000, cacheHitRate: 0.8, inputTokens: 25, outputTokens: 14, cost: 2 }))
  assert.doesNotMatch(frame().body, /20%|80%|¥/)
  estimated = 930
  assert.match(frame().body, /上下文 93%/)
  app.setApprovalMode('dangerously-skip-permissions')
  assert.match(frame().body, /全自动/)
})

test('stash and freeze messages use the action that actually restores each one', async t => {
  const { app, stdin, out } = makeApp({ cols: 110 })
  t.after(() => app.dispose())
  app.setFrontendPreferences({ ...defaults, renderer: 'classic', bindings: { stash: 'alt_d', freeze: 'alt_q' } })
  const press = (key: string) => stdin.dataHandler!(key)
  app.setInput('本文')
  press('\x1bd')
  assert.equal(app.getInputValue(), '')
  assert.match(plain(app.getScrollbackContent()), /已暂存.*Alt\+D.*恢复/)
  press('\x1bd')
  assert.equal(app.getInputValue(), '本文')
  out.clear()
  press('\x1bq')
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.match(plain(out.chunks.join('')), /冻结.*Alt\+Q.*恢复/)
  press('\x1bq')
  assert.equal((app as any).outputFrozen, false)
  app.setFrontendPreferences({ ...defaults, keymap: 'legacy', renderer: 'classic', bindings: {} })
  ;(app as any).workflow.perform('stash')
  assert.match(plain(app.getScrollbackContent()), /已暂存.*\/stash.*恢复/)
})

test('reduced motion refreshes an idle wait once a second and still renders incoming text immediately', t => {
  const prev = isReducedMotion()
  setReducedMotion(true)
  const { app } = makeApp()
  t.after(() => { app.dispose(); setReducedMotion(prev) })
  t.mock.timers.enable({ apis: ['setInterval'] })
  const frame = capture(app)
  app.callbacks.onModelRetry?.({ attempt: 1, maxAttempts: 3, category: 'rate_limit', nextDelayMs: 30000 })
  const state = (app as any).streamRenderController
  const start = state.tick
  t.mock.timers.tick(999)
  assert.equal(state.tick, start)
  t.mock.timers.tick(1)
  assert.equal(state.tick, start + 1)
  app.callbacks.onTextDelta('已有回复')
  assert.doesNotMatch(frame().body, /重试/)
})

test('retry is one current status and none of its countdowns survive a response', t => {
  const { app } = makeApp()
  t.after(() => app.dispose())
  const frame = capture(app)
  app.callbacks.onPhaseChange?.('working')
  app.callbacks.onModelRetry?.({ attempt: 2, maxAttempts: 3, category: 'rate_limit', nextDelayMs: 30000 })
  const { body } = frame()
  assert.match(body, /重试.*2\/3.*30s/)
  assert.match(body, /限流|请求过快|速率/)
  assert.doesNotMatch(plain(app.getScrollbackContent()), /等待.*30s/)
  app.callbacks.onTextDelta('模型已有回复')
  assert.doesNotMatch(frame().body, /2\/3|重试|等待模型/)
})

test('default welcome renders relief banner, explicit compact stays <=3 rows and resume omits introduction', () => {
  assert.equal(defaults.welcome, 'full')
  const opts = { columns: 80, availableRows: 18, cwd: '/work/demo', sessionId: 'sample', modelName: 'sample-model', approvalMode: 'auto-safe', compact: false, priorMsgCount: 0, preferences: defaults }
  const full = formatWelcome(opts, getTheme()).map(plain)
  const compact = formatWelcome({ ...opts, compact: true, preferences: { ...defaults, welcome: 'compact' } }, getTheme()).map(plain)
  assert.ok(compact.length <= 3)
  assert.match(compact.join(' '), /天枢.*sample-model.*自动/)
  assert.match(compact.join(' '), /\/work\/demo/)
  assert.match(compact.join(' '), /\/help/)
  assert.ok(full.length > compact.length)
  assert.match(full.join('\n'), /sample-model/)
  assert.match(full.join('\n'), /\/work\/demo/)
  assert.doesNotMatch(plain(formatWelcome({ ...opts, priorMsgCount: 12 }, getTheme()).join('')), /\/help|欢迎/)
})

test('empty slash prioritizes navigation, never recommends permission bypass, search keeps the risk and command', () => {
  const commands = getPaletteCommands().filter(c => c.name.startsWith('/'))
  const items = filterSlashCommands([...commands, ...commands], '', new Map([['yes', 100], ['yolo', 99]]))
  assert.deepEqual(items.slice(0, 4).map(x => x.name), ['/pager', '/tasks', '/resume', '/help'])
  assert.equal(new Set(items.map(x => x.name)).size, items.length)
  assert.ok(!items.some(x => /^\/(yolo|yes)$/.test(x.name)))
  for (const name of ['yes', 'yolo']) {
    const list = filterSlashCommands(commands, name)
    assert.equal(list[0]!.name, '/' + name)
    const menu = formatSlashMenu({ items: list, selected: 0, columns: 48 }, getTheme()).map(plain)
    assert.match(menu[0]!, /跳过.*持久/)
    assert.ok(menu.every(line => displayWidth(line) < 48))
    assert.match(menu.at(-1)!, /Tab.*Enter/)
  }
})

test('English compact home uses domain names, calm prompt and no duplicated project context', t => {
  const { app } = makeApp({ cols: 96, rows: 19, modelName: 'unit-model' })
  t.after(() => app.dispose())
  app.setFrontendPreferences({ ...defaults, homeLanguage: 'en' })
  app.setCwd('/work/example')
  app.setSessionStarDomain('启明')
  app.setWorkspaceWelcome(() => ['Tianshu', 'unit-model', '/work/example'], { home: true })
  app.start()
  const render = capture(app)
  const home = render().body
  assert.match(home, /Qiming/)
  assert.match(home, /Describe a task/)
  assert.match(home, /Ctrl\+O History/)
  assert.doesNotMatch(home, /启明|☥|┄|unit-model|example/)
  app.setApprovalMode('dangerously-skip-permissions')
  assert.match(render().body, /Unattended/)
})

test('legacy ASCII chrome has no star glyph, triangular cursor or dotted rules on the homepage', t => {
  const previous = process.env.RIVET_ASCII_UI
  process.env.RIVET_ASCII_UI = '1'
  t.after(() => { if (previous === undefined) delete process.env.RIVET_ASCII_UI; else process.env.RIVET_ASCII_UI = previous })
  const { app } = makeApp({ cols: 80, rows: 24 })
  t.after(() => app.dispose())
  app.setSessionStarDomain('启明')
  app.setWorkspaceWelcome(() => ['Tianshu'], { home: true })
  app.start()
  const render = capture(app)
  assert.match(render().body, /^>  描述任务/m)
  assert.doesNotMatch(render().body, /[❯☥┄✦]/)
  app.setInput('mixed 中文')
  assert.match(render().body, /> mixed 中文/)
})

test('the status bar spends its idle space on navigation and exposes draft tools only while typing', t => {
  const { app } = makeApp({ cols: 142, rows: 38, modelName: 'unit-model' })
  t.after(() => app.dispose())
  app.setFrontendPreferences({ ...defaults, bindings: { stash: 'alt_d' } })
  const view = capture(app)
  const status = () => view().lines.at(-1)!
  const empty = status()
  assert.match(empty, /^  自动 +Ctrl\+O 历史.*Ctrl\+T 任务.*unit-model$/)
  assert.doesNotMatch(empty, /暂存|换行/)
  app.setInput('检查这段代码')
  assert.match(status(), /Ctrl\+J 换行.*Alt\+D 暂存/)
  assert.doesNotMatch(status(), /历史|任务/)
  assert.ok(displayWidth(status()) < 142)
  app.setInput('')
  assert.equal(status(), empty)
})
