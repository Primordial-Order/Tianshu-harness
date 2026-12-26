import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PassThrough, Writable } from 'node:stream'
import type { ReadStream, WriteStream } from 'node:tty'
import { stripVTControlCharacters as plain } from 'node:util'
import { AppearanceSetupCancelled, promptAppearanceSetup, renderAppearanceSetup } from '../appearance-onboarding.js'
import { InputHandler } from '../../tui/engine/input-handler.js'
import { displayWidth } from '../../tui/width.js'
import { renderCodeDiff } from '../../tui/format/code-diff.js'
import { renderThemePreview } from '../../tui/format/theme-preview.js'
import { THEMES } from '../../tui/theme.js'

test('first run shows the selected preset, language, meaningful diff and a persistent action row', () => {
  for (const [w, h] of [[32, 10], [48, 12], [60, 18], [79, 23], [90, 24], [141, 37]] as const) {
    for (const lang of ['zh', 'en'] as const) {
      const lines = renderAppearanceSetup(4, w, h, { homeLanguage: lang, fontPreset: 'sarasa' }).map(plain)
      assert.ok(lines.length <= h)
      assert.ok(lines.every(line => displayWidth(line) <= w))
      const text = lines.join('\n')
      assert.match(text, /Enter/)
      assert.match(text, /Esc/)
      assert.match(text, /Sarasa/)
      assert.match(text, lang === 'zh' ? /浅色/ : /Light/)
      if (h >= 23) {
        assert.match(text, /2 -/)
        assert.match(text, /2 \+/)
        assert.match(text, /0O.*1Il/)
        assert.match(text, /\/theme/)
      }
    }
  }
})

async function press(...keys: string[]) {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true, isRaw: false, setRawMode(value: boolean) { this.isRaw = value },
  })
  stdin.pause()
  let output = ''
  const stdout = Object.assign(new Writable({ write(data, _encoding, next) { output += data.toString(); next() } }), { columns: 80, rows: 24 })
  const result = promptAppearanceSetup({ stdin: stdin as unknown as ReadStream, stdout: stdout as unknown as WriteStream,
    defaultTheme: 'auto', preferences: { homeLanguage: 'zh', fontPreset: 'system' } })
  stdout.emit('resize')
  keys.forEach(key => stdin.write(key))
  try {
    return await Promise.race([result, new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new Error('input was lost')), 500)
      timer.unref()
    })])
  } finally {
    assert.equal(stdin.isRaw, false)
    assert.ok(stdin.isPaused())
    assert.equal(stdin.listenerCount('data'), 0)
    assert.equal(stdout.listenerCount('resize'), 0)
    assert.match(output, /\x1b\[\?25h\x1b\[\?1049l$/)
  }
}

test('split arrows, quick key chords and resize keep the same selection', async () => {
  const result = await press('\x1b', '[B', 'fl\r')
  assert.equal(result.themeName, 'tianshu-dark')
  assert.equal(result.fontPreset, 'sarasa')
  assert.equal(result.homeLanguage, 'en')
  assert.equal(result.usedDefault, false)
})

test('Escape reverts only this preview. Ctrl+C cancels, restoring cursor and raw mode', async () => {
  const result = await press('fl', '\x1b')
  assert.equal(result.usedDefault, true)
  assert.equal(result.themeName, 'auto')
  assert.equal(result.homeLanguage, 'zh')
  assert.equal(result.fontPreset, 'system')
  await assert.rejects(press('\x03'), AppearanceSetupCancelled)
})

test('ANSI diff labels never paint their foreground color on the same background', () => {
  for (const theme of [THEMES['tianshu-dark'].fallback, THEMES['tianshu-light'].fallback]) {
    const rows = renderCodeDiff('old', 'new', 48, theme)
    assert.doesNotMatch(rows.join(''), /\x1b\[(?:41|42|101|102)m/)
    const preview = renderThemePreview(theme, 44, 5).map(plain).join('\n')
    assert.match(preview, /2 -/)
    assert.match(preview, /2 \+/)
    assert.match(preview, /greet\.ts/)
  }
})

test('late, split background responses never cycle font presets or become typed text', async () => {
  const result = await press('\x1b]11;rgb:ffff/ff', 'ff/ffff\x07', '\r')
  assert.equal(result.fontPreset, 'system')
})

test('delayed OSC background reply is not inserted into the composer', () => {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} })
  const input = new InputHandler({ stdin: stdin as unknown as ReadStream })
  const text: string[] = []
  input.onAnyKey(key => { text.push(key.raw) })
  try {
    stdin.write('A\x1b]11;rgb:aa/')
    stdin.write('bb/cc\x1b\\中')
    assert.equal(text.join(''), 'A中')
  } finally { input.dispose() }
})

test('60x18 setup and large terminal preview both keep the selected theme and both diff signs', () => {
  for (const [w, h] of [[59, 17], [60, 18], [100, 20], [142, 38]] as const) {
    for (const lang of ['zh', 'en'] as const) {
      const view = renderAppearanceSetup(6, w, h, { homeLanguage: lang }).map(plain).join('\n')
      assert.match(view, /ANSI/)
      assert.match(view, /2 -/)
      assert.match(view, /2 \+/)
      assert.match(view, /Ctrl\+C/)
    }
  }
})
