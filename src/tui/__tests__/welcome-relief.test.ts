import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters as plain } from 'node:util'
import { trustProject, untrustProject } from '../../config/project-trust.js'
import { DEFAULT_FRONTEND_PREFERENCES as defaults } from '../frontend-preferences.js'
import { formatWelcome, type FormatWelcomeInput } from '../format/welcome.js'
import { THEMES } from '../theme.js'
import { collectWelcomeRuntimeContext } from '../welcome-context.js'
import { displayWidth } from '../width.js'

const sampleInput: FormatWelcomeInput = {
  sessionId: 'session-secret-id',
  modelName: 'deepseek-v4',
  cwd: join(homedir(), 'github', 'revit'),
  priorMsgCount: 0,
  columns: 108,
  availableRows: 16,
  version: '3.37.8',
  approvalMode: 'auto-safe',
  reasoningEffort: 'high',
  preferences: { ...defaults, welcome: 'full', homeLanguage: 'zh' },
  environment: {
    gitBranch: 'main',
    domainName: '天权',
    domainGlyph: '⚖',
    instructions: { state: 'loaded', fileName: 'AGENTS.md' },
    mcpConnected: 2,
    skillCount: 28,
  },
  recentSessions: [
    { id: 's1', title: '看一下项目进度', ageZh: '15m前', ageEn: '15m ago', turnCount: 4 },
    { id: 's2', title: '发布天枢 CLI v3.37.8', ageZh: '昨天', ageEn: 'yesterday', turnCount: 12 },
  ],
}

