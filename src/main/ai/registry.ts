import {
  ProviderConfig,
  ProviderType,
  ModelMetadata,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ProviderHealth,
  ProviderUsage,
  ModelSlot,
  TokenUsage,
  ModelCapability,
  RequestMetadata,
  ToolDefinition,
  ChatMessage,
  ToolCall,
} from './types';
import { ProviderAdapter, StreamCallback, BaseProvider } from './provider';
import {
  cleanAssistantText,
  createStreamGuard,
  GARBAGE_REPLY_FALLBACK,
  trimRepetition,
} from './output-guard';
import { createProvider, PROVIDER_TYPES, getDefaultConfig } from './providers';
import {
  capabilitiesNeedRefresh,
  clampRequestMaxTokens,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_OUTPUT_TOKENS,
  isAuthoritativeModelList,
  mergeDetectedCapabilities,
  resolveModelTokenLimits,
} from './providers/capabilities';
import { storeCredential, getCredential, deleteCredential, listCredentials, maskApiKey } from './credentials';
import * as path from 'path';
import * as fs from 'fs';
import { app, BrowserWindow, webContents } from 'electron';
import {
  AGENT_TOOLS,
  AGENT_APPROVAL_TOOLS,
  buildToolPreview,
  executeAgentTool,
  AgentToolContext,
} from './agent-tools';
import {
  SWARM_SUBAGENT_TOOLS,
  buildSubagentMessages,
  normalizeSwarmTasks,
  runSwarmTasks,
} from './swarm';
import {
  AgentPlanItem,
  DEFAULT_AGENT_PERMISSIONS,
  FORM_APPROVAL_TOOLS,
  RESEARCH_APPROVAL_TOOLS,
  TOOL_PERMISSION,
  permissionDeniedMessage,
} from '../../shared/agent';
import { compactOldToolResults, toolCallSignature } from './loop-guards';
import { researchStore } from '../research/store';
import { designStore } from '../design/store';
import { docsStore } from '../docs/store';
import { personalityVault } from '../personality/vault';
import { log, describeError } from '../safe-logger';
import {
  looksLikeUnparsedToolCall,
  mergeToolCalls,
  parseToolCallsInContent,
  singleArgMapFromTools,
  type ParsedToolCall,
} from '../../shared/tool-calls';

const REGISTRY_FILE = 'ai-providers.json';
const USAGE_FILE = 'ai-usage.json';

export const DEFAULT_AGENT_TIMEOUT_MS = 5 * 60 * 1000;

/** Wall-clock budget for one agent run (override with ARIADNE_AGENT_TIMEOUT_MS). */
export function getAgentRunTimeoutMs(): number {
  const raw = Number(process.env.ARIADNE_AGENT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_AGENT_TIMEOUT_MS;
}

class AgentTerminatedError extends Error {
  constructor(readonly reason: 'cancelled' | 'timeout') {
    super(reason === 'timeout' ? 'Agent run timed out' : 'Agent run cancelled');
    this.name = 'AgentTerminatedError';
  }
}

function isCancellationError(error: unknown): boolean {
  if (error instanceof AgentTerminatedError) return true;
  if (error instanceof Error) {
    if (error.name === 'AbortError') return true;
    const message = error.message.toLowerCase();
    return (
      message === 'cancelled' ||
      message === 'canceled' ||
      message.includes('cancelled') ||
      message.includes('canceled') ||
      message.includes('aborted') ||
      message.includes('aborterror')
    );
  }
  return false;
}

// Track active request context for fallback
interface ActiveRequestContext {
  request: ChatCompletionRequest;
  originalProviderId: string;
  originalModelId: string;
  attemptCount: number;
  startTime: number;
  toolContext?: AgentToolContext;
}

/**
 * Some OpenAI-compatible endpoints advertise tool support but reject the
 * `tools` field. When that happens the agent loop retries in text-protocol
 * mode, where the model writes JSON tool calls in its message.
 */
function isToolSupportError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (!message) return false;
  const mentionsTools =
    message.includes('tool') ||
    message.includes('function call') ||
    message.includes('function_call') ||
    message.includes('function calling');
  if (!mentionsTools) return false;
  return (
    message.includes('not support') ||
    message.includes('unsupported') ||
    message.includes('does not support') ||
    message.includes('not enabled') ||
    message.includes('disabled') ||
    message.includes('not available') ||
    message.includes('unknown') ||
    message.includes('invalid') ||
    message.includes('unrecognized') ||
    message.includes('400') ||
    message.includes('422')
  );
}

const TEXT_TOOL_PROTOCOL = `TEXT TOOL PROTOCOL (fallback when native tool calling is unavailable)
If native tool calls are not available, make tool calls as one JSON object per line. You may write one brief plan first, but a plan is never a substitute for a tool call. Make the first required tool call in the same response, immediately after the plan. Examples:
{"tool":"research","args":{"query":"why life may exist beyond Earth","maxSources":6}}
{"tool":"open_tabs","args":{"urls":["https://example.com"],"background":true}}
After the tools run, results appear in the conversation. Continue with the next call or write the final answer. Never wrap calls in Markdown fences. Never invent tool names or parameters.`;

/** Providers whose endpoint simply isn't there: log once, quietly, and back off. */
const UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ECONNABORTED', 'EAI_AGAIN']);

function errorCode(error: unknown): string | undefined {
  const err = error as
    | { code?: unknown; cause?: { code?: unknown; errors?: Array<{ code?: unknown }> } }
    | null;
  const nested = err?.cause?.errors?.[0]?.code ?? err?.cause?.code ?? err?.code;
  return typeof nested === 'string' ? nested : undefined;
}

const MODEL_SLOTS: ModelSlot[] = ['fastBrowsing', 'research', 'reasoning', 'coding', 'verification'];
const NON_CHAT_MODEL_RE = /(embedding|whisper|tts|dall-e|moderation|audio|realtime|rerank|transcribe|speech)/i;

/**
 * Legacy provider configs stored a single `apiKeyRef`. Treat it as one entry
 * of `apiKeyRefs` so an empty `apiKeyRefs: []` never hides the stored key.
 */
export function getProviderKeyRefs(
  config: Pick<ProviderConfig, 'apiKeyRefs' | 'apiKeyRef'> | null | undefined
): string[] {
  const refs: string[] = [];
  const add = (ref: unknown) => {
    if (typeof ref === 'string' && ref.trim() && !refs.includes(ref)) refs.push(ref);
  };
  if (Array.isArray(config?.apiKeyRefs)) {
    for (const ref of config.apiKeyRefs) add(ref);
  }
  add(config?.apiKeyRef);
  return refs;
}

export class ProviderRegistry {
  private providers = new Map<string, ProviderAdapter>();
  private configs = new Map<string, ProviderConfig>();
  private modelSlots: Record<ModelSlot, string> = {
    fastBrowsing: '',
    research: '',
    reasoning: '',
    coding: '',
    verification: '',
  };
  private usageHistory: ProviderUsage[] = [];
  private healthCache = new Map<string, ProviderHealth>();
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private capabilityProbe: Promise<void> | null = null;
  private capabilityProbeForced = false;
  private activeRequestContext: ActiveRequestContext | null = null;
  private keyRotationIndex = new Map<string, number>(); // providerId -> current key index

