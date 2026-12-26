import type { EndpointAccessInput } from '../config/endpoint-network-policy.js'
/**
 * Headless state machine for the in-TUI `/connect` provider setup wizard.
 *
 * Pure and side-effect free so it is fully unit-testable without a TUI runtime:
 * it only produces *view models* (what the overlay should render), *probe
 * requests* (the TUI runs the async probe and feeds the report back), and
 * *commit descriptors* (what config write to perform). The TUI layer owns
 * rendering and calls `setupProvider` / `registerProvider` on commit.
 *
 * Three paths:
 *   preset    → pick a built-in provider (URL/protocol/models auto-filled) →
 *               paste API key → credential probe (models + minimal completion)
 *               → confirm → done.
 *   custom    → base URL → API key → PROBE (models list + minimal completion)
 *               → multi-select probed models (alias-table metadata backfilled)
 *               → thinking capability → provider name → confirm → done.
 *               Multi-model; the old single-model `custom-<modelname>` mode is gone.
 *   add-model → append one model to an existing provider (no URL/key needed).
 */

import type { SetupProviderOptions } from '../config/manager.js'
import type { ModelConfig, ProviderAdvancedConfig, ProviderProtocol } from '../config/schema.js'
import { PROVIDER_PRESETS, providerPresetKeys, isProviderPresetKey, type ProviderPresetKey, type ProviderPreset } from '../config/provider-presets.js'
import { matchModelIds, type ModelMatchResult } from '../api/model-id-matcher.js'
import { aliasTableWithProbeInfos, isVisionCapableId, type ProbeReport } from '../api/provider-probe.js'
import { normalizeBaseUrl } from '../api/endpoint-map.js'
import { connectText, presetText, type ConnectLabel } from './connect-labels.js'
import type { CockpitLang } from './cockpit/labels.js'
import type { ConnectDraft, ConnectDraftCollected } from './connect-draft.js'
import { matchDescription, probeReportLines, capabilityLines, type ProbeLine } from './connect-flow-render.js'
export type { ProbeLine }

const CUSTOM_CHOICE = 'custom'
const OPENAI_COMPAT_CHOICE = 'openai-compat'
const DEFAULT_CONTEXT_WINDOW = 131_072
const DEFAULT_MAX_OUTPUT = 64_000
/** 未知模型高级步的默认最大输出（保守值，用户可按官方文档改）。 */
const DEFAULT_ADVANCED_MAX_OUTPUT = 32_768
/** Providers the wizard recommends first (project is DeepSeek-optimized). */
const RECOMMENDED_PRESETS: readonly ProviderPresetKey[] = ['deepseek']

const CONFIG_HINT = '密钥将保存到 ~/.rivet/secrets.json（0600 权限，config 只留引用，可粘贴）'

/** DIY 流程密钥步时最终 provider 名未知——密钥先暂存这个 ref，commit 时以
 *  最终名重写并清理。单实例向导，覆盖写安全。 */
export const DIY_PENDING_KEY_REF = 'diy-pending'

export type ConnectStepKind = 'choice' | 'multi-choice' | 'input' | 'form' | 'busy'

export interface ConnectChoiceOption {
  id: string
  label: string
  description?: string
  recommended?: boolean
  /** Checkbox state on multi-choice steps (space toggles). */
  checked?: boolean
}

/** One arranged row of a form step (未知模型补参等)。 */
export interface ConnectFormField {
  id: string
  label: string
  /** text = 可编辑缓冲（当前文本）；toggle = 选项标签（←→/空格切换）。 */
  kind: 'text' | 'toggle'
  value: string
  hint?: string
}

/** What the TUI overlay should render for the current step. */
export interface ConnectView {
  providerPicker?: boolean
  kind: ConnectStepKind
  title: string
  subtitle?: string
  /** e.g. "步骤 2 / 5" — shown by the DIY multi-step flow. */
  stepLabel?: string
  /** Structured multi-line report (probe checklist / error diagnosis). */
  report?: ProbeLine[]
  /** choice / multi-choice steps */
  options?: ConnectChoiceOption[]
  /** Active type-to-search query on searchable multi-choice steps (never persisted). */
  filter?: string
  /** Unfiltered option count — with `filter` set, renderer shows shown/total. */
  optionTotal?: number
  /** input step */
  masked?: boolean
  placeholder?: string
  defaultValue?: string
  /** form step — arranged editable rows. */
  fields?: ConnectFormField[]
}

/** Config mutation to perform once the wizard reaches a terminal state. */
export type ConnectCommit =
  | {
      mode: 'preset'
      setup: SetupProviderOptions
      /** OAuth 型预设（codex）：配置已写盘但需 /login 完成浏览器授权才能对话——
       *  connectExec 据此跳过即时热切换并改指引登录（而不是「直接开始对话」）。 */
      needsLogin?: boolean
    }
  | {
      mode: 'custom'
      endpointNetworkPolicy?: SetupProviderOptions['endpointNetworkPolicy']
      providerName: string
      baseUrl: string
      /** Empty for local endpoints (Ollama/vLLM) that need no auth. */
      apiKey?: string
      protocol: ProviderProtocol
      /** Multi-model; partial entries are normalized by registerProvider. */
      models: Array<Partial<ModelConfig> & { id: string }>
      makeDefault: boolean
      /** Advanced knobs (timeout/retry/temperature/proxy) — pipeline ready, no UI yet. */
      advanced?: ProviderAdvancedConfig
      /** 匹配已有服务商时置 true，更新该服务商并同步默认 Key。 */
      updateExisting?: boolean
    }
  | {
      mode: 'add-model'
      providerName: string
      model: { id: string; contextWindow: number; maxTokens: number; supportsVision?: boolean }
    }

export type ConnectStepResult =
  | { kind: 'next'; view: ConnectView }
  | { kind: 'error'; message: string; view: ConnectView }
  /** Async probe request — the TUI runs probeProvider and calls applyProbe/probeFailed. */
  | { kind: 'probe'; baseUrl: string; apiKey?: string; protocol: ProviderProtocol; probeModel?: string; providerName?: string }
  | { kind: 'commit'; commit: ConnectCommit; summary: string }

type Phase =
  | 'draft'
  | 'provider'
  | 'pick-existing'
  | 'preset-billing'
  | 'preset-apikey'
  | 'preset-endpoint'
  | 'preset-probing'
  | 'probe-report'
  | 'reprobe-pick'
  | 'preset-models'
  | 'capability'
  | 'ask-default'
  | 'confirm'
  | 'advanced-settings'
  | 'advanced-request-timeout'
  | 'advanced-max-body-bytes'
  | 'advanced-max-retries'
  | 'advanced-temperature'
  | 'advanced-proxy'
  | 'diy-protocol'
  | 'diy-url'
  | 'diy-apikey'
  | 'diy-probing'
  | 'diy-probe-failed'
  | 'diy-models'
  | 'model-advanced'
  | 'diy-model'
  | 'diy-context'
  | 'diy-vision'
  | 'diy-thinking'
  | 'diy-name'

/** A provider already configured on disk, offered by the add-model branch. */
export interface ConnectProviderRef {
  name: string
  label?: string
  modelCount: number
}

/** One probed model with its matcher result and checkbox state. */
interface ProbedModel {
  rawId: string
  match: ModelMatchResult
  checked: boolean
}

/** 用户为别名表未收录（L4 unknown）模型手填的元数据（D2 高级步产物）。 */
export interface ModelOverride {
  contextWindow: number
  maxTokens: number
  /** generic = 纯文本补全；reasoning = reasoning_content 思考分块。 */
  template: 'generic' | 'reasoning'
}

interface Collected {
  presetKey?: ProviderPresetKey
  /** Billing plan id chosen at the preset-billing step (presets with billingModes). */
  billingMode?: string
  baseUrl?: string
  /** Wire protocol for the DIY/custom path (defaults to openai-compatible). */
  protocol?: ProviderProtocol
  /** Set when the entered URL was normalized (request-path tail stripped) at collection. */
  urlNormalized?: boolean
  apiKey?: string
  /** User has submitted the credential step; true also represents an intentional empty key. */
  authConfirmed?: boolean
  modelId?: string
  /** Provider name chosen at the naming step — commit happens on confirm. */
  providerName?: string
  contextWindow?: number
  supportsVision?: boolean
  /** Set when the flow is adding a model to an existing provider (3-step path). */
  existingProvider?: string
  /** Capability hints from the endpoint probe (reasoning_content etc.). */
  reasoningSplitHint?: boolean
  /** Probe failure reason, shown on the probe-failed choice step. */
  probeError?: string
  /** Full preset-path probe report — transient, drives the confirm summary. */
  probeReport?: ProbeReport
  /** True when the model list came from the probe (vs manual entry). */
  probedModels?: ProbedModel[]
  /** Thinking answer applied to models without declared thinking capabilities. */
  thinkingSplit?: boolean
  /** Answer to the "replace the current default provider?" question (C1). */
  makeDefault?: boolean
  /** Advanced knobs — data pipe only; the wizard has no UI entry for them yet. */
  advanced?: ProviderAdvancedConfig
  /** D2: hand-entered metadata for alias-table-unknown models, keyed by raw id. */
  modelOverrides?: Record<string, ModelOverride>
}

const ADD_MODEL_CHOICE = 'existing'
const DRAFT_RESUME_CHOICE = 'resume'
const DRAFT_DISCARD_CHOICE = 'discard'

/** Human label per phase, used by the draft-resume progress summary. */
const DRAFT_PHASE_LABEL: Record<string, ConnectLabel> = {
  'pick-existing': 'chooseProvider',
  'preset-billing': 'billing',
  'preset-apikey': 'apiKey',
  'preset-endpoint': 'endpoint',
  'preset-probing': 'verify',
  'probe-report': 'connection',
  'preset-models': 'model',
  'capability': 'capabilities',
  'ask-default': 'makeDefault',
  'confirm': 'save',
  'diy-protocol': 'protocol',
  'diy-url': 'address',
  'diy-apikey': 'key',
  'diy-probing': 'testEndpoint',
  'diy-probe-failed': 'testEndpoint',
  'diy-models': 'model',
  'diy-model': 'modelName',
  'diy-context': 'window',
  'diy-vision': 'vision',
  'diy-thinking': 'reasoning',
  'diy-name': 'name',
}

function presetProviderOptions(lang: CockpitLang): ConnectChoiceOption[] {
  const t = connectText(lang), en = lang === 'en'
  const rank = (k: ProviderPresetKey): number => (RECOMMENDED_PRESETS.includes(k) ? 0 : 1)
  const options: ConnectChoiceOption[] = providerPresetKeys
    .slice()
    .sort((a, b) => rank(a) - rank(b))
    .map(key => {
      const preset = PROVIDER_PRESETS[key]
      const oauth = preset.provider.auth?.type === 'oauth'
      return {
        id: key,
        label: en ? presetText(preset.label, lang) + (oauth ? ' (OAuth)' : '') : oauth ? `${preset.label}（OAuth 登录）` : preset.label,
        description: preset.keyless
          ? `${en ? 'No key required' : '免密钥'} · ${preset.provider.baseUrl}`
          : preset.billingModes && preset.billingModes.length > 0
            ? `${en ? 'Billing' : '计费模式可选'} · ${preset.billingModes.map(m => presetText(m.label, lang)).join(' / ')}`
            : preset.provider.baseUrl,
        recommended: RECOMMENDED_PRESETS.includes(key),
      }
    })
  options.push({
    id: OPENAI_COMPAT_CHOICE,
    label: t('compatible'),
    description: t('compatibleHint'),
  })
  options.push({
    id: CUSTOM_CHOICE,
    label: t('custom'),
    description: t('customHint'),
  })
  return options
}

