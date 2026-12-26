import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stripVTControlCharacters as plain } from 'node:util'
import { ambiguousWideEnabled, displayWidth } from '../../width.js'
import { makeApp } from './_harness.js'
import { budgetInputChrome } from '../input-layout.js'
import type { LiveRegionLine } from '../live-engine.js'

function watch(app: ReturnType<typeof makeApp>['app']) {
  const ui = app as any
  const owner = ui.frontend.isFullscreen ? ui.frontend : ui.live
  const render = owner.render.bind(owner)
  let rows: LiveRegionLine[] = []
  owner.render = (next: LiveRegionLine[], ...args: unknown[]) => {
    rows = next
    return render(next, ...args)
  }
  return () => {
    ui.renderLive()
    return rows.filter(row => row.region === 'composer' || row.region === 'mode')
  }
}

const cells = (text: string) => displayWidth(text, { ambiguousAsWide: ambiguousWideEnabled() })

function assertOpen(rows: LiveRegionLine[], cols: number, ascii = false) {
  const text = rows.map(row => plain(row.text))
  const body = text.join('\n')
  const rule = (ascii ? '-' : '─').repeat(cols - 1)
  assert.equal(text[0], rule, body)
  assert.equal(text.at(-2), rule, body)
  assert.equal(rows.at(-1)?.region, 'mode', body)
  assert.ok(rows.slice(0, -1).every(row => row.region === 'composer'), body)
  assert.ok(text.every(line => cells(line) < cols), body)
  assert.equal(rows.filter(row => row.caretCol !== undefined).length, 1, body)
  assert.ok(rows.find(row => row.caretCol !== undefined)!.caretCol! < cols - 1, body)
  const draft = text.slice(1, -2)
  assert.match(draft[0]!, ascii ? /^> / : /^❯ /, body)
  for (const line of draft.slice(1)) assert.match(line, /^  /, body)
  assert.doesNotMatch(text.at(-1)!, /[─╭╰│]/, body)
  return text
}

for (const renderer of ['classic', 'fullscreen'] as const) {
  test(renderer + ' 120×30 keeps the two rules clear of status text from welcome through turn completion', async t => {
    const { app } = makeApp({ cols: 120, rows: 30, renderer, modelName: 'deepseek-flash', autoStart: false })
    t.after(() => app.dispose())
    const ui = app as any
    await ui.frontend.ready
    app.setWorkspaceWelcome(() => ['TIANSHU', '快速开始'], { home: true })
    app.start()
    if (renderer === 'fullscreen' && !ui.frontend.isFullscreen) ui.frontend.startFullscreen(false)
    assert.equal(ui.frontend.isFullscreen, renderer === 'fullscreen')
    app.setCwd('/work/revit')
    app.setSessionStarDomain('天权')
    const capture = watch(app)
    const home = capture()
    const first = assertOpen(home, 120)
    assert.equal(home.length, 4)
    assert.match(first[1]!, /❯  描述任务/)
    assert.equal(home[1]!.caretCol, 2)
    assert.equal(first[1]![home[1]!.caretCol!], ' ', 'the IME cursor has its own cell before the hint')
    assert.match(first[3]!, /Ctrl\+O 历史.*Ctrl\+T 任务/)

    app.setApprovalMode('dangerously-skip-permissions')
    app.setInput('你好')
    const draft = capture()
    assert.match(assertOpen(draft, 120)[1]!, /❯ 你好/)
    assert.equal(draft[1]!.inputStartCol, 2)
    assert.equal(draft[1]!.caretCol, 6)
    assert.match(plain(draft[3]!.text), /全自动.*Ctrl\+J 换行.*deepseek-flash/)
    app.setInput('')
    ui.homeActive = false
    app.callbacks.onPhaseChange?.('working')
    const busy = assertOpen(capture(), 120)
    assert.equal(busy[1]!.trimEnd(), '❯')
    assert.match(busy[3]!, /全自动.*Esc 停止.*Enter 排队.*Alt\+Enter 插队.*deepseek-flash/)
    app.callbacks.onPhaseChange?.('idle')
    const after = assertOpen(capture(), 120)
    assert.equal(after[1]!.trimEnd(), '❯')
    assert.match(after[3]!, /全自动.*Ctrl\+O 历史.*Ctrl\+T 任务.*天权.*revit.*deepseek-flash/)
    app.setInput('第一行\n❯ 保留原文\n结束')
    const multi = capture()
    assert.deepEqual(assertOpen(multi, 120).slice(1, -2), ['❯ 第一行', '  ❯ 保留原文', '  结束'])
    assert.equal(multi[3]!.caretCol, 6)
  })
}

test('80 columns keep controls, active domain and model when a long path cannot fit', t => {
  const { app } = makeApp({ cols: 80, rows: 24, modelName: 'deepseek-flash' })
  t.after(() => app.dispose())
  app.setApprovalMode('dangerously-skip-permissions')
  app.setSessionStarDomain('天权')
  app.setCwd('/projects/' + '很长的项目目录'.repeat(8))
  app.setGitBranch('feature/short-prompt')
  app.setReasoningEffortProvider(() => 'max')
  const capture = watch(app)
  const status = () => assertOpen(capture(), 80).at(-1)!
  assert.match(status(), /全自动.*Ctrl\+O 历史.*Ctrl\+T 任务.*天权.*deepseek-flash.*◎max/)
  app.setInput('测试')
  assert.match(status(), /全自动.*Ctrl\+J 换行.*Ctrl\+S 暂存.*天权.*deepseek-flash/)
})

