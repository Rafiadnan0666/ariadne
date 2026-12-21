import type { ModelCapability, ModelMetadata } from '../types'

/**
 * Normalized capability metadata shared by every provider adapter. Providers
 * return wildly different shapes (/v1/models extensions, OpenRouter-style
 * context_length + supported_parameters, Ollama capabilities arrays, ...);
 * parsing them in one place keeps the registry, Studio and the agent loop in
 * agreement about context windows, output limits, vision and tool support.
 */
export const CAPABILITY_FIELDS = [
  'contextWindow',
  'maxOutputTokens',
  'supportsVision',
  'supportsTools',
  'supportsStreaming',
] as const

export type CapabilityField = (typeof CAPABILITY_FIELDS)[number]

export interface ParsedModelCapabilities {
  contextWindow?: number
  maxOutputTokens?: number
  supportsVision?: boolean
  supportsTools?: boolean
  supportsStreaming?: boolean
}

export const DEFAULT_CONTEXT_WINDOW = 4096
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096

const LIVE_FIELDS = Symbol.for('ariadne.liveCapabilityFields')
const AUTHORITATIVE_LIST = Symbol.for('ariadne.authoritativeModelList')

/** Mark a provider model list as a live/complete response (safe to reconcile against). */
export function markAuthoritativeModels<T extends ModelMetadata[]>(models: T): T {
  Object.defineProperty(models, AUTHORITATIVE_LIST, {
    value: true,
    enumerable: false,
    configurable: true,
  })
  return models
}

export function isAuthoritativeModelList(models: readonly ModelMetadata[]): boolean {
  return Boolean((models as unknown as Record<symbol, unknown>)?.[AUTHORITATIVE_LIST])
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function toPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return undefined
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (!Number.isFinite(parsed) || parsed <= 0) return undefined
    return Math.floor(parsed)
  }
  return undefined
}

function firstPositive(...values: unknown[]): number | undefined {
  for (const value of values) {
    const result = toPositiveInt(value)
    if (result !== undefined) return result
  }
  return undefined
}

function firstBoolean(...values: unknown[]): boolean | undefined {
  for (const value of values) {
    if (typeof value === 'boolean') return value
  }
  return undefined
}

function arrayHas(value: unknown, tokens: string[]): boolean {
  const items = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,+/]+/)
      : null
  if (!items) return false
  return items.some((item) => {
    const text = String(item || '').toLowerCase()
    return tokens.some((token) => text === token || text.includes(token))
  })
}

function modalitySupportsImage(value: unknown): boolean | undefined {
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined
    return value.some((entry) => {
      const text = String(entry || '').toLowerCase()
      return text.includes('image') || text.includes('vision') || text.includes('multimodal')
    })
  }
  if (typeof value === 'string' && value.trim()) {
    const text = value.toLowerCase()
    return text.includes('image') || text.includes('vision') || text.includes('multimodal')
  }
  return undefined
}

function modelInfoValue(info: Record<string, unknown>, suffix: string): unknown {
  for (const [key, value] of Object.entries(info)) {
    if (key === suffix || key.endsWith(`.${suffix}`)) return value
  }
  return undefined
}