function slugify(value: string): string {
  return value.replaceAll(/[^A-Za-z0-9._-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'model'
}

function isLikelyUrl(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value.trim())
}

/** Default provider name from the base URL host: api.example.com → example-com. */
export function suggestProviderName(baseUrl: string): string {
  try {
    const host = new URL(baseUrl).hostname
    const slug = slugify(host.replace(/^api\./, '').replace(/\./g, '-'))
    return slug || 'custom'
  } catch {
    return 'custom'
  }
}

/** Normalized restore target produced from a valid draft. */
interface RestoredState {
  phase: Exclude<Phase, 'draft'>
  collected: Collected
  /** Text to preload into the TUI input buffer (masked steps render it as •). */
  restoredInput?: string
}

export class ConnectFlow {
  private phase: Phase = 'provider'
  private readonly t: ReturnType<typeof connectText>
  private readonly collected: Collected = {}
  private pendingRestore?: RestoredState
  private draftRejectedFlag = false
  private wasDiscardedFlag = false
  private restoredInputValue?: string
  /** Type-to-search query on the models multi-choice steps — transient UI state. */
  private modelsFilter = ''
  /** D2: rawIds of checked unknown models still awaiting manual metadata. */
  private unknownQueue: string[] = []
  private unknownTotal = 0
  /** Form draft for the unknown model currently being detailed (single-step form). */
  private advancedDraft: { contextWindow: string; maxTokens: string; template: 'generic' | 'reasoning'; applyRest: boolean } = {
    contextWindow: String(DEFAULT_CONTEXT_WINDOW),
    maxTokens: String(DEFAULT_ADVANCED_MAX_OUTPUT),
    template: 'generic',
    applyRest: false,
  }
  /** Where the advanced queue exits to (preset path → capability, DIY → thinking). */
  private advancedReturnPhase: 'capability' | 'diy-thinking' = 'capability'

  constructor(
    private readonly existing: ConnectProviderRef[] = [],
    draft?: ConnectDraft,
    restoredKey?: string,
    private readonly currentDefault?: string,
    readonly lang: CockpitLang = 'zh',
  ) {
    this.t = connectText(lang)
    if (draft) {
      const restored = this.normalizeDraft(draft, restoredKey)
      if (restored) {
        this.pendingRestore = restored
        this.phase = 'draft'
      } else {
        // Structurally valid but semantically unrestorable — app clears the file.
        this.draftRejectedFlag = true
      }
    }
  }

  /** Draft parsed fine but could not be restored (stale preset, deleted provider). */
  get draftRejected(): boolean {
    return this.draftRejectedFlag
  }

  /** Input text to preload after resume (app assigns it to its input buffer). */
  get restoredInput(): string | undefined {
    return this.restoredInputValue
  }

  /** Read-once variant for the app loop: returns the preload text and clears it. */
  takeRestoredInput(): string | undefined {
    const value = this.restoredInputValue
    this.restoredInputValue = undefined
    return value
  }

  /** Still sitting on the resume/discard prompt — Esc must not touch the file. */
  draftPromptPending(): boolean {
    return this.phase === 'draft'
  }

  /** The user chose 重新开始 on the resume prompt. */
  wasDraftDiscarded(): boolean {
    return this.wasDiscardedFlag
  }

  /** 是否有值得持久化的进展（驱动 Esc 落盘）——草稿从「密钥已保存」起才算数。 */
  hasProgress(): boolean {
    if (this.phase === 'draft') return false
    const c = this.collected
    // 密钥步骤已提交才算进展；authConfirmed 同时覆盖无密钥本地端点。
    if (c.authConfirmed || c.apiKey !== undefined) return true
    if (c.existingProvider) return true // 加模型路径无密钥步，进入流程即有进展
    const key = c.presetKey
    if (key && PROVIDER_PRESETS[key]?.keyless
      && this.phase !== 'provider' && this.phase !== 'pick-existing' && this.phase !== 'preset-billing') return true
    return false
  }

  /**
   * Snapshot for disk persistence. Returns undefined when there is no real
   * progress (caller then skips the write). `pendingInput` carries text typed
   * but not yet submitted — the TUI input buffer lives outside this class.
   */
  toDraft(pendingInput?: string): ConnectDraft | undefined {
    if (!this.hasProgress()) return undefined
    const c = this.collected
    const collected: ConnectDraftCollected = {
      ...(c.presetKey ? { presetKey: c.presetKey } : {}),
      ...(c.billingMode ? { billingMode: c.billingMode } : {}),
      ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
      ...(c.protocol ? { protocol: c.protocol } : {}),
      // apiKey is deliberately absent: the draft never holds plaintext keys —
      // the app layer attaches a secrets-store keyRef before saving.
      ...(c.modelId ? { modelId: c.modelId } : {}),
      ...(c.providerName ? { providerName: c.providerName } : {}),
      ...(c.contextWindow !== undefined ? { contextWindow: c.contextWindow } : {}),
      ...(c.supportsVision !== undefined ? { supportsVision: c.supportsVision } : {}),
      ...(c.existingProvider ? { existingProvider: c.existingProvider } : {}),
      ...(c.authConfirmed !== undefined ? { authConfirmed: c.authConfirmed } : {}),
      ...(c.makeDefault !== undefined ? { makeDefault: c.makeDefault } : {}),
      ...(c.reasoningSplitHint !== undefined ? { reasoningSplitHint: c.reasoningSplitHint } : {}),
      ...(c.thinkingSplit !== undefined ? { thinkingSplit: c.thinkingSplit } : {}),
      ...(c.advanced ? { advanced: c.advanced } : {}),
      // Matcher results are NOT persisted (alias-table snapshots drift across
      // versions) — only the checkbox selection; matches recompute on resume.
      ...(c.probedModels && c.probedModels.length > 0
        ? { probedSelection: c.probedModels.map(p => ({ rawId: p.rawId, checked: p.checked })) }
        : {}),
    }
    const trimmed = pendingInput?.trim()
    // 未知模型补参子步是瞬态——草稿回落到模型选择步（勾选集已持久化，
    // 恢复后重走补参；半途填的数字不入库）。
    let phase: Phase = this.phase === 'model-advanced'
      ? (this.advancedReturnPhase === 'capability' ? 'preset-models' : 'diy-models')
      : this.phase
    // 高级设置子菜单同为瞬态——回落确认步（已存旋钮值随 collected.advanced 持久化）。
    if (phase === 'advanced-settings' || phase === 'advanced-request-timeout' || phase === 'advanced-max-body-bytes' || phase === 'advanced-max-retries' || phase === 'advanced-temperature' || phase === 'advanced-proxy') {
      phase = 'confirm'
    }
    // 换型号重探的挑选步是瞬态——回落报告步（恢复后再从报告页进入）。
    if (phase === 'reprobe-pick') phase = 'probe-report'
    return {
      version: 1,
      savedAt: Date.now(),
      phase,
      collected,
      ...(trimmed ? { pendingInput: trimmed } : {}),
    }
  }

  /**
   * What the app layer needs to persist the key via secrets-store before
   * saving a draft: the in-memory key, the natural ref name (presetKey), and
   * whether the user is mid-typing on a key step (pendingInput must then be
   * dropped — it may be a partial plaintext key).
   */
  draftSecretInfo(): { apiKey?: string; presetKey?: string; onKeyStep: boolean } {
    return {
      apiKey: this.collected.apiKey,
      presetKey: this.collected.presetKey,
      onKeyStep: this.phase === 'preset-apikey' || this.phase === 'diy-apikey',
    }
  }

  /**
   * Draft → RestoredState with a fixed downgrade chain. Restores to the exact
   * saved step whenever its prerequisites survive (step number must round-trip);
   * transient phases (probing/probe-failed) fall back to their trigger step so
   * Enter re-fires the probe; slides DOWN only when prerequisite data is
   * missing; rejects wholesale on stale presets or deleted providers.
   */
  private normalizeDraft(draft: ConnectDraft, restoredKey?: string): RestoredState | undefined {
    const c = draft.collected
    const pending = draft.pendingInput
    const base: Collected = {
      ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
      ...(c.protocol ? { protocol: c.protocol } : {}),
      ...(restoredKey ? { apiKey: restoredKey } : {}),
      ...(c.authConfirmed !== undefined ? { authConfirmed: c.authConfirmed } : {}),
      ...(c.makeDefault !== undefined ? { makeDefault: c.makeDefault } : {}),
      ...(c.reasoningSplitHint !== undefined ? { reasoningSplitHint: c.reasoningSplitHint } : {}),
      ...(c.thinkingSplit !== undefined ? { thinkingSplit: c.thinkingSplit } : {}),
      ...(c.advanced ? { advanced: c.advanced } : {}),
    }
    const rebuildProbed = (): ProbedModel[] | undefined => {
      if (!c.probedSelection || c.probedSelection.length === 0) return undefined
      const matches = matchModelIds(c.probedSelection.map(s => s.rawId), aliasTableWithProbeInfos(undefined, c.presetKey))
      return c.probedSelection.map((sel, i) => ({
        rawId: sel.rawId,
        // matchModelIds maps input 1:1 — index i is always present.
        match: matches[i]!,
        checked: sel.checked,
      }))
    }
    const existingValid = (name?: string): boolean => !!name && this.existing.some(p => p.name === name)
    const billingValid = (key: ProviderPresetKey): boolean => {
      const modes = PROVIDER_PRESETS[key].billingModes
      if (!modes || modes.length === 0) return true
      return modes.some(m => m.id === c.billingMode)
    }
    const billingSpread = (): { billingMode?: string } => (c.billingMode ? { billingMode: c.billingMode } : {})
    const baseUrlSpread = (): { baseUrl?: string } => (c.baseUrl ? { baseUrl: c.baseUrl } : {})

    switch (draft.phase) {
      case 'provider':
        return undefined
      case 'pick-existing':
        return { phase: 'pick-existing', collected: {} }
      case 'preset-billing': {
        const key = c.presetKey
        if (!key || !isProviderPresetKey(key)) return undefined
        const preset = PROVIDER_PRESETS[key]
        if (!preset || preset.provider.auth?.type === 'oauth' || !preset.billingModes) return undefined
        return { phase: 'preset-billing', collected: { presetKey: key } }
      }
      case 'preset-apikey': {
        const key = c.presetKey
        if (!key || !isProviderPresetKey(key)) return undefined
        const preset = PROVIDER_PRESETS[key]
        if (!preset || preset.provider.auth?.type === 'oauth') return undefined
        if (!billingValid(key)) return { phase: 'preset-billing', collected: { presetKey: key } }
        return { phase: 'preset-apikey', collected: { presetKey: key, ...billingSpread() }, restoredInput: pending ?? '' }
      }
      case 'preset-endpoint': {
        const key = c.presetKey
        if (!key || !isProviderPresetKey(key)) return undefined
        const preset = PROVIDER_PRESETS[key]
        if (!preset || preset.provider.auth?.type === 'oauth') return undefined
        if (!billingValid(key)) return { phase: 'preset-billing', collected: { presetKey: key } }
        return {
          phase: 'preset-endpoint',
          collected: {
            presetKey: key,
            ...billingSpread(),
            ...(restoredKey ? { apiKey: restoredKey } : {}),
            ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
          },
          restoredInput: pending ?? '',
        }
      }
      case 'preset-probing':
      case 'probe-report': {
        // Transient phases — preset path resumes at the endpoint-confirm step
        // (key already restored via keyRef; Enter re-fires the probe).
        const key = c.presetKey
        if (!key || !isProviderPresetKey(key)) {
          // DIY 探测瞬态——回地址步预填地址，重提即再探测（密钥已随 keyRef 恢复）。
          if (c.baseUrl) return { phase: 'diy-url', collected: base, restoredInput: c.baseUrl }
          return undefined
        }
        const preset = PROVIDER_PRESETS[key]
        if (!preset || preset.provider.auth?.type === 'oauth') return undefined
        if (!billingValid(key)) return { phase: 'preset-billing', collected: { presetKey: key } }
        return {
          phase: 'preset-endpoint',
          collected: {
            presetKey: key,
            ...billingSpread(),
            ...(restoredKey ? { apiKey: restoredKey } : {}),
            ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
          },
          restoredInput: '',
        }
      }
      case 'preset-models': {
        const key = c.presetKey
        if (!key || !isProviderPresetKey(key)) return undefined
        const preset = PROVIDER_PRESETS[key]
        if (!preset || preset.provider.auth?.type === 'oauth') return undefined
        if (!billingValid(key)) return { phase: 'preset-billing', collected: { presetKey: key } }
        const probed = rebuildProbed()
        if (!probed) return { phase: 'preset-apikey', collected: { presetKey: key, ...billingSpread() }, restoredInput: restoredKey ?? '' }
        return { phase: 'preset-models', collected: { presetKey: key, ...billingSpread(), ...baseUrlSpread(), ...(restoredKey ? { apiKey: restoredKey } : {}), probedModels: probed } }
      }
      case 'capability': {
        const key = c.presetKey
        if (!key || !isProviderPresetKey(key)) return undefined
        const preset = PROVIDER_PRESETS[key]
        if (!preset || preset.provider.auth?.type === 'oauth' || preset.keyless) return undefined
        if (!billingValid(key)) return { phase: 'preset-billing', collected: { presetKey: key } }
        const probed = rebuildProbed()
        if (!probed) return { phase: 'preset-apikey', collected: { presetKey: key, ...billingSpread() }, restoredInput: restoredKey ?? '' }
        return {
          phase: 'capability',
          collected: { presetKey: key, ...billingSpread(), ...baseUrlSpread(), ...(restoredKey ? { apiKey: restoredKey } : {}), probedModels: probed },
        }
      }
      case 'ask-default':
      case 'confirm': {
        // 前提数据齐全 → 精确恢复到存档步（步骤号与保存时往返一致）；
        // 缺数据才下滑：DIY 到命名/密钥步，keyless 到思考步，预设到密钥步。
        const exact = draft.phase === 'confirm' ? 'confirm' as const : 'ask-default' as const
        const key = c.presetKey
        if (key && isProviderPresetKey(key) && PROVIDER_PRESETS[key]?.keyless && c.baseUrl) {
          const probed = rebuildProbed()
          const collected: Collected = { ...base }
          if (probed) collected.probedModels = probed
          else if (c.modelId) collected.modelId = c.modelId
          if (c.thinkingSplit !== undefined) return { phase: exact, collected }
          return { phase: 'diy-thinking', collected }
        }
        if (c.baseUrl) {
          const probed = rebuildProbed()
          const hasModels = probed !== undefined || !!c.modelId
          if (!hasModels) return { phase: 'diy-apikey', collected: base, restoredInput: restoredKey ?? '' }
          const collected: Collected = { ...base }
          if (probed) collected.probedModels = probed
          else if (c.modelId) collected.modelId = c.modelId
          if (c.providerName) return { phase: exact, collected: { ...collected, providerName: c.providerName } }
          return { phase: 'diy-name', collected, restoredInput: c.providerName ?? '' }
        }
        if (!key || !isProviderPresetKey(key)) return undefined
        const preset = PROVIDER_PRESETS[key]
        if (!preset || preset.provider.auth?.type === 'oauth') return undefined
        if (!billingValid(key)) return { phase: 'preset-billing', collected: { presetKey: key } }
        const probedSel = rebuildProbed()
        const collected: Collected = { presetKey: key, ...billingSpread(), ...baseUrlSpread(), ...(restoredKey ? { apiKey: restoredKey } : {}) }
        if (probedSel) collected.probedModels = probedSel
        // 有勾选集 → 常规确认步；无模型 → 「跳过探测直接保存」的草稿，同样可确认。
        return { phase: exact, collected }
      }
      case 'diy-protocol':
        return { phase: 'diy-protocol', collected: {} }
      case 'diy-url':
        return {
          phase: 'diy-url',
          // authConfirmed distinguishes an intentional empty key from a key step
          // the user has not submitted yet; keep it so address resubmission can re-probe.
          collected: base,
          restoredInput: pending ?? c.baseUrl ?? '',
        }
      case 'diy-apikey': {
        if (!c.baseUrl) return undefined
        return { phase: 'diy-apikey', collected: base, restoredInput: pending ?? restoredKey ?? '' }
      }
      case 'diy-probing':
      case 'diy-probe-failed': {
        // 探测瞬态——回地址步预填地址；重提地址直接再探测，密钥不必重输。
        if (!c.baseUrl) return undefined
        return { phase: 'diy-url', collected: base, restoredInput: c.baseUrl }
      }
      case 'diy-models': {
        if (!c.baseUrl) return undefined
        const probed = rebuildProbed()
        if (!probed) return { phase: 'diy-apikey', collected: base, restoredInput: restoredKey ?? '' }
        return { phase: 'diy-models', collected: { ...base, probedModels: probed } }
      }
      case 'diy-model': {
        if (c.existingProvider) {
          if (!existingValid(c.existingProvider)) return undefined
          return {
            phase: 'diy-model',
            collected: { existingProvider: c.existingProvider },
            restoredInput: pending ?? c.modelId ?? '',
          }
        }
        if (!c.baseUrl) return undefined
        return { phase: 'diy-model', collected: base, restoredInput: pending ?? c.modelId ?? '' }
      }
      case 'diy-context': {
        if (!existingValid(c.existingProvider) || !c.modelId) return undefined
        return {
          phase: 'diy-context',
          collected: { existingProvider: c.existingProvider, modelId: c.modelId },
          restoredInput: pending ?? '',
        }
      }
      case 'diy-vision': {
        if (!existingValid(c.existingProvider) || !c.modelId || c.contextWindow === undefined) return undefined
        return {
          phase: 'diy-vision',
          collected: { existingProvider: c.existingProvider, modelId: c.modelId, contextWindow: c.contextWindow },
        }
      }
      case 'diy-thinking':
      case 'diy-name': {
        // Downgrade chain: name → thinking → (models ∥ manual model) → apikey.
        const probed = rebuildProbed()
        const hasModels = probed !== undefined || !!c.modelId
        if (c.baseUrl) {
          const collected: Collected = { ...base }
          if (probed) collected.probedModels = probed
          else if (c.modelId) collected.modelId = c.modelId
          if (draft.phase === 'diy-name' && hasModels && c.thinkingSplit !== undefined) {
            return { phase: 'diy-name', collected }
          }
          if (hasModels) return { phase: 'diy-thinking', collected }
          return { phase: 'diy-apikey', collected: base, restoredInput: restoredKey ?? '' }
        }
        return undefined
      }
      default:
        return undefined
    }
  }

  /** n 是全路径编号（diy 9 步：协议 > 地址 > 密钥 > 探测 > 报告 > 模型 > 思考 > 命名 > 确认）；加模型路径少 url/apikey 两步，显示 n-1 / 3。 */
  private diyStepLabel(n: number): string {
    const step = this.lang === 'en' ? 'Step' : '步骤'
    return this.collected.existingProvider ? `${step} ${n - 1} / 3` : `${step} ${n} / 9`
  }

  /** preset 路径编号。n 取 6 步骨架的序号；带计费模式步的 preset 整体后移一位（共 7 步）。 */
  private presetStepLabel(n: number): string {
    const key = this.collected.presetKey
    const hasBilling = !!key && (PROVIDER_PRESETS[key].billingModes?.length ?? 0) > 0
    const step = this.lang === 'en' ? 'Step' : '步骤'
    return hasBilling ? `${step} ${n + 1} / 7` : `${step} ${n} / 6`
  }

  /** 未知模型高级子步沿用模型选择步的编号——总步数不因补参而变。 */
  private advancedStepLabel(): string {
    const key = this.collected.presetKey
    const presetPath = !!key && !PROVIDER_PRESETS[key].keyless && !this.collected.providerName
    return presetPath ? this.presetStepLabel(4) : this.diyStepLabel(6)
  }

  /** 高级设置子菜单沿用确认步编号——可选入口不占主流程步数（OPT-003）。 */
  private confirmStepLabel(): string {
    const key = this.collected.presetKey
    const isPresetPath = !!key && !PROVIDER_PRESETS[key].keyless && !this.collected.providerName
    return isPresetPath ? this.presetStepLabel(6) : this.diyStepLabel(9)
  }

  /** 写/清单个高级旋钮；undefined = 删除该键（恢复内置默认），全空则整体回落 undefined。 */
  private applyAdvancedKnob<K extends keyof ProviderAdvancedConfig>(key: K, value: ProviderAdvancedConfig[K] | undefined): void {
    const adv = this.collected.advanced ?? {}
    if (value === undefined) delete adv[key]
    else adv[key] = value
    this.collected.advanced = Object.keys(adv).length > 0 ? adv : undefined
  }

  /** 所选计费模式对应的官方地址；无计费步时退回 preset 默认地址。 */
  private presetBaseUrl(): string {
    const preset = PROVIDER_PRESETS[this.collected.presetKey!]
    const mode = preset.billingModes?.find(m => m.id === this.collected.billingMode)
    return mode?.baseUrl ?? preset.provider.baseUrl
  }

  /** The provider name this walk will commit (preset key, or the DIY naming answer). */
  private targetProviderName(): string | undefined {
    return this.collected.presetKey ?? this.collected.providerName
  }

  /** C1: 只有已存在「另一个」默认服务商时才问是否替换；首个服务商静默设默认。 */
  private needsDefaultAsk(): boolean {
    const target = this.targetProviderName()
    return !!this.currentDefault && !!target && this.currentDefault !== target
  }

  /** Forward transition into the confirm gate — via the default question when it applies. */
  private gotoConfirm(): void {
    this.phase = this.needsDefaultAsk() && this.collected.makeDefault === undefined
      ? 'ask-default'
      : 'confirm'
  }

  /** The view for the current step. */
  view(): ConnectView {
    const en = this.lang === 'en'
    const configHint = en ? 'Paste your key. Saved separately (0600). The config holds a reference.' : CONFIG_HINT
    switch (this.phase) {
      case 'draft': {
        const r = this.pendingRestore
        const step = r && DRAFT_PHASE_LABEL[r.phase]
        const label = step ? this.t(step) : r?.phase ?? this.t('progress')
        const preset = r?.collected.presetKey && PROVIDER_PRESETS[r.collected.presetKey]
        const detail = r
          ? (r.collected.baseUrl
            ?? (preset ? presetText(preset.label, this.lang) : undefined)
            ?? r.collected.existingProvider
            ?? '')
          : ''
        return {
          kind: 'choice',
          title: this.t('resumeTitle'),
          subtitle: en ? `Resume at ${label}${detail ? ` (${detail})` : ''}` : `上次进行到：${label}${detail ? `（${detail}）` : ''}`,
          options: [
            { id: DRAFT_RESUME_CHOICE, label: this.t('resume'), recommended: true },
            { id: DRAFT_DISCARD_CHOICE, label: this.t('restart'), description: this.t('discard') },
          ],
        }
      }
      case 'provider': {
        const options = presetProviderOptions(this.lang)
        if (this.existing.length > 0) {
          options.push({
            id: ADD_MODEL_CHOICE,
            label: this.t('addModel'),
            description: this.t('addModelHint'),
          })
        }
        return {
          kind: 'choice',
          providerPicker: true,
          title: this.t('connect'),
          subtitle: this.t('pickHint'),
          options,
        }
      }
      case 'pick-existing':
        return {
          kind: 'choice',
          title: this.t('whichProvider'),
          subtitle: this.t('whichProviderHint'),
          options: this.existing.map(p => ({
            id: p.name,
            label: p.label ?? p.name,
            description: en ? `${p.modelCount} ${p.modelCount === 1 ? 'model' : 'models'}` : `${p.modelCount} 个模型`,
          })),
        }
      case 'preset-billing': {
        const preset = PROVIDER_PRESETS[this.collected.presetKey!]
        return {
          kind: 'choice',
          title: en ? `Choose a billing plan for ${presetText(preset.label, this.lang)}` : `选择 ${preset.label} 的计费模式`,
          subtitle: this.t('billingHint'),
          stepLabel: this.presetStepLabel(1),
          options: (preset.billingModes ?? []).map((m, i) => ({
            id: m.id,
            label: presetText(m.label, this.lang),
            description: m.description ? presetText(m.description, this.lang) : m.baseUrl,
            recommended: i === 0,
          })),
        }
      }
      case 'preset-apikey': {
        const preset = PROVIDER_PRESETS[this.collected.presetKey!]
        return {
          kind: 'input',
          title: en ? `Enter your ${presetText(preset.label, this.lang)} API key` : `输入 ${preset.label} 的 API 密钥`,
          subtitle: configHint,
          stepLabel: this.presetStepLabel(2),
          masked: true,
        }
      }
      case 'preset-endpoint': {
        const preset = PROVIDER_PRESETS[this.collected.presetKey!]
        const url = this.collected.baseUrl ?? this.presetBaseUrl()
        const hasPlaceholder = url.includes('{')
        return {
          kind: 'input',
          title: en ? `Confirm the ${presetText(preset.label, this.lang)} endpoint` : `确认 ${preset.label} 的服务地址`,
          subtitle: hasPlaceholder
            ? this.t('workspaceHint')
            : en ? `Confirm or edit the default ${preset.provider.protocol ?? 'openai'} endpoint.` : `已按官方地址预填（${preset.provider.protocol ?? 'openai'} 协议），回车确认或直接修改`,
          stepLabel: this.presetStepLabel(2),
          placeholder: url,
          defaultValue: url,
        }
      }
      case 'preset-probing':
        return {
          kind: 'busy',
          title: this.t('checking'),
          subtitle: this.t('checkingHint'),
          stepLabel: this.presetStepLabel(3),
        }
      case 'probe-report': {
        const preset = this.collected.presetKey ? PROVIDER_PRESETS[this.collected.presetKey] : undefined
        const isPresetPath = !!preset && !preset.keyless
        const keylessPreset = !!preset && preset.keyless
        const report = this.collected.probeReport
        const usable = !!report && (report.modelsOk || report.completionOk)
        const afterModels = (this.collected.probedModels?.length ?? 0) > 0
        const options: ConnectChoiceOption[] = []
        if (usable) {
          options.push({
            id: 'continue',
            label: isPresetPath ? (afterModels ? this.t('review') : this.t('pickModels')) : this.t('next'),
            recommended: true,
          })
        }
        if (isPresetPath) {
          if (!usable) options.push({ id: 'rekey', label: this.t('rekey'), recommended: true })
          else options.push({ id: 'rekey', label: this.t('rekey') })
          options.push({ id: 'edit-url', label: this.t('editEndpoint'), description: this.presetBaseUrl() })
          if (!usable) options.push({ id: 'save-anyway', label: this.t('saveAnyway'), description: this.t('saveAnywayHint') })
        } else if (keylessPreset) {
          options.push({ id: 'edit-url', label: this.t('editEndpoint'), description: this.presetBaseUrl(), ...(!usable ? { recommended: true } : {}) })
        } else {
          options.push({ id: 'rekey', label: this.t('rekey') })
        }
        // 补全失败但拉到了模型列表 → 换一个型号重探（聚合站常见：建议型号没收录）。
        if (report && !report.completionOk && report.models.length > 0) {
          options.push({
            id: 'reprobe-pick', label: this.t('retry'),
            description: en ? `Choose another of the ${report.models.length} detected models.` : `从探测到的 ${report.models.length} 个型号里另选一个再试`,
          })
        }
        const endpoint = preset
          ? `${presetText(preset.label, this.lang)} · ${this.collected.baseUrl ?? this.presetBaseUrl()}`
          : this.collected.baseUrl ?? ''
        return {
          kind: 'choice',
          title: usable ? this.t('passed') : this.t('failed'),
          subtitle: endpoint + (this.collected.urlNormalized ? this.t('normalized') : ''),
          stepLabel: isPresetPath ? this.presetStepLabel(3) : this.diyStepLabel(5),
          report: report ? probeReportLines(report, this.lang) : undefined,
          options,
        }
      }
      case 'reprobe-pick': {
        // 换模型重探：从已拉取的型号里挑一个再试。别名表认识的识图/多模态档
        // 排在最前——聚合站命名杂，视觉探测尤其需要用户选对型号。
        const models = this.collected.probeReport?.models ?? []
        const sorted = models.slice().sort((a, b) => Number(isVisionCapableId(b)) - Number(isVisionCapableId(a)))
        const firstVisionIdx = sorted.findIndex(id => isVisionCapableId(id))
        const preset = this.collected.presetKey ? PROVIDER_PRESETS[this.collected.presetKey] : undefined
        const isPresetPath = !!preset && !preset.keyless
        return {
          kind: 'choice',
          title: this.t('pickRetry'),
          subtitle: this.t('pickRetryHint'),
          stepLabel: isPresetPath ? this.presetStepLabel(3) : this.diyStepLabel(5),
          options: sorted.map((id, i) => ({
            id,
            label: id,
            description: isVisionCapableId(id) ? this.t('visionKnown') : undefined,
            ...(i === firstVisionIdx ? { recommended: true } : {}),
          })),
        }
      }
      case 'preset-models': {
        const probed = this.collected.probedModels ?? []
        const preset = PROVIDER_PRESETS[this.collected.presetKey!]
        const templateIds = new Set((preset.provider.models ?? []).map(m => m.id))
        return {
          kind: 'multi-choice',
          title: this.t('chooseModels'),
          subtitle: preset.aggregator
            ? this.t('aggregatorHint')
            : this.t('modelsHint'),
          stepLabel: this.presetStepLabel(4),
          options: this.filteredModelIndexes(probed).map(i => ({
            id: String(i),
            label: probed[i]!.rawId,
            description: `${templateIds.has(probed[i]!.rawId) ? this.t('preset') : this.t('detected')} · ${matchDescription(probed[i]!.match, this.lang)}`,
            checked: probed[i]!.checked,
          })),
          filter: this.modelsFilter,
          optionTotal: probed.length,
        }
      }
      case 'capability': {
        const preset = PROVIDER_PRESETS[this.collected.presetKey!]
        const picked = this.collected.probedModels ?? []
        const names = picked.map(p => p.rawId).slice(0, 3).join(en ? ', ' : '、') || preset.defaultModelId
        return {
          kind: 'choice',
          title: this.t('capabilities'),
          subtitle: `${presetText(preset.label, this.lang)} · ${names}`,
          stepLabel: this.presetStepLabel(5),
          report: this.collected.probeReport
            ? capabilityLines(this.collected.probeReport, picked, preset, this.lang)
            : undefined,
          options: [
            { id: 'continue', label: this.t('review'), recommended: true },
            { id: 'back', label: this.t('backToModels') },
          ],
        }
      }
      case 'ask-default': {
        const presetPath = !!this.collected.presetKey && !PROVIDER_PRESETS[this.collected.presetKey].keyless
        const target = this.targetProviderName() ?? this.t('newProvider')
        return {
          kind: 'choice',
          title: this.t('defaultPrompt'),
          subtitle: en ? `Current default · ${this.currentDefault}. Switch later with /model.` : `当前默认是 ${this.currentDefault}——保存后可随时用 /model 切换`,
          stepLabel: presetPath ? this.presetStepLabel(6) : this.diyStepLabel(9),
          options: [
            { id: 'yes', label: en ? `Use ${target} by default` : `是，以后默认用 ${target}`, recommended: true },
            { id: 'no', label: en ? `Keep ${this.currentDefault} as the default` : `否，只添加，默认仍是 ${this.currentDefault}` },
            { id: 'back', label: this.t('back') },
          ],
        }
      }
      case 'confirm': {
        return {
          kind: 'choice',
          title: this.t('reviewTitle'),
          subtitle: this.confirmSummary(),
          stepLabel: this.confirmStepLabel(),
          options: [
            { id: 'save', label: this.t('saveNow'), recommended: true },
            { id: 'advanced', label: this.t('advancedMore'), description: this.t('advancedHint') },
            { id: 'back', label: this.t('back') },
          ],
        }
      }
      case 'advanced-settings': {
        const adv = this.collected.advanced ?? {}
        return {
          kind: 'choice',
          title: this.t('advanced'),
          subtitle: this.t('advancedHelp'),
          stepLabel: this.confirmStepLabel(),
          options: [
            { id: 'requestTimeoutMs', label: this.t('timeout'), description: adv.requestTimeoutMs !== undefined ? `${adv.requestTimeoutMs} ms` : this.t('timeoutDefault') },
            { id: 'maxBodyBytes', label: this.t('bodyLimit'), description: adv.maxBodyBytes === undefined
              ? this.t('unlimited') : `${adv.maxBodyBytes} ${en ? 'bytes' : '字节'}` },
            { id: 'maxRetries', label: this.t('retries'), description: adv.maxRetries === undefined
              ? this.t('retriesDefault') : String(adv.maxRetries) + (en ? '' : ' 次') },
            { id: 'temperature', label: this.t('temperature'), description: adv.temperature !== undefined ? String(adv.temperature) : this.t('temperatureDefault') },
            { id: 'proxy', label: this.t('proxy'), description: adv.proxy ?? this.t('proxyDefault') },
            { id: 'done', label: this.t('done'), recommended: true },
          ],
        }
      }
      case 'advanced-request-timeout':
        return {
          kind: 'input',
          title: this.t('editTimeout'),
          subtitle: this.t('timeoutHelp'),
          stepLabel: this.confirmStepLabel(),
          placeholder: this.t('timeoutExample'),
        }
      case 'advanced-max-body-bytes':
        return {
          kind: 'input',
          title: this.t('editBody'),
          subtitle: this.t('bodyHelp'),
          stepLabel: this.confirmStepLabel(),
          placeholder: this.t('bodyExample'),
        }
      case 'advanced-max-retries':
        return {
          kind: 'input',
          title: this.t('editRetries'),
          subtitle: this.t('retryHelp'),
          stepLabel: this.confirmStepLabel(),
          placeholder: '0–20',
        }
      case 'advanced-temperature':
        return {
          kind: 'input',
          title: this.t('editTemp'),
          subtitle: this.t('tempHelp'),
          stepLabel: this.confirmStepLabel(),
          placeholder: '0–2',
        }
      case 'advanced-proxy':
        return {
          kind: 'input',
          title: this.t('editProxy'),
          subtitle: this.t('proxyHelp'),
          stepLabel: this.confirmStepLabel(),
          placeholder: 'http://127.0.0.1:7890',
        }
      case 'diy-protocol':
        return {
          kind: 'choice',
          title: this.t('chooseProtocol'),
          subtitle: this.t('chooseProtocolHelp'),
          stepLabel: this.diyStepLabel(1),
          options: [
            { id: 'openai', label: this.t('openai'), recommended: true },
            { id: 'anthropic', label: this.t('anthropic') },
            { id: 'openai-responses', label: en ? 'OpenAI Responses (/v1/responses)' : 'OpenAI Responses（/v1/responses）' },
            { id: 'gemini', label: en ? 'Google Gemini (/v1beta)' : 'Google Gemini（/v1beta）' },
          ],
        }
      case 'diy-url':
        return {
          kind: 'input',
          title: this.t('baseURL'),
          subtitle: this.collected.protocol === 'anthropic'
            ? this.t('anthropicURL')
            : this.collected.protocol === 'openai-responses'
              ? this.t('responsesURL')
              : this.collected.protocol === 'gemini'
                ? this.t('geminiURL')
                : this.t('openaiURL'),
          stepLabel: this.diyStepLabel(2),
          placeholder: this.collected.protocol === 'gemini' ? 'https://generativelanguage.googleapis.com/v1beta' : 'https://',
        }
      case 'diy-apikey':
        return {
          kind: 'input',
          title: this.t('key'),
          subtitle: en ? `Local endpoint? Press Enter to skip the key. ${configHint}` : `${configHint}；本地端点（Ollama/vLLM）可直接回车跳过`,
          stepLabel: this.diyStepLabel(3),
          masked: true,
        }
      case 'diy-probing':
        return {
          kind: 'busy',
          title: this.t('probing'),
          subtitle: this.t('probeHint'),
          stepLabel: this.diyStepLabel(4),
        }
      case 'diy-probe-failed':
        return {
          kind: 'choice',
          title: this.t('probeFailed'),
          subtitle: this.collected.probeError ?? this.t('noModels'),
          stepLabel: this.diyStepLabel(4),
          options: [
            ...(/endpoint_(private_network_denied|dns_unverified)/.test(this.collected.probeError ?? '') ? [
              { id: 'allow-private', label: this.t('allowLocal'), description: this.collected.baseUrl },
              { id: 'trust-proxy', label: this.t('trustDNS'), description: this.t('trustHint') },
            ] : []),
            { id: 'manual', label: this.t('manual'), description: this.t('manualHint') },
            { id: 'back', label: this.t('editURL'), description: this.t('editURLHint') },
          ],
        }
      case 'diy-models': {
        const probed = this.collected.probedModels ?? []
        return {
          kind: 'multi-choice',
          title: this.t('chooseModels'),
          subtitle: this.t('foundHint'),
          stepLabel: this.diyStepLabel(6),
          options: this.filteredModelIndexes(probed).map(i => ({
            id: String(i),
            label: probed[i]!.rawId,
            description: matchDescription(probed[i]!.match, this.lang),
            checked: probed[i]!.checked,
          })),
          filter: this.modelsFilter,
          optionTotal: probed.length,
        }
      }
      case 'model-advanced': {
        const rawId = this.unknownQueue[0] ?? ''
        const idx = this.unknownTotal - this.unknownQueue.length + 1
        const rest = this.unknownQueue.length - 1
        const queued = (this.collected.probedModels ?? []).find(p => p.rawId === rawId)
        const partialKnown = queued?.match.entry !== undefined
        const d = this.advancedDraft
        const fields: ConnectFormField[] = [
          {
            id: 'contextWindow', kind: 'text', label: this.t('context'), value: d.contextWindow,
            hint: en ? `Check the provider docs. Default ${DEFAULT_CONTEXT_WINDOW}` : `官方文档的真实值；回车用默认 ${DEFAULT_CONTEXT_WINDOW}`,
          },
          {
            id: 'maxTokens', kind: 'text', label: this.t('maxOutput'), value: d.maxTokens,
            hint: en ? `Must fit the context window. Default ${DEFAULT_ADVANCED_MAX_OUTPUT}` : `单次输出上限，不得超过窗口；默认 ${DEFAULT_ADVANCED_MAX_OUTPUT}`,
          },
          {
            id: 'template',
            kind: 'toggle',
            label: this.t('template'),
            value: d.template === 'generic' ? this.t('textProfile') : this.t('reasonProfile'),
            hint: this.t('profileHint'),
          },
        ]
        if (rest > 0) {
          fields.push({
            id: 'applyRest',
            kind: 'toggle',
            label: en ? `Apply to ${rest} other unknown models` : `套用到其余 ${rest} 个未知模型`,
            value: d.applyRest ? this.t('yes') : this.t('no'),
          })
        }
        return {
          kind: 'form',
          title: this.t('details'),
          subtitle: en
            ? `${rawId} (${idx}/${this.unknownTotal}) · ${partialKnown ? 'Review prefilled details' : 'Enter the model details'} and press Enter.`
            : partialKnown
              ? `${rawId}（${idx}/${this.unknownTotal}）官方规格不完整——已预填已知项，核对后 Enter 确认`
              : `${rawId}（${idx}/${this.unknownTotal}）不在别名表——↑↓ 选字段，数字可直接编辑，Enter 确认`,
          stepLabel: this.advancedStepLabel(),
          fields,
        }
      }
      case 'diy-model':
        return {
          kind: 'input',
          title: this.t('modelId'),
          subtitle: this.collected.existingProvider
            ? this.t('idExample')
            : this.t('idManual'),
          stepLabel: this.diyStepLabel(this.collected.existingProvider ? 2 : 6),
        }
      case 'diy-context':
        return {
          kind: 'input',
          title: this.t('windowTitle'),
          // 上下文窗口驱动自动压缩阈值 —— 必须照模型服务商官方 API 的真实值填。
          // 填小了会过早压缩(丢上下文、碎缓存);填大了会撞 API 上限来不及自救。
          subtitle: this.t('windowHelp'),
          stepLabel: this.diyStepLabel(3),
          placeholder: String(DEFAULT_CONTEXT_WINDOW),
          defaultValue: String(DEFAULT_CONTEXT_WINDOW),
        }
      case 'diy-vision':
        return {
          kind: 'choice',
          title: this.t('visionPrompt'),
          subtitle: this.t('visionHelp'),
          stepLabel: this.diyStepLabel(4),
          options: [
            { id: 'no', label: this.t('textOnly') },
            { id: 'yes', label: this.t('images') },
          ],
        }
      case 'diy-thinking': {
        const split = this.collected.reasoningSplitHint === true
        return {
          kind: 'choice',
          title: this.t('thinkingPrompt'),
          subtitle: split
            ? this.t('splitHint')
            : this.t('thinkingHint'),
          stepLabel: this.diyStepLabel(7),
          options: [
            { id: 'none', label: this.t('plain'), recommended: !split },
            { id: 'split', label: this.t('split'), recommended: split },
          ],
        }
      }
      case 'diy-name': {
        const suggested = suggestProviderName(this.collected.baseUrl ?? '')
        const isExisting = this.existing.some(p => p.name === suggested)
        return {
          kind: 'input',
          title: this.t('providerName'),
          subtitle: isExisting
            ? en ? `${suggested} already exists. Keeping this name updates that provider and its default key.` : `建议名「${suggested}」已存在，继续使用将更新已有服务商并同步默认 Key；也可另起新名`
            : this.t('providerNameHint'),
          stepLabel: this.diyStepLabel(8),
          placeholder: suggested,
          defaultValue: suggested,
        }
      }
    }
  }

  /** Space on multi-choice steps: toggle a checkbox. */
  toggle(id: string): ConnectStepResult {
    if (this.phase !== 'diy-models' && this.phase !== 'preset-models') {
      return { kind: 'error', message: this.t('cannotToggle'), view: this.view() }
    }
    const probed = this.collected.probedModels ?? []
    const index = Number.parseInt(id, 10)
    if (!Number.isInteger(index) || index < 0 || index >= probed.length) {
      return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
    }
    probed[index]!.checked = !probed[index]!.checked
    return { kind: 'next', view: this.view() }
  }

  /** Enter on multi-choice steps: confirm the current checkbox selection. */
  confirm(): ConnectStepResult {
    if (this.phase !== 'diy-models' && this.phase !== 'preset-models') {
      return { kind: 'error', message: this.t('cannotConfirm'), view: this.view() }
    }
    const picked = (this.collected.probedModels ?? []).filter(p => p.checked)
    if (picked.length === 0) {
      return { kind: 'error', message: this.t('noSelection'), view: this.view() }
    }
    this.collected.probedModels = picked
    this.modelsFilter = ''
    this.advancedReturnPhase = this.phase === 'preset-models' ? 'capability' : 'diy-thinking'
    // D2：元数据不全的勾选模型 → 逐个进补参步。完全未知（L4）要填全部；
    // 命中别名表/知识库但缺 contextWindow 或 maxTokens 的（官网未公布等）
    // 预填已知项、只补缺失项。
    const needsInput = picked.filter(p => {
      const m = p.match.entry?.metadata
      return !m || m.contextWindow === undefined || m.maxTokens === undefined
    }).map(p => p.rawId)
    if (needsInput.length > 0) {
      this.unknownQueue = needsInput
      this.unknownTotal = needsInput.length
      this.prepareAdvancedDraft(needsInput[0]!)
      this.phase = 'model-advanced'
    } else {
      this.phase = this.advancedReturnPhase
    }
    return { kind: 'next', view: this.view() }
  }

  private onModelsMultiChoice(): boolean {
    return this.phase === 'diy-models' || this.phase === 'preset-models'
  }

  /** Indexes into probedModels that match the search filter (all when empty). */
  private filteredModelIndexes(probed: ProbedModel[]): number[] {
    const query = this.modelsFilter.trim().toLowerCase()
    const indexes = probed.map((_, i) => i)
    if (!query) return indexes
    return indexes.filter(i => probed[i]!.rawId.toLowerCase().includes(query))
  }

  /** Type-to-search on the models steps; the query is transient UI state. */
  typeModelFilter(char: string): void {
    if (this.onModelsMultiChoice()) this.modelsFilter += char
  }

  backspaceModelFilter(): void {
    if (this.onModelsMultiChoice()) this.modelsFilter = this.modelsFilter.slice(0, -1)
  }

  clearModelFilter(): void {
    if (this.onModelsMultiChoice()) this.modelsFilter = ''
  }

  // ── 未知模型补参单步表单 ──────────────────────────────────────

  /** 进入某个模型的补参表单：已知元数据预填，缺失项落默认值。 */
  private prepareAdvancedDraft(rawId: string): void {
    const meta = (this.collected.probedModels ?? []).find(p => p.rawId === rawId)?.match.entry?.metadata
    this.advancedDraft = {
      contextWindow: String(meta?.contextWindow ?? DEFAULT_CONTEXT_WINDOW),
      maxTokens: String(meta?.maxTokens ?? DEFAULT_ADVANCED_MAX_OUTPUT),
      template: meta?.capabilities?.reasoningSplit ? 'reasoning' : 'generic',
      applyRest: false,
    }
  }

  /** App 每次增删键回写整段字段文本（缓冲真源在 flow，app 只持光标位置）。 */
  editAdvancedField(fieldId: string, value: string): void {
    if (this.phase !== 'model-advanced') return
    if (fieldId === 'contextWindow') this.advancedDraft.contextWindow = value
    else if (fieldId === 'maxTokens') this.advancedDraft.maxTokens = value
  }

  /** toggle 字段切换：能力模板 generic↔reasoning；套用其余 是↔否。 */
  toggleAdvancedField(fieldId: string): void {
    if (this.phase !== 'model-advanced') return
    if (fieldId === 'template') {
      this.advancedDraft.template = this.advancedDraft.template === 'generic' ? 'reasoning' : 'generic'
    } else if (fieldId === 'applyRest') {
      this.advancedDraft.applyRest = !this.advancedDraft.applyRest
    }
  }

  /** Enter：校验两个数字并把本个模型的补参落进 modelOverrides，队列推进。 */
  submitAdvancedForm(): ConnectStepResult {
    if (this.phase !== 'model-advanced') {
      return { kind: 'error', message: this.t('notForm'), view: this.view() }
    }
    const d = this.advancedDraft
    const contextWindow = d.contextWindow.trim().length === 0 ? DEFAULT_CONTEXT_WINDOW : Number.parseInt(d.contextWindow, 10)
    if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
      return { kind: 'error', message: this.t('badWindow'), view: this.view() }
    }
    const maxTokens = d.maxTokens.trim().length === 0 ? DEFAULT_ADVANCED_MAX_OUTPUT : Number.parseInt(d.maxTokens, 10)
    if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
      return { kind: 'error', message: this.t('badLimit'), view: this.view() }
    }
    if (maxTokens > contextWindow) {
      return { kind: 'error', message: this.lang === 'en' ? `Output cannot exceed the context window (${contextWindow}).` : `最大输出不能超过上下文窗口（${contextWindow}）。`, view: this.view() }
    }
    const override: ModelOverride = { contextWindow, maxTokens, template: d.template }
    const overrides = this.collected.modelOverrides ?? {}
    overrides[this.unknownQueue.shift()!] = override
    if (d.applyRest) {
      for (const rawId of this.unknownQueue) overrides[rawId] = override
      this.unknownQueue = []
    }
    this.collected.modelOverrides = overrides
    this.phase = this.unknownQueue.length > 0 ? 'model-advanced' : this.advancedReturnPhase
    if (this.unknownQueue.length > 0) this.prepareAdvancedDraft(this.unknownQueue[0]!)
    return { kind: 'next', view: this.view() }
  }

  /** Esc：返回模型选择重挑——已补的元数据作废，避免与新的勾选集对不上。 */
  backFromAdvanced(): ConnectStepResult {
    if (this.phase !== 'model-advanced') {
      return { kind: 'error', message: this.t('notForm'), view: this.view() }
    }
    this.collected.modelOverrides = undefined
    this.unknownQueue = []
    this.prepareAdvancedDraft('')
    this.phase = this.advancedReturnPhase === 'capability' ? 'preset-models' : 'diy-models'
    return { kind: 'next', view: this.view() }
  }

  /** Ctrl+A: check everything (only filter matches while a filter is active);
   *  when everything targeted is already checked, uncheck it instead. */
  toggleAllModels(): ConnectStepResult {
    if (!this.onModelsMultiChoice()) {
      return { kind: 'error', message: this.t('noChoices'), view: this.view() }
    }
    const probed = this.collected.probedModels ?? []
    const targets = this.filteredModelIndexes(probed)
    if (targets.length === 0) {
      return { kind: 'error', message: this.lang === 'en' ? `No models match “${this.modelsFilter}”.` : `没有匹配「${this.modelsFilter}」的模型。`, view: this.view() }
    }
    const check = !targets.every(i => probed[i]!.checked)
    for (const i of targets) probed[i]!.checked = check
    return { kind: 'next', view: this.view() }
  }

  /**
   * Feed the async probe result back into the flow. Both paths land on the
   * probe-report step (checklist + diagnosis); from there preset continues to
   * model selection, DIY to its multi-select / manual entry. Total DIY failure
   * keeps the dedicated probe-failed step (offers 返回修改地址).
   */
  applyProbe(report: ProbeReport): ConnectStepResult {
    if (this.phase === 'preset-probing') {
      this.collected.probeReport = report
      const keyless = !!this.collected.presetKey && PROVIDER_PRESETS[this.collected.presetKey].keyless
      if (keyless) this.collected.reasoningSplitHint = report.hints.reasoningSplit === true
      if (keyless && report.models.length > 0) {
        // 免密钥 preset 没有模板模型表——与 DIY 相同，按别名表回填发现型号。
        const matches = matchModelIds(report.models, aliasTableWithProbeInfos(report.modelInfos))
        this.collected.probedModels = matches.map(match => ({
          rawId: match.rawId,
          match,
          checked: true,
        }))
      }
      // 报告永远紧跟探测（与 DIY 叙事一致）——continue 时再进模型选择。
      this.phase = 'probe-report'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase !== 'diy-probing') {
      return { kind: 'error', message: this.t('notProbing'), view: this.view() }
    }
    this.collected.probeReport = report
    this.collected.reasoningSplitHint = report.hints.reasoningSplit === true
    if (report.models.length > 0) {
      const matches = matchModelIds(report.models, aliasTableWithProbeInfos(report.modelInfos))
      this.collected.probedModels = matches.map(match => ({
        rawId: match.rawId,
        match,
        checked: true,
      }))
      this.phase = 'probe-report'
      return { kind: 'next', view: this.view() }
    }
    if (report.completionOk) {
      // Endpoint answers but exposes no /models — report first, manual entry after.
      this.phase = 'probe-report'
      return { kind: 'next', view: this.view() }
    }
    this.collected.probeError = report.errors.join('；') || this.t('requestFailed')
    this.phase = 'diy-probe-failed'
    return { kind: 'next', view: this.view() }
  }

  /** The TUI caught a network/timeout error while running the probe. */
  private networkAccess: EndpointAccessInput = {}
  private networkOrigin?: string
  private networkPreset = false
  endpointBaseUrl(): string | undefined { return this.collected.baseUrl ?? (this.collected.presetKey ? this.presetBaseUrl() : undefined) }
  endpointAccess(baseUrl: string): EndpointAccessInput { return this.networkOrigin === new URL(baseUrl).origin ? this.networkAccess : {} }

  probeFailed(message: string): ConnectStepResult {
    if (/endpoint_(private_network_denied|dns_unverified)/.test(message)) {
      this.networkPreset = this.phase === 'preset-probing'
      this.collected.probeError = message
      this.phase = 'diy-probe-failed'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase === 'preset-probing') {
      this.collected.probeReport = { models: [], modelsOk: false, completionOk: false, hints: {}, errors: [message] }
      this.phase = 'probe-report'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase !== 'diy-probing') {
      return { kind: 'error', message: this.t('notProbing'), view: this.view() }
    }
    this.collected.probeError = message
    this.phase = 'diy-probe-failed'
    return { kind: 'next', view: this.view() }
  }

  /** Advance a choice step. Invalid for input steps. */
  submitChoice(id: string): ConnectStepResult {
    if (this.phase === 'draft') {
      if (id === DRAFT_RESUME_CHOICE && this.pendingRestore) {
        this.phase = this.pendingRestore.phase
        Object.assign(this.collected, this.pendingRestore.collected)
        this.restoredInputValue = this.pendingRestore.restoredInput
        this.pendingRestore = undefined
        return { kind: 'next', view: this.view() }
      }
      if (id === DRAFT_DISCARD_CHOICE) {
        this.phase = 'provider'
        this.pendingRestore = undefined
        this.wasDiscardedFlag = true
        return { kind: 'next', view: this.view() }
      }
      return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
    }
    if (this.phase === 'diy-protocol') {
      if (id !== 'openai' && id !== 'anthropic' && id !== 'openai-responses' && id !== 'gemini') {
        return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
      }
      this.collected.protocol = id
      this.phase = 'diy-url'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase === 'diy-vision') {
      this.collected.supportsVision = id === 'yes'
      if (this.collected.existingProvider) {
        // 加模型路径到此结束——provider 已存在，无需 API Key。
        const providerName = this.collected.existingProvider
        const modelId = this.collected.modelId!
        const contextWindow = this.collected.contextWindow ?? DEFAULT_CONTEXT_WINDOW
        return {
          kind: 'commit',
          commit: {
            mode: 'add-model',
            providerName,
            model: {
              id: modelId,
              contextWindow,
              maxTokens: Math.min(DEFAULT_MAX_OUTPUT, contextWindow),
              ...(this.collected.supportsVision ? { supportsVision: true } : {}),
            },
          },
          summary: this.lang === 'en' ? `Added ${modelId} to ${providerName}` : `已为 ${providerName} 添加模型 ${modelId}`,
        }
      }
      this.phase = 'diy-apikey'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase === 'diy-thinking') {
      if (id !== 'none' && id !== 'split') {
        return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
      }
      this.collected.thinkingSplit = id === 'split'
      // 免密钥 preset（本地 Ollama）：presetKey 即服务商名，跳过命名步直接进确认。
      if (this.collected.presetKey && PROVIDER_PRESETS[this.collected.presetKey].keyless) {
        this.gotoConfirm()
        return { kind: 'next', view: this.view() }
      }
      this.phase = 'diy-name'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase === 'preset-billing') {
      const preset = PROVIDER_PRESETS[this.collected.presetKey!]
      const mode = preset.billingModes?.find(m => m.id === id)
      if (!mode) {
        return { kind: 'error', message: this.lang === 'en' ? `Unknown billing plan ${id}` : `未知计费模式：${id}`, view: this.view() }
      }
      this.collected.billingMode = mode.id
      this.phase = 'preset-apikey'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase === 'capability') {
      if (id === 'continue') {
        this.gotoConfirm()
        return { kind: 'next', view: this.view() }
      }
      if (id === 'back') {
        this.phase = 'preset-models'
        return { kind: 'next', view: this.view() }
      }
      return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
    }
    if (this.phase === 'probe-report') {
      const keylessPreset = !!this.collected.presetKey && PROVIDER_PRESETS[this.collected.presetKey].keyless
      if (id === 'continue') {
        if (this.collected.presetKey && !keylessPreset) {
          if ((this.collected.probedModels?.length ?? 0) === 0) {
            const built = this.buildPresetModelSelection()
            if (built.length > 0) this.collected.probedModels = built
          }
          if ((this.collected.probedModels?.length ?? 0) > 0) {
            this.phase = 'preset-models'
          } else {
            this.gotoConfirm()
          }
        } else if (this.collected.probedModels && this.collected.probedModels.length > 0) {
          this.phase = 'diy-models'
        } else {
          this.phase = 'diy-model'
        }
        return { kind: 'next', view: this.view() }
      }
      if (id === 'rekey') {
        this.phase = this.collected.presetKey && !keylessPreset ? 'preset-apikey' : 'diy-apikey'
        this.restoredInputValue = this.collected.apiKey ?? ''
        return { kind: 'next', view: this.view() }
      }
      if (id === 'edit-url') {
        if (!this.collected.presetKey) {
          return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
        }
        this.phase = 'preset-endpoint'
        this.restoredInputValue = this.collected.baseUrl ?? this.presetBaseUrl()
        return { kind: 'next', view: this.view() }
      }
      if (id === 'save-anyway') {
        this.gotoConfirm()
        return { kind: 'next', view: this.view() }
      }
      if (id === 'reprobe-pick') {
        if ((this.collected.probeReport?.models.length ?? 0) === 0) {
          return { kind: 'error', message: this.t('noModelsFound'), view: this.view() }
        }
        this.phase = 'reprobe-pick'
        return { kind: 'next', view: this.view() }
      }
      return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
    }
    if (this.phase === 'reprobe-pick') {
      const models = this.collected.probeReport?.models ?? []
      if (!models.includes(id)) {
        return { kind: 'error', message: this.lang === 'en' ? `Unknown model ${id}` : `未知型号：${id}`, view: this.view() }
      }
      const presetKey = this.collected.presetKey
      if (presetKey) {
        const preset = PROVIDER_PRESETS[presetKey]
        this.phase = 'preset-probing'
        return {
          kind: 'probe',
          baseUrl: this.collected.baseUrl ?? this.presetBaseUrl(),
          apiKey: this.collected.apiKey,
          probeModel: id,
          protocol: preset.provider.protocol ?? 'openai',
          providerName: presetKey,
        }
      }
      this.phase = 'diy-probing'
      return {
        kind: 'probe',
        baseUrl: this.collected.baseUrl!,
        apiKey: this.collected.apiKey,
        probeModel: id,
        protocol: this.collected.protocol ?? 'openai',
      }
    }
    if (this.phase === 'ask-default') {
      if (id === 'yes') {
        this.collected.makeDefault = true
        this.phase = 'confirm'
        return { kind: 'next', view: this.view() }
      }
      if (id === 'no') {
        this.collected.makeDefault = false
        this.phase = 'confirm'
        return { kind: 'next', view: this.view() }
      }
      if (id === 'back') {
        const key = this.collected.presetKey
        if (key && PROVIDER_PRESETS[key].keyless) {
          this.phase = 'diy-thinking'
        } else if (key) {
          this.phase = 'capability'
        } else {
          this.phase = 'diy-name'
          this.restoredInputValue = this.collected.providerName ?? ''
        }
        return { kind: 'next', view: this.view() }
      }
      return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
    }
    if (this.phase === 'confirm') {
      if (id === 'save') return this.finalizeCommit()
      if (id === 'advanced') {
        this.phase = 'advanced-settings'
        return { kind: 'next', view: this.view() }
      }
      if (id === 'back') {
        if (this.needsDefaultAsk() && this.collected.makeDefault !== undefined) {
          this.phase = 'ask-default'
          return { kind: 'next', view: this.view() }
        }
        const key = this.collected.presetKey
        if (key && PROVIDER_PRESETS[key].keyless) {
          this.phase = 'diy-thinking'
        } else if (key) {
          if ((this.collected.probedModels?.length ?? 0) > 0) {
            this.phase = 'capability'
          } else {
            this.phase = 'probe-report'
          }
        } else {
          this.phase = 'diy-name'
          this.restoredInputValue = this.collected.providerName ?? ''
        }
        return { kind: 'next', view: this.view() }
      }
      return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
    }
    if (this.phase === 'advanced-settings') {
      if (id === 'done') {
        this.phase = 'confirm'
        return { kind: 'next', view: this.view() }
      }
      // 进入单项输入子步——预填当前值，留空回车即清除。
      const target: Record<string, Phase> = {
        requestTimeoutMs: 'advanced-request-timeout',
        maxBodyBytes: 'advanced-max-body-bytes',
        maxRetries: 'advanced-max-retries',
        temperature: 'advanced-temperature',
        proxy: 'advanced-proxy',
      }
      const next = target[id]
      if (!next) return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
      const adv = this.collected.advanced
      const current = adv?.[id as keyof ProviderAdvancedConfig]
      this.restoredInputValue = current !== undefined ? String(current) : ''
      this.phase = next
      return { kind: 'next', view: this.view() }
    }
    if (this.phase === 'diy-probe-failed') {
      if (id === 'allow-private' || id === 'trust-proxy') {
        const baseUrl = this.collected.baseUrl!
        this.networkAccess = { ...this.endpointAccess(baseUrl), ...(id === 'allow-private' ? { allowPrivateNetwork: true } : { proxyDns: 'trusted-proxy' as const }) }
        this.networkOrigin = new URL(baseUrl).origin
        this.phase = this.networkPreset ? 'preset-probing' : 'diy-probing'
        return { kind: 'probe', baseUrl, apiKey: this.collected.apiKey, protocol: this.collected.protocol ?? 'openai', providerName: this.collected.presetKey ?? this.collected.providerName }
      }
      if (id === 'manual') {
        this.phase = 'diy-model'
        return { kind: 'next', view: this.view() }
      }
      if (id === 'back') {
        this.phase = 'diy-url'
        this.restoredInputValue = this.collected.baseUrl ?? ''
        return { kind: 'next', view: this.view() }
      }
      return { kind: 'error', message: this.lang === 'en' ? `Unknown option ${id}` : `未知选项：${id}`, view: this.view() }
    }
    if (this.phase === 'pick-existing') {
      const ref = this.existing.find(p => p.name === id)
      if (!ref) {
        return { kind: 'error', message: this.lang === 'en' ? `Unknown provider ${id}` : `未知服务商：${id}`, view: this.view() }
      }
      this.collected.existingProvider = ref.name
      this.phase = 'diy-model'
      return { kind: 'next', view: this.view() }
    }
    if (this.phase !== 'provider') {
      return { kind: 'error', message: this.t('expectInput'), view: this.view() }
    }
    if (id === CUSTOM_CHOICE) {
      this.phase = 'diy-protocol'
      return { kind: 'next', view: this.view() }
    }
    if (id === OPENAI_COMPAT_CHOICE) {
      this.collected.protocol = 'openai'
      this.phase = 'diy-url'
      return { kind: 'next', view: this.view() }
    }
    if (id === ADD_MODEL_CHOICE) {
      this.phase = 'pick-existing'
      return { kind: 'next', view: this.view() }
    }
    const key = id as ProviderPresetKey
    const preset = PROVIDER_PRESETS[key]
    if (!preset) {
      return { kind: 'error', message: this.lang === 'en' ? `Unknown provider ${id}` : `未知服务商：${id}`, view: this.view() }
    }
    // OAuth providers (codex) need no API key — commit the preset directly and
    // point the user at the login step (/login 现已真实注册——此前是幽灵指引）。
    if (preset.provider.auth?.type === 'oauth') {
      return {
        kind: 'commit',
        commit: { mode: 'preset', setup: { providerName: key, preset: key, makeDefault: true }, needsLogin: true },
          summary: this.lang === 'en'
            ? `Selected ${presetText(preset.label, this.lang)} · ${preset.defaultModelId} (OAuth)`
            : `已选择 ${preset.label} · ${preset.defaultModelId}（OAuth）。`,
      }
    }
    // 免密钥端点（本地 Ollama）——跳过 key 步，先确认/修改服务地址再探测。
    // 后续复用 DIY 阶段；commitCustom 时默认名取 presetKey（见 diy-name）。
    if (preset.keyless) {
      this.collected.presetKey = key
      this.collected.apiKey = undefined
      this.phase = 'preset-endpoint'
      return { kind: 'next', view: this.view() }
    }
    this.collected.presetKey = key
    this.phase = preset.billingModes && preset.billingModes.length > 0 ? 'preset-billing' : 'preset-apikey'
    return { kind: 'next', view: this.view() }
  }

  /** Advance an input step. Invalid for choice steps. */
  submitInput(raw: string): ConnectStepResult {
    const value = raw.trim()
    switch (this.phase) {
      case 'draft':
      case 'provider':
      case 'pick-existing':
      case 'preset-billing':
      case 'diy-protocol':
      case 'diy-vision':
      case 'diy-thinking':
      case 'diy-probe-failed':
      case 'probe-report':
      case 'reprobe-pick':
      case 'preset-models':
      case 'capability':
      case 'ask-default':
      case 'confirm':
      case 'advanced-settings':
      case 'diy-models':
      case 'model-advanced':
        return { kind: 'error', message: this.t('expectChoice'), view: this.view() }
      case 'diy-probing':
      case 'preset-probing':
        return { kind: 'error', message: this.t('wait'), view: this.view() }

      case 'advanced-request-timeout': {
        if (value.length === 0) {
          this.applyAdvancedKnob('requestTimeoutMs', undefined)
        } else {
          const parsed = Number.parseInt(value, 10)
          if (!Number.isFinite(parsed) || parsed <= 0) {
            return { kind: 'error', message: this.t('invalidTimeout'), view: this.view() }
          }
          this.applyAdvancedKnob('requestTimeoutMs', parsed)
        }
        this.phase = 'advanced-settings'
        return { kind: 'next', view: this.view() }
      }

      case 'advanced-max-body-bytes': {
        if (value.length === 0) {
          this.applyAdvancedKnob('maxBodyBytes', undefined)
        } else {
          const parsed = Number.parseInt(value, 10)
          if (!Number.isFinite(parsed) || parsed <= 0) {
            return { kind: 'error', message: this.t('invalidSize'), view: this.view() }
          }
          this.applyAdvancedKnob('maxBodyBytes', parsed)
        }
        this.phase = 'advanced-settings'
        return { kind: 'next', view: this.view() }
      }

      case 'advanced-max-retries': {
        if (value.length === 0) {
          this.applyAdvancedKnob('maxRetries', undefined)
        } else {
          const parsed = Number.parseInt(value, 10)
          if (!Number.isFinite(parsed) || parsed < 0 || parsed > 20) {
            return { kind: 'error', message: this.t('invalidRetry'), view: this.view() }
          }
          this.applyAdvancedKnob('maxRetries', parsed)
        }
        this.phase = 'advanced-settings'
        return { kind: 'next', view: this.view() }
      }

      case 'advanced-temperature': {
        if (value.length === 0) {
          this.applyAdvancedKnob('temperature', undefined)
        } else {
          const parsed = Number.parseFloat(value)
          if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
            return { kind: 'error', message: this.t('invalidTemp'), view: this.view() }
          }
          this.applyAdvancedKnob('temperature', parsed)
        }
        this.phase = 'advanced-settings'
        return { kind: 'next', view: this.view() }
      }

      case 'advanced-proxy': {
        if (value.length === 0) {
          this.applyAdvancedKnob('proxy', undefined)
        } else {
          if (!isLikelyUrl(value)) {
            return { kind: 'error', message: this.t('invalidProxy'), view: this.view() }
          }
          this.applyAdvancedKnob('proxy', value)
        }
        this.phase = 'advanced-settings'
        return { kind: 'next', view: this.view() }
      }

      case 'preset-apikey': {
        if (value.length === 0) {
          return { kind: 'error', message: this.t('missingKey'), view: this.view() }
        }
        this.collected.apiKey = value
        this.collected.authConfirmed = true
        this.phase = 'preset-endpoint'
        return { kind: 'next', view: this.view() }
      }

      case 'preset-endpoint': {
        const key = this.collected.presetKey!
        const preset = PROVIDER_PRESETS[key]
        const url = value.length > 0 ? value : this.presetBaseUrl()
        if (!isLikelyUrl(url)) {
          return { kind: 'error', message: this.t('invalidURL'), view: this.view() }
        }
        if (url.includes('{') || url.includes('}')) {
          return { kind: 'error', message: this.t('missingWorkspace'), view: this.view() }
        }
        const normalized = normalizeBaseUrl(url)
        this.collected.urlNormalized = normalized !== url
        if (this.networkOrigin && this.networkOrigin !== new URL(normalized).origin) { this.networkOrigin = undefined; this.networkAccess = {} }
        this.collected.baseUrl = normalized
        this.phase = 'preset-probing'
        return {
          kind: 'probe',
          baseUrl: normalized,
          apiKey: this.collected.apiKey,
          probeModel: preset.defaultModelId,
          protocol: preset.provider.protocol ?? 'openai',
          providerName: key,
        }
      }

      case 'diy-url': {
        if (!isLikelyUrl(value)) {
          return { kind: 'error', message: this.t('invalidURL'), view: this.view() }
        }
        const normalized = normalizeBaseUrl(value)
        this.collected.urlNormalized = normalized !== value
        if (this.networkOrigin && this.networkOrigin !== new URL(normalized).origin) { this.networkOrigin = undefined; this.networkAccess = {} }
        this.collected.baseUrl = normalized
        // 密钥已在手（探测失败回来改地址 / 草稿恢复）→ 重提地址直接再探测，
        // 不让用户把密钥步重走一遍。
        if (this.collected.authConfirmed || this.collected.apiKey !== undefined) {
          this.phase = 'diy-probing'
          return {
            kind: 'probe',
            baseUrl: normalized,
            apiKey: this.collected.apiKey,
            protocol: this.collected.protocol ?? 'openai',
          }
        }
        this.phase = 'diy-apikey'
        return { kind: 'next', view: this.view() }
      }

      case 'diy-apikey': {
        // Empty is allowed — local deployments (Ollama/vLLM) need no auth.
        this.collected.apiKey = value.length > 0 ? value : undefined
        this.collected.authConfirmed = true
        this.phase = 'diy-probing'
        return {
          kind: 'probe',
          baseUrl: this.collected.baseUrl!,
          apiKey: this.collected.apiKey,
          protocol: this.collected.protocol ?? 'openai',
        }
      }

      case 'diy-model': {
        if (value.length === 0) {
          return { kind: 'error', message: this.t('missingModel'), view: this.view() }
        }
        this.collected.modelId = value
        if (this.collected.existingProvider) {
          this.phase = 'diy-context'
        } else {
          // DIY 单模型兜底路径（探测无果）：contextWindow/maxTokens 交给
          // modelConfigSchema 推断落盘，思考问句与多模型路径合流。
          this.phase = 'diy-thinking'
        }
        return { kind: 'next', view: this.view() }
      }

      case 'diy-context': {
        let contextWindow = DEFAULT_CONTEXT_WINDOW
        if (value.length > 0) {
          const parsed = Number.parseInt(value, 10)
          if (!Number.isInteger(parsed) || parsed <= 0) {
            return { kind: 'error', message: this.t('invalidContext'), view: this.view() }
          }
          contextWindow = parsed
        }
        this.collected.contextWindow = contextWindow
        this.phase = 'diy-vision'
        return { kind: 'next', view: this.view() }
      }

      case 'diy-name': {
        const name = (value.length > 0 ? value : suggestProviderName(this.collected.baseUrl ?? '')).toLowerCase()
        if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) {
          return { kind: 'error', message: this.t('invalidName'), view: this.view() }
        }
        if (isProviderPresetKey(name)) {
          const message = this.lang === 'en'
            ? `${name} is a built-in provider. Choose another name or use the corresponding preset.`
            : `「${name}」是内置服务商名——请换一个名字（配置内置服务商请在第一步直接选它）。`
          return { kind: 'error', message, view: this.view() }
        }
        this.collected.providerName = name
        this.gotoConfirm()
        return { kind: 'next', view: this.view() }
      }
    }
  }

  /** Confirm step accepted — materialize the commit for whichever path got here. */
  private finalizeCommit(): ConnectStepResult {
    const key = this.collected.presetKey
    if (key && PROVIDER_PRESETS[key].keyless) return this.commitKeylessPreset(key)
    if (this.collected.providerName) return this.commitCustom(this.collected.providerName)
    const preset = PROVIDER_PRESETS[key!]
    const picked = this.collected.probedModels
    const templateModels = preset.provider.models ?? []
    const models = picked && picked.length > 0
      ? picked.map(p => templateModels.find(m => m.id === p.rawId) ?? this.descriptorFor(p.match))
      : undefined
    return {
      kind: 'commit',
      commit: {
        mode: 'preset',
        setup: {
          providerName: key!,
          preset: key!,
          apiKey: this.collected.apiKey,
          makeDefault: this.collected.makeDefault ?? true,
          ...(this.collected.baseUrl && this.collected.baseUrl !== preset.provider.baseUrl
            ? { baseUrl: this.collected.baseUrl }
            : {}),
          ...(models ? { models } : {}),
          ...(this.collected.advanced ? { advanced: this.collected.advanced } : {}),
        },
      },
      summary: this.connectionSummary(presetText(preset.label, this.lang), models?.length ?? preset.defaultModelId),
    }
  }

  /** 预设模型表 ∪ 探测新发现：预设 id 默认勾选，新发现仅当别名表认识才勾选。
   *  聚合平台例外——模型列表又长又杂，默认全不选，由用户搜索/勾选。 */
  private buildPresetModelSelection(): ProbedModel[] {
    const preset = PROVIDER_PRESETS[this.collected.presetKey!]
    const templateIds = (preset.provider.models ?? []).map(m => m.id)
    const discovered = (this.collected.probeReport?.models ?? []).filter(id => !templateIds.includes(id))
    const matches = matchModelIds([...templateIds, ...discovered], aliasTableWithProbeInfos(this.collected.probeReport?.modelInfos, preset.key))
    const templateSet = new Set(templateIds)
    return matches.map((match, i) => ({
      rawId: matches[i]!.rawId,
      match: matches[i]!,
      checked: preset.aggregator ? false : templateSet.has(match.rawId) || match.entry !== undefined,
    }))
  }

  /** Capability-check summary line for the confirm step. */
  private confirmSummary(): string {
    const c = this.collected
    const isCustom = !c.presetKey
    const isExisting = isCustom && !!c.providerName && this.existing.some(p => p.name === c.providerName)
    const who = c.providerName ?? (c.presetKey ? presetText(PROVIDER_PRESETS[c.presetKey].label, this.lang) : this.t('customName'))
    const en = this.lang === 'en'
    const parts = [isExisting ? (en ? `Update ${who}` : `更新已有服务商 ${who}`) : who]
    const modelCount = c.probedModels?.length ?? (c.modelId ? 1 : undefined)
    if (modelCount !== undefined) parts.push(this.modelCountLabel(modelCount))
    const probe = c.probeReport
    if (probe?.completionOk) {
      const latency = probe.latencyMs ?? '?'
      parts.push(en
        ? `Verified in ${latency} ms${probe.modelsOk ? ` (${this.modelCountLabel(probe.models.length)})` : ''}`
        : `凭证校验通过（补全 ${latency}ms${probe.modelsOk ? `，拉取到 ${probe.models.length} 个模型` : ''}）`)
    } else if (probe) {
      const error = probe.errors[0] ?? this.t('unknown')
      parts.push(en ? `Incomplete check · ${error}` : `探测未完全通过：${error}`)
    } else {
      parts.push(this.t(c.probeError ? 'skipped' : 'unchecked'))
    }
    if (c.apiKey) parts.push(this.t('storage'))
    if (isExisting) parts.push(this.t('syncKey'))
    const count = Object.keys(c.advanced ?? {}).length
    if (count) parts.push(en ? `Advanced settings · ${count}` : `已调 ${count} 项高级设置`)
    if (c.makeDefault === false) {
      parts.push(en ? `Keep ${this.currentDefault} as the default` : `保留现有默认服务商（${this.currentDefault}）`)
    } else parts.push(this.t('setDefault'))
    return parts.join(en ? ' · ' : '；')
  }

  private modelCountLabel(n: number): string {
    if (this.lang === 'zh') return `${n} 个模型`
    return n === 1 ? '1 model' : `${n} models`
  }

  private connectionSummary(name: string, models: number | string, updating = false): string {
    const summary = typeof models === 'number' ? this.modelCountLabel(models) : models
    if (updating) return this.lang === 'en'
      ? `Updated ${name} and its default key · ${summary}`
      : `已更新 ${name} · 同步默认 Key · ${summary}`
    return this.lang === 'en' ? `Connected to ${name} · ${summary}` : `已连接 ${name} · ${summary}`
  }

  /** Materialize the custom-provider commit from everything collected. */
  private commitCustom(providerName: string): ConnectStepResult {
    const isExisting = this.existing.some(p => p.name === providerName)
    const models: Array<Partial<ModelConfig> & { id: string }> = []
    const probed = this.collected.probedModels
    if (probed && probed.length > 0) {
      for (const p of probed) {
        const descriptor = this.descriptorFor(p.match)
        models.push(descriptor)
      }
    } else {
      // Manual fallback — bare id; schema materializes contextWindow/maxTokens.
      models.push({ id: this.collected.modelId! })
    }
    return {
      kind: 'commit',
      commit: {
        mode: 'custom',
        providerName,
        baseUrl: this.collected.baseUrl!,
        apiKey: this.collected.apiKey,
        protocol: this.collected.protocol ?? 'openai',
        models,
        makeDefault: this.collected.makeDefault ?? true,
        ...(isExisting ? { updateExisting: true } : {}),
        ...(this.collected.advanced ? { advanced: this.collected.advanced } : {}),
      },
      summary: this.connectionSummary(providerName, models.length, isExisting),
    }
  }

  /** 免密钥 preset（本地 Ollama）提交：preset 模板物化服务商 + 探测模型回填。 */
  private commitKeylessPreset(key: ProviderPresetKey): ConnectStepResult {
    const preset = PROVIDER_PRESETS[key]
    const models: Array<Partial<ModelConfig> & { id: string }> = []
    const probed = this.collected.probedModels
    if (probed && probed.length > 0) {
      for (const p of probed) {
        models.push(this.descriptorFor(p.match))
      }
    } else if (this.collected.modelId) {
      // 探测无果的手动兜底——裸 id，schema 物化 contextWindow/maxTokens。
      models.push({ id: this.collected.modelId })
    }
    return {
      kind: 'commit',
      commit: {
        mode: 'preset',
        setup: {
          providerName: key,
          preset: key,
          makeDefault: this.collected.makeDefault ?? true,
          ...(models.length > 0 ? { models } : {}),
          ...(this.collected.baseUrl && this.collected.baseUrl !== preset.provider.baseUrl
            ? { baseUrl: this.collected.baseUrl }
            : {}),
          ...(this.collected.advanced ? { advanced: this.collected.advanced } : {}),
        },
      },
      summary: this.connectionSummary(presetText(preset.label, this.lang), models.length || preset.defaultModelId),
    }
  }

  /** Matcher result → config descriptor, keeping the RAW endpoint id callable. */
  private descriptorFor(match: ModelMatchResult): Partial<ModelConfig> & { id: string } {
    if (!match.entry) {
      // Unknown model: D2 overrides win; otherwise apply the thinking answer
      // and leave sizes to schema defaults.
      const descriptor: Partial<ModelConfig> & { id: string } = { id: match.rawId }
      const override = this.collected.modelOverrides?.[match.rawId]
      if (override) {
        descriptor.contextWindow = override.contextWindow
        descriptor.maxTokens = override.maxTokens
        if (override.template === 'reasoning') descriptor.capabilities = { reasoningSplit: true }
      } else if (this.collected.thinkingSplit) {
        descriptor.capabilities = { reasoningSplit: true }
      }
      return descriptor
    }
    const metadata = match.entry.metadata
    const descriptor: Partial<ModelConfig> & { id: string } = {
      id: match.rawId,
      ...(metadata.contextWindow !== undefined ? { contextWindow: metadata.contextWindow } : {}),
      ...(metadata.maxTokens !== undefined ? { maxTokens: metadata.maxTokens } : {}),
      ...(metadata.reasoningEffort ? { reasoningEffort: metadata.reasoningEffort } : {}),
      ...(metadata.supportsVision !== undefined ? { supportsVision: true } : {}),
      ...(metadata.tier ? { tier: metadata.tier } : {}),
      ...(metadata.pricing ? { pricing: metadata.pricing } : {}),
    }
    const caps = { ...metadata.capabilities }
    // Thinking answer only fills models that declare nothing themselves —
    // alias-table metadata wins over the blanket wizard answer.
    if (this.collected.thinkingSplit && caps.thinkingBlock === undefined && caps.reasoningSplit === undefined) {
      caps.reasoningSplit = true
    }
    // 补参表单的输出覆盖表内元数据——半已知模型（缺 ctx/max）走过表单，
    // 用户核对过的值才是最终意图（generic 选择会抹掉表内的 reasoningSplit）。
    const override = this.collected.modelOverrides?.[match.rawId]
    if (override) {
      descriptor.contextWindow = override.contextWindow
      descriptor.maxTokens = override.maxTokens
      if (override.template === 'reasoning') caps.reasoningSplit = true
      else delete caps.reasoningSplit
    }
    if (Object.keys(caps).length > 0) descriptor.capabilities = caps
    return descriptor
  }

  /** True when the current step accepts free-text input (vs a choice list). */
  isInputStep(): boolean {
    return this.view().kind === 'input'
  }
}