test('default frontend welcome is full relief and separates 3D fill gradient from bevel shadow', () => {
  assert.equal(defaults.welcome, 'full')
  const dark = THEMES.graphite.truecolor
  const raw = formatWelcome(sampleInput, dark)
  const logoLines = raw.filter(line => plain(line).includes('██'))
  assert.equal(logoLines.length, 5)

  // Row 0 and Row 4 fills use distinct vertical gradient stops, and bevel differs from fill on the same row.
  const extractRgb = (s: string) => [...s.matchAll(/\x1b\[38;2;(\d+;\d+;\d+)m/g)].map(m => m[1]!)
  const row0Colors = extractRgb(logoLines[0]!)
  const row4Colors = extractRgb(logoLines[4]!)
  assert.ok(row0Colors.length >= 2, 'row 0 should colorize fill and bevel separately')
  assert.notEqual(row0Colors[0], row0Colors[1], 'solid face and 3D bevel edge use distinct colors')
  assert.notEqual(row0Colors[0], row4Colors[0], 'top and bottom rows have vertical starlight gradient')

  // Tech voice (cyberpunk) shifts lower fill stops toward secondary neon accent.
  const cyberLogo = formatWelcome(sampleInput, THEMES.cyberpunk.truecolor).filter(l => plain(l).includes('██'))
  assert.notEqual(extractRgb(cyberLogo[0]!)[0], extractRgb(cyberLogo[4]!)[0])

  // 16-color fallback never emits 38;2 truecolor sequences.
  const fallbackRaw = formatWelcome(sampleInput, THEMES.graphite.fallback).join('\n')
  assert.doesNotMatch(fallbackRaw, /\x1b\[38;2;/, 'fallback tier must stay strictly 16-color safe')

  // Light theme renders distinct high-contrast dark ink fills rather than whitewashed highlights.
  const lightLogo = formatWelcome(sampleInput, THEMES['tianshu-light'].truecolor).filter(l => plain(l).includes('██'))
  const topRgb = extractRgb(lightLogo[0]!)[0]!.split(';').map(Number)
  assert.ok(Math.max(...topRgb) < 225, `light theme top stroke must stay legible on light bg: ${topRgb}`)
})

test('two-column cockpit aligns vertical divider across narrow/wide/full ambiguous modes without overflow', t => {
  const prev = process.env.RIVET_AMBIGUOUS_WIDTH
  t.after(() => {
    if (prev === undefined) delete process.env.RIVET_AMBIGUOUS_WIDTH
    else process.env.RIVET_AMBIGUOUS_WIDTH = prev
  })

  for (const mode of ['narrow', 'wide', 'full'] as const) {
    process.env.RIVET_AMBIGUOUS_WIDTH = mode
    for (const columns of [76, 84, 96, 120]) {
      const lines = formatWelcome({ ...sampleInput, columns }, THEMES['tianshu-dark'].truecolor).map(plain)
      const splitRows = lines.filter(line => line.includes('│'))
      assert.equal(splitRows.length, 3, `mode=${mode} cols=${columns} should render 3 two-column cockpit rows`)
      const dividerCols = splitRows.map(row => displayWidth(row.slice(0, row.indexOf('│')), { ambiguousAsWide: mode !== 'narrow' }))
      assert.equal(new Set(dividerCols).size, 1, `mode=${mode} cols=${columns} divider misaligned: ${dividerCols}`)
      for (const row of lines) {
        assert.ok(displayWidth(row, { ambiguousAsWide: true }) < columns, `mode=${mode} cols=${columns} overflow: ${row}`)
      }
    }
  }
})

test('environment readiness reflects loaded, untrusted and missing instruction states plus recent session sanitization', () => {
  const renderText = (over: Partial<FormatWelcomeInput>, en = false) =>
    formatWelcome({
      ...sampleInput,
      preferences: { ...defaults, welcome: 'full', homeLanguage: en ? 'en' : 'zh' },
      ...over,
    }, THEMES.graphite.truecolor).map(plain).join('\n')

  const loaded = renderText({})
  assert.match(loaded, /▪ AGENTS\.md/)
  assert.match(loaded, /2 MCP/)
  assert.match(loaded, /28 Skills/)
  assert.match(loaded, /看一下项目进度/)
  assert.match(loaded, /15m前 ∙ 4轮/)
  assert.match(loaded, /\/resume/)

  const untrusted = renderText({
    environment: { instructions: { state: 'untrusted', fileName: 'AGENTS.md' } },
  })
  assert.match(untrusted, /◦ AGENTS\.md 待授信/)

  const missing = renderText({
    environment: { instructions: { state: 'missing' } },
    recentSessions: [],
  })
  assert.match(missing, /◦ \/init 项目说明/)
  assert.match(missing, /快速开始[\s\S]*\/help/)

  // Malicious session titles cannot inject terminal escape sequences or BiDi overrides.
  const injectedRaw = formatWelcome({
    ...sampleInput,
    recentSessions: [{ id: 'bad\x1b]52;c;evil\x07', title: 'safe\x1b]0;pwn\x07\u202ehidden\r\nline', ageZh: '刚刚', ageEn: 'now', turnCount: 2 }],
  }, THEMES.graphite.truecolor).join('\n')
  assert.doesNotMatch(injectedRaw, /\x1b\]|\u202e|\r/)
  assert.match(plain(injectedRaw), /safe hidden line/)
})

test('collectWelcomeRuntimeContext inspects real instruction files and trust state fail-soft', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ts-welcome-ctx-'))
  t.after(() => {
    untrustProject(dir)
    rmSync(dir, { recursive: true, force: true })
  })

  const emptyCtx = collectWelcomeRuntimeContext({ cwd: dir, sessionId: 'cur', gitBranch: 'feat/ui\r\n' })
  assert.equal(emptyCtx.environment.instructions?.state, 'missing')
  assert.equal(emptyCtx.environment.gitBranch, 'feat/ui')

  writeFileSync(join(dir, 'AGENTS.md'), '# Guide\n')
  untrustProject(dir)
  let stderrWrites = ''
  const origWrite = process.stderr.write.bind(process.stderr)
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrWrites += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    return true
  }) as typeof process.stderr.write
  let untrustedCtx
  try {
    untrustedCtx = collectWelcomeRuntimeContext({ cwd: dir, sessionId: 'cur', domainId: 'tianquan' })
  } finally {
    process.stderr.write = origWrite
  }
  assert.equal(stderrWrites, '', 'welcome probe must have zero stderr/skip-notice side effects')
  assert.equal(untrustedCtx.environment.instructions?.state, 'untrusted')
  assert.equal(untrustedCtx.environment.domainName, '天权')
  assert.ok(typeof untrustedCtx.environment.skillCount === 'number' && untrustedCtx.environment.skillCount > 0)

  trustProject(dir)
  const trustedCtx = collectWelcomeRuntimeContext({
    cwd: dir,
    sessionId: 'cur',
    mcpManager: { getStates: () => [{ status: 'connected' }, { status: 'error' }, { status: 'connected' }] },
  })
  assert.equal(trustedCtx.environment.instructions?.state, 'loaded')
  assert.equal(trustedCtx.environment.mcpConnected, 2)
  assert.ok(typeof trustedCtx.environment.skillCount === 'number' && trustedCtx.environment.skillCount > 0)
})
