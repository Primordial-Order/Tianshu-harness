import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { stripVTControlCharacters as plain } from 'node:util'
import { makeApp } from './_harness.js'

const down = '\x1b[B'
const enter = '\r'
const paste = '\x1b[200~y\r\x1b[B\r\x1b[201~'

for (const renderer of ['classic', 'fullscreen'] as const) test(renderer + ' keeps a composing draft, cursor and IME commit away from the approval', async t => {
  const { app, stdin } = makeApp({ renderer })
  t.after(() => app.dispose())
  app.registerOverlays({})
  const ui = app as any
  await ui.frontend.ready
  if (renderer === 'fullscreen') ui.frontend.startFullscreen(false)
  assert.equal(ui.frontend.isFullscreen, renderer === 'fullscreen')
  let submissions = 0
  app.onSubmit(() => { submissions++ })
  const press = (data: string) => stdin.dataHandler!(data)
  app.setInput('保留🧭')
  press('\x1b[D')
  const decisions: unknown[] = []
  const result = app.callbacks.onApprovalRequired('a', 'bash', { command: 'echo demo' }).then(r => decisions.push(r))
  assert.equal(ui.input.getMode(), 'input')
  press('你好')
  press('y')
  press(enter)
  await tick()
  assert.equal(submissions, 0)
  assert.equal(app.getInputValue(), '保留你好y🧭')
  const original = ui.inputLine.snapshot()
  press('\t')
  assert.equal(ui.input.getMode(), 'approval')
  press(enter)
  press(paste)
  press('y\r')
  await tick()
  assert.deepEqual(decisions, [])
  press('v')
  assert.equal(app.activeOverlayId(), 'pager')
  press('\x1b')
  assert.equal(app.activeOverlayId(), null)
  press(enter)
  assert.ok(ui.approvalIntentController.approvalPending)
  press('n')
  await result
  assert.deepEqual(decisions, [false])
  assert.deepEqual(ui.inputLine.snapshot(), original)
  assert.equal(submissions, 0)
})

test('input received before the first approval frame and during a pending resize cannot select a grant', async t => {
  const { app, stdin, out } = makeApp({ autoStart: false })
  t.after(() => app.dispose())
  const press = (key: string) => stdin.dataHandler!(key)
  const choices: unknown[] = []
  const answer = app.callbacks.onApprovalRequired('first', 'bash', { command: 'demo' }).then(x => choices.push(x))
  press('y')
  app.start()
  press(enter)
  await tick()
  assert.deepEqual(choices, [])
  press('y')
  out.columns = 25
  press(enter)
  await tick()
  assert.deepEqual(choices, [])
  press('n')
  await answer
  assert.deepEqual(choices, [false])
})

test('approval requires a fresh, separate confirmation after focus, paste, resize and request hand-off', async t => {
  const { app, stdin, out } = makeApp()
  t.after(() => app.dispose())
  const press = (data: string) => stdin.dataHandler!(data)
  const ctrl = (app as any).approvalIntentController
  const a = app.callbacks.onApprovalRequired('x', 'bash', { command: 'echo a' })
  const b = app.callbacks.onApprovalRequired('x', 'bash', { command: 'echo b' })
  assert.equal(ctrl.approvalOptionIndex, -1)
  assert.match(plain(out.chunks.join('')), /1\/2/)
  press('y\r')
  press('\x1b[O')
  press('y')
  press(enter)
  press('\x1b[I')
  assert.equal(ctrl.approvalCount, 2, 'neither a coalesced delivery nor keys in the unfocused window may confirm')
  for (const event of ['\x1b[O\x1b[I', paste, 'resize', 'v']) {
    press('y')
    assert.equal(ctrl.approvalOptionIndex, 0)
    if (event === 'resize') { out.columns = 77; app.forceRedraw() }
    else if (event === 'v') { app.registerOverlays({}); press('v'); press('\x1b') }
    else press(event)
    assert.equal(ctrl.approvalOptionIndex, -1, event)
    press(enter)
    assert.equal(ctrl.approvalCount, 2)
  }
  press(down)
  press(enter)
  assert.equal(ctrl.approvalCount, 1)
  assert.deepEqual(await a, { approved: true })
  press(enter)
  press(enter)
  assert.equal(ctrl.approvalCount, 1)
  assert.match(plain(out.chunks.join('')), /2\/2/)
  press('n')
  assert.equal(await b, false)
})

