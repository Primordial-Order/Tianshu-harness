import { test } from 'node:test'
import { stripVTControlCharacters } from 'node:util'
import { fontGuide } from '../format/font-guide.js'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { routeEarlyCli } from '../../cli/early-routing.js'
import { DEFAULT_FRONTEND_PREFERENCES, loadFrontendPreferences, saveFrontendPreferences } from '../frontend-preferences.js'
import { frontendBlockValue, frontendCategories } from '../settings-frontend.js'
import { FRONTEND_COMMAND_NAMES } from '../engine/frontend-workflow.js'

test('terminal settings keep personal language and font selections, reject invalid options', t => {
  const root = mkdtempSync(join(tmpdir(), 'frontend-appearance-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'settings.json')
  const prefs = { ...DEFAULT_FRONTEND_PREFERENCES, fontPreset: 'sarasa', homeLanguage: 'en' } as const
  saveFrontendPreferences(prefs, path)
  const saved = loadFrontendPreferences({ path })
  assert.equal(saved.fontPreset, 'sarasa')
  assert.equal(saved.homeLanguage, 'en')
  assert.notDeepEqual(frontendBlockValue(saved), frontendBlockValue({ ...saved, fontPreset: 'system' }))
  assert.notDeepEqual(frontendBlockValue(saved), frontendBlockValue({ ...saved, homeLanguage: 'zh' }))
  assert.throws(() => saveFrontendPreferences({ ...prefs, fontPreset: 'bad' as never }, path))
  assert.throws(() => saveFrontendPreferences({ ...prefs, homeLanguage: 'bad' as never }, path))
  const fields = frontendCategories().flatMap(c => c.fields).map(f => f.id)
  assert.ok(fields.includes('frontend.fontPreset') && fields.includes('frontend.homeLanguage'))
  assert.ok(FRONTEND_COMMAND_NAMES.some(n => n === '/font'))
})

async function exportFont(...args: string[]) {
  let text = '', error = '', code = 0
  const routed = await routeEarlyCli(['--font-config', ...args], {
    io: { stdout: s => { text += s }, stderr: s => { error += s }, exit: c => { code = c } },
  })
  assert.ok(routed, 'must not initialize the runtime or a model')
  return { text, error, code }
}

test('font config prints copyable JSON or Lua without a TTY or provider', async () => {
  const vscode = await exportFont('vscode', 'sarasa')
  assert.equal(vscode.error, '')
  const vs = JSON.parse(vscode.text)
  assert.match(vs['terminal.integrated.fontFamily'], /^'Sarasa Fixed SC',/)
  assert.equal(vs['terminal.integrated.letterSpacing'], 0)
  assert.ok(vs['terminal.integrated.lineHeight'] > 1)
  const windows = JSON.parse((await exportFont('windows', 'system')).text)
  assert.equal(windows.font.face, 'Cascadia Mono')
  const wez = (await exportFont('wezterm', 'jetbrains')).text
  assert.match(wez, /wezterm.font_with_fallback/)
  assert.match(wez, /JetBrains Mono/)
  assert.match(wez, /Sarasa Fixed SC/)
  assert.match((await exportFont('iterm2', 'system')).text, /Menlo/)
  assert.match((await exportFont('terminal', 'sarasa')).text, /Sarasa Fixed SC/)
})

test('wrong template, preset or extra flags fail without echoing unsafe text', async () => {
  for (const args of [[], ['random'], ['vscode', '\x1b]0;other\x07'], ['terminal', 'system', 'extra']]) {
    const { text, error, code } = await exportFont(...args)
    assert.equal(text, '')
    assert.equal(code, 2)
    assert.match(error, /--font-config/)
    assert.doesNotMatch(error, /other/)
  }
})

test('font samples align at cell boundaries and the host-specific hint fits in 80x24', async () => {
  const { detectFontHost, FONT_SPECIMEN, fontConfig } = await import('../font-presets.js')
  const { displayWidth } = await import('../width.js')
  assert.equal(detectFontHost({ TERM_PROGRAM: 'iTerm.app' }), 'iterm2')
  assert.equal(detectFontHost({ TERM_PROGRAM: 'Apple_Terminal' }), 'terminal')
  assert.equal(detectFontHost({ TERM_PROGRAM: 'vscode', WT_SESSION: 'nested' }), 'vscode')
  assert.equal(detectFontHost({ WT_SESSION: '1' }), 'windows')
  assert.equal(detectFontHost({ TERM_PROGRAM: 'unrecognized' }), undefined)
  assert.deepEqual(FONT_SPECIMEN.map(line => displayWidth(line.split('|')[1]!)), [14, 14, 14])
  for (const preset of ['system', 'sarasa', 'jetbrains'] as const) {
    for (const lang of ['zh', 'en'] as const) {
      const lines = stripVTControlCharacters(fontGuide(preset, lang, 'vscode')).split('\n')
      assert.ok(lines.reduce((total, line) => total + Math.max(1, Math.ceil(displayWidth(line) / 72)), 0) <= 20)
      assert.ok(lines.some(line => line.includes('tianshu --font-config vscode ' + preset)))
    }
    const json = fontConfig('vscode', preset)
    assert.ok(json.split('\n').every(line => displayWidth(line) <= 68), json)
    assert.ok(JSON.parse(json)['terminal.integrated.fontFamily'].endsWith('monospace'))
  }
})

test('font cards keep the family names and commands readable down to 46 columns', async () => {
  const { preparePagerDocument } = await import('../format/pager-document.js')
  for (const preset of ['system', 'sarasa', 'jetbrains'] as const) {
    for (const lang of ['zh', 'en'] as const) {
      const text = fontGuide(preset, lang, 'iterm2')
      for (const width of [46, 60, 80]) {
        const rows = stripVTControlCharacters(preparePagerDocument(text, width).content).split('\n')
        assert.ok(rows.length <= 20, rows.join('\n'))
        assert.equal(rows.filter(line => line.startsWith('|')).length, 3)
        assert.ok(rows.includes('tianshu --font-config iterm2 ' + preset))
        assert.ok(!rows.some(line => /^(?:[。，]|GB$|Fixed SC$)/.test(line.trim())))
        if (preset === 'jetbrains') assert.ok(rows.some(line => line.includes('JetBrains Mono + Sarasa Fixed SC')))
      }
    }
  }
})

test('real font export has no compile-cache, project-trust or model side effects', async t => {
  const { spawnSync } = await import('node:child_process')
  const { readdirSync } = await import('node:fs')
  const { applyEarlyCliEnv } = await import('../../cli/early-routing.js')
  const dir = mkdtempSync(join(tmpdir(), 'font-config-standalone-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, RIVET_HOME: dir }
  delete env.NODE_COMPILE_CACHE
  const run = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/entry.ts', '--font-config', 'vscode', 'system'],
    { encoding: 'utf8', env, timeout: 20000 })
  assert.equal(run.status, 0, run.stderr)
  assert.ok(JSON.parse(run.stdout)['terminal.integrated.fontFamily'])
  assert.deepEqual(readdirSync(dir), [])
  const trap = () => assert.fail('font export must not change project trust')
  await applyEarlyCliEnv(['--font-config', 'vscode', '--trust'], { trustProject: trap, untrustProject: trap })
})
