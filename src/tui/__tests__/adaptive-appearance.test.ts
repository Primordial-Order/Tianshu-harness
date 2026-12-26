import assert from 'node:assert/strict'
import { PassThrough, Writable } from 'node:stream'
import { test } from 'node:test'
import { getActiveThemeName, getTheme, resolveThemeEntry, setTheme } from '../theme.js'
import { detectTerminalBackground } from '../theme-detect.js'

function tty(reply?: (write: (b: Buffer | string) => void) => void) {
  const stream = Object.assign(new PassThrough(), {
    isTTY: true, isRaw: false,
    setRawMode(on: boolean) { this.isRaw = on },
  })
  const queries: string[] = []
  const output = Object.assign(new Writable({
    write(data, _encoding, next) {
      queries.push(data.toString())
      reply?.(buf => { stream.write(buf) })
      next()
    },
  }), { isTTY: true })
  const detect = (env: NodeJS.ProcessEnv = {}) => detectTerminalBackground({
    stdin: stream as unknown as NodeJS.ReadStream,
    stdout: output as unknown as NodeJS.WriteStream,
    env, timeoutMs: 18,
  })
  return { stream, queries, detect }
}

test('a split OSC 11 reply consumes only the report, even between multibyte input and paste', async () => {
  const word = Buffer.from('看看 README')
  const paste = '\x1b[200~hi\x1b[201~'
  const { stream, queries, detect } = tty(write => {
    write(word.subarray(0, 2))
    write(word.subarray(2))
    write('\x1b]11;rgb:ffff/ff')
    write('ff/ffff\x1b\\' + paste)
  })
  assert.equal(await detect(), 'light')
  assert.equal(queries.length, 1)
  assert.equal(stream.isRaw, false)
  assert.equal(stream.listenerCount('data'), 0)
  assert.equal(stream.read()?.toString(), '看看 README' + paste)
})

test('unanswered probes keep the initial raw state and keystrokes', async () => {
  const { stream, detect } = tty(write => { write('hello\r') })
  stream.setRawMode(true)
  stream.pause()
  assert.equal(await detect(), 'dark')
  assert.equal(stream.isRaw, true)
  assert.ok(stream.isPaused())
  assert.equal(stream.read()?.toString(), 'hello\r')
})

test('no active query for a known background, dumb terminal or disabled color', async () => {
  for (const env of [{ COLORFGBG: '0;15' }, { TERM: 'dumb' }, { NO_COLOR: '1' }, { FORCE_COLOR: '0' }]) {
    const { detect, queries, stream } = tty()
    assert.equal(await detect(env), env.COLORFGBG ? 'light' : 'dark')
    assert.deepEqual(queries, [])
    assert.equal(stream.readableFlowing, null)
  }
})

test('auto is a switchable preference. Unknown and inherited keys keep the current theme', () => {
  assert.ok(setTheme('paper'))
  assert.ok(setTheme('auto'))
  assert.ok(!setTheme('constructor'))
  assert.ok(!setTheme('__proto__'))
  assert.equal(getActiveThemeName(), 'auto')
  assert.equal(getTheme(3), resolveThemeEntry('auto')?.truecolor)
})

