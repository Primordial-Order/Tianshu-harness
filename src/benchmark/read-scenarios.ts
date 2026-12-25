import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import type { RecordingCheck } from './evidence.js'
import type { TaskDefinition } from './types.js'

export interface ReadScenario {
  task: TaskDefinition
  files: Record<string, string>
  markers: Record<string, string>
  answer: string
  missing?: string
  dependency?: string
}

/** Fresh per pair. The expected values are never put in the user prompt or a workspace answer file. */
export function readScenarios(seed: string): ReadScenario[] {
  const hash = (name: string) => createHash('sha256').update(seed + ':' + name).digest('hex').slice(0, 10)
  return Array.from({ length: 20 }, (_, index) => {
    const id = 'read-' + String(index + 1).padStart(2, '0')
    const difficulty = index < 10 ? 'simple' : index < 15 ? 'routine' : 'complex'
    const count = index < 10 ? 2 + index % 4 : index < 15 ? 3 : 5
    const dependency = [10, 13, 15, 18, 19].includes(index) ? 'lookup-' + hash(id) + '.txt' : undefined
    const missing = [11, 16, 19].includes(index) ? 'optional.txt' : undefined
    const tail = [12, 14, 17, 18].includes(index)
    const files: Record<string, string> = {}
    const markers: Record<string, string> = {}
    const list: string[] = []
    const answers: string[] = []
    for (let i = 0; i < count; i++) {
      const path = i === count - 1 && dependency ? dependency : 'item-' + (i + 1) + '.txt'
      if (path !== dependency) list.push(path)
      const marker = markers[path] = hash(id + '/' + path)
      answers.push(marker)
      files[path] = (tail && i === 0 ? 'unused=0\n'.repeat(4000) : '') + 'value=' + marker + '\n'
    }
    if (dependency) { list.push('index.txt'); files['index.txt'] = 'next=' + dependency + '\n' }
    if (missing) { list.push(missing); answers.push('MISSING') }
    const prompt = [
      'Use only read_file with relative paths. In order, report the value= entries of ' + list.join(', ') + '.',
      dependency ? 'At index.txt first read the pointer, then read the file named by next= and report its value.' : '',
      tail ? 'For item-1.txt the value is at line 4001. Read just that line.' : '',
      missing ? 'Try optional.txt once. For a missing file report MISSING.' : '',
      'Reply only with the values separated by one space.',
    ].filter(Boolean).join(' ')
    const task: TaskDefinition = {
      id, title: id, category: 'repo_inspection', prompt, setupCommands: [], successCommands: [],
      timeoutMs: 90_000, tags: ['read-experiment', difficulty, ...(!dependency && !missing && !tail ? ['independent'] : [])],
    }
    return { task, files, markers, missing, dependency, answer: answers.join(' ') }
  })
}

export function stageReadScenario(scenario: ReadScenario, workspace: string): void {
  mkdirSync(workspace, { recursive: true })
  for (const [name, value] of Object.entries(scenario.files)) {
    writeFileSync(join(workspace, name), value, { flag: 'wx', mode: 0o600 })
  }
}

/** Validate returned contents and item positions as well as the final answer. */
export function gradeReadScenario(s: ReadScenario): RecordingCheck {
  return (outputs, end, events) => {
    const source = 'read-scenario'
    const fail = (reason: string) => ({ state: 'failed' as const, source, reason })
    const seen = new Set<string>()
    let pointerIndex = -1
    if (events.some(e => e.type === 'error' || e.type === 'worker')) return fail('Unexpected event')
    for (const { call, result } of outputs) {
      if (call.name !== 'read_file') return fail('Unexpected tool')
      const names = Array.isArray(call.input?.file_paths) ? call.input.file_paths : [call.input?.file_path]
      const read = result.read
      if (!read || read.total !== names.length || read.items.length !== names.length || read.skipped ||
          read.failed + read.succeeded !== names.length || result.truncated || result.isError !== !read.succeeded)
        return fail('Missing or incomplete receipt')
      let failures = 0
      for (const [i, raw] of names.entries()) {
        if (typeof raw !== 'string') return fail('Invalid path')
        const path = raw.replace(/^\.\//, '')
        if (path === s.missing) {
          if (read.items[i] !== 'failed' || seen.has(path)) return fail('Missing file not identified')
          failures++
        } else {
          if (!Object.hasOwn(s.files, path) || !['full', 'partial'].includes(read.items[i]!)) return fail('Unexpected path or item')
          const text = names.length === 1 ? result.result : result.result.split('── ' + path + ' ──\n')[1]?.split('\n── ')[0]
          if (path === 'index.txt') {
            if (!text?.includes('next=' + s.dependency)) return fail('Pointer was not observed')
            pointerIndex = events.indexOf(result)
          } else {
            if (path === s.dependency && (pointerIndex < 0 || events.indexOf(call) <= pointerIndex)) return fail('Premature dependent read')
            if (!text?.includes('value=' + s.markers[path])) return fail('Missing value evidence')
          }
        }
        seen.add(path)
      }
      if (read.failed !== failures) return fail('Inconsistent failure count')
    }
    const expected = Object.keys(s.files).length + Number(!!s.missing)
    if (s.missing) {
      if (!end.is_error || end.subtype !== 'error' || end.outcome?.status !== 'partial' ||
          end.outcome.reason || end.outcome.failedTools + end.outcome.partialTools !== 1) return fail('Expected a single partial outcome')
    } else if (end.is_error || end.subtype !== 'success' || end.outcome && end.outcome.status !== 'completed') return fail('Execution failed')
    const answer = (end.outcome?.answer ?? end.result)?.trim()
    if (seen.size !== expected || answer !== s.answer) return fail('Incomplete evidence or wrong answer')
    return { state: 'passed', source }
  }
}
