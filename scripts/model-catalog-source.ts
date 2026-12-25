/** Maintenance only. The runtime reads the reviewed snapshot, never these feeds. */
import type { ProviderPresetKey } from '../src/config/provider-presets.js'

export interface CatalogRow {
  id: string
  contextWindow: number
  maxTokens: number
  supportsVision?: true
  supportsVideo?: true
}
export type Catalog = Partial<Record<ProviderPresetKey, CatalogRow[]>>

type Feed = {
  provider: ProviderPresetKey
  source: string
  family: RegExp
  /** Earliest releases not already maintained by the hand-written fleet. */
  since?: string
  /** Local request ceiling, not a claim about the vendor's maximum. */
  outputCap?: number
}

// Exact namespaces, not vendor-name heuristics. In particular, Kimi Code ≠ Moonshot,
// Zhipu Coding Plan ≠ PaaS, and Ark Agent Plan ≠ pay-as-you-go Ark.
const feeds: Feed[] = [
  { provider: 'deepseek', source: 'deepseek', family: /^deepseek-(?:v\d{1,2}(?:\.\d{1,2})?-)?(?:pro|flash)$/, outputCap: 256_000 },
  { provider: 'glm', source: 'zhipuai-coding-plan', family: /^glm-\d{1,2}\.\d{1,2}(?:-flash)?$/, outputCap: 131_072 },
  { provider: 'kimi', source: 'kimi-code-plan-cn', family: /^k\d{1,2}\.\d{1,2}-(?:pro(?:-highspeed)?|flash)$/, outputCap: 131_072 },
  { provider: 'minimax', source: 'minimax', family: /^MiniMax-M\d{1,2}(?:\.\d{1,2})?(?:-Flash|-Highspeed)?$/, outputCap: 64_000 },
  { provider: 'mimo', source: 'xiaomi-token-plan-cn', family: /^mimo-v\d{1,2}\.\d{1,2}-(?:flash|pro(?:-ultraspeed)?)$/, outputCap: 128_000 },
  { provider: 'mimo-api', source: 'xiaomi', family: /^mimo-v\d{1,2}\.\d{1,2}-(?:flash|pro(?:-ultraspeed)?)$/, outputCap: 128_000 },
  { provider: 'dashscope', source: 'alibaba-cn', family: /^qwen\d{1,2}(?:\.\d{1,2})?-(?:max|plus|flash|\d{1,3}b-a\d{1,3}b)$/, since: '2026-08-26', outputCap: 131_072 },
  { provider: 'volc', source: 'volcengine', family: /^(?:doubao-seed|coze)-\d{1,2}-\d{1,2}-(?:pro|lite|turbo)-\d{6}$/, outputCap: 65_536 },
  // Agent Plan (/api/plan) has no matching namespace here. Keep its two protocols
  // together in provider-presets-volc.ts, never import /api/coding SKUs.
  { provider: 'siliconflow', source: 'siliconflow-cn', family: /^deepseek-ai\/DeepSeek-V\d{1,2}\.\d{1,2}-(?:Pro|Flash)$/, outputCap: 384_000 },
  { provider: 'opencode-go', source: 'opencode-go', outputCap: 64_000,
    family: /^(?:deepseek-v4\.1-flash(?:-fast)?|glm-5\.(?:3-fast|4)|kimi-k3\.(?:1-pro(?:-fast)?|2-flash)|longcat-2\.5|mimo-v2\.6-(?:pro|flash)|minimax-m(?:4|3\.1-flash)|step-5)$/ },
  { provider: 'opencode-go-anthropic', source: 'opencode-go', family: /^(?:qwen4-max|qwen3\.8-(?:max|flash)|claude-haiku-5-5)$/, since: '2026-08-01', outputCap: 64_000 },
  { provider: 'longcat', source: 'longcat', family: /^LongCat-\d{1,2}\.\d{1,2}$/, outputCap: 131_072 },
  { provider: 'stepfun', source: 'stepfun', family: /^step-\d{1,2}(?:\.\d{1,2})?$/, outputCap: 64_000 },
  { provider: 'openai', source: 'openai', family: /^gpt-\d{1,2}(?:\.\d{1,2})?-(?:sol|astra|terra|luna)$/, outputCap: 128_000 },
  { provider: 'grok', source: 'xai', family: /^grok-\d{1,2}\.\d{1,2}$/, outputCap: 128_000 },
  { provider: 'gemini', source: 'google', family: /^gemini-(?:4-(?:carbon|neon|hydrogen)|helium)$/, outputCap: 65_536 },
  { provider: 'openrouter', source: 'openrouter', outputCap: 128_000,
    family: /^(?:anthropic\/claude-(?:opus|sonnet|haiku|fable)-\d{1,2}\.\d{1,2}|mistralai\/mistral-(?:large-\d{1,2}-\d{1,2}|5-(?:nano|flash))|openai\/gpt-6\.3-astra|google\/gemini-helium)$/ },
]

