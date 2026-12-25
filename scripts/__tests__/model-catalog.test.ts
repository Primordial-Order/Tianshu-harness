import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { bundledCatalog, catalogAdditions, withModelCatalog } from '../../src/config/model-catalog.js'
import { PROVIDER_PRESETS, providerPresetKeys } from '../../src/config/provider-presets.js'
import { providerSchema } from '../../src/config/schema.js'
import { projectCatalog } from '../model-catalog-source.js'
import { planUpdate, prepareRequest } from '../sync-model-catalog.js'

const today = '2026-12-16'
function model(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, tool_call: true, release_date: '2026-12-11', limit: { context: 1_050_000, output: 128_000 },
    modalities: { input: ['text', 'image'], output: ['text'] }, ...extra,
  }
}

function fixtures() {
  const providers = ['deepseek', 'zhipuai-coding-plan', 'kimi-code-plan-cn', 'minimax', 'xiaomi-token-plan-cn', 'opencode-go', 'siliconflow-cn',
    'xiaomi', 'alibaba-cn', 'volcengine', 'longcat', 'stepfun', 'openai', 'xai', 'google', 'openrouter', 'moonshotai-cn']
  const sources: Record<string, { id: string; models: Record<string, unknown> }> = {}
  for (const id of providers) sources[id] = { id, models: { ignored: model('ignored') } }
  const add = (source: string, id: string, extra?: Record<string, unknown>) => {
    sources[source]!.models[id] = model(id, extra)
  }
  add('openai', 'gpt-6.3-astra')
  const codex = { models: [{ slug: 'gpt-6.3-astra', visibility: 'list', context_window: 272_000, input_modalities: ['text'] }] }
  return { sources, add, codex }
}

