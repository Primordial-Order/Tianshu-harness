import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripVTControlCharacters as plain } from 'node:util'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { renderAppearanceSetup } from '../../cli/appearance-onboarding.js'
import { formatWelcome, type FormatWelcomeInput } from '../format/welcome.js'
import {
  DEFAULT_FRONTEND_PREFERENCES as defaults, loadFrontendPreferences, saveFrontendPreferences,
  type FrontendPreferences,
} from '../frontend-preferences.js'
import { frontendCategories } from '../settings-frontend.js'
import { THEMES } from '../theme.js'
import { displayWidth } from '../width.js'

const designs = ['hanzi', 'dipper', 'pilot', 'workspace', 'compact'] as const
const sample: FormatWelcomeInput = {
  sessionId: 'do-not-print', modelName: 'DeepSeek V4 Pro', cwd: join(homedir(), 'orbit'),
  approvalMode: 'auto-safe', version: '3.37.4', priorMsgCount: 0, columns: 80, availableRows: 18,
  compact: true,
}
function show(welcome: FrontendPreferences['welcome'], patch: Partial<FormatWelcomeInput> = {}, en = false) {
  return formatWelcome({ ...sample, preferences: { ...defaults, welcome, homeLanguage: en ? 'en' : 'zh' }, ...patch },
    THEMES['tianshu-dark'].truecolor).map(plain)
}

test('the daily wordmark and setup replace the ambiguous three-row icon with the name', () => {
  const daily = show('compact')
  assert.equal(daily.length, 3)
  assert.match(daily[0]!, /▀▀█▀▀.*天枢.*Tianshu.*\/help/)
  const setup = renderAppearanceSetup(0, 79, 23, { homeLanguage: 'zh' }).map(plain)
  assert.ok(setup.some(line => /▀▀█▀▀.*天枢.*Tianshu/.test(line)))
  assert.doesNotMatch([...daily, ...setup].join('\n'), /▀███████▀/)
})

test('the Chinese wordmark is legible beside the metadata or stacked in a narrow terminal', () => {
  for (const columns of [42, 52, 68, 80, 120]) {
    const rows = show('hanzi', { columns })
    assert.ok(rows.some(line => /██████████████.*▀▀▀██▀▀/.test(line)), String(columns))
    assert.ok(rows.some(line => line.includes('天枢') && line.includes('Tianshu')))
    assert.ok(rows.every(line => displayWidth(line) < columns))
    if (columns === 80) {
      assert.equal(rows.length, 7)
      assert.match(rows[5]!, /██ ▀▀   ▀▀/, 'the cross in 区 has a gap above the baseline')
    }
  }
})

test('seven connected stars point to the bilingual name, independent of color', () => {
  const sky = show('dipper')
  assert.equal(sky.join('').match(/✦/g)?.length, 6)
  assert.equal(sky.join('').match(/★/g)?.length, 1)
  assert.doesNotMatch(sky.join(''), /[\u2800-\u28ff]/u, 'avoid missing Braille glyphs in system fonts')
  assert.match(sky.join('\n'), /★\s*─+\s+天枢.*Tianshu/)
  assert.match(sky.join('\n'), /把星辰带给每一位开发者/)
})

test('narrow variants keep entire captions and the connecting line to the highlighted star', () => {
  for (const columns of [52, 53, 54, 66]) {
    const pilot = show('pilot', { columns, availableRows: 11 }, true)
    assert.ok(pilot.some(line => line.includes('build') && line.endsWith('?')))
    const sky = show('dipper', { columns, availableRows: 10 })
    assert.match(sky.join('\n'), /★\s*─+\s+天枢/)
    const daily = show('compact', { columns })
    assert.match(daily.join('\n'), /DeepSeek V4 Pro/)
  }
})

test('the pilot has a terminal, while the project view lists real commands and no mascot', () => {
  assert.match(show('pilot').join('\n'), /│ +>_ +│/)
  const desk = show('workspace')
  assert.match(desk.join('\n'), /\/resume[\s\S]+\/model[\s\S]+\/help/)
  assert.doesNotMatch(desk.join(''), /[█▀▄]/)
  assert.equal(new Set(desk.map(row => displayWidth(row))).size, 1)
})

