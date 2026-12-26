/**
 * Panel border themes and the independent open prompt.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boxCharsFor } from '../app.js'
import { assertSingleComposer } from './_capture-frame.js'
import { makeApp, stripAnsi } from './_harness.js'

test('boxCharsFor("kimi") returns kimi char set with thin corners', () => {
  const chars = boxCharsFor('kimi')
  // kimi uses same glyphs as thin (round corners, thin lines)
  assert.equal(chars.tl, '\u256d') // ╭
  assert.equal(chars.tr, '\u256e') // ╮
  assert.equal(chars.bl, '\u2570') // ╰
  assert.equal(chars.br, '\u256f') // ╯
  assert.equal(chars.h, '\u2500')  // ─
  assert.equal(chars.v, '\u2502')  // │
})

test('boxCharsFor("thin") and boxCharsFor("kimi") return same glyphs', () => {
  const thin = boxCharsFor('thin')
  const kimi = boxCharsFor('kimi')
  assert.equal(kimi.h, thin.h)
  assert.equal(kimi.v, thin.v)
  assert.equal(kimi.tl, thin.tl)
})

test('boxCharsFor("kimi") vs boxCharsFor("thick") return different horizontal', () => {
  const kimi = boxCharsFor('kimi')
  const thick = boxCharsFor('thick')
  assert.notEqual(kimi.h, thick.h)
})

test('the compact composer keeps its status and shortcuts below both rules', t => {
  const { app, out } = makeApp({ modelName: 'test-model' })
  t.after(() => app.dispose())
  const frame = stripAnsi(out.chunks.join(''))
  assertSingleComposer(frame)
  assert.match(frame, /❯ *\r?\n─+\r?\n  自动.*test-model/)
})

test('thin and kimi retain independent panel styles', () => {
  const thin = boxCharsFor('thin')
  const kimi = boxCharsFor('kimi')
  // Same glyphs → same chrome (kimi is thin-based)
  assert.equal(thin.h, kimi.h)
  // But boxCharsFor returns a fresh object each call,
  // ensuring no reference sharing across separators.
  assert.notStrictEqual(thin, kimi)
})
