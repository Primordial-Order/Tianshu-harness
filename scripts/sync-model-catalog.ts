/** Run from the repository root with node --import tsx scripts/sync-model-catalog.ts --check. */
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { fetchCatalog } from './model-catalog-source.js'
import { bundledCatalog, catalogAdditions, type ModelCatalog } from '../src/config/model-catalog.js'
import { isProviderPresetKey, type ProviderPresetKey } from '../src/config/provider-presets.js'
import { modelConfigSchema } from '../src/config/schema.js'

/** Append only. Upstream omissions/changes are review signals, never deletion/update instructions. */
export function planUpdate(current: ModelCatalog, incoming: ModelCatalog) {
  const candidate = structuredClone(current)
  const added: string[] = []
  const changed: string[] = []
  const missing: string[] = []
  const keys = new Set([...Object.keys(current), ...Object.keys(incoming)])
  for (const key of keys) {
    if (!isProviderPresetKey(key)) throw new Error(`Unknown provider: ${key}`)
    const rows = incoming[key] ?? []
    const byId = new Map(rows.map(m => [m.id, m]))
    for (const row of current[key] ?? []) {
      const other = byId.get(row.id)
      if (!other) missing.push(`${key}:${row.id}`)
      else if (!isDeepStrictEqual(other, row)) changed.push(`${key}:${row.id}`)
      byId.delete(row.id)
    }
    for (const row of byId.values()) {
      added.push(`${key}:${row.id}`)
      ;(candidate[key] ??= []).push(row)
    }
    for (const model of catalogAdditions(key, [], candidate)) modelConfigSchema.parse(model)
  }
  return { candidate, added, changed, missing }
}

/** Prepare a request body, not a connection. Only explicitly selected, exact IDs are eligible. */
export function prepareRequest(key: ProviderPresetKey, ids: string[]) {
  if (!ids.length) throw new Error('Select at least one catalog ID')
  const selected = new Set(ids)
  const models = catalogAdditions(key, []).filter(m => selected.has(m.id))
  if (models.length !== selected.size) throw new Error('Unknown model ID for this provider; no partial request generated')
  return { providerName: key, modelsMode: 'append' as const, models: models.map(m => modelConfigSchema.parse(m)) }
}

async function main(args: string[]) {
  const [mode = '--check', provider, ...ids] = args
  if (mode === '--request' && provider && isProviderPresetKey(provider)) {
    console.log(JSON.stringify(prepareRequest(provider, ids), null, 2))
    return
  }
  if (!['--check', '--candidate'].includes(mode) || args.length > 1) {
    throw new Error('Usage: --check | --candidate | --request <provider> <id> [<id> ...]')
  }
  const result = planUpdate(bundledCatalog, await fetchCatalog())
  const report = [
    `新增 ${result.added.length}: ${result.added.join(', ') || '—'}`,
    `规格变化（保留原值）${result.changed.length}: ${result.changed.join(', ') || '—'}`,
    `缺失或不再满足条件（不自动删除）${result.missing.length}: ${result.missing.join(', ') || '—'}`,
  ].join('\n')
  if (mode === '--candidate') {
    console.error(report)
    console.log(JSON.stringify(result.candidate, null, 2))
  } else {
    console.log(report)
    if (result.added.length || result.changed.length || result.missing.length) process.exitCode = 2
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
