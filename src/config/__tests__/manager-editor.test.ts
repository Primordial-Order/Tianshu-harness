import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadConfig, getEditorConfig, setEditorConfig, getApprovalConfig, setApprovalConfig, setApprovalMode, runConfigCLI } from '../manager.js'
import { agentSchema } from '../schema.js'

describe('editor (target-platform) config', () => {
  let dir = ''

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rivet-editor-config-'))
    process.env.RIVET_CONFIG_PATH = join(dir, 'config.json')
  })

  afterEach(() => {
    delete process.env.RIVET_CONFIG_PATH
    rmSync(dir, { recursive: true, force: true })
  })

  it('getEditorConfig returns schema defaults when nothing is configured', () => {
    assert.deepEqual(getEditorConfig(), { platform: 'auto', eol: 'auto' })
  })

  it('persists platform + eol and merges partial updates', () => {
    const a = setEditorConfig({ platform: 'windows' })
    assert.deepEqual(a, { platform: 'windows', eol: 'auto' })
    // Partial update keeps the previously-set platform.
    const b = setEditorConfig({ eol: 'lf' })
    assert.deepEqual(b, { platform: 'windows', eol: 'lf' })
    assert.deepEqual(loadConfig().editor, { platform: 'windows', eol: 'lf' })
  })

  it('rejects an invalid enum value (nothing persisted)', () => {
    assert.throws(() => setEditorConfig({ platform: 'solaris' }))
    assert.deepEqual(loadConfig().editor, { platform: 'auto', eol: 'auto' })
  })
})

// ── Approval mode (授权档位) ──

describe('approval mode config', () => {
  let dir = ''

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rivet-approval-config-'))
    process.env.RIVET_CONFIG_PATH = join(dir, 'config.json')
  })

  afterEach(() => {
    delete process.env.RIVET_CONFIG_PATH
    rmSync(dir, { recursive: true, force: true })
  })

  it('defaults to auto-safe without creating a config file', () => {
    assert.equal(agentSchema.parse({}).approval, 'auto-safe')
    assert.deepEqual(getApprovalConfig(), { approval: 'auto-safe', unsandboxed: false })
    assert.equal(existsSync(join(dir, 'config.json')), false)
  })

  it('normalizes legacy suggest on read, preserves unrelated settings and persists on the next save', () => {
    const path = join(dir, 'config.json')
    const raw = JSON.stringify({ agent: { approval: 'suggest', maxTurns: 37 }, editor: { eol: 'lf' } })
    writeFileSync(path, raw)
    assert.equal(getApprovalConfig().approval, 'auto-safe')
    assert.equal(readFileSync(path, 'utf8'), raw)
    setApprovalConfig({ unsandboxed: false })
    const saved = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(saved.agent.approval, 'auto-safe')
    assert.equal(saved.agent.maxTurns, 37)
    assert.equal(saved.editor.eol, 'lf')
  })

  it('maps the legacy alias in overrides and setters, and rejects unknown configuration', async () => {
    assert.equal(loadConfig({ sessionOverlay: { agent: { approval: 'suggest' } } }).agent.approval, 'auto-safe')
    assert.throws(() => loadConfig({ sessionOverlay: { agent: { approval: 'typo' } } }))
    assert.throws(() => setApprovalConfig({ approval: ['manual'] }))
    assert.equal(setApprovalMode('suggest'), 'auto-safe')
    const output: string[] = []
    await runConfigCLI(['set-approval', 'suggest'], {
      stdout: line => output.push(line), stderr: line => assert.fail(line), exit: code => assert.equal(code, 0),
    })
    assert.match(output.join(' '), /auto-safe/)
    assert.equal(getApprovalConfig().approval, 'auto-safe')
  })

  it('preserves all explicitly selected supported modes', () => {
    for (const mode of ['manual', 'auto-accept', 'dangerously-skip-permissions', 'auto-safe']) {
      assert.equal(setApprovalMode(mode), mode)
      assert.equal(getApprovalConfig().approval, mode)
    }
  })

  it('persists a valid approval mode and reads it back', () => {
    const a = setApprovalConfig({ approval: 'dangerously-skip-permissions' })
    assert.deepEqual(a, { approval: 'dangerously-skip-permissions', unsandboxed: false })
    assert.deepEqual(loadConfig().agent.approval, 'dangerously-skip-permissions')
    // Back to a safe mode — the settings UI must be able to dial it down.
    setApprovalConfig({ approval: 'auto-safe' })
    assert.deepEqual(getApprovalConfig(), { approval: 'auto-safe', unsandboxed: false })
  })

  it('rejects an invalid approval value (nothing persisted)', () => {
    const before = loadConfig().agent.approval
    assert.throws(() => setApprovalConfig({ approval: 'everything' }))
    assert.equal(loadConfig().agent.approval, before)
  })
})
