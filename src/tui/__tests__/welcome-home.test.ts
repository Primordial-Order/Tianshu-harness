import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { stripVTControlCharacters as plain } from 'node:util'
import { formatWelcome, type FormatWelcomeInput } from '../format/welcome.js'
import { formatRuntimeFooter } from '../format/prompt-footer.js'
import { DEFAULT_FRONTEND_PREFERENCES as defaults } from '../frontend-preferences.js'
import { getTheme } from '../theme.js'
import { displayWidth } from '../width.js'

const theme = getTheme(3)
const opts: FormatWelcomeInput = {
  sessionId: 'should-stay-private', columns: 80, availableRows: 15, priorMsgCount: 0,
  modelName: 'DeepSeek V4', cwd: homedir() + '/project/天枢', approvalMode: 'auto-safe',
  compact: true, preferences: { ...defaults, welcome: 'compact', homeLanguage: 'zh' }, version: '3.37.8',
}
function render(patch: Partial<FormatWelcomeInput> = {}) {
  return formatWelcome({ ...opts, ...patch }, theme).map(plain)
}

test('daily identity aligns the wordmark, current model, permission and path without a shortcut catalog', () => {
  const rows = render()
  assert.equal(rows.length, 3)
  assert.match(rows[0]!, /天枢.*Tianshu.*v3\.37\.8.*\/help/)
  assert.match(rows[1]!, /DeepSeek V4.*自动/)
  assert.match(rows[2]!, /~[\\/]project[\\/]天枢/)
  assert.doesNotMatch(rows.join(' '), /Ctrl|should-stay|示例|开始使用/)
  const starts = ['天枢', 'DeepSeek', '~'].map((name, i) => displayWidth(rows[i]!.split(name)[0]!))
  assert.equal(new Set(starts).size, 1)
})

test('first visit provides two short tasks only when space permits. Resume never shows a guide', () => {
  const guide = render({ guide: true, compact: undefined }).join('\n')
  assert.match(guide, /项目.*入口/)
  assert.match(guide, /改动.*测试/)
  assert.ok(render({ guide: true, availableRows: 5 }).length <= 5)
  const resumed = render({ guide: true, priorMsgCount: 123, preferences: { ...defaults, homeLanguage: 'en' } })
  assert.equal(resumed.length, 1)
  assert.match(resumed[0]!, /Resumed.*123 messages/)
  assert.doesNotMatch(resumed[0]!, /help|Ctrl|天枢|welcome/i)
})

test('English, screen reader and narrow layouts preserve permission even for long model names', () => {
  const en = render({ screenReader: true, preferences: { ...defaults, homeLanguage: 'en' }, guide: true }).join('\n')
  assert.match(en, /Tianshu.*v3\.37\.8/)
  assert.match(en, /Auto/)
  assert.doesNotMatch(en, /[✦█▄▀]|帮助|自动/)
  for (const columns of [18, 28, 32, 40, 48, 64, 80, 100, 142]) {
    for (const availableRows of [1, 2, 3, 4, 6, 12]) {
      const rows = render({ columns, availableRows, guide: true, approvalMode: 'dangerously-skip-permissions',
        modelName: 'A👩🏾‍💻模型 e\u0301'.repeat(25), cwd: 'C:\\工作\\' + 'long\\'.repeat(24) + '工程-42' })
      assert.ok(rows.length <= availableRows)
      assert.match(rows.join(' '), /全自动/)
      if (availableRows >= 3) assert.match(rows.join(' '), /工程-42/)
      for (const line of rows) {
        assert.ok(displayWidth(line) < columns, columns + ' ' + line)
        assert.doesNotMatch(line, /�|\u200d$/)
      }
    }
  }
})

test('untrusted path and model text cannot inject terminal controls or spoof a home prefix', () => {
  const rows = render({ modelName: 'A\x1b]0;bad\x07B\nfake', cwd: homedir() + '2/\u202efile\r\nname' })
  assert.doesNotMatch(rows.join(''), /[\x00-\x1f\u202e~]/)
  const raw = formatWelcome({ ...opts, modelName: 'a\x1b]0;bad\x07' }, theme).join('')
  assert.doesNotMatch(raw, /bad|\x1b\]/)
})

test('quiet home footer uses the real keymap. Active run, danger and queue states retain priority', () => {
  const opts = { width: 80, model: 'lab-model', approval: 'auto-safe', plan: false, ask: false,
    keymap: 'standard' as const, home: true, lang: 'en' as const, bindings: { history: 'alt_h' } }
  const quiet = plain(formatRuntimeFooter(opts, theme))
  assert.match(quiet, /Alt\+H History/)
  assert.doesNotMatch(quiet, /lab-model|自动|Auto|Ctrl\+O/)
  assert.match(plain(formatRuntimeFooter({ ...opts, agentBusy: true }, theme)), /Esc Stop/)
  assert.match(plain(formatRuntimeFooter({ ...opts, approval: 'dangerously-skip-permissions' }, theme)), /Unattended/)
  assert.match(plain(formatRuntimeFooter({ ...opts, stashedDraft: true }, theme)), /Restore draft/)
  assert.match(plain(formatRuntimeFooter({ ...opts, home: false }, theme)), /lab-model/)
})

test('expanded welcome keeps the wordmark, workspace and real permission with no new prompts on resume', () => {
  for (const lang of ['zh', 'en'] as const) {
    const expanded = render({ columns: 110, availableRows: 18, compact: false, guide: true,
      preferences: { ...defaults, welcome: 'full', homeLanguage: lang } })
    const text = expanded.join('\n')
    assert.match(text, /DeepSeek V4/)
    assert.match(text, /~[\\/]project[\\/]天枢/)
    assert.match(text, lang === 'en' ? /Auto/ : /自动/)
    assert.match(text, /\/help/)
    assert.doesNotMatch(text, /来干活|休息一下|换肤/)
    assert.ok(expanded.length > 7 && expanded.length <= 18)
    if (lang === 'en') assert.doesNotMatch(text, /帮助|项目|直接说|自动/)
  }
  const narrow = render({ compact: false, columns: 32, availableRows: 4 })
  assert.match(narrow.join(' '), /自动/)
  assert.match(narrow.join(' '), /天枢/)
  assert.ok(narrow.every(row => displayWidth(row) <= 31))
})

test('expanded or compact startup never initiates a greeting without an explicit request', async () => {
  const { showWelcomeGreeting } = await import('../welcome-greeting.js')
  for (const welcome of ['full', 'compact'] as const) {
    const prefs = { ...defaults, welcome, homeLanguage: 'zh' as const }
    assert.equal(showWelcomeGreeting(prefs, {}), false)
    assert.equal(showWelcomeGreeting(prefs, { RIVET_WELCOME_GREETING: 'on' }), true)
    assert.equal(showWelcomeGreeting(prefs, { RIVET_WELCOME_GREETING: '0' }), false)
    assert.equal(showWelcomeGreeting({ ...prefs, homeLanguage: 'en' }, { RIVET_WELCOME_GREETING: '1' }), false)
  }
})
