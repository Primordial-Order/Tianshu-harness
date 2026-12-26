import assert from 'node:assert/strict'
import { stripVTControlCharacters } from 'node:util'
import type { TuiApp } from '../app.js'
import type { LiveEngine, LiveRegionLine } from '../live-engine.js'

export const composerRule = /^(?:─{3,}|-{3,})$/

/** Count both edges: an abandoned top rule or a second footer is a ghost frame. */
export function assertSingleComposer(frame: string): void {
  const plain = stripVTControlCharacters(frame.replace(/\x1b\[>\d+u/g, ''))
  // The live engine may park the cursor with CR alone before repainting.
  const lines = plain.split(/\r\n|[\r\n]/).map(line => line.trimEnd())
  const edges = lines.flatMap((line, i) => composerRule.test(line) ? [i] : [])
  assert.equal(edges.length, 2, plain)
  const top = edges[0]!, bottom = edges[1]!
  assert.equal(lines[top], lines[bottom], plain)
  assert.ok(bottom > top + 1, plain)
  assert.match(lines[top + 1]!, /^[❯>](?: |$)/, plain)
  assert.ok(lines.slice(top + 2, bottom).every(row => !row || row.startsWith('  ')), plain)
}

export interface CapturedLiveFrame {
  current(): readonly LiveRegionLine[]
  lines(): string[]
  text(): string
}

/** Observe complete frames while retaining the real terminal renderer and its diff path. */
export function captureLiveFrame(app: TuiApp): CapturedLiveFrame {
  const live = (app as unknown as { live: LiveEngine }).live
  const render = live.render.bind(live)
  let current: LiveRegionLine[] = []
  live.render = (lines, options) => {
    current = lines.map(line => ({ ...line }))
    render(lines, options)
  }
  const plainLines = () => current.flatMap(line => stripVTControlCharacters(line.text).split('\n'))
  return { current: () => current, lines: plainLines, text: () => plainLines().join('\n') }
}