test('fullscreen keeps both rules and the caret while a long draft grows and shrinks', async t => {
  const { app } = makeApp({ cols: 120, rows: 30, renderer: 'fullscreen' })
  t.after(() => app.dispose())
  const ui = app as any
  await ui.frontend.ready
  if (!ui.frontend.isFullscreen) ui.frontend.startFullscreen(false)
  const engine = ui.frontend.engine
  const render = engine.render.bind(engine)
  let screen: string[] = []
  let cursor = { row: 0, col: 0 }
  engine.render = (lines: string[], caret: typeof cursor) => {
    screen = lines.map(plain)
    cursor = caret
    return render(lines, caret)
  }
  for (const value of ['首行\n' + '中间行\n'.repeat(17) + '结尾', '结尾']) {
    app.setInput(value)
    ui.renderLive()
    const edges = screen.flatMap((line, i) => line === '─'.repeat(119) ? [i] : [])
    assert.equal(edges.length, 2, screen.slice(-14).join('\n'))
    assert.equal(edges[1]! - edges[0]!, value.includes('\n') ? 11 : 2)
    if (value.includes('\n')) {
      assert.equal(screen[edges[0]! + 1], '  … 上方还有 10 行')
      assert.equal(screen[edges[0]! + 2], '❯ 中间行')
    } else {
      assert.equal(screen[edges[0]! + 1], '❯ 结尾')
    }
    assert.match(screen[cursor.row - 1]!, /结尾$/)
    assert.equal(cursor.col, 7)
    assert.equal(cursor.row, edges[1])
    assert.match(screen[edges[1]! + 1]!, /自动/)
  }
})

test('overflow hints reflect the language, not user-entered text, and never take the prompt', t => {
  const { app } = makeApp({ cols: 48, rows: 15 })
  t.after(() => app.dispose())
  const ui = app as any
  const capture = watch(app)
  const text = '… 1 line below\n1\n2\n3\n4\n5'
  ui.inputLine.setValue(text, 0)
  const rows = () => capture().filter(line => line.inputLine !== undefined).map(line => plain(line.text))
  assert.deepEqual(rows(), ['❯ … 1 line below', '  1', '  2', '  3', '  … 下方还有 2 行'])
  app.setFrontendPreferences({ ...app.getFrontendPreferences(), homeLanguage: 'en' })
  assert.equal(rows().at(-1), '  … 2 lines below')
  assert.equal(app.getInputValue(), text)
})

test('short screens retain both edges before extra completion rows when the draft fits', t => {
  const { app } = makeApp({ cols: 80, rows: 16 })
  t.after(() => app.dispose())
  app.setApprovalMode('dangerously-skip-permissions')
  const capture = watch(app)
  for (const input of ['/help', '一行\n两行\n三行']) {
    app.setInput(input)
    const draft = capture()
    const menu: LiveRegionLine[] = [{ text: '/help' }, { text: '/history' }, { text: '/handoff' }]
    const chrome = [...menu, ...draft]
    assert.deepEqual(budgetInputChrome(chrome, draft.length), draft)
    const squeezed = budgetInputChrome(chrome, 3)
    assert.ok(!squeezed.some(line => line.region === 'composer' && line.inputLine === undefined))
    const minimal = budgetInputChrome(chrome, 2)
    assert.ok(minimal.some(line => line.caretCol !== undefined))
    assert.match(plain(minimal.at(-1)!.text), /全自动/)
  }
})

test('Vim mode stays outside the input grid and cannot hide the last character', async t => {
  const { app, stdin } = makeApp({ cols: 48, rows: 20 })
  t.after(() => app.dispose())
  const ui = app as any
  ui.inputLine.setVimEnabled(true)
  const text = '中文' + 'a'.repeat(36)
  app.setInput(text)
  const capture = watch(app)
  stdin.dataHandler!('\x1b')
  await new Promise(resolve => setTimeout(resolve, 120))
  const draft = capture()
  const rows = assertOpen(draft, 48)
  assert.match(rows.at(-1)!, /-- NORMAL --/)
  assert.ok(rows[1]!.includes(text))
  assert.equal(draft[1]!.inputStartCol, 2)
  assert.equal(draft[1]!.caretCol, 2 + cells(text.slice(0, ui.inputLine.cursor)))
})

for (const [mode, ascii] of [['narrow', false], ['wide', false], ['full', true], ['narrow', true]] as const) {
  test('rules and hanging indents stay aligned for long mixed-width input, mode=' + mode + ', ASCII=' + ascii, t => {
    const prev = { RIVET_AMBIGUOUS_WIDTH: process.env.RIVET_AMBIGUOUS_WIDTH, RIVET_ASCII_UI: process.env.RIVET_ASCII_UI }
    process.env.RIVET_AMBIGUOUS_WIDTH = mode
    process.env.RIVET_ASCII_UI = ascii && mode !== 'full' ? '1' : '0'
    t.after(() => {
      for (const key of ['RIVET_AMBIGUOUS_WIDTH', 'RIVET_ASCII_UI'] as const) {
        if (prev[key] === undefined) delete process.env[key]
        else process.env[key] = prev[key]
      }
    })
    for (const cols of [24, 36, 48, 80, 120]) {
      const { app } = makeApp({ cols, rows: 30, modelName: 'model-·'.repeat(14) })
      try {
        app.setCwd('/work/' + '甲'.repeat(90))
        app.setApprovalMode('dangerously-skip-permissions')
        const capture = watch(app)
        for (const value of ['', '/help', '第二行 · 👩‍💻\n' + '文…→é'.repeat(9)]) {
          app.setInput(value)
          const text = assertOpen(capture(), cols, ascii)
          assert.match(text.at(-1)!, /全自动/)
          if (value.includes('第二行')) assert.ok(text.length > 4)
        }
      } finally { app.dispose() }
    }
  })
}