// Legacy IDs may be redirected but must not be resurrected as new, independent models.
const managed: Partial<Record<ProviderPresetKey, string[]>> = {
  deepseek: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash'],
  minimax: ['MiniMax-M4', 'MiniMax-M3.1-Flash'],
  mimo: ['mimo-v2.6-flash', 'mimo-v2.6-pro'],
  'mimo-api': ['mimo-v2.6-flash', 'mimo-v2.6-pro'],
  dashscope: ['qwen3.8-max'],
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function positive(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max
}

function eligibleDate(value: unknown, since: string, today: string): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < since || value > today) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

function project(feed: Feed, id: string, raw: unknown, today: string): CatalogRow | undefined {
  if (managed[feed.provider]?.includes(id) || !feed.family.test(id) || !object(raw) || raw.id !== id) return
  if (feed.source === 'opencode-go') {
    const protocol = object(raw.provider) ? raw.provider.npm : undefined
    if (protocol !== (feed.provider === 'opencode-go-anthropic' ? '@ai-sdk/anthropic' : undefined)) return
  }
  if (raw.tool_call !== true || (raw.status !== undefined && raw.status !== 'active')) return
  if (!eligibleDate(raw.release_date, feed.since ?? '2026-09-01', today)) return
  const { modalities, limit } = raw
  if (!object(modalities) || !object(limit)) return
  const { input, output } = modalities
  if (!Array.isArray(input) || !input.includes('text') || !Array.isArray(output) || output.length !== 1 || output[0] !== 'text') return
  if (!positive(limit.context, 4_194_304) || !positive(limit.output, limit.context)) return
  // Never spread upstream data: ignore URLs, headers, prices, names, prompts and configuration.
  return {
    id,
    contextWindow: limit.context,
    maxTokens: Math.min(limit.output, feed.outputCap ?? limit.output),
    ...(input.includes('image') ? { supportsVision: true } : {}),
    ...(input.includes('video') ? { supportsVideo: true } : {}),
  }
}

/** Codex OAuth has its own visibility and window; the OpenAI API alone is not evidence of either. */
function codexRows(raw: unknown, api: CatalogRow[]): CatalogRow[] {
  if (!object(raw) || !Array.isArray(raw.models)) throw new Error('Invalid Codex catalog')
  const byId = new Map(api.map(row => [row.id, row]))
  const rows = new Map<string, CatalogRow>()
  for (const item of raw.models) {
    if (!object(item) || item.visibility !== 'list' || typeof item.slug !== 'string') continue
    const model = byId.get(item.slug)
    if (!model || !positive(item.context_window, model.contextWindow)) continue
    // gpt-6.1-sol is already pinned by the OAuth preset. Leave its settings alone.
    if (item.slug === 'gpt-6.1-sol' || !Array.isArray(item.input_modalities) || !item.input_modalities.includes('text')) continue
    if (rows.has(item.slug)) throw new Error(`Duplicate Codex slug: ${item.slug}`)
    rows.set(item.slug, {
      id: item.slug,
      contextWindow: item.context_window,
      maxTokens: Math.min(model.maxTokens, item.context_window),
      ...(model.supportsVision && item.input_modalities.includes('image') ? { supportsVision: true } : {}),
    })
  }
  return [...rows.values()].sort(compareIds)
}

function compareIds(a: CatalogRow, b: CatalogRow): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export function projectCatalog(modelsDev: unknown, codex: unknown, today: string): Catalog {
  if (!object(modelsDev)) throw new Error('Invalid models.dev catalog')
  const result: Catalog = {}
  for (const feed of feeds) {
    const source = modelsDev[feed.source]
    if (!object(source) || source.id !== feed.source || !object(source.models) || !Object.keys(source.models).length) {
      throw new Error(`Missing or invalid catalog: ${feed.source}`)
    }
    const rows: CatalogRow[] = []
    for (const [id, raw] of Object.entries(source.models)) {
      const row = project(feed, id, raw, today)
      if (row) rows.push(row)
    }
    if (rows.length > 64) throw new Error(`Unexpected catalog growth: ${feed.source}`)
    if (rows.length) result[feed.provider] = rows.sort(compareIds)
  }
  const visible = codexRows(codex, result.openai ?? [])
  if (!visible.length) throw new Error('No compatible visible Codex models; check catalog schema')
  result.codex = visible
  return result
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'error', credentials: 'omit' })
  if (!response.ok || !response.body) throw new Error(`${new URL(url).hostname}: HTTP ${response.status}`)
  // Bound the decompressed response, including chunked responses with no Content-Length.
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 16 * 1024 * 1024) throw new Error('Catalog exceeds 16 MiB')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function fetchCatalog(): Promise<Catalog> {
  const [modelsDev, codex] = await Promise.all([
    fetchJson('https://models.dev/api.json'),
    fetchJson('https://raw.githubusercontent.com/openai/codex/main/codex-rs/models-manager/models.json'),
  ])
  return projectCatalog(modelsDev, codex, new Date().toISOString().slice(0, 10))
}