function luminance(hex: string): number {
  const rgb = hex.slice(1).match(/../g)!.map(pair => parseInt(pair, 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!
}

for (const [name, backgrounds] of Object.entries({
  'tianshu-dark': ['#151b24', '#242731'],
  'tianshu-light': ['#ffffff', '#f7f9fc'],
})) {
  test(name + ' textual roles keep 4.5:1 contrast on representative terminal backgrounds', () => {
    const palette = resolveThemeEntry(name)?.truecolor
    assert.ok(palette)
    for (const bg of backgrounds) {
      for (const role of ['primary', 'secondary', 'assistantColor', 'userColor', 'brandColor', 'success',
        'error', 'warning', 'inlineCode', 'muted', 'dim', 'systemColor'] as const) {
        const a = luminance(bg), b = luminance(palette[role])
        const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        assert.ok(contrast >= 4.5, name + '.' + role + ' on ' + bg + ' = ' + contrast.toFixed(2))
      }
    }
  })
}

test('automatic selection stays distinct from the detected palette and a saved favorite', async () => {
  const { setTerminalBackground } = await import('../theme.js')
  const { themePickerData } = await import('../appearance-options.js')
  setTheme('auto')
  setTerminalBackground('light')
  try {
    const panel = themePickerData('cobalt', 'en')
    const auto = panel.entries[panel.selectedIndex]!
    assert.equal(auto.name, 'auto')
    assert.match(auto.label!, /Light/)
    assert.equal(panel.entries.find(e => e.isDefault)?.name, 'cobalt')
    assert.equal(getTheme(3).background, 'light')
    setTheme('tianshu-dark')
    assert.equal(getTheme(3).background, 'dark')
    assert.ok(setTheme('auto'))
    assert.equal(getTheme(3).background, 'light')
  } finally {
    setTerminalBackground('dark')
    setTheme('auto')
  }
})

test('theme list keeps the preview and keyboard actions visible across variable terminal heights', async () => {
  const { renderThemePicker } = await import('../format/overlay.js')
  const { themePickerData } = await import('../appearance-options.js')
  const { displayWidth } = await import('../width.js')
  const { stripVTControlCharacters: plain } = await import('node:util')
  const data = themePickerData('cobalt', 'en')
  for (const [width, height] of [[38, 10], [48, 14], [80, 24], [110, 18], [142, 38]] as const) {
    for (const selectedIndex of [0, 5, 10, data.entries.length - 1]) {
      const menu = renderThemePicker({ ...data, selectedIndex }, width, height, getTheme(3))
      const rows = menu.map(plain)
      assert.ok(rows.length <= height)
      assert.ok(rows.every(row => displayWidth(row) <= width))
      const active = [...menu.menuRows.entries()].find(([, hit]) => hit.index === selectedIndex)
      assert.ok(active && /❯|>/.test(rows[active[0] - 1]!))
      const text = rows.join('\n')
      assert.match(text, /Enter/)
      assert.match(text, /Esc/)
      if (height >= 14) {
        assert.match(text, /2 -/)
        assert.match(text, /2 \+/)
      }
      if (width >= 110) {
        assert.ok(rows.some(row => row.indexOf('greet.ts') > 30))
        assert.match(text, new RegExp('/theme ' + data.entries[selectedIndex]!.name))
      }
    }
  }
})

test('truecolor, ANSI and monochrome all retain legible text markers', async () => {
  const { setMonochrome } = await import('../engine/ansi.js')
  const { renderThemePreview } = await import('../format/theme-preview.js')
  const { stripVTControlCharacters } = await import('node:util')
  const theme = getTheme(3)
  const preview = () => renderThemePreview(theme, 54, 6).join('\n')
  const rich = preview()
  try {
    setMonochrome(true)
    const mono = preview()
    assert.doesNotMatch(mono, /\x1b\[(?:[349]\d|10\d)(?:;\d+)*m/)
    assert.equal(stripVTControlCharacters(mono), stripVTControlCharacters(rich))
    assert.match(mono, /2 -/)
    assert.match(mono, /2 \+/)
  } finally { setMonochrome(false) }
})

test('clicks in the wide theme preview cannot apply the unrelated theme to its left', async () => {
  const { OverlayEngine } = await import('../engine/overlay-engine.js')
  const { renderThemePicker } = await import('../format/overlay.js')
  const { themePickerData } = await import('../appearance-options.js')
  const panel = new OverlayEngine({
    stdout: { write: () => true } as unknown as import('node:tty').WriteStream,
    getSize: () => ({ cols: 120, rows: 24 }),
  })
  panel.register('theme-picker', { render: (cols, rows) => renderThemePicker(themePickerData(), cols, rows, getTheme(3)) })
  panel.activate('theme-picker')
  try {
    assert.ok(panel.menuHit(6, 7))
    assert.equal(panel.menuHit(72, 7), undefined)
  } finally { panel.deactivate() }
})