test('approval preview, details and edit retain no private values, and editing never writes a mask', async t => {
  const { app, stdin, out } = makeApp({ cols: 110, rows: 30 })
  t.after(() => app.dispose())
  app.registerOverlays({})
  const ctrl = (app as any).approvalIntentController
  const press = (key: string) => stdin.dataHandler!(key)
  const command = 'demo --password "demo hidden" --label ok\x1b]0;fake-title\x07'
  const original = { command, params: { password: 'demo-hidden-nested' } }
  app.callbacks.onToolUse('mask', 'bash', original)
  const decision = app.callbacks.onApprovalRequired('mask', 'bash', original)
  const raw = () => out.chunks.join('')
  assert.match(plain(raw()), /敏感参数已隐藏/)
  assert.doesNotMatch(raw(), /demo hidden|demo-hidden-nested|fake-title/)
  press('y')
  press(enter)
  assert.equal(ctrl.approvalCount, 1)
  press('v')
  await tick()
  assert.doesNotMatch(raw(), /demo hidden|demo-hidden-nested|fake-title/)
  press('\x1b')
  press('e')
  assert.match(app.getInputValue(), /"password": "\*\*\*"/)
  assert.doesNotMatch(app.getInputValue(), /demo hidden|demo-hidden-nested|fake-title/)
  press(enter)
  assert.equal(ctrl.approvalEditMode, true)
  assert.match(plain(raw()), /替换.*\*\*\*/)
  app.setInput(JSON.stringify({ command: 'demo --label clean' }))
  press(enter)
  assert.equal(ctrl.approvalEditMode, false)
  press('y')
  press(enter)
  assert.deepEqual(await decision, { approved: true, editedInput: { command: 'demo --label clean' } })
  assert.equal(original.command, command)
  assert.equal(original.params.password, 'demo-hidden-nested')
})

test('a tiny window keeps a usable refusal and cannot confirm an unreadable grant', async t => {
  const { app, stdin, out } = makeApp({ cols: 30, rows: 9 })
  t.after(() => app.dispose())
  app.setCwd('/work/main')
  out.clear()
  const p = app.callbacks.onApprovalRequired('w', 'write_file', { file_path: '/outside/a.txt', content: 'demo' })
  assert.match(plain(out.chunks.join('')), /扩[大窗]|放大/)
  assert.match(plain(out.chunks.join('')), /Esc.*拒绝/)
  stdin.dataHandler!('r')
  stdin.dataHandler!(enter)
  assert.equal((app as any).approvalIntentController.approvalCount, 1)
  stdin.dataHandler!('n')
  assert.equal(await p, false)
})

test('approval makes room for all actions and no composer, even with a queued message', async t => {
  const { app, stdin, out } = makeApp({ cols: 48, rows: 20 })
  t.after(() => app.dispose())
  app.setCwd('/work/main')
  app.setInput('keep this text')
  const pending = app.callbacks.onApprovalRequired('w', 'edit_file', { file_path: 'src/dialog.ts', old_string: 'A', new_string: 'B' })
  assert.match(plain(out.chunks.join('')), /1 项待审.*Tab/)
  out.clear()
  stdin.dataHandler!('\x1b[20~')
  const frame = plain(out.chunks.join(''))
  assert.match(frame, /src\/dialog.ts/)
  assert.match(frame, /拒绝/)
  assert.match(frame, /v 全文/)
  assert.doesNotMatch(frame, /keep this text/)
  stdin.dataHandler!('n')
  assert.equal(await pending, false)
  assert.equal(app.getInputValue(), 'keep this text')
})
