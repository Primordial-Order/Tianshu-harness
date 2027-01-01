/**
 * provider-presets-aiapi — AI API (aiapi.network) 聚合预设数据。
 *
 * 独立成文件：provider-presets.ts 受行数棘轮约束，沿 provider-presets-agnes.ts 先例拆出。
 * 与 OpenRouter 同型：不发 thinking block，仅透传 reasoning_effort
 * （WELL_KNOWN_DEFAULTS['aiapi-network']）。模型 ID 不带厂商前缀。
 * 上下文与最大输出取自各模型页（https://aiapi.network/models/<id>，2027-01-01）。
 */

import type { ProviderPreset } from './provider-presets.js'

export const AIAPI_PRESETS: Record<'aiapi-network', ProviderPreset> = {
  'aiapi-network': {
    key: 'aiapi-network',
    label: 'AI API (aiapi.network)',
    description: 'AI API (aiapi.network) 聚合：OpenAI 兼容端点，含 GLM 5.3 Flash、GLM 5.4、GPT-6.1 Terra 等',
    aggregator: true,
    defaultModelId: 'glm-5.3-flash',
    keyUrl: 'https://aiapi.network/keys',
    provider: {
      name: 'aiapi-network',
      apiKeyEnv: 'AIAPI_NETWORK_API_KEY',
      baseUrl: 'https://api.aiapi.network/v1',
      protocol: 'openai',
      capabilities: {},
      thinking: 'enabled',
      maxTokens: 32_768,
      models: [
        {
          id: 'glm-5.3-flash',
          description: 'GLM 5.3 Flash，1M 上下文（聚合）',
          contextWindow: 1_048_576,
          maxTokens: 32_768,
          reasoningEffort: 'high',
          tier: 'cheap',
        },
        {
          id: 'glm-5.4',
          description: 'GLM 5.4，1M 上下文（聚合）',
          contextWindow: 1_000_000,
          maxTokens: 32_768,
          reasoningEffort: 'high',
          tier: 'strong',
        },
        {
          id: 'gpt-6.1-terra',
          description: 'GPT-6.1 Terra，1M 上下文（聚合）',
          contextWindow: 1_050_000,
          maxTokens: 32_768,
          reasoningEffort: 'high',
          tier: 'balanced',
        },
      ],
      unsupported: [],
    },
  },
}