describe('catalog inputs (offline)', () => {
  it('keeps raw IDs and limits OAuth models to visible Codex ∩ API', () => {
    const { sources, add, codex } = fixtures()
    add('openai', 'gpt-6.2-sol')
    add('openai', 'gpt-6.3-astra-healthcare')
    add('openai', 'gpt-6.1-sol')
    codex.models.push({ ...codex.models[0]!, slug: 'gpt-6.2-sol', visibility: 'hide' })
    codex.models.push({ ...codex.models[0]!, slug: 'not-in-api' })
    add('kimi-code-plan-cn', 'k3.1-pro')
    add('moonshotai-cn', 'kimi-k3.1-pro')
    add('volcengine', 'doubao-seed-2-2-turbo-261215')
    add('openrouter', 'anthropic/claude-fable-5.2')
    const result = projectCatalog(sources, codex, today)
    assert.deepEqual(result.openai?.map(m => m.id), ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.3-astra'])
    assert.deepEqual(result.codex, [{ id: 'gpt-6.3-astra', contextWindow: 272_000, maxTokens: 128_000 }])
    assert.equal(result.openai?.[2]?.contextWindow, 1_050_000)
    assert.deepEqual(result.kimi?.map(m => m.id), ['k3.1-pro'])
    assert.deepEqual(result.openrouter?.map(m => m.id), ['anthropic/claude-fable-5.2'])
    assert.equal(result.volc?.length, 1)
    assert.equal(result['volc-plan'], undefined)
  })

  it('rejects inactive, future, non-tool, multimedia-output, malformed and retired entries', () => {
    const { sources, add, codex } = fixtures()
    add('google', 'gemini-4-argon', { status: 'deprecated' })
    add('google', 'gemini-4-neon', { tool_call: false })
    add('google', 'gemini-4-carbon', { modalities: { input: ['text'], output: ['text', 'image'] } })
    add('google', 'gemini-4-hydrogen', { release_date: '2026-12-17' })
    add('deepseek', 'deepseek-v4-flash')
    add('deepseek', 'deepseek-v4-flash-vision-exp')
    add('xai', 'grok-4.7', { id: 'grok-4.8' })
    add('xai', 'grok-4.9', { limit: { context: 2000, output: 4000 } })
    add('xai', 'grok-4.8', { limit: { context: 99_999_999, output: 2000 } })
    add('xai', 'grok-5.0', { limit: { context: 500000 } })
    add('xai', 'grok-5.1', { status: 'deprecated' })
    add('xai', 'grok-5.2', { release_date: '2026-11-31' })
    add('xai', 'grok-5.3/path')
    assert.deepEqual(Object.keys(projectCatalog(sources, codex, today)), ['openai', 'codex'])
  })

  it('never imports untrusted prompts, costs, endpoint or routing fields', () => {
    const { sources, add, codex } = fixtures()
    add('minimax', 'MiniMax-M4-Highspeed', { description: 'untrusted', baseUrl: 'https://invalid.invalid',
      cost: { input: 0 }, pricing: { free: true }, capabilities: { effortFormat: 'none' } })
    const rows = projectCatalog(sources, codex, today).minimax
    assert.deepEqual(rows, [{ id: 'MiniMax-M4-Highspeed', contextWindow: 1_050_000, maxTokens: 64_000, supportsVision: true }])
  })

  it('separates direct and gateway IDs and requires the reviewed gateway protocol', () => {
    const { sources, add, codex } = fixtures()
    add('xiaomi', 'mimo-v2.6-pro')
    add('opencode-go', 'mimo-v2.6-pro')
    add('opencode-go', 'qwen4-max', { provider: { npm: '@ai-sdk/anthropic' } })
    add('opencode-go', 'claude-haiku-5-5', { provider: { npm: '@ai-sdk/openai' } })
    add('opencode-go', 'step-5', { provider: { npm: '@ai-sdk/anthropic' } })
    add('google', 'gemini-helium')
    add('kimi-code-plan-cn', 'k3.2-flash')
    const results = projectCatalog(sources, codex, today)
    assert.equal(results['mimo-api'], undefined)
    assert.deepEqual(results['opencode-go']?.map(m => m.id), ['mimo-v2.6-pro'])
    assert.deepEqual(results['opencode-go-anthropic']?.map(m => m.id), ['qwen4-max'])
    assert.equal(results.gemini?.[0]?.id, 'gemini-helium')
    assert.equal(results.kimi?.[0]?.id, 'k3.2-flash')
  })

  it('fails closed on empty, missing or ambiguous sources', () => {
    const { sources, codex } = fixtures()
    assert.throws(() => projectCatalog(sources, { models: [] }, today), /Codex/)
    assert.throws(() => projectCatalog(sources, { models: [...codex.models, ...codex.models] }, today), /Duplicate/)
    delete sources.google
    assert.throws(() => projectCatalog(sources, codex, today), /google/)
    assert.throws(() => projectCatalog({}, codex, today), /deepseek/)
  })
})

describe('catalog integration', () => {
  it('returns an additive, deterministic candidate and reports drift without erasing a curated model', () => {
    const a = { id: 'grok-4.7', contextWindow: 500_000, maxTokens: 128_000 }
    const b = { ...a, id: 'grok-4.8' }
    const c = { ...a, id: 'grok-4.9' }
    const current = { grok: [a, b] }
    const incoming = { grok: [{ ...a, maxTokens: 8000 }, c] }
    const plan = planUpdate(current, incoming)
    assert.deepEqual(plan, { added: ['grok:grok-4.9'], missing: ['grok:grok-4.8'], changed: ['grok:grok-4.7'], candidate: { grok: [a, b, c] } })
    assert.deepEqual(current.grok, [a, b])
    assert.deepEqual(planUpdate(plan.candidate, incoming).candidate, plan.candidate)
  })

  it('builds valid presets without changing the source, duplicating entries or replacing explicit settings', () => {
    const source = structuredClone(PROVIDER_PRESETS)
    const before = structuredClone(source)
    const presets = withModelCatalog(source)
    assert.deepEqual(source, before)
    assert.deepEqual(withModelCatalog(presets), presets)
    for (const key of providerPresetKeys) {
      const { provider, defaultModelId } = presets[key]
      providerSchema.parse(provider)
      assert.ok(provider.models.some(m => m.id === defaultModelId), key)
      assert.equal(new Set(provider.models.map(m => m.id)).size, provider.models.length, key)
      for (const model of before[key].provider.models) assert.deepEqual(provider.models.find(m => m.id === model.id), model)
    }
    assert.deepEqual(presets.deepseek, before.deepseek)
    assert.equal(presets.kimi.provider.models[0]?.id, 'k3.1-pro')
    assert.equal(presets.glm.provider.models[0]?.id, 'glm-5.4')
    assert.equal(presets.codex.provider.models.find(m => m.id === 'gpt-6.3-astra')?.contextWindow, 272_000)
    assert.equal(presets.openai.provider.models.find(m => m.id === 'gpt-6.3-astra')?.contextWindow, 1_050_000)
    assert.equal(presets['volc-plan'], source['volc-plan'])
    assert.deepEqual(catalogAdditions('kimi', ['k3.1-pro', 'k3.1-pro-highspeed', 'k3.2-flash']), [])
  })

  it('emits only explicit, exact selections, with no credential, base URL or default switch', () => {
    const request = prepareRequest('kimi', ['k3.1-pro', 'k3.1-pro'])
    assert.deepEqual(Object.keys(request), ['providerName', 'modelsMode', 'models'])
    assert.equal(request.modelsMode, 'append')
    assert.equal(request.models.length, 1)
    assert.equal(request.models[0]?.pricing?.input, 0)
    assert.equal(request.models[0]?.pricing?.free, undefined)
    assert.equal(request.models[0]?.capabilities?.effortCap?.off, 'low')
    assert.throws(() => prepareRequest('kimi', ['k3.1-pro', 'kimi-k3.1-pro']))
    assert.throws(() => prepareRequest('minimax', ['minimax-m4']))
    assert.throws(() => prepareRequest('openai', []))
    assert.equal(prepareRequest('minimax', ['MiniMax-M4-Highspeed']).models[0]?.capabilities?.preservedThinkingProtocol, true)
    assert.deepEqual(planUpdate(bundledCatalog, bundledCatalog).added, [])
  })
})
