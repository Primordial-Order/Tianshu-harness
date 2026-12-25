import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openCandidateDeliveryTree } from '../../agent/candidate-delivery-tree.js'
import { buildDeliveryVerificationPlan, renderDeliveryVerificationPlan } from '../../agent/delivery-verification-plan.js'
import { assessImpactedTestCoverage } from '../../agent/verification-attribution.js'
import { readCompletionCoverage } from '../test-completion.js'
import { RUN_TESTS_TOOL } from '../run-tests.js'

const skip = spawnSync('pytest', ['--version'], { cwd: tmpdir(), stdio: 'ignore' }).status === 0 ? false : 'requires pytest'
const target = 'tests/test_calc.py'

async function fixture(t: TestContext, testSource?: string) {
  const cwd = mkdtempSync(join(tmpdir(), 'candidate python-'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' })
  git('init', '-q')
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.test')
  mkdirSync(join(cwd, 'tests'))
  writeFileSync(join(cwd, 'calc.py'), 'def mul(a, b): return 0\n')
  writeFileSync(join(cwd, target), testSource ?? 'from calc import mul\ndef test_mul(): assert mul(2, 3) == 6\n')
  git('add', '--', 'calc.py', target)
  git('commit', '-qm', 'fixture')
  writeFileSync(join(cwd, 'calc.py'), 'def mul(a, b): return a * b\n')
  writeFileSync(join(cwd, target), 'def test_live(): assert False\n')
  writeFileSync(join(cwd, 'tests/test_live_only.py'), 'def test_live_only(): assert False\n')
  const tree = await openCandidateDeliveryTree(cwd, ['calc.py'])
  t.after(() => { tree.destroy(); rmSync(cwd, { recursive: true, force: true }) })
  const run = (input: Record<string, unknown>) => RUN_TESTS_TOOL.execute({
    cwd, input: { deliveryFiles: ['calc.py'], ...input }, toolUseId: 'candidate-python',
    verificationSnapshot: { path: tree.path, repositoryRoot: cwd, snapshotRef: tree.ref, candidateOnly: true },
  })
  return { tree, run }
}

test('#564 candidate planning offers an executable pytest batch without JS-specific flags', async t => {
  const { tree } = await fixture(t)
  const plan = buildDeliveryVerificationPlan(tree.path, [target], [target], 0, [], tree.ref, tree.files, tree.ref)
  assert.deepEqual(plan.blocked, [])
  assert.equal(plan.batches[0]?.runner, 'pytest')
  assert.deepEqual(plan.batches[0]?.files, [target])
  const lines = renderDeliveryVerificationPlan(plan, tree.path)
  assert.ok(lines.some(line => line.includes('run_tests(files=["tests/test_calc.py"], deliveryFiles=["calc.py"])')))
})

test('#564 Python candidates run exact, filter and full pytest on HEAD + deliveryFiles with per-file evidence', { skip }, async t => {
  const { tree, run } = await fixture(t)
  for (const input of [{ files: [target] }, { filter: target }, { full: true }]) {
    const result = await run(input)
    const v = result.verification
    assert.equal(result.isError, false, result.content)
    assert.equal(v?.scope, 'full' in input ? 'full' : 'targeted')
    assert.equal(v?.verificationPhase, 'isolated')
    assert.equal(v?.snapshotRef, tree.ref)
    assert.deepEqual(v?.candidateFiles, ['calc.py'])
    assert.equal(v?.exitCode, 0)
    assert.equal(v?.passed, 1)
    assert.equal(v?.countsReliable, true)
    const proof = readCompletionCoverage(v?.coverage)
    assert.equal(proof?.runner, 'pytest')
    assert.equal(proof?.complete, true, proof?.scopeError)
    assert.deepEqual(proof?.files.map(f => [f.path, f.outcome]), [[target, 'passed']])
    assert.deepEqual(assessImpactedTestCoverage([target], [v!], () => true).uncovered, [])
    assert.equal(result.extraVerifications, undefined)
  }
})

test('#564 deselected tests cannot become a complete candidate through successful exit alone', { skip }, async t => {
  const { run } = await fixture(t, 'def test_kept(): pass\ndef test_other(): assert False\n')
  const prev = process.env.PYTEST_ADDOPTS
  try {
    process.env.PYTEST_ADDOPTS = '-k kept'
    const result = await run({ files: [target] })
    assert.equal(result.verification?.exitCode, 0)
    assert.equal(result.verification?.coverage?.filtered, true)
    assert.equal(result.verification?.coverage?.complete, false)
    assert.equal(result.verification?.status, 'blocked')
    assert.equal(result.verification?.outcome, 'unknown')
    assert.notEqual(result.verification?.coverageStatus, 'complete')
  } finally {
    if (prev === undefined) delete process.env.PYTEST_ADDOPTS
    else process.env.PYTEST_ADDOPTS = prev
  }
})

test('#564 no candidate proof from a runner that only prints pass counts', { skip: process.platform === 'win32' }, async t => {
  const { tree, run } = await fixture(t)
  const bin = join(tree.path, 'node_modules', '.bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'pytest'), '#!/bin/sh\necho "4 passed in 0.1s"\n', { mode: 0o755, flag: 'wx' })
  const result = await run({ files: [target] })
  assert.equal(result.isError, true)
  assert.equal(result.verification?.status, 'blocked')
  assert.equal(result.verification?.outcome, 'unknown')
  assert.equal(result.verification?.countsReliable, false)
  assert.notEqual(result.verification?.coverage?.complete, true)
})

test('#564 validates paths in the candidate, preserving scope and JS-only options', async t => {
  const { run } = await fixture(t)
  for (const input of [{ files: ['tests/test_live_only.py'] }, { filter: '../outside.py' }, { files: [target, 'b.test.ts'] },
    { files: [target], projects: [] }, { files: [target], shard: false }, { files: [target], full: true }, { files: [target], environment: 'workspace' }]) {
    const result = await run(input)
    assert.ok(result.isError, JSON.stringify(input))
    assert.equal(result.errorKind, 'format_error', result.content)
    assert.equal(result.verification, undefined)
  }
})

test('#564 compare keeps failed live tests separate from a passing Python candidate', { skip }, async t => {
  const { run } = await fixture(t)
  const result = await run({ files: [target], environment: 'compare' })
  assert.equal(result.verification?.status, 'passed', result.content)
  assert.equal(result.extraVerifications?.[0]?.status, 'failed')
  assert.equal(result.extraVerifications?.[0]?.failed, 1)
  assert.equal(result.extraVerifications?.[0]?.comparisonId, result.verification?.comparisonId)
})

test('#564 a failed candidate preserves pytest failure and skip counts', { skip }, async t => {
  const { run } = await fixture(t, 'import pytest\ndef test_failure(): assert False\ndef test_skip(): pytest.skip("skip")\n')
  const result = await run({ files: [target] })
  assert.equal(result.isError, true)
  assert.equal(result.verification?.status, 'failed')
  assert.equal(result.verification?.failed, 1)
  assert.equal(result.verification?.skipped, 1)
  assert.equal(result.verification?.coverage?.files[0]?.outcome, 'failed')
})

test('#564 candidate edits during execution invalidate Python evidence', { skip }, async t => {
  const { run } = await fixture(t, 'from pathlib import Path\ndef test_change(): Path("calc.py").write_text("changed")\n')
  const result = await run({ files: [target] })
  assert.equal(result.isError, true)
  assert.equal(result.verification?.status, 'blocked')
  assert.equal(result.verification?.stale, true)
  assert.notEqual(result.verification?.coverage?.complete, true)
})
