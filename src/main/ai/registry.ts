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
import { createProvider, PROVIDER_TYPES, getDefaultConfig } from './providers';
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
  DEFAULT_AGENT_PERMISSIONS,
  FORM_APPROVAL_TOOLS,
  RESEARCH_APPROVAL_TOOLS,
  TOOL_PERMISSION,
  permissionDeniedMessage,
} from '../../shared/agent';
import { researchStore } from '../research/store';
import { personalityVault } from '../personality/vault';
import { log } from '../safe-logger';

const REGISTRY_FILE = 'ai-providers.json';
const USAGE_FILE = 'ai-usage.json';

// Track active request context for fallback
interface ActiveRequestContext {
  request: ChatCompletionRequest;
  originalProviderId: string;
  originalModelId: string;
  attemptCount: number;
  startTime: number;
  toolContext?: AgentToolContext;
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
  private activeRequestContext: ActiveRequestContext | null = null;
  private keyRotationIndex = new Map<string, number>(); // providerId -> current key index

  async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.loadConfigs();
    await this.loadUsage();
    for (const config of this.configs.values()) {
      if (config.enabled) {
        await this.startProvider(config);
      }
    }
    this.initialized = true;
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
      for (const config of data.providers || []) {
        this.configs.set(config.id, config);
      }
      this.modelSlots = { ...this.modelSlots, ...(data.modelSlots || {}) };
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

    const keyRefs: string[] = [];
    if (apiKeys && apiKeys.length > 0) {
      for (let i = 0; i < apiKeys.length; i++) {
        const keyName = `key-${i + 1}`;
        await storeCredential(config.id, keyName, apiKeys[i]);
        keyRefs.push(keyName);
      }
    } else if (config.apiKeyRefs && config.apiKeyRefs.length > 0) {
      // Keys already stored
    }

    const mergedConfig = { 
      ...getDefaultConfig(config.type), 
      ...config,
      apiKeyRefs: keyRefs.length > 0 ? keyRefs : config.apiKeyRefs,
      fallbackPriority: config.fallbackPriority ?? 10,
      maxRetries: config.maxRetries ?? 2,
      healthCheckInterval: config.healthCheckInterval ?? 300000,
    } as ProviderConfig;
    this.configs.set(config.id, mergedConfig);

    if (mergedConfig.enabled) {
      await this.startProvider(mergedConfig);
    }