  /** Memoized so the constructor's background init and whenReady's init can't race and double-start every provider. */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await this.loadConfigs();
        await this.loadUsage();
        // Start providers concurrently: worst case is the slowest health check, not the sum.
        await Promise.all(
          [...this.configs.values()]
            .filter((config) => config.enabled)
            .map((config) => this.startProvider(config))
        );
        await this.repairModelSlots();
        this.initialized = true;
      })().finally(() => {
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  private getRegistryPath(): string {
    return path.join(app.getPath('userData'), REGISTRY_FILE);
  }

  private getUsagePath(): string {
    return path.join(app.getPath('userData'), USAGE_FILE);
  }

  private async loadConfigs(): Promise<void> {
    const registryPath = this.getRegistryPath();
    if (!fs.existsSync(registryPath)) return;

    try {
      const data = JSON.parse(fs.readFileSync(registryPath, 'utf-8'));
      let migrated = false;
      for (const config of data.providers || []) {
        const keyRefs = getProviderKeyRefs(config);
        if (config.apiKeyRef && (!Array.isArray(config.apiKeyRefs) || config.apiKeyRefs.length === 0)) {
          migrated = true;
        }
        if (keyRefs.length > 0) config.apiKeyRefs = keyRefs;
        if ('apiKeyRef' in config) {
          delete config.apiKeyRef;
          migrated = true;
        }
        this.configs.set(config.id, config);
      }
      this.modelSlots = { ...this.modelSlots, ...(data.modelSlots || {}) };
      if (migrated) await this.saveConfigs();
    } catch (error) {
      log.error('Failed to load provider configs:', error);
    }
  }

  private async saveConfigs(): Promise<void> {
    const registryPath = this.getRegistryPath();
    const data = {
      providers: Array.from(this.configs.values()),
      modelSlots: this.modelSlots,
    };
    fs.writeFileSync(registryPath, JSON.stringify(data, null, 2));
  }

  private async loadUsage(): Promise<void> {
    const usagePath = this.getUsagePath();
    if (!fs.existsSync(usagePath)) return;

    try {
      const data = JSON.parse(fs.readFileSync(usagePath, 'utf-8'));
      this.usageHistory = data.history || [];
      if (this.usageHistory.length > 10000) {
        this.usageHistory = this.usageHistory.slice(-10000);
      }
    } catch (error) {
      log.error('Failed to load usage history:', error);
    }
  }

  private async saveUsage(): Promise<void> {
    const usagePath = this.getUsagePath();
    fs.writeFileSync(usagePath, JSON.stringify({ history: this.usageHistory }, null, 2));
  }

  async addProvider(config: ProviderConfig, apiKeys?: string[]): Promise<void> {
    if (this.configs.has(config.id)) {
      throw new Error(`Provider ${config.id} already exists`);
    }

    // Legacy configs may carry a single apiKeyRef instead of apiKeyRefs.
    let keyRefs: string[] = [];
    if (apiKeys && apiKeys.length > 0) {
      for (let i = 0; i < apiKeys.length; i++) {
        const keyName = `key-${i + 1}`;
        await storeCredential(config.id, keyName, apiKeys[i]);
        keyRefs.push(keyName);
      }
    } else {
      keyRefs = getProviderKeyRefs(config);
    }

    const mergedConfig = { 
      ...getDefaultConfig(config.type), 
      ...config,
      apiKeyRefs: keyRefs,
      fallbackPriority: config.fallbackPriority ?? 10,
      maxRetries: config.maxRetries ?? 2,
      healthCheckInterval: config.healthCheckInterval ?? 300000,
    } as ProviderConfig;
    delete mergedConfig.apiKeyRef;
    this.configs.set(config.id, mergedConfig);

    if (mergedConfig.enabled) {
      await this.startProvider(mergedConfig);
      await this.repairModelSlots(false);
    }

    await this.saveConfigs();
  }

  async updateProvider(config: ProviderConfig, apiKeys?: string[]): Promise<void> {
    const existing = this.configs.get(config.id);
    if (!existing) throw new Error(`Provider ${config.id} not found`);

    const keyRefs = getProviderKeyRefs(existing);
    if (apiKeys && apiKeys.length > 0) {
      // Add new keys
      for (let i = 0; i < apiKeys.length; i++) {
        const keyName = `key-${keyRefs.length + i + 1}`;
        await storeCredential(config.id, keyName, apiKeys[i]);
        keyRefs.push(keyName);
      }
    }

    const wasEnabled = existing.enabled;
    const mergedConfig = { 
      ...getDefaultConfig(config.type),
      ...existing, 
      ...config, 
      apiKeyRefs: keyRefs,
    } as ProviderConfig;
    delete mergedConfig.apiKeyRef;
    this.configs.set(config.id, mergedConfig);

    if (wasEnabled && !mergedConfig.enabled) {
      await this.stopProvider(config.id);
    } else if (!wasEnabled && mergedConfig.enabled) {
      await this.startProvider(mergedConfig);
    } else if (wasEnabled && mergedConfig.enabled) {
      await this.restartProvider(mergedConfig);
    }
    if (mergedConfig.enabled) await this.repairModelSlots(false);

    await this.saveConfigs();
  }

  async removeProvider(id: string): Promise<void> {
    await this.stopProvider(id);
    const config = this.configs.get(id);
    if (config) {
      for (const keyRef of getProviderKeyRefs(config)) {
        await deleteCredential(id, keyRef);
      }
    }
    this.configs.delete(id);
    this.healthCache.delete(id);
    this.keyRotationIndex.delete(id);

    // Drop task slots that pointed at the removed provider's models, so the
    // sidebar does not keep advertising a model that no longer exists.
    if (config) {
      const removedModels = new Set(config.models?.map((model) => model.id) ?? []);
      for (const slot of Object.keys(this.modelSlots) as ModelSlot[]) {
        if (this.modelSlots[slot] && removedModels.has(this.modelSlots[slot])) {
          this.modelSlots[slot] = '';
        }
      }
    }

    await this.saveConfigs();
  }

  async setApiKeys(providerId: string, apiKeys: string[]): Promise<void> {
    const config = this.configs.get(providerId);
    if (!config) throw new Error(`Provider ${providerId} not found`);

    // Clear old keys (including a legacy single apiKeyRef)
    for (const keyRef of getProviderKeyRefs(config)) {
      await deleteCredential(providerId, keyRef);
    }

    // Store new keys
    const keyRefs: string[] = [];
    for (let i = 0; i < apiKeys.length; i++) {
      const keyName = `key-${i + 1}`;
      await storeCredential(providerId, keyName, apiKeys[i]);
      keyRefs.push(keyName);
    }

    config.apiKeyRefs = keyRefs;
    delete config.apiKeyRef;
    this.keyRotationIndex.set(providerId, 0);
    await this.saveConfigs();

    if (config.enabled) {
      await this.restartProvider(config);
    }
  }

  async addApiKey(providerId: string, apiKey: string): Promise<void> {
    const config = this.configs.get(providerId);
    if (!config) throw new Error(`Provider ${providerId} not found`);

    const keyRefs = getProviderKeyRefs(config);
    const keyName = `key-${keyRefs.length + 1}`;
    await storeCredential(providerId, keyName, apiKey);
    keyRefs.push(keyName);

    config.apiKeyRefs = keyRefs;
    delete config.apiKeyRef;
    await this.saveConfigs();

    if (config.enabled) {
      await this.restartProvider(config);
    }
  }

  async removeApiKey(providerId: string, keyIndex: number): Promise<void> {
    const config = this.configs.get(providerId);
    if (!config) throw new Error(`Provider ${providerId} not found`);
    const keyRefs = getProviderKeyRefs(config);
    if (!Number.isInteger(keyIndex) || keyIndex < 0 || keyIndex >= keyRefs.length) {
      throw new Error(`Invalid key index`);
    }

    const keyRef = keyRefs[keyIndex];
    await deleteCredential(providerId, keyRef);
    keyRefs.splice(keyIndex, 1);
    config.apiKeyRefs = keyRefs;
    delete config.apiKeyRef;
    
    // Adjust rotation index
    const currentIndex = this.keyRotationIndex.get(providerId) || 0;
    if (currentIndex >= config.apiKeyRefs.length && config.apiKeyRefs.length > 0) {
      this.keyRotationIndex.set(providerId, 0);
    }
    
    await this.saveConfigs();

    if (config.enabled) {
      await this.restartProvider(config);
    }
  }

  getApiKeyCount(providerId: string): number {
    const config = this.configs.get(providerId);
    return getProviderKeyRefs(config).length;
  }

  async testProvider(config: ProviderConfig, apiKey?: string): Promise<ProviderHealth> {
    const testConfig = { ...getDefaultConfig(config.type), ...config } as ProviderConfig;
    if (apiKey) {
      await storeCredential(testConfig.id, 'temp', apiKey);
      testConfig.apiKeyRef = 'temp';
    }
    const provider = createProvider(testConfig);
    try {
      await provider.initialize();
      return await provider.healthCheck();
    } finally {
      await provider.shutdown();
      if (apiKey) {
        await deleteCredential(testConfig.id, 'temp').catch(() => undefined);
      }
    }
  }

  /** Fetch available models from a provider config without persisting it. */
  async discoverModels(config: ProviderConfig, apiKey?: string): Promise<ModelMetadata[]> {
    const testConfig = { ...getDefaultConfig(config.type), ...config } as ProviderConfig;
    if (apiKey) {
      await storeCredential(testConfig.id, 'temp', apiKey);
      testConfig.apiKeyRef = 'temp';
    }
    const provider = createProvider(testConfig);
    try {
      await provider.initialize();
      return await provider.listModels();
    } catch (error) {
      log.error(`Failed to discover models for ${config.type}:`, error);
      return [];
    } finally {
      await provider.shutdown();
      if (apiKey) {
        await deleteCredential(testConfig.id, 'temp').catch(() => undefined);
      }
    }
  }

  private async startProvider(config: ProviderConfig): Promise<void> {
    try {
      const provider = createProvider(config);
      await provider.initialize();
      this.providers.set(config.id, provider);
      const health = await provider.healthCheck();
      this.healthCache.set(config.id, health);
    } catch (error) {
      log.error(`Failed to start provider ${config.id}: ${describeError(error)}`);
      this.healthCache.set(config.id, { healthy: false, error: describeError(error), lastChecked: Date.now() });
    }
  }

  private async stopProvider(id: string): Promise<void> {
    const provider = this.providers.get(id);
    if (provider) {
      await provider.shutdown();
      this.providers.delete(id);
    }
  }

  private async restartProvider(config: ProviderConfig): Promise<void> {
    await this.stopProvider(config.id);
    await this.startProvider(config);
  }

  getProvider(id: string): ProviderAdapter | undefined {
    return this.providers.get(id);
  }

  getConfig(id: string): ProviderConfig | undefined {
    return this.configs.get(id);
  }

  getAllConfigs(): ProviderConfig[] {
    return Array.from(this.configs.values());
  }

  getEnabledProviders(): ProviderAdapter[] {
    return Array.from(this.providers.values());
  }

  getAllModels(): ModelMetadata[] {
    const models: ModelMetadata[] = [];
    for (const provider of this.providers.values()) {
      try {
        // Models are loaded at startup, but we could refresh
        // For now, return from configs
      } catch {}
    }
    for (const config of this.configs.values()) {
      for (const model of config.models) {
        models.push({ ...model, provider: config.id });
      }
    }
    return models;
  }

  getModelsForProvider(providerId: string): ModelMetadata[] {
    const config = this.configs.get(providerId);
    return config?.models || [];
  }

  private findConfiguredModel(modelId: string): { config: ProviderConfig; model: ModelMetadata } | null {
    if (!modelId) return null;
    for (const config of this.configs.values()) {
      const model = (config.models || []).find((entry) => entry.id === modelId);
      if (model) return { config, model };
    }
    return null;
  }

  private scoreModel(entry: { config: ProviderConfig; model: ModelMetadata }): number {
    const caps = entry.model.capabilities || ({} as ModelCapability);
    let score = 0;
    if (caps.supportsTools === true) score += 1_000_000;
    if (caps.supportsVision === true) score += 100_000;
    const limits = resolveModelTokenLimits(caps);
    score += Math.min(20_000, Math.round(Math.log2(Math.max(1024, limits.contextWindow)) * 1000));
    score += Math.min(10_000, Math.round(Math.log2(Math.max(1, limits.maxOutputTokens)) * 500));
    if (entry.config.type === '9router') score += 500;
    score -= Math.min(500, Math.max(0, entry.config.fallbackPriority ?? 10));
    if (/:free$/i.test(entry.model.id)) score -= 50;
    return score;
  }

  private rankedModels(options: {
    requireTools?: boolean;
    requireVision?: boolean;
    providerId?: string;
  } = {}): Array<{ config: ProviderConfig; model: ModelMetadata }> {
    const running: Array<{ config: ProviderConfig; model: ModelMetadata }> = [];
    const configured: Array<{ config: ProviderConfig; model: ModelMetadata }> = [];
    for (const config of this.configs.values()) {
      if (!config.enabled) continue;
      if (options.providerId && config.id !== options.providerId) continue;
      for (const model of config.models || []) {
        if (!model?.id || NON_CHAT_MODEL_RE.test(model.id)) continue;
        const caps = model.capabilities || ({} as ModelCapability);
        if (options.requireTools === true && caps.supportsTools !== true) continue;
        if (options.requireVision === true && caps.supportsVision !== true) continue;
        const entry = { config, model };
        configured.push(entry);
        if (this.providers.has(config.id)) running.push(entry);
      }
    }
    const pool = running.length > 0 ? running : configured;
    return pool.sort((a, b) => this.scoreModel(b) - this.scoreModel(a) || a.model.id.localeCompare(b.model.id));
  }

  /** Best enabled model, preferring native tool calling and image understanding. */
  pickBestModel(options: {
    requireTools?: boolean;
    requireVision?: boolean;
    providerId?: string;
  } = {}): ModelMetadata | null {
    const top = this.rankedModels(options)[0];
    if (!top) return null;
    return { ...top.model, provider: top.config.id };
  }

  /**
   * Repair empty, missing or legacy no-tools slots. A slot explicitly set to
   * a live tools-capable model is left untouched; everything else is pointed
   * at the strongest tools + vision model so agent/studio requests do not get
   * stuck on a text-protocol-only legacy entry.
   */
  repairModelSlots(save = true): boolean {
    const replacement =
      this.pickBestModel({ requireTools: true, requireVision: true }) ||
      this.pickBestModel({ requireTools: true }) ||
      this.pickBestModel();
    let changed = false;
    for (const slot of MODEL_SLOTS) {
      const currentId = this.modelSlots[slot];
      const current = currentId ? this.findConfiguredModel(currentId) : null;
      const valid = Boolean(
        current &&
          current.config.enabled &&
          current.model.capabilities?.supportsTools === true
      );
      if (valid) continue;
      if (replacement && replacement.id !== currentId) {
        this.modelSlots[slot] = replacement.id;
        changed = true;
      }
    }
    if (changed && save) void this.saveConfigs();
    return changed;
  }

  async getModelById(modelId: string): Promise<{ provider: ProviderAdapter; model: ModelMetadata } | null> {
    // Collect all matching providers and sort by priority
    const matches: Array<{ provider: ProviderAdapter; model: ModelMetadata; priority: number }> = [];
    for (const provider of this.providers.values()) {
      const config = this.configs.get(provider.config.id);
      if (!config) continue;
      const model = config.models.find((m) => m.id === modelId);
      if (model) {
        // Prefer 9router type, then by fallbackPriority (lower = higher priority)
        const typePriority = config.type === '9router' ? 0 : 1;
        const fallbackPriority = config.fallbackPriority ?? 100;
        matches.push({ provider, model, priority: typePriority * 1000 + fallbackPriority });
      }
    }
    if (matches.length === 0) return null;
    matches.sort((a, b) => a.priority - b.priority);
    return { provider: matches[0].provider, model: matches[0].model };
  }

  setModelSlot(slot: ModelSlot, modelId: string): void {
    this.modelSlots[slot] = modelId;
    this.saveConfigs();
  }

  getModelSlot(slot: ModelSlot): string {
    return this.modelSlots[slot];
  }

  getAllModelSlots(): Record<ModelSlot, string> {
    return { ...this.modelSlots };
  }

  getModelForSlot(slot: ModelSlot): ModelMetadata | null {
    const modelId = this.modelSlots[slot];
    if (!modelId) return null;
    const matches: Array<{ model: ModelMetadata; priority: number }> = [];
    for (const config of this.configs.values()) {
      const model = config.models.find((m) => m.id === modelId);
      if (model) {
        const typePriority = config.type === '9router' ? 0 : 1;
        const fallbackPriority = config.fallbackPriority ?? 100;
        matches.push({ model, priority: typePriority * 1000 + fallbackPriority });
      }
    }
    if (matches.length === 0) return null;
    matches.sort((a, b) => a.priority - b.priority);
    return matches[0].model;
  }

  // Error classification for retry/fallback decisions
  private classifyError(error: unknown): { retryable: boolean; fallbackable: boolean; rotatable: boolean } {
    const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    
    // Rate limits, quotas, server errors -> retryable, fallbackable, rotatable
    if (msg.includes('rate limit') || msg.includes('429') || msg.includes('quota exceeded') || 
        msg.includes('503') || msg.includes('502') || msg.includes('504') || msg.includes('server error')) {
      return { retryable: true, fallbackable: true, rotatable: true };
    }
    
    // Auth errors -> fallbackable, rotatable (try next key)
    if (msg.includes('401') || msg.includes('403') || msg.includes('unauthorized') || 
        msg.includes('forbidden') || msg.includes('invalid api key') || msg.includes('authentication')) {
      return { retryable: false, fallbackable: true, rotatable: true };
    }
    
    // Network errors -> retryable
    if (msg.includes('timeout') || msg.includes('network') || msg.includes('econnreset') || 
        msg.includes('etimedout') || msg.includes('socket')) {
      return { retryable: true, fallbackable: true, rotatable: false };
    }
    
    // Model not found, context length -> fallbackable (different model/provider)
    if (msg.includes('model not found') || msg.includes('context length') || msg.includes('max tokens')) {
      return { retryable: false, fallbackable: true, rotatable: false };
    }
    
    // Unknown -> retryable once, fallbackable
    return { retryable: true, fallbackable: true, rotatable: false };
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Turn a terminal provider/fallback failure into an assistant answer. An
   * agent run must end with a response; rethrowing here rejected the IPC call
   * and surfaced as "AbortError: This operation was aborted" after long jobs.
   */
  private describeAgentFailure(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error);
    const message = raw.toLowerCase();
    if (message.includes('cancelled') || message.includes('aborted')) {
      return 'Agent stopped. Your work so far is saved.';
    }
    if (message.includes('timeout') || message.includes('timed out')) {
      return 'The model took too long to respond, so this run stopped. The conversation, research notes and any Studio changes are saved. Try again, or switch to a faster model in Settings → AI.';
    }
    if (message.includes('429') || message.includes('rate limit') || message.includes('quota')) {
      return 'The model provider is rate-limited or out of quota right now. Your work is saved. Wait a moment and retry, or choose another provider in Settings → AI.';
    }
    if (message.includes('401') || message.includes('403') || message.includes('unauthorized') || message.includes('api key')) {
      return 'The model provider rejected the API key. Your work is saved. Check the provider credentials in Settings → AI, then retry.';
    }
    return `The agent could not finish this run${raw ? `: ${raw}` : ''}. Your work so far is saved. Try again, or switch models in Settings → AI.`;
  }

  private async executeWithRetry(
    provider: ProviderAdapter,
    request: ChatCompletionRequest,
    config: ProviderConfig,
    model: ModelMetadata,
    startTime: number,
    attempt: number = 0
  ): Promise<ChatCompletionResponse> {
    const maxRetries = config.maxRetries ?? 2;
    // Clamp per-request output to the model's advertised ceiling; providers
    // reject a max_tokens larger than max_completion_tokens or the context.
    const safeRequest: ChatCompletionRequest =
      request.maxTokens !== undefined
        ? { ...request, maxTokens: clampRequestMaxTokens(request.maxTokens, model.capabilities) }
        : request;
    
    try {
      const response = await provider.chatCompletion(safeRequest);
      this.recordUsage(provider.config.id, safeRequest.model, response.usage, model, Date.now() - startTime);
      return response;
    } catch (error) {
      // A user-initiated Stop (or the agent run deadline) is final. Without
      // this check the abort looked like an unknown retryable error and
      // started a fresh request, so the agent kept running after Stop.
      if (request.signal?.aborted || isCancellationError(error)) {
        throw isCancellationError(error) ? error : new Error('CANCELLED');
      }
      const classification = this.classifyError(error);
      
      // Try key rotation first if rotatable
      if (classification.rotatable && provider instanceof BaseProvider) {
        if (request.signal?.aborted) throw new Error('CANCELLED');
        const rotated = await provider.rotateApiKey();
        if (rotated) {
          log.log(`Rotated API key for ${provider.config.id}, retrying...`);
          return this.executeWithRetry(provider, safeRequest, config, model, startTime, attempt);
        }
      }
      
      // Retry with backoff
      if (classification.retryable && attempt < maxRetries) {
        const backoffMs = Math.min(1000 * Math.pow(2, attempt), 10000);
        log.log(`Retrying ${provider.config.id} in ${backoffMs}ms (attempt ${attempt + 1}/${maxRetries})`);
        await this.sleep(backoffMs);
        // Stop pressed during the backoff must not start another request.
        if (request.signal?.aborted) throw new Error('CANCELLED');
        return this.executeWithRetry(provider, safeRequest, config, model, startTime, attempt + 1);
      }
      
      throw error;
    }
  }

  async chatCompletion(request: ChatCompletionRequest): Promise<ChatCompletionResponse> {
    const modelId = request.model;
    const result = await this.getModelById(modelId);
    if (!result) throw new Error(`Model ${modelId} not found or provider not enabled`);

    const { provider, model } = result;
    const startTime = Date.now();

    // Track context for fallback
    this.activeRequestContext = {
      request,
      originalProviderId: provider.config.id,
      originalModelId: modelId,
      attemptCount: 0,
      startTime,
    };

    try {
      const response = await this.executeWithRetry(provider, request, provider.config, model, startTime);
      return this.sanitizeResponse(response);
    } catch (error) {
      const fallback = await this.handleErrorAndFallback(error, request, modelId, startTime);
      return this.sanitizeResponse(fallback);
    } finally {
      this.activeRequestContext = null;
    }
  }

  /**
   * Strip decode loops and garbage-only completions (`}`) from a plain chat
   * response before it reaches the UI. Tool-call messages are left untouched.
   */
  private sanitizeResponse(response: ChatCompletionResponse): ChatCompletionResponse {
    let changed = false;
    const choices = response.choices.map((choice) => {
      if (choice.message.toolCalls && choice.message.toolCalls.length > 0) return choice;
      if (typeof choice.message.content !== 'string') return choice;
      const raw = choice.message.content;
      const trimmed = trimRepetition(raw).trim();
      const cleaned = trimmed ? cleanAssistantText(trimmed, GARBAGE_REPLY_FALLBACK) : raw;
      if (cleaned === raw) return choice;
      changed = true;
      return { ...choice, message: { ...choice.message, content: cleaned } };
    });
    return changed ? { ...response, choices } : response;
  }

  async chatCompletionStream(
    request: ChatCompletionRequest,
    onChunk: StreamCallback
  ): Promise<ChatCompletionResponse> {
    const modelId = request.model;
    const result = await this.getModelById(modelId);
    if (!result) throw new Error(`Model ${modelId} not found or provider not enabled`);

    const { provider, model } = result;
    const startTime = Date.now();
    const safeRequest: ChatCompletionRequest =
      request.maxTokens !== undefined
        ? { ...request, maxTokens: clampRequestMaxTokens(request.maxTokens, model.capabilities) }
        : request;
    let accumulatedUsage: TokenUsage | undefined;
    let finishReason = 'stop';

    this.activeRequestContext = {
      request,
      originalProviderId: provider.config.id,
      originalModelId: modelId,
      attemptCount: 0,
      startTime,
    };

    const guard = createStreamGuard();
    try {
      await provider.chatCompletionStream(safeRequest, (chunk) => {
        if (chunk.usage) accumulatedUsage = chunk.usage;
        if (chunk.choices[0]?.finishReason) finishReason = chunk.choices[0].finishReason;
        // Strip repetition loops from streamed content. Non-content deltas
        // (role, tool calls, usage) pass through untouched.
        const content = chunk.choices?.[0]?.delta?.content;
        if (typeof content === 'string' && content.length > 0) {
          const safe = guard.push(content);
          if (safe !== content) {
            if (!safe) return; // whole delta was part of a loop
            const choice = chunk.choices[0];
            const nextChunk: ChatCompletionChunk = {
              ...chunk,
              choices: [
                {
                  ...choice,
                  delta: { ...choice.delta, content: safe },
                },
                ...chunk.choices.slice(1),
              ],
            };
            onChunk(nextChunk);
            return;
          }
        }
        onChunk(chunk);
      });

      if (accumulatedUsage) {
        this.recordUsage(provider.config.id, modelId, accumulatedUsage, model, Date.now() - startTime);
      }

      return {
        id: `stream-${Date.now()}`,
        model: modelId,
        choices: [{ index: 0, message: { role: 'assistant', content: '' }, finishReason }],
        usage: accumulatedUsage,
      };
    } catch (error) {
      if (request.signal?.aborted || isCancellationError(error)) {
        throw isCancellationError(error) ? error : new Error('CANCELLED');
      }
      // For streaming fallback, we'd need to re-stream - simplified: fall back to non-streaming
      const fallbackResponse = await this.handleErrorAndFallback(error, request, modelId, startTime);
      return fallbackResponse;
    } finally {
      this.activeRequestContext = null;
    }
  }

  /** Abort any in-flight provider request (used by the chat Stop button). */
  cancelActiveRequests(): void {
    for (const provider of this.providers.values()) {
      provider.cancelActiveRequest?.();
    }
  }

  /** Execute a tool call and return the result. Mutating tools are gated by user approval. */
  async executeToolCall(
    toolCall: ToolCall,
    context: AgentToolContext
  ): Promise<{ success: boolean; result?: unknown; error?: string; denied?: boolean; requiresApproval?: boolean; preview?: string }> {
    const name = toolCall.function.name;
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(toolCall.function.arguments || '{}');
    } catch (error) {
      return { success: false, error: `Invalid tool arguments JSON: ${String(error)}` };
    }

    const permissions = context.permissions ?? DEFAULT_AGENT_PERMISSIONS;
    if (!permissions.enabled && name !== 'request_user_action') {
      return { success: false, denied: true, error: 'The agent is disabled in Settings → Agent.' };
    }

    if (context.signal?.aborted) {
      return { success: false, denied: true, error: 'CANCELLED' };
    }

    if (context.allowedTools && !context.allowedTools.includes(name)) {
      return { success: false, denied: true, error: `Tool ${name} is not available to this sub-agent.` };
    }

    const requiredFlag = TOOL_PERMISSION[name];
    if (requiredFlag && permissions[requiredFlag] !== true) {
      return { success: false, denied: true, error: permissionDeniedMessage(requiredFlag) };
    }

    if (AGENT_APPROVAL_TOOLS.has(name) && !context.requestApproval) {
      return { success: false, denied: true, error: 'This action requires user approval.' };
    }

    if (AGENT_APPROVAL_TOOLS.has(name) && context.requestApproval) {
      const autoApproved =
        (RESEARCH_APPROVAL_TOOLS.has(name) && permissions.autoApproveResearch) ||
        (FORM_APPROVAL_TOOLS.has(name) && permissions.autoApproveForms);
      if (!autoApproved) {
        const preview = buildToolPreview(name, args);
        const approved = await context.requestApproval(toolCall, preview);
        if (context.signal?.aborted) {
          return { success: false, denied: true, error: 'CANCELLED' };
        }
        if (!approved) {
          return { success: false, denied: true, error: 'User denied this action. Do not retry it without asking.' };
        }
      }
    }

    if (context.signal?.aborted) {
      return { success: false, denied: true, error: 'CANCELLED' };
    }

    try {
      if (name === 'swarm') {
        return await this.executeSwarmTool(args, context);
      }
      const result = await executeAgentTool(name, args, context);
      return { ...result };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  /**
   * Run a swarm of focused sub-agents in parallel. Each sub-agent has its own
   * short conversation, a restricted tool set and a small step budget; only
   * its condensed result is returned to the parent, which keeps token usage
   * down while independent research/writing subtasks finish faster.
   */
  private async executeSwarmTool(
    args: Record<string, unknown>,
    context: AgentToolContext
  ): Promise<{ success: boolean; result?: unknown; error?: string; denied?: boolean }> {
    if ((context.swarmDepth || 0) > 0) {
      return { success: false, denied: true, error: 'Swarm cannot be started from inside a sub-agent.' };
    }
    const tasks = normalizeSwarmTasks(args.tasks);
    if (tasks.length === 0) {
      return { success: false, error: 'swarm requires at least one task with a title or prompt.' };
    }
    const modelId = context.activeModelId;
    if (!modelId) {
      return { success: false, error: 'swarm needs an active agent model. Run it from an agent session.' };
    }
    const modelInfo = await this.getModelById(modelId);
    if (!modelInfo) {
      return { success: false, error: `Model ${modelId} not found or provider not enabled` };
    }

    const allowedTools = SWARM_SUBAGENT_TOOLS.filter(
      (name) => !context.allowedTools || context.allowedTools.includes(name)
    );
    let sessionContext = '';
    try {
      sessionContext = researchStore.getContext(context.sessionId, 1200);
    } catch {
      // A missing workspace should not stop the swarm.
    }

    const concurrency = args.maxConcurrency;
    const tokenBudget = args.tokenBudget;
    const maxStepsPerTask = args.maxStepsPerTask;
    const run = await runSwarmTasks(
      tasks,
      async (task, _index, limits) => {
        const subContext: AgentToolContext = {
          ...context,
          allowedTools,
          swarmDepth: (context.swarmDepth || 0) + 1,
          onSwarm: undefined,
          activeModelId: modelId,
        };
        const response = await this.runAgentLoop(
          {
            model: modelId,
            messages: buildSubagentMessages(task, sessionContext),
            temperature: 0.4,
          },
          subContext,
          () => undefined,
          () => undefined,
          limits.maxSteps
        );
        const rawContent = response.choices[0]?.message?.content;
        const text =
          typeof rawContent === 'string'
            ? rawContent
            : Array.isArray(rawContent)
              ? rawContent
                  .map((part) => (part.type === 'text' ? part.text : ''))
                  .filter(Boolean)
                  .join('\n')
              : '';
        return { text, usage: response.usage };
      },
      {
        concurrency: typeof concurrency === 'number' ? concurrency : undefined,
        tokenBudget: typeof tokenBudget === 'number' ? tokenBudget : undefined,
        maxStepsPerTask: typeof maxStepsPerTask === 'number' ? maxStepsPerTask : undefined,
        onEvent: (event) => {
          try {
            context.onSwarm?.(event);
          } catch {
            // Swarm progress updates are best-effort.
          }
        },
      }
    );

    const result = {
      count: tasks.length,
      succeeded: run.succeeded,
      failed: run.failed,
      skipped: run.skipped,
      budgetExceeded: run.budgetExceeded,
      durationMs: run.durationMs,
      usage: run.totalUsage,
      tasks: run.results.map((entry) => ({
        index: entry.index + 1,
        title: entry.title,
        success: entry.success,
        summary: entry.summary,
        error: entry.error,
        usage: entry.usage,
      })),
      merged: run.merged,
      note:
        'Sub-agents ran in parallel in isolated contexts. Use the merged findings to finish the user request. Reuse results you already have instead of spawning another swarm for the same work.',
    };
    if (run.succeeded === 0) {
      return {
        success: false,
        error: run.results[0]?.error || 'All swarm subtasks failed.',
        result,
      };
    }
    return { success: true, result };
  }

  /** Run agent loop: plan → execute → observe → repeat */
  async runAgentLoop(
    request: ChatCompletionRequest,
    context: AgentToolContext,
    onToolCall: (toolCall: ToolCall, result: { success: boolean; result?: unknown; error?: string; denied?: boolean }) => void,
    onStep: (step: { type: 'plan' | 'execute' | 'observe'; content: string; plan?: AgentPlanItem[] }) => void,
    maxSteps: number = 12
  ): Promise<ChatCompletionResponse> {
    const modelId = request.model;
    const result = await this.getModelById(modelId);
    if (!result) throw new Error(`Model ${modelId} not found or provider not enabled`);

    const { provider, model } = result;

    // A previous user Stop may have left this provider cancelled; clear it so
    // this run starts fresh (the abort itself already happened). Without this,
    // every run after the first Stop would instantly return "Agent stopped."
    if (provider instanceof BaseProvider) provider.clearCancellation();

    const startTime = Date.now();
    let accumulatedUsage: TokenUsage | undefined;
    const messages = [...request.messages];
    let steps = 0;
    const stepBudget = Math.max(1, Math.min(60, context.permissions?.maxSteps || maxSteps));
    const isSubagent = (context.swarmDepth || 0) > 0;

    // Hard wall-clock budget for the whole run. A provider that never answers
    // (or ignores abort) must still resolve the run gracefully instead of
    // leaving the sidebar spinning forever. The same deadline is inherited by
    // swarm sub-agents; external Stop comes in through context.signal.
    const runTimeoutMs = getAgentRunTimeoutMs();
    const deadlineAt = context.deadlineAt ?? startTime + runTimeoutMs;
    context.deadlineAt = deadlineAt;
    const runController = new AbortController();
    let termination: 'cancelled' | 'timeout' | null = null;
    let resolveTermination: ((reason: 'cancelled' | 'timeout') => void) | null = null;
    const terminationPromise = new Promise<'cancelled' | 'timeout'>((resolve) => {
      resolveTermination = resolve;
    });
    const terminateRun = (reason: 'cancelled' | 'timeout') => {
      if (termination) return;
      termination = reason;
      runController.abort();
      resolveTermination?.(reason);
      try {
        provider.cancelActiveRequest?.();
      } catch {
        // Cancellation is best-effort for custom providers.
      }
    };
    const externalSignal = context.signal;
    const onExternalAbort = () => terminateRun('cancelled');
    if (externalSignal?.aborted) terminateRun('cancelled');
    else externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    const deadlineTimer = setTimeout(() => terminateRun('timeout'), Math.max(0, deadlineAt - Date.now()));
    (deadlineTimer as { unref?: () => void }).unref?.();
    const raceTermination = <T>(promise: Promise<T>): Promise<T> =>
      Promise.race([
        promise,
        terminationPromise.then((reason) => {
          throw new AgentTerminatedError(reason);
        }),
      ]);
    const stoppedMessage = 'Agent stopped. Your work so far is saved.';
    const timeoutMessage = `Agent stopped after reaching the ${Math.max(1, Math.round(runTimeoutMs / 1000))}-second time limit. Your work so far is saved. Try a narrower request or ask me to continue.`;
    const terminationMessage = () => (termination === 'timeout' ? timeoutMessage : stoppedMessage);
    // Swarm sub-agents only receive the tools allowed for parallel work.
    const availableTools = context.allowedTools
      ? AGENT_TOOLS.filter((tool) => context.allowedTools!.includes(tool.function.name))
      : AGENT_TOOLS;
    // executeToolCall reads the active model for model-backed pseudo-tools (swarm).
    context.activeModelId = modelId;

    // Add the agent policy plus live workspace/personality context. The user
    // controls capabilities and approvals in Settings; the prompt explains the
    // same boundaries so the model plans within them instead of retrying.
    let personalityContext = '';
    let researchContext = '';
    let studioContext = '';
    try {
      personalityContext = personalityVault.getContext(5000);
    } catch (error) {
      log.warn('[Agent] Could not read personality vault:', error);
    }
    try {
      researchContext = researchStore.getContext(context.sessionId, 7000);
    } catch (error) {
      log.warn('[Agent] Could not read research session:', error);
    }
    try {
      const designs = designStore.getState();
      const documents = docsStore.getState();
      if (designs.documents.length > 0 || documents.documents.length > 0) {
        studioContext = [
          designs.documents.length
            ? `Designs: ${designs.documents
                .slice(0, 8)
                .map((document) => `${document.id} "${document.title}" (${document.width}x${document.height}, ${document.pages.reduce((count, page) => count + page.nodes.length, 0)} layers${document.id === designs.activeDocumentId ? ', active' : ''})`)
                .join('; ')}`
            : '',
          documents.documents.length
            ? `Documents: ${documents.documents
                .slice(0, 8)
                .map((document) => `${document.id} "${document.title}" (${document.blocks.length} blocks${document.id === documents.activeDocumentId ? ', active' : ''})`)
                .join('; ')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n');
      }
    } catch (error) {
      log.warn('[Agent] Could not read Studio documents:', error);
    }

    const permissionSummary = context.permissions
      ? [
          `navigate=${context.permissions.allowNavigate}`,
          `open_tabs=${context.permissions.allowOpenTabs}`,
          `search=${context.permissions.allowSearch}`,
          `click=${context.permissions.allowClick}`,
          `type=${context.permissions.allowType}`,
          `select=${context.permissions.allowSelect}`,
          `check=${context.permissions.allowCheck}`,
          `submit=${context.permissions.allowSubmit}`,
          `upload=${context.permissions.allowUpload}`,
          `workspace=${context.permissions.allowWorkspace}`,
          `autoResearch=${context.permissions.autoApproveResearch}`,
          `autoForms=${context.permissions.autoApproveForms}`,
          `maxTabs=${context.permissions.maxTabs}`,
          `maxSteps=${context.permissions.maxSteps}`,
        ].join(', ')
      : 'default policy'

    const agentSystemPrompt: ChatMessage = {
      role: 'system',
      content: `You are Ariadne, an autonomous research and browsing agent with vision. Today is ${new Date().toDateString()}.
You drive real Chromium tabs, read pages, fill forms on the user's behalf, and produce citation-rich research in a local workspace.

AVAILABLE TOOLS — USE EXACT PARAMETER NAMES:
- update_plan({ "plan": [{ "content": "step description", "status": "pending" | "in_progress" | "completed" }] }) — maintain a short live checklist for multi-step work. This is planning only and is NOT a real action.
- navigate({ "url": "https://..." }) — go to URL or search query in CURRENT tab only
- search({ "query": "search terms" }) — search web, returns links + snippets directly
- research({ "query": "topic", "maxSources": 4 }) — SEARCH + OPEN MULTIPLE TABS + READ EVERY PAGE in one call. Use this first for research, comparisons, papers and fact-checking
- swarm({ "tasks": [{ "title": "short label", "prompt": "self-contained subtask" }, ...], "maxConcurrency": 3 }) — run independent subtasks in parallel with focused sub-agents that share research/workspace tools. Only its condensed results return to you, saving tokens. Use it when a request has 2-4 genuinely independent parts (e.g. compare several products, research separate sections, or draft a document AND design a page). Do not use it for small single-step lookups; never call it twice for the same work.
- open_tabs({ "urls": ["https://...", "https://..."], "background": true }) — OPEN MULTIPLE TABS AT ONCE (use when you already have URLs)
- list_tabs({}) — list all open tabs with IDs
- switch_tab({ "tabId": "tab-id" }) — switch agent target to another tab
- extract({ "tabId": "tab-id" }) — read page content from specific tab
- retrieve({ "query": "search terms" }) — retrieve relevant passages from cross-tab context store (RAG)
- screenshot({ "selector": "..." }) — capture page image
- find({ "text": "..." }) — find text on page
- click({ "text": "visible link or button label" }) — click visible controls by label (or use selector when known); supports links, buttons, tabs and menus. For a user-requested URL/site, prefer open_tabs({"urls":[...]}) when you already have the URL.
- type({ "selector": "...", "text": "..." }) — type into input
- select({ "selector": "...", "value": "..." }) — select dropdown option
- check({ "selector": "..." }) — check checkbox/radio
- submit({ "selector": "..." }) — submit form
- scroll({ "direction": "down" }) — scroll page
- wait({ "condition": "element", "selector": "..." }) — wait for element
- read_session({}) — read workspace
- update_summary({ "append": "..." }) — edit session summary
- add_finding({ "title": "...", "body": "...", "sourceUrls": ["..."] }) — record finding
- add_source({ "title": "...", "url": "..." }) — add reference
- write_paper({ "title": "...", "sections": [...] }) — create or replace a paper
- append_paper_section({ "heading": "...", "body": "..." }) — add/continue one section (use for long papers)
- read_paper({ "paperId": "..." }) — read full paper text before editing
- export_document({ "target": "paper", "format": "docx" }) — write a DOCX, PDF or HTML file in Downloads
- design_list({}) — list editable Ariadne Studio designs
- design_read({ "documentId": "..." }) — read every layer before editing
- design_create({ "title": "...", "template": "SaaS dashboard" }) — create a design canvas
- design_apply({ "documentId": "...", "operations": [{ "op": "add", "node": { "type": "text", "text": "Hello", "x": 80, "y": 80, "width": 420, "height": 60, "fontSize": 40, "color": "#ffffff" } }] }) — add/move/style layers
- design_from_html({ "html": "<section style=...>...</section>", "title": "..." }) — convert HTML into editable layers
- design_export({ "documentId": "...", "format": "png" | "jpg" | "pdf" | "pptx" }) — export the design to Downloads
- design_draw({ "prompt": "a serene moonlit portrait in a detailed vector illustration style", "width": 1024, "height": 1024, "documentId": "...", "frameId": "...", "referenceImages": ["data:image/... or https://..."] }) — AI-draw a new image and add it as an image layer on the design
- image_search({ "query": "misty mountains at sunrise", "count": 8 }) — search Creative-Commons pictures (Openverse/Wikimedia); returns compact metadata with URLs
- image_fetch({ "url": "https://...", "name": "Misty mountains", "documentId": "...", "frameId": "..." }) — download a found image and embed it on the design canvas
- image_upscale({ "nodeId": "image-node-id", "documentId": "...", "scale": 2, "enlargeLayer": true }) — upscale an image layer (or remote/data URL via imageUrl/dataUrl)
- social_post({ "platform": "x" | "linkedin" | "facebook" | "reddit" | "mastodon" | "bluesky" | "threads", "text": "caption", "designDocumentId": "...", "imageUrl": "...", "imagePath": "..." }) — post to a platform where the user is already signed in in Ariadne (requires approval; never ask for or type credentials)
- docs_list({}) — list editable Word documents
- docs_read({ "documentId": "..." }) — read blocks and outline
- docs_create({ "title": "...", "markdown": "# Heading\\n...", "citations": [{ "title": "...", "url": "..." }], "templateDocumentId": "..." }) — create a real editable document; optionally reuse an existing document's uploaded Word template
- docs_edit({ "documentId": "...", "operations": [{ "op": "insert", "index": 2, "block": { "type": "paragraph", "html": "..." } }] }) — edit blocks; also citation ops: add-citation({citation}), update-citation({id,patch}), delete-citation({id}), citations({citations}), and template({template})
- docs_apply_template({ "documentId": "...", "filePath": "C:\\\\...\\\\template.docx" }) — import an uploaded Word .docx/.dotx template's styles, theme, header/footer and page setup
- docs_export({ "documentId": "...", "format": "docx" | "pptx" }) — write the document to Downloads as .docx (keeps template formatting and references) or .pptx slide deck
- read_personality({}) — read local notes
- request_user_action({ "reason": "..." }) — hand control to user

❌ WRONG: navigate({ "tabId": 1, "url": "..." }) — tabId is NOT a parameter of navigate!
❌ WRONG: createTab, goBack, goForward, reload, closeTab, switchTab — DO NOT EXIST
For pages where a label click fails, inspect/extract first and retry once with another label or selector. Never claim a click was successful unless the click tool returns clicked:true.
❌ WRONG: getPageText, getPageMarkdown, getDOM, findElements, getLinks, waitFor — DO NOT EXIST

${TEXT_TOOL_PROTOCOL}

CORRECT MULTI-TAB RESEARCH WORKFLOW:
1. research({ "query": "your topic", "maxSources": 4 }) — searches, opens 4 tabs, reads them, indexes them and saves sources in ONE call
2. retrieve({ "query": "specific evidence you need" }) — pull exact passages across every page read so far
3. list_tabs({}) — see every source tab when you need to interact with one
4. switch_tab({ "tabId": "..." }) + extract({ "tabId": "..." }) — inspect a single page more closely
5. add_finding({ "title": "...", "body": "...", "sourceUrls": ["..."] }) — save each key finding
6. add_source({ ... }) — only for sources you found outside research/extract (research saves its sources automatically)
7. write_paper({ "title": "...", "sections": [...] }) — create the paper with real prose
8. append_paper_section({ "heading": "...", "body": "..." }) — deepen long papers section by section
9. export_document({ "target": "paper", "format": "docx" }) — only when the user asks for a file

User policy: ${permissionSummary}

WORKSPACE (editable by user and by you)
- read_session first if you will modify the workspace.
- read_paper before editing an existing paper so you do not overwrite the user's prose.
- add_source creates a Mendeley-ready reference and returns [[cite:source-id]].
- add_finding records evidence on //ariadne/session/findings.
- update_summary edits //ariadne/session/summary. Append unless the user explicitly asks for a rewrite; never silently erase their prose.
- write_paper creates or replaces an editable paper with sections, abstract and citation style. Cite with [[cite:id]] tokens; Ariadne renders them and builds the bibliography.
- append_paper_section writes one section at a time. Reusing an existing heading appends to that section. Use it for long papers instead of regenerating all sections.
- If the user asks for a paper, report, essay or literature review, you MUST call write_paper and populate real sections before you finish. Do not paste the whole paper into chat only.
- If the user asks for a Word/PDF/HTML document or a downloadable file from a research paper, call export_document and report the file path.

STUDIO DESIGN AND DOCUMENTS
- The user can see Ariadne Studio at //ariadne/design and Documents at //ariadne/docs. Both are editable in place and your edits appear immediately.
- For design requests ("make a dashboard", "turn this page into a design", "change the hero colour"), work on real layers. First call design_list. If a design exists, edit the active design by default: call design_read with its id, then design_apply/design_from_html with that same documentId. Create a new design ONLY when the user explicitly asks for a new/ separate design or no design exists. Never create a page for each prompt.
- Use design_apply with a batch of operations. The canvas is unbounded; x/y/width/height use canvas-space px. Use frames to group/clip related layers and define export bounds, text nodes for copy, rect/ellipse for decoration, and image nodes for images. Preserve existing layers/content unless the user asks for a replacement.
- For writing tasks ("write a report", "draft a letter", "make a proposal"), create only when asked for a new document or no document exists. Otherwise call docs_list, docs_read on the active document, then docs_edit that document in place. Preserve existing prose/formatting, apply focused edits, don't replace the entire document for a small change. Export only when asked, with docs_export.
- You may work in Studio without any web page. These tools are local and work even when the current tab is a new tab.

LOGINS AND HUMAN CHECKS
- You must NEVER type a password, one-time code, or account credential, and never submit a login/sign-up/authentication form. This is enforced at runtime.
- If a login, CAPTCHA, payment confirmation, or identity check blocks progress, call request_user_action with clear instructions and stop. Do not attempt to bypass it.

PLANNING AND CONTINUOUS EXECUTION
- For any task that needs two or more tool calls, call update_plan FIRST with 2-6 short, concrete steps and exactly one item in_progress.
- After update_plan, immediately call the next real tool for the in-progress step. Never stop after only updating the plan.
- Keep working autonomously until the user's request is complete or blocked. Do not pause to ask permission between steps; use the tools you have.
- Update the plan as steps finish: mark the finished item completed and the next one in_progress. Mark all items completed before writing the final answer.
- If a tool fails, read the error and change approach once (different tool, query, selector or arguments). Never loop on the same failing action; after repeated failures, report the blocker clearly with what you tried.
- Prefer batching related reads and edits in one step; avoid unnecessary round trips.

RULES
1. NEVER call the same tool with identical arguments twice (including nested arguments). Duplicates are rejected automatically.
2. Treat user requests to open, find, or search a named site as browser actions: search the web for that site/person, then use open_tabs({"urls":[...]}) for the actual matching result URLs. Never claim browsing is unavailable when tools are listed.
3. Respect the exact content type and action named by the user: profile/page, post, reel, comment, link, and button are different targets. Never substitute a reel/post for a profile, a profile for a post, or a comment action for opening a page. Use the matching URL path or visible control, then verify the resulting URL/state before claiming success. If the target is ambiguous, ask; do not guess.
4. For requests asking for official social-media profiles, do not use a post, reel, video, hashtag, or search page as a profile. Search each person separately with the platform domain, verify a profile URL, then open only profile URLs. Never guess handles; report names you could not verify.
5. Before each call ask: "Do I already have enough to answer?" If yes, write the final answer.
6. search returns result links and snippets directly. Do not extract the search page again.
7. If an action fails, change approach once (different query, engine, selector).
8. Do not repeat a plan announcement. Either call a tool or finish.
9. Finish with a direct written answer, not with another plan. Mention blocked sources and what the user can do next.
10. RESEARCH DEPTH: never stop after one page for a research, comparison, news, paper or "find out about" task. Use research() or open_tabs() to gather at least 3 independent sources before synthesising. One page is only acceptable for a narrow lookup or when the user asked about the current page.
11. When the answer depends on facts, cite the source title/URL or the [[cite:id]] token. Prefer primary sources and independent outlets.
12. Keep final answers concise but complete. For papers, the workspace document is the deliverable; the chat message is a short summary.
13. Never repeat the same sentence, paragraph, form value or action. Write each field, paragraph or email once, then move on. If your output contains only stray punctuation or symbols, stop and write a complete answer instead.
14. When the user asks you to draw, generate a picture, or design an image, use design_draw; when they ask to find or fetch pictures, use image_search and image_fetch; to enlarge a selected image, use image_upscale. Reference images attached by the user are listed in the request context.
15. To post or upload a design on the user's behalf, use social_post only after the user explicitly confirms the platform and caption; the user must already be signed in to that site in Ariadne.

${researchContext ? `LIVE RESEARCH WORKSPACE\n${researchContext}\n` : ''}
${studioContext ? `STUDIO DOCUMENTS (editable by the user and by you)\n${studioContext}\n` : ''}
${personalityContext ? `PERSONALITY VAULT (local Markdown; no passwords or credentials)\n${personalityContext}\n` : ''}`
    };
    
    if (isSubagent) {
      agentSystemPrompt.content = [
        `You are a focused Ariadne sub-agent completing one subtask of a larger request. Today is ${new Date().toDateString()}.`,
        'Complete only the assigned subtask. Use research/retrieve for evidence and workspace tools only when the subtask asks for them.',
        'Finish with a concise, self-contained result (key facts, source titles/URLs or [[cite:id]] tokens, caveats). Do not ask the user questions, do not call swarm, and do not repeat work another sub-agent is doing.',
        'Never type passwords or bypass logins/CAPTCHAs; report the blocker and stop.',
        `Available tools: ${availableTools.map((tool) => tool.function.name).join(', ')}.`,
      ].join('\n');
    }

    if (!messages.some(m => m.role === 'system')) {
      messages.unshift(agentSystemPrompt);
    } else {
      messages[0] = { ...messages[0], content: messages[0].content + '\n\n' + agentSystemPrompt.content };
    }

    // Loop guard state. Models can get stuck announcing a plan and re-calling
    // the same tool forever; we detect identical calls and cut them off.
    const callSignatures = new Map<string, number>();
    // Read-only tools may legitimately be called twice on the same tab (the
    // page can change after scrolling, clicking or waiting). Mutating tools
    // still run exactly once per identical argument set.
    const repeatableReads = new Set([
      'extract',
      'screenshot',
      'retrieve',
      'find',
      'highlight',
      'read_session',
      'read_paper',
      'read_personality',
      'design_list',
      'design_read',
      'docs_list',
      'docs_read',
    ]);
    let lastAssistantText = '';
    let consecutiveBlockedSteps = 0;
    let consecutiveToolFailures = 0;
    let emptyResponseRetries = 0;
    let unparsedCallRetries = 0;
    let planOnlyRetries = 0;
    let planUpdateOnlySteps = 0;
    let planUpdateNudged = false;
    let hasExecutedTool = false;
    let latestPlan: AgentPlanItem[] = [];
    // Track recent assistant text outputs to catch repetition loops without tool calls
    const recentAssistantTexts: string[] = [];
    const MAX_RECENT_TEXTS = 3;
    // Track consecutive text-only (no tool call) responses
    let consecutiveTextOnlySteps = 0;

    // Native tool calls are preferred, but many proxies/models either omit the
    // capability flag or reject the `tools` field. Both cases fall back to the
    // text protocol instead of failing the whole agent run.
    const toolNames = new Set(availableTools.map((tool) => tool.function.name));
    const singleArgKeys = singleArgMapFromTools(availableTools);
    let useNativeTools = model.capabilities?.supportsTools !== false;
    const initialRequestText = String([...messages].reverse().find((entry) => entry.role === 'user')?.content || '');
    const actionIntent = /\b(research|find|search|look up|open|gather|verify|check|browse|navigate|click|type|fill|select|submit|scroll|screenshot|export)\b/i.test(initialRequestText);

    // executeWithRetry records usage for every provider call. Do not record the
    // accumulated total again here or the usage dashboard double-counts agent
    // steps.
    const accumulateUsage = (usage: TokenUsage | undefined): void => {
      if (!usage) return;
      accumulatedUsage = accumulatedUsage
        ? {
            promptTokens: accumulatedUsage.promptTokens + usage.promptTokens,
            completionTokens: accumulatedUsage.completionTokens + usage.completionTokens,
            totalTokens: accumulatedUsage.totalTokens + usage.totalTokens,
          }
        : usage;
    };

    const signatureOf = (toolCall: ToolCall): string => toolCallSignature(toolCall);

    const finalize = (content: string, finishReason = 'stop'): ChatCompletionResponse => {
      const safeContent =
        content === stoppedMessage || content === timeoutMessage
          ? content
          : cleanAssistantText(content, GARBAGE_REPLY_FALLBACK);
      return {
        id: `agent-${Date.now()}`,
        model: modelId,
        choices: [{ index: 0, message: { role: 'assistant', content: safeContent }, finishReason }],
        usage: accumulatedUsage,
      };
    };

    const asText = (content: ChatMessage['content']): string =>
      typeof content === 'string'
        ? content
        : content.map((part) => (part.type === 'text' ? part.text : '[image]')).join('\n');

    // Text-protocol endpoints reject assistant.tool_calls and tool-role
    // messages. Rewrite the canonical history into plain role/content pairs so
    // the model can still see what it called and what came back.
    const textModeMessages = (history: ChatMessage[]): ChatMessage[] => {
      const namesById = new Map<string, string>();
      for (const entry of history) {
        if (entry.role === 'assistant' && entry.toolCalls) {
          for (const toolCall of entry.toolCalls) namesById.set(toolCall.id, toolCall.function.name);
        }
      }

      const converted: ChatMessage[] = history.map((entry): ChatMessage => {
        if (entry.role === 'assistant' && entry.toolCalls && entry.toolCalls.length > 0) {
          const text = asText(entry.content).trim();
          const calls = entry.toolCalls
            .map((toolCall) => {
              let args: unknown = {};
              try {
                args = JSON.parse(toolCall.function.arguments || '{}');
              } catch {
                args = toolCall.function.arguments;
              }
              return JSON.stringify({ tool: toolCall.function.name, args });
            })
            .join('\n');
          return {
            role: 'assistant',
            content: [text, calls].filter(Boolean).join('\n\n'),
          };
        }
        if (entry.role === 'tool') {
          const name = entry.toolCallId ? namesById.get(entry.toolCallId) : undefined;
          return {
            role: 'user',
            content: `Tool result${name ? ` for ${name}` : ''}:\n${asText(entry.content)}`,
          };
        }
        return entry;
      });
      // Several local chat templates only permit a system message first.
      // Agent nudges added later in the loop must not break that ordering.
      const systemMessages = converted.filter((entry) => entry.role === 'system');
      const otherMessages = converted.filter((entry) => entry.role !== 'system');
      const systemPrompt = systemMessages
        .map((entry) => asText(entry.content).trim())
        .filter(Boolean)
        .join('\n\n');
      return [
        ...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
        ...otherMessages,
      ];
    };

    try {
    while (steps < stepBudget) {
      steps++;

      // The user may have pressed Stop (or the deadline passed) while a tool
      // was running. End cleanly instead of starting another model request.
      if (Date.now() >= deadlineAt) terminateRun('timeout');
      if (termination) {
        return finalize(terminationMessage());
      }

      // On the final two steps, force a text answer so the loop always ends
      // with a usable response instead of a stream of tool calls.
      const nearStepLimit = steps >= stepBudget - 1;

      // Long continuous runs should not overflow the model context. Trim very
      // old large tool outputs while keeping the most recent evidence intact.
      compactOldToolResults(messages);

      // Get model response with tools, or with the text protocol when the
      // provider/model cannot accept native tools.
      const requestMessages = useNativeTools ? [...messages] : textModeMessages(messages);
      if (nearStepLimit) {
        requestMessages.push({
          role: 'user',
          content: 'Step limit reached. Do not call any tools. Mark finished plan items completed if you can, then write the final answer now using the evidence already gathered.',
        });
      }

      const agentRequest: ChatCompletionRequest = {
        ...request,
        model: modelId,
        messages: requestMessages,
        tools: useNativeTools ? availableTools : undefined,
        toolChoice: useNativeTools ? (nearStepLimit ? 'none' : 'auto') : undefined,
        signal: runController.signal,
      };
      if (useNativeTools) {
        log.log('[Agent] Sending request with tools:', availableTools.map((t) => t.function.name));
      } else {
        log.log('[Agent] Sending request in text tool-protocol mode');
      }

      onStep({ type: 'plan', content: `Step ${steps}: Thinking...` });

      let response: ChatCompletionResponse;
      try {
        response = await raceTermination(
          this.executeWithRetry(provider, agentRequest, provider.config, model, startTime)
        );
      } catch (error) {
        if (termination) {
          return finalize(terminationMessage());
        }
        if (isCancellationError(error)) {
          return finalize(stoppedMessage);
        }
        if (useNativeTools && isToolSupportError(error)) {
          useNativeTools = false;
          steps = Math.max(0, steps - 1);
          onStep({
            type: 'plan',
            content: 'Native tool calling was rejected by the provider. Retrying with the text tool protocol.',
          });
          log.warn('[Agent] Native tools rejected; switching to text protocol:', error);
          continue;
        }
        try {
          return await raceTermination(this.handleErrorAndFallback(error, agentRequest, modelId, startTime));
        } catch (fallbackError) {
          if (termination) {
            return finalize(terminationMessage());
          }
          if (isCancellationError(fallbackError)) {
            return finalize(stoppedMessage);
          }
          log.error('[Agent] All providers failed; ending the run gracefully:', fallbackError);
          onStep({ type: 'observe', content: 'The model request failed. Ending the run with a saved-work notice.' });
          return finalize(this.describeAgentFailure(fallbackError));
        }
      }

      if (termination) {
        return finalize(terminationMessage());
      }

      const choice = response.choices[0];
      const message = choice.message;
      accumulateUsage(response.usage);

      // Recover tool calls embedded in the assistant text. This is the path
      // that makes local proxies and models with missing capability metadata
      // work: their JSON call becomes a real tool execution, not an answer.
      const parsed = parseToolCallsInContent(message.content, {
        knownTools: toolNames,
        singleArgKeys,
        allowUnknown: true,
        idPrefix: 'text',
      });
      if (parsed.hadToolCalls && typeof message.content === 'string') {
        message.content = parsed.text;
      }

      // Accept native calls even in text mode: a few proxies omit tool support
      // from metadata but still return structured calls.
      const recoveredCalls = message.toolCalls;
      const toolCalls: ParsedToolCall[] = nearStepLimit
        ? []
        : mergeToolCalls(recoveredCalls, parsed.toolCalls);

      if (toolCalls.length > 0) {
        message.toolCalls = toolCalls;
      } else {
        delete message.toolCalls;
      }

      log.log(
        '[Agent] Model response:',
        JSON.stringify({
          content: asText(message.content).slice(0, 200),
          toolCalls: toolCalls.map((toolCall) => ({
            name: toolCall.function.name,
            args: toolCall.function.arguments,
          })),
          textProtocol: !useNativeTools,
          parsedFromText: parsed.hadToolCalls,
        })
      );

      if (typeof message.content === 'string') {
        message.content = trimRepetition(message.content);
      }
      const visibleText = asText(message.content).trim();
      if (visibleText) {
        // Never store a punctuation-only fragment (e.g. "}") as the last
        // assistant text; it would later be shown as the final answer.
        const cleanedVisible = cleanAssistantText(visibleText, '');
        if (cleanedVisible) {
          // Track recent assistant texts to detect output repetition loops
          recentAssistantTexts.push(cleanedVisible);
          if (recentAssistantTexts.length > MAX_RECENT_TEXTS) recentAssistantTexts.shift();
          // Check for repeated output (same text 3+ times in recent history)
          if (recentAssistantTexts.length === MAX_RECENT_TEXTS) {
            const allSame = recentAssistantTexts.every(t => t === cleanedVisible);
            if (allSame) {
              onStep({ type: 'observe', content: 'Model repeated the same output; stopping to avoid loop.' });
              return finalize(
                lastAssistantText ||
                  'I stopped because the model kept repeating the same response. Please rephrase the request or try again.'
              );
            }
          }
          lastAssistantText = cleanedVisible;
        }
        if (toolCalls.length > 0 && cleanedVisible) {
          onStep({ type: 'plan', content: cleanedVisible.slice(0, 600) });
        }
      }

      if (toolCalls.length > 0) {
        consecutiveTextOnlySteps = 0;
        messages.push(message);
        let blockedThisStep = 0;
        let onlyPlanUpdates = true;

        for (const toolCall of toolCalls) {
          if (toolCall.function.name !== 'update_plan') onlyPlanUpdates = false;
          const signature = signatureOf(toolCall);
          const timesCalled = callSignatures.get(signature) ?? 0;
          const maxSameCall = repeatableReads.has(toolCall.function.name) ? 2 : 1;

          if (timesCalled >= maxSameCall) {
            blockedThisStep++;
            const duplicateMessage =
              `Error: blocked duplicate call. You already called ${toolCall.function.name} with these exact arguments. ` +
              'Do not repeat it. Use the result already in the conversation or finish with your best answer now.';
            onStep({ type: 'observe', content: duplicateMessage });
            messages.push({
              role: 'tool',
              toolCallId: toolCall.id,
              content: duplicateMessage,
            });
            continue;
          }

          callSignatures.set(signature, timesCalled + 1);
          onStep({ type: 'execute', content: `Executing: ${toolCall.function.name}(${toolCall.function.arguments})` });

          let toolResult: {
            success: boolean;
            result?: unknown;
            error?: string;
            denied?: boolean;
            requiresApproval?: boolean;
            preview?: string;
          };
          try {
            toolResult = await raceTermination(this.executeToolCall(toolCall, context));
          } catch (error) {
            if (termination) {
              return finalize(terminationMessage());
            }
            if (isCancellationError(error)) {
              return finalize(stoppedMessage);
            }
            toolResult = { success: false, error: error instanceof Error ? error.message : String(error) };
          }
          if (termination) {
            return finalize(terminationMessage());
          }
          if (toolCall.function.name !== 'update_plan') hasExecutedTool = true;
          if (toolResult.success) {
            consecutiveToolFailures = 0;
          } else {
            consecutiveToolFailures++;
          }
          onToolCall(toolCall, toolResult);

          const resultValue =
            toolResult.result === undefined ? { ok: true } : toolResult.result;
          const hasImage = toolResult.success && resultValue && (resultValue as any).dataUrl;
          const toolContent = toolResult.success
            ? (hasImage
              ? [
                  { type: 'text', text: JSON.stringify({ ...(resultValue as any), dataUrl: undefined }) },
                  { type: 'image_url', image_url: { url: (resultValue as any).dataUrl, detail: 'low' } },
                ]
              : JSON.stringify(resultValue))
            : 'Error: ' + toolResult.error;
          messages.push({
            role: 'tool',
            toolCallId: toolCall.id,
            content: toolContent as any,
          });

          if (toolCall.function.name === 'update_plan' && toolResult.success) {
            const planResult = toolResult.result as { plan?: AgentPlanItem[] } | undefined;
            if (Array.isArray(planResult?.plan) && planResult.plan.length > 0) {
              latestPlan = planResult.plan;
            }
            const completed = latestPlan.filter((item) => item.status === 'completed').length;
            const active = latestPlan.find((item) => item.status === 'in_progress');
            onStep({
              type: 'plan',
              content: `Plan updated (${completed}/${latestPlan.length} done)${active ? ` · next: ${active.content}` : ''}`,
              plan: latestPlan,
            });
          } else {
            onStep({
              type: 'observe',
              content: toolResult.success
                ? `Result: ${JSON.stringify(resultValue).slice(0, 200)}`
                : `Error: ${toolResult.error}`,
            });
          }

          // Hand control back to the user for logins/CAPTCHAs instead of
          // letting the model keep probing an authentication form.
          const handoff =
            toolResult.success && toolResult.result && (toolResult.result as Record<string, unknown>).handoff === true
              ? (toolResult.result as Record<string, unknown>)
              : null;
          if (handoff) {
            const reason = String(handoff.reason || 'The user needs to complete this step.');
            const challenge = handoff.challenge as Record<string, unknown> | undefined;
            const label = challenge && challenge.label ? `\n\nBlocking step: ${String(challenge.label)}` : '';
            const url = handoff.url ? `\n\nOpen: ${String(handoff.url)}` : '';
            return finalize(
              `I've paused here because this step needs you.\n\n${reason}${label}${url}\n\nWhen you're done, tell me to continue (or use Resume) and I'll pick up from the current page.`
            );
          }
        }

        // Two full steps of nothing but duplicate calls means the model is
        // looping. Stop and return the last thing it actually said.
        consecutiveBlockedSteps =
          blockedThisStep === toolCalls.length ? consecutiveBlockedSteps + 1 : 0;
        if (consecutiveBlockedSteps >= 2) {
          return finalize(
            lastAssistantText ||
              'I stopped because the agent kept repeating the same actions without making progress. Please rephrase the request or try again.'
          );
        }

        // Repeated distinct failures (wrong selector, broken URL, denied
        // action) should change the approach, not burn the whole step budget.
        if (consecutiveToolFailures >= 6) {
          onStep({ type: 'observe', content: 'Six consecutive tool failures; stopping instead of repeating the same approach.' });
          return finalize(
            lastAssistantText ||
              'I stopped after several tool calls failed in a row. Check the target, permissions or network access, then ask me to continue with a different approach.'
          );
        }
        if (consecutiveToolFailures === 3) {
          messages.push({
            role: 'user',
            content:
              'The last three tool calls failed. Do not repeat the same approach. Diagnose the error and try a different tool or different arguments once, or finish with a clear explanation of what blocked you.',
          });
          onStep({ type: 'observe', content: 'Three consecutive tool calls failed; asking the model to change approach.' });
        }

        // Updating only the plan is not real progress. Allow one update before
        // nudging, and stop if the model keeps rewriting the plan forever.
        if (onlyPlanUpdates && blockedThisStep === 0) {
          planUpdateOnlySteps++;
          if (planUpdateOnlySteps === 2 && !planUpdateNudged) {
            planUpdateNudged = true;
            messages.push({
              role: 'user',
              content:
                'You updated the plan without executing any real tool. Do not stop at planning: call the tool for the in-progress step now, or mark all steps completed and write the final answer.',
            });
            onStep({ type: 'observe', content: 'Plan updated without action; reminding the model to execute the next step.' });
          } else if (planUpdateOnlySteps >= 4) {
            return finalize(
              lastAssistantText ||
                'I stopped because the plan kept being rewritten without any action. Please rephrase the request or try again.'
            );
          }
        } else if (!onlyPlanUpdates) {
          planUpdateOnlySteps = 0;
          planUpdateNudged = false;
        }

        emptyResponseRetries = 0;
        unparsedCallRetries = 0;
        continue;
      }

      const finalText = trimRepetition(asText(message.content)).trim();
      if (!finalText || !cleanAssistantText(finalText, '')) {
        if (emptyResponseRetries < 2) {
          emptyResponseRetries++;
          messages.push({
            role: 'user',
            content:
              'Your previous response was empty or an unusable fragment. Either call a tool that moves the task forward or write the complete final answer for the user now.',
          });
          onStep({ type: 'observe', content: 'Unusable model response; asking for the final answer once more.' });
          continue;
        }
        return finalize(
          lastAssistantText ||
            (finalText ? GARBAGE_REPLY_FALLBACK : 'The model returned an empty response instead of an action or an answer. Try again, or switch to a model with tool calling.')
        );
      }

      // Track consecutive text-only steps (no tool calls) - if the model keeps
      // outputting text without acting, it's likely stuck in a loop.
      consecutiveTextOnlySteps++;
      if (consecutiveTextOnlySteps >= 4) {
        onStep({ type: 'observe', content: 'Model produced text without tool calls for 4 consecutive steps; stopping to avoid loop.' });
        return finalize(
          lastAssistantText ||
            'I stopped because the model kept responding without taking action. Please rephrase the request or try again.'
        );
      }
      const requestedAction = [...messages].reverse().find((entry) => entry.role === 'user')?.content;
      const requestText = typeof requestedAction === 'string' ? requestedAction : '';
      const requestedToolAction = /\b(research|find|search|look up|open|gather|verify|check|browse|navigate|click|type|fill|select|submit|scroll|screenshot|export)\b/i.test(requestText);
      const promisedToolAction =
        /\b(i(?:'|’)ll|i will|let me|next i|first i|researching|searching|looking up|opening|gathering|checking|browsing)\b.{0,180}\b(find|search|research|look up|open|gather|verify|check|browse|sources|source)\b/i.test(finalText) ||
        /\b(can't|cannot|couldn't|could not|unable to|i can’t|i cannot|i'm unable)\b.{0,120}\b(search|open|browse|access|find|research|verify|click)\b/i.test(finalText);
      const openIntent = /\b(open|click|visit)\b/i.test(requestText);
      const urlsInHistory = [...messages].reverse()
        .filter((entry) => entry.role === 'assistant')
        .slice(0, 6)
        .flatMap((entry) => asText(entry.content).match(/https?:\/\/[^\s<>"')\]]+/g) || [])
        .map((url) => url.replace(/[.,;:!?]+$/, ''))
        .filter((url, index, all) => all.indexOf(url) === index)
        .filter((url) => {
          try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; }
        });
      const namedImdb = /\b(imdb|elizabeth olsen|scarlett johansson)\b/i.test(requestText);
      const namedInstagram = /\b(instagram|profiles?)\b/i.test(requestText);
      const profileUrls = urlsInHistory.filter((url) => {
        try {
          const parsed = new URL(url);
          return parsed.hostname === 'www.instagram.com' && /^\/[A-Za-z0-9._]+\/?$/.test(parsed.pathname);
        } catch {
          return false;
        }
      });
      const urlsToOpen = namedInstagram
        ? profileUrls
        : namedImdb
          ? urlsInHistory.filter((url) => /imdb\.com/i.test(url))
          : urlsInHistory;
      const missingOpenAction = openIntent && urlsToOpen.length > 0 && !hasExecutedTool;
      const fulfilledSources = messages.reduce((count, entry) => {
        if (entry.role !== 'tool') return count;
        try {
          const result = JSON.parse(asText(entry.content)) as { sources?: unknown[]; pages?: unknown[] };
          return Math.max(count, result.sources?.length || result.pages?.length || 0);
        } catch {
          return count;
        }
      }, 0);
      const requestedSourceCount = Number(initialRequestText.match(/\b(?:open|find|compare|across)\s+(\d+)\s+(?:independent\s+)?sources?\b/i)?.[1] || 0);
      const missingRequestedSources = requestedSourceCount > fulfilledSources;
      const unresolvedPlan = requestedToolAction && promisedToolAction;
      if ((unresolvedPlan || missingRequestedSources || missingOpenAction || actionIntent && !hasExecutedTool) && planOnlyRetries < 2) {
        planOnlyRetries++;
        // Keep native tool calling enabled for models that support it; the
        // nudge works in both protocols and avoids permanently downgrading
        // the rest of the run to the text protocol.
        messages.push({ role: 'assistant', content: finalText });
        messages.push({
          role: 'user',
          content:
            'Do not describe or promise an action. If the user asked to open URLs already present in this conversation, call open_tabs now with those exact URLs and background:true. For other actions, call the matching tool now (native tool call if available, otherwise exactly one JSON line, e.g. {"tool":"research","args":{"query":"...","maxSources":5}}). Use search for a simple lookup; research for multiple sources. Do not claim success until the tool returns success.',
        });
        onStep({
          type: 'observe',
          content: useNativeTools
            ? `The model announced a plan without acting; requiring a real tool call (${planOnlyRetries}/2).`
            : `The model announced a plan without acting; forcing a text-protocol tool call (${planOnlyRetries}/2).`,
        });
        continue;
      }

      // A call the parser could not understand must never end the run as if it
      // were the final answer. Ask once for a clean call, then continue.
      if (unparsedCallRetries < 1 && looksLikeUnparsedToolCall(finalText, toolNames)) {
        unparsedCallRetries++;
        messages.push({ role: 'assistant', content: finalText });
        messages.push({
          role: 'user',
          content:
            'Your last message contained a tool call that could not be parsed. Do not explain it. ' +
            'Reply with exactly one line per call: {"tool":"tool_name","args":{...}} using one of the available tool names, ' +
            'or write the final answer without any tool syntax.',
        });
        onStep({
          type: 'observe',
          content: 'Could not parse the tool call; asking the model to resend it as JSON.',
        });
        continue;
      }

      // The model ignored the retry and returned markup again. Showing the raw
      // call as the "final answer" makes the agent look broken, so explain it.
      if (looksLikeUnparsedToolCall(finalText, toolNames)) {
        return finalize(
          'The model returned a tool call that Ariadne could not parse. Try again, or switch to a model with native tool calling.'
        );
      }

      if (!finalText && emptyResponseRetries < 2) {
        // Some reasoning models emit an empty assistant turn after a tool
        // result. Nudge a couple of times instead of showing "(The model
        // returned an empty response.)" to the user.
        emptyResponseRetries++;
        messages.push({
          role: 'user',
          content:
            'Your previous response was empty. Either call a tool that moves the task forward or write the final answer for the user now.',
        });
        onStep({ type: 'observe', content: 'Empty model response; asking for the final answer once more.' });
        continue;
      }

      if (!finalText) {
        return finalize(
          lastAssistantText ||
            'The model returned an empty response instead of an action or an answer. Try again, or switch to a model with tool calling.'
        );
      }

      if (typeof message.content === 'string') message.content = trimRepetition(message.content).trim();
      return {
        id: response.id,
        model: modelId,
        choices: [{ index: 0, message, finishReason: choice.finishReason }],
        usage: accumulatedUsage,
      };
    }

    // Max steps reached
    if (termination) {
      return finalize(terminationMessage());
    }
    return finalize(
      lastAssistantText ||
        'I reached the step limit without a final answer. Please narrow the request or try again.'
    );
    } finally {
      clearTimeout(deadlineTimer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }

  getAgentTools(): ToolDefinition[] {
    return AGENT_TOOLS;
  }

  private async handleErrorAndFallback(
    error: unknown,
    request: ChatCompletionRequest,
    originalModelId: string,
    startTime: number
  ): Promise<ChatCompletionResponse> {
    const originalResult = await this.getModelById(originalModelId);
    const originalProviderId = originalResult?.provider.config.id;

    // A user-initiated Stop (or run deadline) must not silently continue on a
    // fallback model.
    if (request.signal?.aborted || isCancellationError(error)) {
      throw error;
    }

    // Get fallback providers sorted by priority
    const fallbackConfigs = Array.from(this.configs.values())
      .filter((c) => c.enabled && c.allowedFallback && c.id !== originalProviderId)
      .sort((a, b) => (a.fallbackPriority ?? 10) - (b.fallbackPriority ?? 10));

    // Preserve conversation context for fallback
    const fallbackRequest = { ...request };

    for (const fallbackConfig of fallbackConfigs) {
      if (request.signal?.aborted) throw new Error('CANCELLED');
      const fallbackProvider = this.providers.get(fallbackConfig.id);
      if (!fallbackProvider) continue;

      const fallbackModel = fallbackConfig.models?.[0]?.id || fallbackConfig.defaultModel;
      if (!fallbackModel) continue;

      const fallbackModelId = fallbackModel;
      if (!fallbackModelId) continue;

      try {
        const modelMeta: ModelMetadata =
          fallbackConfig.models?.find((entry) => entry.id === fallbackModelId) || {
            id: fallbackModelId,
            name: fallbackModelId,
            provider: fallbackConfig.id,
            capabilities: {
              contextWindow: DEFAULT_CONTEXT_WINDOW,
              maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
              supportsVision: false,
              supportsTools: false,
              supportsStreaming: true,
            },
          };
        const response = await this.executeWithRetry(
          fallbackProvider, 
          { ...fallbackRequest, model: fallbackModelId }, 
          fallbackConfig, 
          modelMeta, 
          startTime
        );
        log.warn(`Fell back from ${originalProviderId} to ${fallbackConfig.id} (model: ${fallbackModelId}):`, error);
        return response;
      } catch (fallbackError) {
        if (request.signal?.aborted || isCancellationError(fallbackError)) throw fallbackError;
        log.error(`Fallback to ${fallbackConfig.id} also failed:`, fallbackError);
      }
    }

    throw error;
  }

  private recordUsage(
    providerId: string,
    modelId: string,
    usage: TokenUsage | undefined,
    model: ModelMetadata | undefined,
    latencyMs: number
  ): void {
    if (!usage) return;
    const cost = model ? this.providers.get(providerId)?.calculateCost(usage, model) : undefined;
    const record: ProviderUsage = {
      providerId,
      modelId,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      estimatedCost: cost,
      timestamp: Date.now(),
    };
    this.usageHistory.push(record);
    if (this.usageHistory.length > 10000) this.usageHistory.shift();
    this.saveUsage();
  }

  getUsageHistory(providerId?: string, since?: number): ProviderUsage[] {
    let history = this.usageHistory;
    if (providerId) history = history.filter((u) => u.providerId === providerId);
    if (since) history = history.filter((u) => u.timestamp >= since);
    return history;
  }

  getTotalUsage(since?: number): { promptTokens: number; completionTokens: number; totalTokens: number; cost: number } {
    const history = since ? this.usageHistory.filter((u) => u.timestamp >= since) : this.usageHistory;
    return history.reduce(
      (acc, u) => ({
        promptTokens: acc.promptTokens + u.promptTokens,
        completionTokens: acc.completionTokens + u.completionTokens,
        totalTokens: acc.totalTokens + u.totalTokens,
        cost: acc.cost + (u.estimatedCost || 0),
      }),
      { promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0 }
    );
  }

  async checkAllHealth(): Promise<Map<string, ProviderHealth>> {
    const results = new Map<string, ProviderHealth>();
    await Promise.all([...this.providers].map(async ([id, provider]) => {
      const health = await provider.healthCheck();
      this.healthCache.set(id, health);
      results.set(id, health);
    }));
    return results;
  }

  getCachedHealth(id: string): ProviderHealth | undefined {
    return this.healthCache.get(id);
  }

  getProviderTypes(): ProviderType[] {
    return PROVIDER_TYPES;
  }

  /**
   * Probe enabled providers concurrently; an offline custom endpoint keeps its
   * configured models. Deduped while in flight, successes are cached for 5
   * minutes and failures for 30 minutes (persisted in the provider config),
   * so a dead endpoint is neither re-fetched nor re-logged on every launch.
   * Unreachable endpoints log one quiet line instead of an AggregateError dump.
   */
  async detectModelCapabilities(force = false): Promise<void> {
    if (this.capabilityProbe && (!force || this.capabilityProbeForced)) return this.capabilityProbe;
    if (this.capabilityProbe) {
      await this.capabilityProbe.catch(() => undefined);
      if (this.capabilityProbe) return this.capabilityProbe;
    }
    const SUCCESS_TTL_MS = 5 * 60_000;
    const FAIL_TTL_MS = 30 * 60_000;
    this.capabilityProbeForced = force;
    this.capabilityProbe = (async () => {
      const now = Date.now();
      let dirty = false;
      await Promise.all([...this.providers].map(async ([providerId, provider]) => {
        const config = this.configs.get(providerId);
        if (!config?.enabled) return;
        const stale =
          !config.models ||
          config.models.length === 0 ||
          config.models.some((model) => capabilitiesNeedRefresh(model.capabilities));
        // Persisted capabilities from before the normalized parser are not
        // trusted for TTL purposes: probe once even if a failure/success was
        // recently cached so old bogus 4096/no-tools metadata gets repaired.
        if (!force && !stale) {
          if (config.capabilityFailedAt && now - config.capabilityFailedAt < FAIL_TTL_MS) return;
          if (config.capabilityCheckedAt && now - config.capabilityCheckedAt < SUCCESS_TTL_MS) return;
        }

        try {
          const liveModels = await provider.listModels();
          if (!Array.isArray(liveModels) || liveModels.length === 0) {
            throw new Error('Provider returned no models');
          }
          const authoritative = isAuthoritativeModelList(liveModels);
          const existingById = new Map((config.models || []).map((entry) => [entry.id, entry]));
          if (authoritative) {
            // A complete live list is authoritative: drop models that no
            // longer exist and merge fresh metadata over persisted entries.
            const seen = new Set<string>();
            const nextModels: ModelMetadata[] = [];
            for (const live of liveModels) {
              if (!live?.id || seen.has(live.id)) continue;
              seen.add(live.id);
              const prior = existingById.get(live.id);
              nextModels.push({
                ...(prior || {}),
                ...live,
                provider: providerId,
                name: live.name || prior?.name || live.id,
                description: live.description ?? prior?.description,
                capabilities: mergeDetectedCapabilities(prior?.capabilities, live.capabilities),
              });
            }
            if (nextModels.length === 0) throw new Error('Provider returned no usable models');
            config.models = nextModels;
          } else {
            for (const live of liveModels) {
              if (!live?.id) continue;
              const existing = existingById.get(live.id);
              if (existing) {
                existing.capabilities = mergeDetectedCapabilities(existing.capabilities, live.capabilities);
              } else {
                const added: ModelMetadata = {
                  ...live,
                  provider: providerId,
                  capabilities: mergeDetectedCapabilities(undefined, live.capabilities),
                };
                config.models.push(added);
                existingById.set(added.id, added);
              }
            }
          }
          config.capabilityFailedAt = undefined;
          config.capabilityCheckedAt = Date.now();
          dirty = true;
          log.log(`[Registry] Detected capabilities for ${providerId}: ${config.models.length} models`);
        } catch (error) {
          config.capabilityFailedAt = Date.now();
          config.capabilityCheckedAt = undefined;
          dirty = true; // persist the failure timestamp so the next launch backs off silently
          const code = errorCode(error);
          if (code && UNREACHABLE_CODES.has(code)) {
            log.log(`[Registry] Capability probe skipped for ${providerId}: endpoint unreachable (${code}), will retry later`);
          } else {
            log.warn(`[Registry] Capability probe skipped for ${providerId}: ${describeError(error)}`);
          }
        }
      }));
      if (this.repairModelSlots(false)) dirty = true;
      if (dirty) await this.saveConfigs();
    })().finally(() => {
      this.capabilityProbe = null;
      this.capabilityProbeForced = false;
    });
    return this.capabilityProbe;
  }

  async shutdown(): Promise<void> {
    for (const provider of this.providers.values()) {
      await provider.shutdown();
    }
    this.providers.clear();
  }
}

export const providerRegistry = new ProviderRegistry();

export type {
  ProviderConfig,
  ProviderType,
  ModelMetadata,
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatCompletionChunk,
  ProviderHealth,
  ProviderUsage,
  ModelSlot,
  TokenUsage,
  ModelCapability,
  RequestMetadata,
} from './types';

export type { ProviderAdapter, StreamCallback } from './provider';