export function parseModelCapabilities(raw: unknown): ParsedModelCapabilities {
  const model = asObject(raw)
  const capsRaw = model.capabilities
  const caps = asObject(capsRaw)
  const capsArray = Array.isArray(capsRaw) ? capsRaw : undefined
  const topProvider = asObject(model.top_provider)
  const architecture = asObject(model.architecture)
  const modalities = asObject(model.modalities)
  const modelInfo = asObject(model.model_info)
  const perRequest = asObject(model.per_request_settings)
  const id = String(model.id || model.name || model.model || '').toLowerCase()

  const contextWindow = firstPositive(
    caps.contextWindow,
    caps.context_window,
    caps.context_length,
    caps.max_context_length,
    model.contextWindow,
    model.context_window,
    model.context_length,
    model.max_context_length,
    model.max_model_len,
    model.max_input_tokens,
    model.input_token_limit,
    model.max_sequence_length,
    model.max_seq_len,
    model.n_ctx,
    topProvider.context_length,
    perRequest.max_context_length,
    modelInfoValue(modelInfo, 'context_length')
  )

  // Effective per-request output limits win over a proxy's capability
  // ceiling (some routers advertise maxOutput: 500000 while capping a model
  // at 8192 through max_completion_tokens).
  const maxOutputTokens = firstPositive(
    model.max_completion_tokens,
    model.max_output_tokens,
    caps.max_completion_tokens,
    caps.max_output_tokens,
    caps.max_completion_tokens,
    caps.maxOutputTokens,
    caps.max_completion,
    topProvider.max_completion_tokens,
    perRequest.max_output_tokens,
    model.max_new_tokens,
    caps.maxOutput,
    caps.max_output,
    model.maxOutput,
    model.max_output
  )

  let supportsVision = firstBoolean(
    caps.vision,
    caps.supportsVision,
    caps.supports_vision,
    caps.vision_enabled,
    caps.image_input,
    caps.imageInput,
    model.supportsVision,
    model.supports_vision,
    model.vision,
    model.vision_enabled,
    model.image_input
  )
  if (supportsVision === undefined && capsArray) {
    supportsVision = arrayHas(capsArray, ['vision'])
  }
  if (supportsVision === undefined) {
    supportsVision = modalitySupportsImage(
      caps.input_modalities ??
        caps.inputModalities ??
        model.input_modalities ??
        model.inputModalities ??
        architecture.input_modalities ??
        architecture.modality ??
        modalities.input
    )
  }
  if (supportsVision === undefined) {
    const type = String(model.type || model.model_type || '').toLowerCase()
    if (type === 'vlm' || type.includes('vision')) supportsVision = true
    else if (/[-_/](?:vl|vision)(?:[-_.]|$)/i.test(id)) supportsVision = true
  }

  let supportsTools = firstBoolean(
    caps.tools,
    caps.supportsTools,
    caps.supports_tools,
    caps.function_calling,
    caps.functionCalling,
    caps.tool_calling,
    caps.tool_call,
    model.supportsTools,
    model.supports_tools,
    model.function_calling,
    model.tool_call,
    typeof model.tools === 'boolean' ? model.tools : undefined
  )
  if (supportsTools === undefined && capsArray) {
    supportsTools = arrayHas(capsArray, ['tools', 'tool'])
  }
  if (supportsTools === undefined) {
    const params =
      model.supported_parameters ??
      caps.supported_parameters ??
      model.supportedParameters ??
      caps.supportedParameters
    if (Array.isArray(params)) {
      supportsTools = arrayHas(params, ['tools', 'tool_choice', 'function_call', 'functions'])
    }
  }

  const supportsStreaming = firstBoolean(
    caps.streaming,
    caps.supportsStreaming,
    caps.supports_streaming,
    model.supportsStreaming,
    model.supports_streaming,
    model.streaming
  )

  const parsed: ParsedModelCapabilities = {}
  if (contextWindow !== undefined) parsed.contextWindow = contextWindow
  if (maxOutputTokens !== undefined) parsed.maxOutputTokens = maxOutputTokens
  if (supportsVision !== undefined) parsed.supportsVision = supportsVision
  if (supportsTools !== undefined) parsed.supportsTools = supportsTools
  if (supportsStreaming !== undefined) parsed.supportsStreaming = supportsStreaming
  return parsed
}

export function resolveModelTokenLimits(capabilities?: Partial<ModelCapability> | null): {
  contextWindow: number
  maxOutputTokens: number
} {
  const contextWindow = toPositiveInt(capabilities?.contextWindow) ?? DEFAULT_CONTEXT_WINDOW
  const configuredMax = toPositiveInt(capabilities?.maxOutputTokens)
  const maxOutputTokens = Math.max(
    1,
    Math.min(configuredMax ?? Math.min(contextWindow, DEFAULT_MAX_OUTPUT_TOKENS), contextWindow)
  )
  return { contextWindow, maxOutputTokens }
}

export function clampRequestMaxTokens(
  requested: number | undefined,
  capabilities?: Partial<ModelCapability> | null
): number | undefined {
  if (requested === undefined || requested === null) return undefined
  const numeric = Number(requested)
  if (!Number.isFinite(numeric) || numeric <= 0) return undefined
  const limits = resolveModelTokenLimits(capabilities)
  return Math.max(1, Math.min(Math.floor(numeric), limits.maxOutputTokens, limits.contextWindow))
}