    await this.saveConfigs();
  }

  async updateProvider(config: ProviderConfig, apiKeys?: string[]): Promise<void> {
    const existing = this.configs.get(config.id);
    if (!existing) throw new Error(`Provider ${config.id} not found`);

    const keyRefs = existing.apiKeyRefs || [];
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
    this.configs.set(config.id, mergedConfig);

    if (wasEnabled && !mergedConfig.enabled) {
      await this.stopProvider(config.id);
    } else if (!wasEnabled && mergedConfig.enabled) {
      await this.startProvider(mergedConfig);
    } else if (wasEnabled && mergedConfig.enabled) {
      await this.restartProvider(mergedConfig);
    }

    await this.saveConfigs();
  }

  async removeProvider(id: string): Promise<void> {
    await this.stopProvider(id);
    const config = this.configs.get(id);
    if (config?.apiKeyRefs) {
      for (const keyRef of config.apiKeyRefs) {
        await deleteCredential(id, keyRef);
      }
    } else if (config?.apiKeyRef) {
      // Legacy single key
      await deleteCredential(id, config.apiKeyRef);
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

    // Clear old keys
    if (config.apiKeyRefs) {
      for (const keyRef of config.apiKeyRefs) {
        await deleteCredential(providerId, keyRef);
      }
    } else if (config.apiKeyRef) {
      await deleteCredential(providerId, config.apiKeyRef);
    }

    // Store new keys
    const keyRefs: string[] = [];
    for (let i = 0; i < apiKeys.length; i++) {
      const keyName = `key-${i + 1}`;
      await storeCredential(providerId, keyName, apiKeys[i]);
      keyRefs.push(keyName);
    }

    config.apiKeyRefs = keyRefs;
    this.keyRotationIndex.set(providerId, 0);
    await this.saveConfigs();

    if (config.enabled) {
      await this.restartProvider(config);
    }
  }

  async addApiKey(providerId: string, apiKey: string): Promise<void> {
    const config = this.configs.get(providerId);
    if (!config) throw new Error(`Provider ${providerId} not found`);

    const keyRefs = config.apiKeyRefs || [];
    const keyName = `key-${keyRefs.length + 1}`;
    await storeCredential(providerId, keyName, apiKey);
    keyRefs.push(keyName);

    config.apiKeyRefs = keyRefs;
    await this.saveConfigs();

    if (config.enabled) {
      await this.restartProvider(config);
    }
  }

  async removeApiKey(providerId: string, keyIndex: number): Promise<void> {
    const config = this.configs.get(providerId);
    if (!config || !config.apiKeyRefs || keyIndex >= config.apiKeyRefs.length) {
      throw new Error(`Invalid key index`);
    }

    const keyRef = config.apiKeyRefs[keyIndex];
    await deleteCredential(providerId, keyRef);
    config.apiKeyRefs.splice(keyIndex, 1);
    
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
    return config?.apiKeyRefs?.length || 0;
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
      log.error(`Failed to start provider ${config.id}:`, error);
      this.healthCache.set(config.id, { healthy: false, error: String(error), lastChecked: Date.now() });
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

  async getModelById(modelId: string): Promise<{ provider: ProviderAdapter; model: ModelMetadata } | null> {
    for (const provider of this.providers.values()) {
      const config = this.configs.get(provider.config.id);
      const model = config?.models.find((m) => m.id === modelId);
      if (model) return { provider, model };
    }
    return null;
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
    for (const config of this.configs.values()) {
      const model = config.models.find((m) => m.id === modelId);
      if (model) return model;
    }
    return null;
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

  private async executeWithRetry(
    provider: ProviderAdapter,
    request: ChatCompletionRequest,
    config: ProviderConfig,
    model: ModelMetadata,
    startTime: number,
    attempt: number = 0
  ): Promise<ChatCompletionResponse> {
    const maxRetries = config.maxRetries ?? 2;
    
    try {
      const response = await provider.chatCompletion(request);
      this.recordUsage(provider.config.id, request.model, response.usage, model, Date.now() - startTime);
      return response;
    } catch (error) {
      const classification = this.classifyError(error);
      
      // Try key rotation first if rotatable
      if (classification.rotatable && provider instanceof BaseProvider) {
        const rotated = await provider.rotateApiKey();
        if (rotated) {
          log.log(`Rotated API key for ${provider.config.id}, retrying...`);
          return this.executeWithRetry(provider, request, config, model, startTime, attempt);
        }
      }
      
      // Retry with backoff
      if (classification.retryable && attempt < maxRetries) {
        const backoffMs = Math.min(1000 * Math.pow(2, attempt), 10000);
        log.log(`Retrying ${provider.config.id} in ${backoffMs}ms (attempt ${attempt + 1}/${maxRetries})`);
        await this.sleep(backoffMs);
        return this.executeWithRetry(provider, request, config, model, startTime, attempt + 1);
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
      return await this.executeWithRetry(provider, request, provider.config, model, startTime);
    } catch (error) {
      return this.handleErrorAndFallback(error, request, modelId, startTime);
    } finally {
      this.activeRequestContext = null;
    }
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
    let accumulatedUsage: TokenUsage | undefined;
    let finishReason = 'stop';

    this.activeRequestContext = {
      request,
      originalProviderId: provider.config.id,
      originalModelId: modelId,
      attemptCount: 0,
      startTime,
    };

    try {
      await provider.chatCompletionStream(request, (chunk) => {
        if (chunk.usage) accumulatedUsage = chunk.usage;
        if (chunk.choices[0]?.finishReason) finishReason = chunk.choices[0].finishReason;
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
      if (error instanceof Error && error.message === 'CANCELLED') throw error;
      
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
  ): Promise<{ success: boolean; result?: unknown; error?: string; denied?: boolean }> {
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

    const requiredFlag = TOOL_PERMISSION[name];
    if (requiredFlag && permissions[requiredFlag] !== true) {
      return { success: false, denied: true, error: permissionDeniedMessage(requiredFlag) };
    }

    if (AGENT_APPROVAL_TOOLS.has(name) && context.requestApproval) {
      const autoApproved =
        (RESEARCH_APPROVAL_TOOLS.has(name) && permissions.autoApproveResearch) ||
        (FORM_APPROVAL_TOOLS.has(name) && permissions.autoApproveForms);
      if (!autoApproved) {
        const preview = buildToolPreview(name, args);
        const approved = await context.requestApproval(toolCall, preview);
        if (!approved) {
          return { success: false, denied: true, error: 'User denied this action. Do not retry it without asking.' };
        }
      }
    }

    try {
      const result = await executeAgentTool(name, args, context);
      return { success: result.success, result: result.result, error: result.error, denied: result.denied };
    } catch (error) {
      return { success: false, error: String(error) };
    }
  }

  /** Run agent loop: plan → execute → observe → repeat */
  async runAgentLoop(
    request: ChatCompletionRequest,
    context: AgentToolContext,
    onToolCall: (toolCall: ToolCall, result: { success: boolean; result?: unknown; error?: string; denied?: boolean }) => void,
    onStep: (step: { type: 'plan' | 'execute' | 'observe'; content: string }) => void,
    maxSteps: number = 12
  ): Promise<ChatCompletionResponse> {
    const modelId = request.model;
    const result = await this.getModelById(modelId);
    if (!result) throw new Error(`Model ${modelId} not found or provider not enabled`);

    const { provider, model } = result;
    const startTime = Date.now();
    let accumulatedUsage: TokenUsage | undefined;
    let messages = [...request.messages];
    let steps = 0;
    const stepBudget = Math.max(1, Math.min(60, context.permissions?.maxSteps || maxSteps));

    // Add the agent policy plus live workspace/personality context. The user
    // controls capabilities and approvals in Settings; the prompt explains the
    // same boundaries so the model plans within them instead of retrying.
    let personalityContext = '';
    let researchContext = '';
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

Available tools: ${AGENT_TOOLS.map(t => t.function.name).join(', ')}
User policy: ${permissionSummary}

MULTI-TAB RESEARCH (preferred workflow)
- For a research question, use search first, then open_tabs with 3–6 promising result URLs. Each tab is a real page in the browser.
- Read across tabs with extract({ tabId }). You can extract several tabs one after another without switching the visible tab.
- Use switch_tab before click/type/select when the action belongs to another tab.
- use list_tabs to recover tab ids. Do not re-open a URL that is already open.
- Synthesize only after reading enough sources. Prefer primary sources, official docs and peer-reviewed work. When a page is blocked by a bot/human check, record that limitation and move to another source instead of looping.

WORKSPACE (editable by user and by you)
- read_session first if you will modify the workspace.
- add_source creates a Mendeley-ready reference and returns [[cite:source-id]].
- add_finding records evidence on //ariadne/session/findings.
- update_summary edits //ariadne/session/summary. Append unless the user explicitly asks for a rewrite; never silently erase their prose.
- write_paper creates or updates an editable paper with sections, abstract and citation style. Cite with [[cite:id]] tokens; Ariadne renders them and builds the bibliography.
- If the user asks for a paper, report, essay or literature review, you must call write_paper and populate real sections before you finish. Do not paste the whole paper into chat only.
- A paper should read like a real academic manuscript: focused thesis, evidence, counterarguments, precise citations, and a conclusion. Do not invent sources or DOIs.

LOGINS AND HUMAN CHECKS
- You must NEVER type a password, one-time code, or account credential, and never submit a login/sign-up/authentication form. This is enforced at runtime.
- If a login, CAPTCHA, payment confirmation, or identity check blocks progress, call request_user_action with clear instructions and stop. Do not attempt to bypass it.

FILLING FORMS FROM PERSONALITY
- Use the personality vault below for name, contact details, work history, preferences and reusable answers.
- Match the question to the closest stored answer and adapt it honestly. Use type/select/check for fields. Do not fabricate experience, education, authorization, or dates.
- Submit only when the user has enabled form submission. If submission is disabled, fill the form and tell the user it is ready for review.

RULES
1. NEVER call the same tool with identical arguments twice. Duplicates are rejected automatically.
2. Before each call ask: "Do I already have enough to answer?" If yes, write the final answer.
3. search returns result links and snippets directly. Do not extract the search page again.
4. If an action fails, change approach once (different query, engine, selector)
5. Do not repeat a plan announcement. Either call a tool or finish.
6. Finish with a direct written answer, not with another plan. Mention blocked sources and what the user can do next.
7. You may open several background tabs; this is expected for research, not a reason to stop.
8. Keep final answers concise but complete, with source titles/URLs or citation tokens when the workspace is involved.

${researchContext ? `LIVE RESEARCH WORKSPACE\n${researchContext}\n` : ''}
${personalityContext ? `PERSONALITY VAULT (local Markdown; no passwords or credentials)\n${personalityContext}\n` : ''}`
    };
    
    if (!messages.some(m => m.role === 'system')) {
      messages.unshift(agentSystemPrompt);
    } else {
      messages[0] = { ...messages[0], content: messages[0].content + '\n\n' + agentSystemPrompt.content };
    }

    // Loop guard state. Models can get stuck announcing a plan and re-calling
    // the same tool forever; we detect identical calls and cut them off.
    const callSignatures = new Map<string, number>();
    let lastAssistantText = '';
    let consecutiveBlockedSteps = 0;

    const signatureOf = (toolCall: ToolCall): string => {
      const raw = toolCall.function.arguments || '{}';
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const stable = JSON.stringify(parsed, Object.keys(parsed).sort());
        return `${toolCall.function.name}:${stable}`;
      } catch {
        return `${toolCall.function.name}:${raw}`;
      }
    };

    const finalize = (content: string, finishReason = 'stop'): ChatCompletionResponse => {
      if (accumulatedUsage) {
        this.recordUsage(provider.config.id, modelId, accumulatedUsage, model, Date.now() - startTime);
      }
      return {
        id: `agent-${Date.now()}`,
        model: modelId,
        choices: [{ index: 0, message: { role: 'assistant', content }, finishReason }],
        usage: accumulatedUsage,
      };
    };

    while (steps < stepBudget) {
      steps++;

      // On the final two steps, force a text answer so the loop always ends
      // with a usable response instead of a stream of tool calls.
      const nearStepLimit = steps >= stepBudget - 1;

      // Get model response with tools
      const agentRequest: ChatCompletionRequest = {
        ...request,
        model: modelId,
        messages,
        tools: AGENT_TOOLS,
        toolChoice: nearStepLimit ? 'none' : 'auto',
      };

      onStep({ type: 'plan', content: `Step ${steps}: Thinking...` });

      let response: ChatCompletionResponse;
      try {
        response = await this.executeWithRetry(provider, agentRequest, provider.config, model, startTime);
      } catch (error) {
        return this.handleErrorAndFallback(error, agentRequest, modelId, startTime);
      }

      const choice = response.choices[0];
      const message = choice.message;
      if (typeof message.content === 'string' && message.content.trim()) {
        lastAssistantText = message.content.trim();
      }
      messages.push(message);

      if (message.toolCalls && message.toolCalls.length > 0) {
        let blockedThisStep = 0;
        // Execute tool calls
        for (const toolCall of message.toolCalls) {
          const signature = signatureOf(toolCall);
          const timesCalled = callSignatures.get(signature) ?? 0;

          if (timesCalled >= 1) {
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

          const toolResult = await this.executeToolCall(toolCall, context);
          onToolCall(toolCall, toolResult);

          // Add tool result to conversation
          const hasImage = toolResult.success && toolResult.result && (toolResult.result as any).dataUrl;
          const toolContent = toolResult.success
            ? (hasImage
              ? [
                  { type: 'text', text: JSON.stringify({ ...(toolResult.result as any), dataUrl: undefined }) },
                  { type: 'image_url', image_url: { url: (toolResult.result as any).dataUrl, detail: 'low' } },
                ]
              : JSON.stringify(toolResult.result))
            : 'Error: ' + toolResult.error;
          messages.push({
            role: 'tool',
            toolCallId: toolCall.id,
            content: toolContent as any,
          });

          onStep({ type: 'observe', content: toolResult.success
            ? `Result: ${JSON.stringify(toolResult.result).slice(0, 200)}`
            : `Error: ${toolResult.error}` });

          // Hand control back to the user for logins/CAPTCHAs instead of
          // letting the model keep probing an authentication form.
          const handoff = toolResult.success && toolResult.result && (toolResult.result as Record<string, unknown>).handoff === true
            ? toolResult.result as Record<string, unknown>
            : null;
          if (handoff) {
            const reason = String(handoff.reason || 'The user needs to complete this step.');
            const url = handoff.url ? `\n\nOpen: ${String(handoff.url)}` : '';
            return finalize(`I've paused here because this step needs you.\n\n${reason}${url}\n\nWhen you're done, tell me to continue and I'll pick up from the current page.`);
          }
        }

        // Two full steps of nothing but duplicate calls means the model is
        // looping. Stop and return the last thing it actually said.
        consecutiveBlockedSteps = blockedThisStep === message.toolCalls.length ? consecutiveBlockedSteps + 1 : 0;
        if (consecutiveBlockedSteps >= 2) {
          return finalize(
            lastAssistantText ||
              'I stopped because the agent kept repeating the same actions without making progress. Please rephrase the request or try again.'
          );
        }

        // Continue loop for next action
        continue;
      }

      // No tool calls, we're done
      if (accumulatedUsage === undefined && response.usage) {
        accumulatedUsage = response.usage;
      } else if (response.usage) {
        accumulatedUsage = {
          promptTokens: accumulatedUsage!.promptTokens + response.usage.promptTokens,
          completionTokens: accumulatedUsage!.completionTokens + response.usage.completionTokens,
          totalTokens: accumulatedUsage!.totalTokens + response.usage.totalTokens,
        };
      }

      if (accumulatedUsage) {
        this.recordUsage(provider.config.id, modelId, accumulatedUsage, model, Date.now() - startTime);
      }

      return {
        id: response.id,
        model: modelId,
        choices: [{ index: 0, message, finishReason: choice.finishReason }],
        usage: accumulatedUsage,
      };
    }

    // Max steps reached
    return finalize(
      lastAssistantText ||
        'I reached the step limit without a final answer. Please narrow the request or try again.'
    );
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

    // Get fallback providers sorted by priority
    const fallbackConfigs = Array.from(this.configs.values())
      .filter((c) => c.enabled && c.allowedFallback && c.id !== originalProviderId)
      .sort((a, b) => (a.fallbackPriority ?? 10) - (b.fallbackPriority ?? 10));

    // Preserve conversation context for fallback
    const fallbackRequest = { ...request };

    for (const fallbackConfig of fallbackConfigs) {
      const fallbackProvider = this.providers.get(fallbackConfig.id);
      if (!fallbackProvider) continue;

      const fallbackModel = fallbackConfig.models[0] || fallbackConfig.defaultModel;
      if (!fallbackModel) continue;

      const fallbackModelId = typeof fallbackModel === 'string' ? fallbackModel : fallbackModel.id;
      if (!fallbackModelId) continue;

      try {
        const modelMeta = typeof fallbackModel === 'string' ? fallbackConfig.models[0] : fallbackModel;
        const response = await this.executeWithRetry(
          fallbackProvider, 
          { ...fallbackRequest, model: fallbackModelId }, 
          fallbackConfig, 
          modelMeta as ModelMetadata, 
          startTime
        );
        log.warn(`Fell back from ${originalProviderId} to ${fallbackConfig.id} (model: ${fallbackModelId}):`, error);
        return response;
      } catch (fallbackError) {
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
    for (const [id, provider] of this.providers) {
      const health = await provider.healthCheck();
      this.healthCache.set(id, health);
      results.set(id, health);
    }
    return results;
  }

  getCachedHealth(id: string): ProviderHealth | undefined {
    return this.healthCache.get(id);
  }

  getProviderTypes(): ProviderType[] {
    return PROVIDER_TYPES;
  }

  /** Probe all enabled providers for their actual model capabilities. */
  async detectModelCapabilities(): Promise<void> {
    for (const [providerId, provider] of this.providers) {
      const config = this.configs.get(providerId);
      if (!config || !config.enabled) continue;

      try {
        const models = await provider.listModels();
        // Update config with detected capabilities
        for (const model of models) {
          const existing = config.models.find(m => m.id === model.id);
          if (existing) {
            existing.capabilities = {
              ...existing.capabilities,
              ...model.capabilities,
            };
          } else {
            config.models.push({ ...model, provider: providerId });
          }
        }
        log.log(`[Registry] Detected capabilities for ${providerId}: ${models.length} models`);
      } catch (error) {
        log.warn(`[Registry] Capability detection failed for ${providerId}:`, error);
      }
    }
    await this.saveConfigs();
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