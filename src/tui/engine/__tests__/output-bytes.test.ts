import test from 'node:test'
import assert from 'node:assert/strict'
import { capToolAccumulator } from '../tool-accumulator.js'

test('bounds UTF-8 tail including the indicator, never splits a scalar or drops a full final line', () => {
  for (const char of ['x', '界', '🧩']) for (const cap of [0, 1, 5, 20, 51, 65536]) {
    const saved = capToolAccumulator(char.repeat(70000) + 'END', cap)
    assert(Buffer.byteLength(saved) <= cap)
    assert(!saved.includes('\uFFFD'))
    assert.equal(Buffer.from(saved).toString(), saved)
    if (cap >= 51) assert(saved.endsWith('END'))
  }
  assert(capToolAccumulator('字'.repeat(500) + '\n保留最后行\n', 64).endsWith('保留最后行\n'))
})
