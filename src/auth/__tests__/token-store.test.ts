import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { TokenStore } from '../token-store.js'

describe('TokenStore', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'rivet-auth-test-'))
  })

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('rejects invalid provider identifiers before constructing a storage path', () => {
    const base = join(tmpDir, 'store')
    for (const id of ['', '.', '..', 'two..dots', 'nested/file', 'nested\\file', 'D:drive', 'aux', 'space here']) {
      assert.throws(() => new TokenStore(base, id), /invalid provider/i, id)
    }
    assert.equal(existsSync(base), false)
  })

  it('keeps dotted provider names in the store and leaves unrelated staging files alone', () => {
    const store = new TokenStore(tmpDir, 'service.v2-dev_1')
    const file = join(tmpDir, 'service.v2-dev_1.json')
    writeFileSync(file + '.tmp', 'existing')
    store.save({ accessToken: 'fixture', expiresAt: 1 })
    assert.equal(store.load()?.expiresAt, 1)
    assert.equal(readFileSync(file + '.tmp', 'utf8'), 'existing')
    store.clear()
    assert.equal(existsSync(file), false)
  })

  it('does not follow a linked provider file', t => {
    const store = new TokenStore(tmpDir, 'fixture')
    const target = join(tmpDir, 'other.json')
    writeFileSync(target, '{"expiresAt":42}')
    try { symlinkSync(target, join(tmpDir, 'fixture.json'), 'file') }
    catch (err) {
      if (process.platform === 'win32' && (err as NodeJS.ErrnoException).code === 'EPERM') return t.skip('No file symlink permission')
      throw err
    }
    assert.equal(store.load(), null)
    store.clear()
    assert.equal(readFileSync(target, 'utf8'), '{"expiresAt":42}')
  })

  it('saves and loads tokens', () => {
    const store = new TokenStore(tmpDir, 'codex')
    store.save({
      accessToken: 'at-123',
      refreshToken: 'rt-456',
      expiresAt: Date.now() + 3600_000,
    })
    const loaded = store.load()
    assert.equal(loaded?.accessToken, 'at-123')
    assert.equal(loaded?.refreshToken, 'rt-456')
  })

  it('returns null when no tokens saved', () => {
    const store = new TokenStore(tmpDir, 'nonexistent')
    assert.equal(store.load(), null)
  })

  it('creates auth directory if missing', () => {
    const nestedDir = join(tmpDir, 'deep', 'nested')
    const store = new TokenStore(nestedDir, 'codex')
    store.save({ accessToken: 'at', expiresAt: Date.now() })
    assert.ok(existsSync(join(nestedDir, 'codex.json')))
  })

  it('clears tokens', () => {
    const store = new TokenStore(tmpDir, 'codex')
    store.save({ accessToken: 'at', expiresAt: Date.now() })
    store.clear()
    assert.equal(store.load(), null)
  })

  it('persists accountId when provided', () => {
    const store = new TokenStore(tmpDir, 'codex')
    store.save({ accessToken: 'at', expiresAt: Date.now(), accountId: 'acct-123' })
    const loaded = store.load()
    assert.equal(loaded?.accountId, 'acct-123')
  })
})
