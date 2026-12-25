import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, relative, resolve } from 'node:path'
import type { CompletionCapture } from './test-completion.js'
import type { TestCompletionCoverage } from './types.js'
import { workspaceIdentity } from './test-completion-identity.js'

// Native pytest hooks run inside the selected interpreter. A printed summary
// cannot establish which files completed, especially after -x or deselection.
const reporter = String.raw`
import json
from pathlib import Path

selected = {}
reports = {}
filtered = False

def pytest_deselected(items):
    global filtered
    if items:
        filtered = True

def pytest_collectreport(report):
    global filtered
    if not report.passed:
        filtered = True

def pytest_collection_finish(session):
    global filtered
    for item in session.items:
        try:
            path = Path(str(item.fspath)).resolve().relative_to(Path.cwd().resolve()).as_posix()
        except ValueError:
            filtered = True
            continue
        if item.nodeid in selected:
            filtered = True
        selected[item.nodeid] = path

def pytest_runtest_logreport(report):
    global filtered
    phases = reports.setdefault(report.nodeid, {})
    if report.when in phases:
        filtered = True
    phases[report.when] = report.outcome

def pytest_sessionfinish(session, exitstatus):
    files = {}
    complete = bool(selected) and set(selected) == set(reports)
    for nodeid, path in selected.items():
        phases = reports.get(nodeid, {})
        values = phases.values()
        if not ('setup' in phases and 'teardown' in phases and
                ('call' in phases or phases['setup'] != 'passed') and
                all(v in ('passed', 'failed', 'skipped') for v in values)):
            complete = False
            continue
        outcome = 'failed' if 'failed' in values else 'skipped' if 'skipped' in values else 'passed'
        counts = files.setdefault(path, dict(passed=0, failed=0, skipped=0))
        counts[outcome] += 1
    with Path(__file__).with_suffix('.json').open('x', encoding='utf8') as stream:
        json.dump(dict(files=files, complete=complete, filtered=filtered, exit=int(exitstatus)), stream)
`

interface Receipt {
  complete: boolean
  filtered: boolean
  exit: number
  files: Record<string, { passed: number; failed: number; skipped: number }>
}

/** Only run_tests supplies validated pytest argv. No shell command is rewritten. */
export function preparePytestCompletion(command: string, cwd: string, repositoryRoot: string | undefined, targets: string[]): CompletionCapture {
  const root = realpathSync(cwd)
  const before = workspaceIdentity(root)
  const expected = new Set(targets.map(file => relative(root, realpathSync(resolve(root, file))).replaceAll('\\', '/')))
  const runId = randomUUID()
  const module = 'tianshu_pytest_' + runId.replaceAll('-', '')
  const dir = mkdtempSync(join(tmpdir(), 'tianshu-pytest-'))
  const dispose = () => rmSync(dir, { recursive: true, force: true })
  try {
    writeFileSync(join(dir, module + '.py'), reporter, { flag: 'wx' })
  } catch (error) { dispose(); throw error }
  return {
    command, dispose,
    env: {
      PYTEST_PLUGINS: [module, process.env.PYTEST_PLUGINS].filter(Boolean).join(','),
      // Do not import live project modules through an inherited PYTHONPATH.
      PYTHONPATH: [root, dir, repositoryRoot ? undefined : process.env.PYTHONPATH].filter(Boolean).join(delimiter),
      PYTHONDONTWRITEBYTECODE: '1',
    },
    read(exit) {
      const proof: TestCompletionCoverage = {
        version: 2, runner: 'pytest', runId, cwd: root, repositoryRoot: repositoryRoot ?? root, executionRoot: root,
        workspaceChanged: !before || before !== workspaceIdentity(root),
        complete: false, executionComplete: false, filtered: false, files: [],
      }
      try {
        const receipt: Receipt = JSON.parse(readFileSync(join(dir, module + '.json'), 'utf8'))
        proof.filtered = receipt.filtered === true
        const totals = { tests: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0, todo: 0 }
        for (const [path, { passed, failed, skipped }] of Object.entries(receipt.files)) {
          if (!path || /^(?:[A-Za-z]:|[/\\])|[\0\r\n]/.test(path) || path.split(/[/\\]/).includes('..')
            || ![passed, failed, skipped].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('invalid pytest receipt')
          const tests = passed + failed + skipped
          if (!tests) throw new Error('empty pytest file')
          totals.tests += tests
          totals.passed += passed
          totals.failed += failed
          totals.skipped += skipped
          proof.files.push({ path, tests, skipped, cancelled: 0, outcome: failed ? 'failed' : passed ? 'passed' : 'incomplete' })
        }
        proof.files.sort((a, b) => a.path.localeCompare(b.path))
        const matched = !expected.size || (proof.files.length === expected.size && proof.files.every(f => expected.has(f.path)))
        proof.executionComplete = receipt.complete === true && receipt.exit === exit && totals.tests > 0 && exit === (totals.failed ? 1 : 0)
        if (proof.executionComplete) proof.totals = totals
        proof.complete = proof.executionComplete && receipt.filtered === false && !proof.workspaceChanged && matched
          && proof.files.every(f => f.outcome !== 'incomplete')
        if (!proof.complete) proof.scopeError = 'pytest 未完整执行所选范围，或验证期间文件发生变化'
      } catch { proof.scopeError = 'pytest 未生成有效的逐文件执行记录' }
      return proof
    },
  }
}