test('styles are selectable and saved, including existing compact and full settings', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ts-home-style-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'preferences.json')
  const field = frontendCategories().flatMap(category => category.fields).find(f => f.id === 'frontend.welcome')!
  const options = field.options!({} as never, {} as never)
  for (const welcome of [...designs, 'full'] as const) {
    assert.ok(options.some(o => o.id === welcome))
    saveFrontendPreferences({ ...defaults, welcome }, path)
    assert.equal(loadFrontendPreferences({ path }).welcome, welcome)
  }
  assert.throws(() => saveFrontendPreferences({ ...defaults, welcome: 'bogus' as never }, path))
})

test('one-launch style overrides full and leaves saved preferences alone', t => {
  const previous = process.env.RIVET_WELCOME_LOGO
  t.after(() => {
    if (previous === undefined) delete process.env.RIVET_WELCOME_LOGO
    else process.env.RIVET_WELCOME_LOGO = previous
  })
  process.env.RIVET_WELCOME_LOGO = 'workspace'
  assert.match(show('full', { compact: false }).join('\n'), /\/resume/)
  assert.match(show('compact', { logoStyle: 'pilot' }).join('\n'), />_/)
  process.env.RIVET_WELCOME_LOGO = 'pixel'
  assert.match(show('pilot').join('\n'), /#####/)
  assert.doesNotMatch(show('pilot', { screenReader: true }).join(''), /#####|>_/)
})

test('each design keeps permission, workspace, version and a single guide with no repeated welcome on resume', () => {
  for (const style of designs) for (const en of [false, true]) {
    const text = show(style, { guide: true, approvalMode: 'dangerously-skip-permissions' }, en).join('\n')
    assert.match(text, /DeepSeek V4 Pro/)
    assert.match(text, /~[\\/]orbit/)
    assert.match(text, /v3\.37\.4/)
    assert.match(text, en ? /Unattended/ : /全自动/)
    assert.match(text, /\/help/)
    assert.equal(text.match(en ? /Find the project/g : /梳理这个项目/g)?.length, 1)
    assert.doesNotMatch(text, /do-not-print|▀███████▀/)
    if (en) assert.doesNotMatch(text, /\p{Script=Han}/u)
    const resume = show(style, { guide: true, priorMsgCount: 5 }, en)
    assert.equal(resume.length, 1)
    assert.match(resume[0]!, /5/)
    assert.doesNotMatch(resume[0]!, /█|✦|\/help|\/model/)
  }
})

test('under tight row budgets drop whole artwork before ever clipping the approval or workspace', () => {
  for (const style of designs) for (const columns of [24, 38, 48, 55, 65, 73, 80, 142]) {
    for (const availableRows of [1, 3, 6, 7, 9, 12, 15]) {
      const output = show(style, { columns, availableRows, guide: true, modelName: 'A👩🏾‍💻文件'.repeat(14),
        approvalMode: 'dangerously-skip-permissions', cwd: '/directory/'.repeat(10) + '工程-42' })
      assert.ok(output.length <= availableRows)
      assert.match(output.join(''), /全自动/)
      if (availableRows >= 3) assert.match(output.join(''), /工程-42/)
      for (const row of output) assert.ok(displayWidth(row) < columns, `${style} ${columns} · ${row}`)
    }
  }
})

test('text-only and wide ambiguous modes suppress decorative glyphs in all new layouts', t => {
  const env = process.env
  const before = { RIVET_ASCII_UI: env.RIVET_ASCII_UI, RIVET_AMBIGUOUS_WIDTH: env.RIVET_AMBIGUOUS_WIDTH }
  t.after(() => { for (const [key, value] of Object.entries(before)) {
    if (value == null) delete env[key]
    else env[key] = value
  } })
  for (const mode of ['ascii', 'wide', 'full', 'reader']) {
    env.RIVET_ASCII_UI = mode === 'ascii' ? '1' : '0'
    env.RIVET_AMBIGUOUS_WIDTH = mode === 'wide' || mode === 'full' ? mode : 'narrow'
    for (const style of designs) {
      const lines = show(style, { screenReader: mode === 'reader' })
      assert.match(lines.join(''), /自动/)
      assert.doesNotMatch(lines.join(''), /[─╭★✦█▀▄⠤]/)
    }
  }
})
