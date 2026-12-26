import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { stripVTControlCharacters as plain } from 'node:util'
import { ConnectFlow, type ConnectView } from '../connect-flow.js'
import { renderConnect, type ConnectOverlayData } from '../format/overlay.js'
import { getTheme } from '../theme.js'
import { displayWidth } from '../width.js'
import { makeApp } from '../engine/__tests__/_harness.js'
import { DEFAULT_FRONTEND_PREFERENCES } from '../frontend-preferences.js'

function english() { return new ConnectFlow([], undefined, undefined, undefined, 'en') }

function render(view: ConnectView, selectedIndex = 0, cols = 80, rows = 24, input = '') {
  const lines = renderConnect({ view, lang: 'en', input, selectedIndex }, cols, rows, getTheme()).map(plain)
  assert.ok(lines.length <= rows)
  assert.ok(lines.every(line => displayWidth(line) <= cols))
  return lines.join('\n')
}

test('opening the provider wizard uses the active appearance choice in the real app', t => {
  const home = mkdtempSync(join(tmpdir(), 'rivet-connect-lang-'))
  const prior = process.env.RIVET_HOME
  process.env.RIVET_HOME = home
  t.after(() => {
    if (prior === undefined) delete process.env.RIVET_HOME
    else process.env.RIVET_HOME = prior
    rmSync(home, { recursive: true, force: true })
  })
  const { app } = makeApp({ cols: 80, rows: 24 })
  t.after(() => app.dispose())
  app.setFrontendPreferences({ ...DEFAULT_FRONTEND_PREFERENCES, homeLanguage: 'en' })
  app.registerOverlays({})
  app.startConnect()
  const data = app.getConnectOverlayData()
  assert.equal(data.lang, 'en')
  const surface = renderConnect(data, 80, 24, getTheme()).map(plain).join('\n')
  assert.match(surface, /Connect a model provider/)
  assert.match(surface, /Enter:Select.*Esc:Cancel/)
  assert.doesNotMatch(surface, /\p{Script=Han}/u)
})

test('provider list shows only the focused endpoint, preserves IDs and stays within short frames', () => {
  const view = english().view(), options = view.options!
  assert.deepEqual(options.map(o => [o.id, o.recommended]), new ConnectFlow().view().options!.map(o => [o.id, o.recommended]))
  assert.equal(options[0]!.id, 'deepseek')
  assert.doesNotMatch(JSON.stringify(view), /\p{Script=Han}/u)
  for (const [cols, rows] of [[40, 12], [60, 16], [80, 24], [142, 38]] as const) {
    const first = render(view, 0, cols, rows)
    assert.match(first, /★.*DeepSeek/)
    assert.match(first, /https:\/\/api.deepseek.com/)
    assert.doesNotMatch(first, /https:\/\/open.bigmodel.cn/)
    assert.match(first, /1 \/ \d+/)
    const last = render(view, options.length - 1, cols, rows)
    assert.match(last, /Custom provider/)
    assert.doesNotMatch(last, /api.deepseek.com/)
    assert.match(last, /Esc:Cancel/)
    if (rows === 24) assert.ok(options.filter(o => first.includes(o.label)).length >= 12)
  }
})

test('English preset setup keeps masking, validation, model choices, probe and save semantics', () => {
  const flow = english()
  const check = (title: RegExp) => {
    const view = flow.view()
    assert.match(view.title, title)
    assert.doesNotMatch(render(view), /\p{Script=Han}/u)
    return view
  }
  flow.submitChoice('deepseek')
  const key = check(/API key/)
  assert.equal(key.masked, true)
  assert.doesNotMatch(render(key, 0, 80, 24, 'private fixture'), /private fixture/)
  const invalid = flow.submitInput('')
  assert.equal(invalid.kind, 'error')
  if (invalid.kind === 'error') assert.match(invalid.message, /API key/)
  flow.submitInput('dummy')
  const endpoint = check(/endpoint/)
  assert.equal(flow.submitInput(endpoint.defaultValue!).kind, 'probe')
  check(/Checking/)
  flow.applyProbe({ models: ['deepseek-v4-pro'], modelsOk: true, completionOk: true, latencyMs: 100, hints: {}, errors: [] })
  assert.match(render(check(/Connection successful/)), /100 ms/)
  flow.submitChoice('continue')
  check(/models/)
  flow.confirm()
  check(/capabilities/i)
  flow.submitChoice('continue')
  check(/save/i)
  flow.submitChoice('advanced')
  check(/Advanced/)
  flow.submitChoice('done')
  assert.equal(flow.submitChoice('save').kind, 'commit')
})

test('custom connection keeps external text intact while localizing prompts and explicit trust actions', () => {
  const flow = english()
  flow.submitChoice('custom')
  assert.match(render(flow.view()), /Choose an API protocol/)
  flow.submitChoice('openai')
  assert.match(render(flow.view()), /base URL/)
  flow.submitInput('http://localhost:8080/v1')
  assert.match(render(flow.view()), /local/i)
  flow.submitInput('')
  flow.applyProbe({ models: [], modelsOk: false, completionOk: false, hints: {}, errors: ['测试端点'] })
  const failed = flow.view()
  assert.match(failed.subtitle!, /测试端点/)
  assert.match(render(failed), /manually/i)
  flow.submitChoice('manual')
  assert.match(render(flow.view()), /model ID/)
})

test('hardware caret follows visible columns and long endpoints scroll without exposing masked text', () => {
  for (const cols of [40, 60, 80, 142]) {
    const data: ConnectOverlayData = {
      view: { kind: 'input', title: 'Endpoint' }, selectedIndex: 0, input: '天枢abc',
    }
    const rows = () => renderConnect(data, cols, 18, getTheme()).map(plain)
    const first = rows()
    const actual = first[data.caret!.row - 1]!.trimEnd()
    assert.equal(data.caret!.col, displayWidth(actual) + 1)
    data.input = 'https://example.invalid/' + 'b'.repeat(144) + '/v1'
    const last = rows()[data.caret!.row - 1]!.trimEnd()
    assert.match(last, /\/v1$/)
    assert.equal(data.caret!.col, displayWidth(last) + 1)
    assert.ok(data.caret!.col < cols)
    data.view.masked = true
    const safe = rows()
    assert.doesNotMatch(safe.join('\n'), /invalid|v1|bbb/)
    assert.ok(data.caret!.col < cols)
  }
})

test('English setup keeps words intact while wrapping long URLs by display cells', () => {
  const subtitle = 'Paste your key to continue. This configuration only keeps a reference.'
  const body = render({ title: 'Setup', kind: 'input', subtitle }, 0, 46, 16)
  assert.ok(body.split('\n').some(row => row.includes('configuration only keeps a reference.')))
  assert.ok(body.replace(/\s+/g, ' ').includes(subtitle))
  const endpoint = 'https://provider.example.invalid/v1/long/route'
  const link = render({ title: 'Endpoint', kind: 'input', subtitle: endpoint }, 0, 34, 16)
  assert.ok(link.replace(/\s+/g, '').includes(endpoint))
})

test('long connection diagnostics reserve space for a visible selected action and cancel key', () => {
  const screen = render({
    title: 'Connection failed', kind: 'choice',
    report: Array.from({ length: 18 }, (_, i) => ({ text: 'Retry ' + i })),
    options: [{ id: 'edit', label: 'Edit endpoint' }, { id: 'retry', label: 'Test another model' }],
  }, 1, 50, 12)
  assert.match(screen, /Test another model/)
  assert.match(screen, /Esc:Cancel/)
})