/** Build complete capabilities from live metadata, using fallback only for missing fields. */
export function finalizeCapabilities(
  parsed: ParsedModelCapabilities,
  fallback: Partial<ModelCapability> = {}
): ModelCapability {
  const contextWindow =
    toPositiveInt(parsed.contextWindow) ??
    toPositiveInt(fallback.contextWindow) ??
    DEFAULT_CONTEXT_WINDOW
  const rawMaxOutput =
    toPositiveInt(parsed.maxOutputTokens) ??
    toPositiveInt(fallback.maxOutputTokens) ??
    Math.min(contextWindow, DEFAULT_MAX_OUTPUT_TOKENS)
  const maxOutputTokens = Math.max(1, Math.min(rawMaxOutput, contextWindow))
  return {
    ...fallback,
    contextWindow,
    maxOutputTokens,
    supportsVision: parsed.supportsVision ?? fallback.supportsVision ?? false,
    supportsTools: parsed.supportsTools ?? fallback.supportsTools ?? false,
    supportsStreaming: parsed.supportsStreaming ?? fallback.supportsStreaming ?? true,
  }
}

/** Remember which fields came from live metadata so registry refreshes keep user fallbacks elsewhere. */
export function markLiveCapabilities<T extends ModelCapability>(
  capabilities: T,
  parsed: ParsedModelCapabilities
): T {
  const fields = CAPABILITY_FIELDS.filter((field) => parsed[field] !== undefined)
  Object.defineProperty(capabilities, LIVE_FIELDS, {
    value: fields,
    enumerable: false,
    configurable: true,
  })
  return capabilities
}

export function liveCapabilityFields(capabilities: unknown): CapabilityField[] {
  const value = (capabilities as Record<symbol, unknown> | null | undefined)?.[LIVE_FIELDS]
  return Array.isArray(value) ? (value as CapabilityField[]) : []
}

export function buildModelMetadata(input: {
  id: string
  name?: string
  provider: string
  raw?: unknown
  fallback?: Partial<ModelCapability>
}): ModelMetadata {
  const parsed = parseModelCapabilities(input.raw ?? {})
  const capabilities = markLiveCapabilities(finalizeCapabilities(parsed, input.fallback || {}), parsed)
  return {
    id: String(input.id || '').trim(),
    name: String(input.name || input.id || '').trim(),
    provider: input.provider,
    capabilities,
  }
}

/** Merge freshly probed capabilities over persisted metadata, preserving non-live fallbacks. */
export function mergeDetectedCapabilities(
  previous: Partial<ModelCapability> | undefined,
  incoming: Partial<ModelCapability> | undefined
): ModelCapability {
  const prior = { ...(previous || {}) } as Partial<ModelCapability>
  const live = { ...(incoming || {}) } as Partial<ModelCapability>
  const liveFields = new Set(liveCapabilityFields(incoming))
  const applyAll = liveFields.size === 0
  const merged: Partial<ModelCapability> = { ...prior }

  for (const field of CAPABILITY_FIELDS) {
    if ((applyAll || liveFields.has(field)) && live[field] !== undefined) {
      ;(merged as Record<string, unknown>)[field] = live[field]
    } else if (prior[field] === undefined && live[field] !== undefined) {
      // Missing from live metadata: keep the persisted user value when there
      // is one, otherwise use the provider's fallback default.
      ;(merged as Record<string, unknown>)[field] = live[field]
    }
  }
  if (merged.inputCostPer1k === undefined && live.inputCostPer1k !== undefined) {
    merged.inputCostPer1k = live.inputCostPer1k
  }
  if (merged.outputCostPer1k === undefined && live.outputCostPer1k !== undefined) {
    merged.outputCostPer1k = live.outputCostPer1k
  }

  const contextWindow = toPositiveInt(merged.contextWindow) ?? DEFAULT_CONTEXT_WINDOW
  const rawMaxOutput =
    toPositiveInt(merged.maxOutputTokens) ?? Math.min(contextWindow, DEFAULT_MAX_OUTPUT_TOKENS)
  return {
    ...merged,
    contextWindow,
    maxOutputTokens: Math.max(1, Math.min(rawMaxOutput, contextWindow)),
    supportsVision: merged.supportsVision === true,
    supportsTools: merged.supportsTools === true,
    supportsStreaming: merged.supportsStreaming !== false,
  }
}

/** True when persisted metadata predates the normalized capability parser. */
export function capabilitiesNeedRefresh(capabilities: Partial<ModelCapability> | undefined): boolean {
  if (!capabilities) return true
  const context = toPositiveInt(capabilities.contextWindow)
  const maxOutput = toPositiveInt(capabilities.maxOutputTokens)
  if (context === undefined || context <= 0) return true
  if (maxOutput === undefined || maxOutput <= 0) return true
  if (maxOutput > context) return true
  if (typeof capabilities.supportsTools !== 'boolean') return true
  if (typeof capabilities.supportsVision !== 'boolean') return true
  return false
}
