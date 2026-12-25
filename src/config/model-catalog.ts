/** Reviewed, bundled model metadata. Loading a preset must never require the network. */
import snapshot from './model-catalog.snapshot.json' with { type: 'json' }
import type { ProviderPreset, ProviderPresetKey } from './provider-presets.js'
import type { ModelConfig } from './schema.js'

export type CatalogModel = Required<Pick<ModelConfig, 'id' | 'contextWindow' | 'maxTokens'>>
  & Pick<ModelConfig, 'supportsVision' | 'supportsVideo'>
export type ModelCatalog = Partial<Record<ProviderPresetKey, CatalogModel[]>>
export const bundledCatalog: ModelCatalog = snapshot

// Standard short-context API rates per million, USD. Long-context, priority
// and gateway rates vary. https://developers.openai.com/api/docs/pricing
const apiPricing: Record<string, ModelConfig['pricing']> = {
  'gpt-6-astra': { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
  'gpt-6-sol': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'gpt-6-luna': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  'gpt-6.1-sol': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'gpt-6.1-terra': { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
  'gpt-6.2-astra': { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
  'gpt-6.2-sol': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'gpt-6.3-astra': { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
}

// These are local protocol decisions, NOT data we accept from a public catalog.
// Subscription quotas are not free tiers. Do not copy token pricing across gateways.
function localSettings(key: ProviderPresetKey, id: string): Partial<ModelConfig> {
  switch (key) {
    case 'kimi':
    case 'glm':
      return {
        description: key === 'glm' ? 'GLM Coding Plan · 视觉编程' : 'Kimi Code · 上下文及高速权限以会员档位为准',
        pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoningEffort: key === 'glm' ? 'max' : 'high',
        // K3.1 Pro, K3.2 Flash and GLM-5.4 require thinking.
        capabilities: { effortCap: { off: 'low', medium: 'high' }, effortLevels: ['low', 'high', 'max'] },
      }
    case 'minimax':
      return {
        description: id.endsWith('-Highspeed') ? 'MiniMax 高速版 · 仅按量付费' : 'MiniMax · 多模态编程',
        reasoningEffort: 'high',
        capabilities: {
          thinkingBlock: 'adaptive', effortFormat: 'reasoning_effort', effortCap: { off: 'low' },
          reasoningSplit: false, preservedThinkingProtocol: true,
        },
      }
    case 'siliconflow':
      return {
        tier: 'cheap', reasoningEffort: 'high',
        capabilities: {
          thinkingBlock: 'enabled', effortFormat: 'reasoning_effort', preservedThinkingProtocol: true,
          effortCap: { off: 'none', medium: 'high' },
        },
      }
    case 'opencode-go':
      if (id.startsWith('deepseek-')) return { reasoningEffort: 'high' }
      return {
        // The gateway's default thinking block is specific to DeepSeek.
        capabilities: { thinkingBlock: 'none', effortCap: { off: 'low' } },
      }
    case 'mimo':
      return { pricing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }
    case 'dashscope':
      if (!id.startsWith('qwen4-')) return { tier: 'cheap' }
      return {
        reasoningEffort: 'high',
        capabilities: { thinkingBlock: 'none', effortFormat: 'reasoning_effort', effortCap: { off: 'none', medium: 'high', max: 'xhigh' } },
      }
    case 'volc':
      return id.startsWith('doubao-seed-2-2-')
        ? { reasoningEffort: 'high', capabilities: { thinkingBlock: 'none', effortFormat: 'reasoning_effort', effortCap: { off: 'none', medium: 'high' } } }
        : { tier: 'balanced' }
    case 'stepfun':
      return { reasoningEffort: 'high' }
    case 'gemini':
      return {
        reasoningEffort: id.endsWith('-carbon') ? 'medium' : 'high',
        capabilities: { effortCap: { off: id === 'gemini-helium' ? 'minimal' : 'low', max: id.endsWith('-carbon') ? 'high' : 'xhigh' } },
      }
    case 'openai':
    case 'codex':
      return {
        tier: id.endsWith('-luna') ? 'cheap' : id.endsWith('-terra') ? 'balanced' : 'strong',
        reasoningEffort: key === 'codex' ? 'low' : 'high',
        ...(key === 'openai' && apiPricing[id] ? { pricing: { ...apiPricing[id] } } : {}),
        capabilities: { effortCap: { off: 'low' } },
      }
    case 'openrouter':
      return { tier: /claude-haiku-|mistral-5-(?:flash|nano)/.test(id) ? 'cheap' : 'strong' }
    case 'grok':
      return { reasoningEffort: 'high', ...(id === 'grok-4.7' ? { pricing: { input: 2, output: 6, cacheRead: 0.5 } } : {}) }
    default:
      return {}
  }
}

/** Keep raw, case-sensitive IDs (including gateway prefixes) and never replace a local model. */
export function catalogAdditions(key: ProviderPresetKey, existing: Iterable<string>, catalog = bundledCatalog): ModelConfig[] {
  const seen = new Set(existing)
  const result: ModelConfig[] = []
  for (const row of catalog[key] ?? []) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    result.push({ ...row, tier: 'strong', ...localSettings(key, row.id) })
  }
  return result
}

/** Only for fresh presets. The preset owns its default, independent of feed ordering. */
export function withModelCatalog(presets: Record<ProviderPresetKey, ProviderPreset>, catalog = bundledCatalog): Record<ProviderPresetKey, ProviderPreset> {
  const result = { ...presets }
  for (const key of Object.keys(presets) as ProviderPresetKey[]) {
    const base = presets[key]
    const models = base.provider.models
    const added = catalogAdditions(key, models.map(m => m.id), catalog)
    if (!added.length) continue
    const preferred = added.find(m => m.id === base.defaultModelId)
    const fleet = preferred ? [preferred, ...models, ...added.filter(m => m !== preferred)] : [...models, ...added]
    result[key] = {
      ...base,
      provider: { ...base.provider, models: fleet },
    }
  }
  return result
}
