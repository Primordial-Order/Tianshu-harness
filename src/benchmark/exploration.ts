import { z } from 'zod'
import type { StreamJsonEvent } from '../stream-json.js'

const count = z.number().int().nonnegative()
export const readObservationSchema = z.object({
  readCalls: count, knownFiles: count, batches: count, serialPairs: count, rereads: count,
  failedItems: count, skippedItems: count, partialViews: count, missingReceipts: count,
  shellCalls: count, writes: count, otherCalls: count,
})

/** Lower bound on candidate pairs, not evidence of independence or permission to read.
 * Keep no paths, tool bodies or user text in the report. */
export function observeReads(events: StreamJsonEvent[], prompt: string) {
  const counts: z.infer<typeof readObservationSchema> = {
    readCalls: 0, knownFiles: 0, batches: 0, serialPairs: 0, rereads: 0,
    failedItems: 0, skippedItems: 0, partialViews: 0, missingReceipts: 0,
    shellCalls: 0, writes: 0, otherCalls: 0,
  }
  const mentioned = new Set((prompt.match(/[A-Za-z0-9_.@/-]+/g) ?? []).map(p => p.replace(/^\.\//, '').replace(/\.+$/, '')))
  const seen = new Set<string>()
  const pending = new Set<string>()
  let candidate: string | undefined, previous: string | undefined, calls = 0
  function barrier() { previous = candidate = undefined }
  function finishTurn() {
    if (calls === 1 && candidate && !pending.size) {
      if (previous && previous !== candidate) counts.serialPairs++
      previous = candidate
    } else barrier()
    candidate = undefined
    calls = 0
  }
  for (const e of events) {
    if (e.type === 'turn_complete') { finishTurn(); continue }
    if (e.type === 'error') barrier()
    if (e.type === 'tool_result') {
      if (e.isError) barrier()
      if (!pending.delete(e.id)) continue
      if (!e.read) { counts.missingReceipts++; barrier(); continue }
      counts.failedItems += e.read.failed
      counts.skippedItems += e.read.skipped
      counts.partialViews += e.read.items.filter(i => i === 'partial').length
      if (e.read.failed || e.read.skipped || !e.read.succeeded || e.read.items.includes('partial')) barrier()
      continue
    }
    if (e.type !== 'tool_use') continue
    calls++
    if (e.name !== 'read_file') {
      if (e.name === 'bash') counts.shellCalls++
      else if (['write_file', 'edit_file', 'hash_edit', 'apply_patch'].includes(e.name)) counts.writes++
      else counts.otherCalls++
      barrier()
      continue
    }
    pending.add(e.id)
    counts.readCalls++
    const args = e.input ?? {}
    const paths = Array.isArray(args.file_paths) ? args.file_paths : [args.file_path]
    if (paths.length > 1) counts.batches++
    if (calls !== 1 || paths.length !== 1 || Object.keys(args).some(k => k !== 'file_path')) barrier()
    for (const path of paths) {
      if (typeof path !== 'string') { barrier(); continue }
      const p = path.replace(/^\.\//, '')
      const known = !!p && mentioned.has(p) && !p.startsWith('/') && !p.split('/').includes('..')
      if (seen.has(p)) counts.rereads++
      else if (known) counts.knownFiles++
      if (calls === 1 && known && !seen.has(p) && Object.keys(args).length === 1 && args.file_path === path) candidate = p
      else barrier()
      seen.add(p)
    }
  }
  if (calls) finishTurn()
  counts.missingReceipts += pending.size
  return counts
}

export const advisoryCountersSchema = z.object({
  adopted: count, ignored: count, holdoutAdopted: count, holdoutIgnored: count, unresolved: count,
})

export function summarizeAdvisories(raw: string): z.infer<typeof advisoryCountersSchema> | undefined {
  const totals = { adopted: 0, ignored: 0, holdoutAdopted: 0, holdoutIgnored: 0, unresolved: 0 }
  const seen = new Set<string>()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line)
      if (!event || typeof event.deliveryId !== 'string' || !event.deliveryId || seen.has(event.deliveryId)) continue
      if (event.kind === 'advisory-unresolved') totals.unresolved++
      else if (event.outcome !== 'adopted' && event.outcome !== 'ignored') continue
      else if (event.kind === 'advisory-holdout') {
        if (event.outcome === 'adopted') totals.holdoutAdopted++
        else totals.holdoutIgnored++
      } else if (event.kind === 'advisory-outcome') {
        if (event.outcome === 'adopted') totals.adopted++
        else totals.ignored++
      } else continue
      seen.add(event.deliveryId)
    } catch { return undefined }
  }
  return seen.size ? totals : undefined
}
