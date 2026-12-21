import { app } from 'electron';
import Store from 'electron-store';
import { ProviderRegistry, providerRegistry, ProviderConfig, ProviderType, ModelSlot, ModelMetadata, getProviderKeyRefs } from './registry';
import { log } from '../safe-logger';
import { storeCredential, getCredential, maskApiKey } from './credentials';
import { pageExtractor, PageExtractor } from './context/PageExtractor';
import { embeddingStore, EmbeddingStore } from './context/EmbeddingStore';
import { sessionContext, SessionContext, RetrievalResult } from './context/SessionContext';
import { agentStateManager, AgentSession } from './agent-state';
import { ChatMessage } from './types';
import { autoDetectProviders } from './providers';

const store = new Store({ name: 'ai-config' }) as any;

export interface AIConfig {
  providers: ProviderConfig[];
  modelSlots: Record<ModelSlot, string>;
  systemPrompt: string;
  context: {
    maxTokens: number;
    maxChunks: number;
    embeddingProviderId: string;
  };
}

const DEFAULT_CONFIG: AIConfig = {
  // Providers are auto-detected if available (Ollama, LM Studio), otherwise empty.
  // User can manually add providers via the settings UI.
  providers: [],
  modelSlots: {
    fastBrowsing: '',
    research: '',
    reasoning: '',
    coding: '',
    verification: '',
  },
  systemPrompt: `You are Ariadne, an AI-native browser agent. You can control the browser, extract page content, and help users accomplish tasks.

Available tools (agent mode):
- Navigation: navigate, search, research, open_tabs, switch_tab, list_tabs
- Extraction: extract, screenshot, find, highlight, retrieve
- Interaction: click, type, select, check, uncheck, submit, fileUpload, scroll, wait
- Workspace: read_session, update_summary, add_finding, add_source, write_paper, append_paper_section, read_paper, export_document, read_personality
- Studio: design_list, design_read, design_apply, design_from_html, design_export, design_draw, image_search, image_fetch, image_upscale, social_post, docs_list, docs_read, docs_edit, docs_export
- Handoff: request_user_action

Guidelines:
- For research, comparisons or papers, gather at least 3 independent sources with research() or open_tabs(), not a single page
- Prefer local models when available for privacy
- Always cite sources with tab IDs, URLs or [[cite:source-id]] tokens
- Ask for clarification on ambiguous tasks
- Verify completion before reporting success
- Never expose API keys or sensitive data
- Never repeat the same content, sentence, email or form value; write each field or paragraph once and move on. Always return complete, readable text, never stray symbols like "}" on their own.`,
  context: {
    maxTokens: 8000,
    maxChunks: 10,
    embeddingProviderId: 'none',
  },
};

export class AISystem {
  private registry: ProviderRegistry;
  private pageExtractor: PageExtractor;
  private embeddingStore: EmbeddingStore;
  private sessionContext: SessionContext;
  private config: AIConfig;

  constructor() {
    this.registry = providerRegistry;
    this.pageExtractor = pageExtractor;
    this.embeddingStore = embeddingStore;
    this.sessionContext = sessionContext;
    // Tabs are registered on the shared extractor; the context service must use
    // the same instance or ingestion silently finds no live tab to read.
    this.sessionContext.setPageExtractor(this.pageExtractor);
    this.sessionContext.setEmbeddingStore(this.embeddingStore);
    this.config = this.loadConfig();
    this.initializeProviders();
    this.initializeContext();
    // Initialize agent state manager
    agentStateManager.initialize().catch(log.error);
  }

  private loadConfig(): AIConfig {
    const stored = store.get('aiConfig');
    if (!stored) {
      this.saveConfig(DEFAULT_CONFIG);
      return DEFAULT_CONFIG;
    }
    return { ...DEFAULT_CONFIG, ...stored };
  }

  private saveConfig(config: AIConfig): void {
    store.set('aiConfig', config);
  }

  private async initializeProviders(): Promise<void> {
    await this.registry.initialize();

    // Auto-detect local providers if none configured
    const hasEnabledProvider = this.config.providers.some(p => p.enabled);
    if (!hasEnabledProvider) {
      const detected = await autoDetectProviders();
      await Promise.all(detected.map(async (config) => {
        try {
          await this.registry.addProvider(config);
          this.config.providers.push(config);
        } catch (e) {
          log.error(`[AI] Failed to add auto-detected provider ${config.id}:`, e);
        }
      }));
      if (detected.length > 0) {
        this.saveConfig(this.config);
      }
    }

    await Promise.all(this.config.providers
      .filter((providerConfig) => providerConfig.enabled)
      .map(async (providerConfig) => {
        try {
          const existing = this.registry.getConfig(providerConfig.id);
          if (!existing) {
            await this.registry.addProvider(providerConfig);
          }
        } catch (e) {
          log.error(`[AI] Failed to register ${providerConfig.id}:`, e);
        }
      }));
    // The registry is authoritative for model slots: it repairs empty or
    // legacy no-tools slots during initialize(). Only seed a registry slot the
    // repair could not fill, then mirror the final registry values back.
    for (const [slot, modelId] of Object.entries(this.config.modelSlots)) {
      if (modelId && !this.registry.getModelSlot(slot as ModelSlot)) {
        this.registry.setModelSlot(slot as ModelSlot, modelId);
      }
    }
    this.syncSlotsFromRegistry();
    // Detect model capabilities (context window, vision, tools, etc.) in the
    // background — persisted models are usable immediately, and a dead
    // endpoint must not stall startup. Stale legacy metadata bypasses TTL.
    void this.registry
      .detectModelCapabilities()
      .then(() => this.syncSlotsFromRegistry())
      .catch(() => undefined);
  }

  /** Mirror registry model-slot repairs into the persisted AI config. */
  syncSlotsFromRegistry(): void {
    this.config.modelSlots = {
      ...this.config.modelSlots,
      ...this.registry.getAllModelSlots(),
    };
    this.saveConfig(this.config);
  }

  private initializeContext(): void {
    this.sessionContext.updateConfig({
      maxContextTokens: this.config.context.maxTokens,
      maxChunks: this.config.context.maxChunks,
      embeddingProviderId: this.config.context.embeddingProviderId,
    });
  }

  getRegistry(): ProviderRegistry {
    return this.registry;
  }

  getPageExtractor(): PageExtractor {
    return this.pageExtractor;
  }

  getEmbeddingStore(): EmbeddingStore {
    return this.embeddingStore;
  }

  getSessionContext(): SessionContext {
    return this.sessionContext;
  }

  getConfig(): AIConfig {
    return { ...this.config };
  }

  async updateConfig(updates: Partial<AIConfig>): Promise<void> {
    this.config = { ...this.config, ...updates };
    this.saveConfig(this.config);

    if (updates.providers) {
      // Re-initialize providers
      await this.registry.shutdown();
      for (const providerConfig of this.config.providers) {
        if (providerConfig.enabled) {
          try {
            const existing = this.registry.getConfig(providerConfig.id);
            if (!existing) {
              await this.registry.addProvider(providerConfig);
            }
          } catch (e) {
            log.error(`[AI] Failed to register ${providerConfig.id}:`, e);
          }
        }
      }
    }
    if (updates.modelSlots) {
      for (const [slot, modelId] of Object.entries(this.config.modelSlots)) {
        if (modelId) {
          this.registry.setModelSlot(slot as ModelSlot, modelId);
        }
      }
    }
    if (updates.context) {
      this.sessionContext.updateConfig(updates.context);
    }
  }

  async addProvider(config: ProviderConfig, apiKeys?: string[]): Promise<void> {
    const existing = this.config.providers.find(p => p.id === config.id);
    if (existing) {
      throw new Error(`Provider ${config.id} already exists`);
    }

    // Auto-fetch models from the provider when none were supplied. This makes
    // "add provider" self-sufficient: the user only needs a base URL + key.
    if ((!config.models || config.models.length === 0) && config.baseUrl) {
      try {
        const discovered = await this.discoverModels(config.type, config.baseUrl, apiKeys?.[0]);
        if (discovered.length > 0) {
          config.models = discovered.map((m) => ({ ...m, provider: config.id }));
          if (!config.defaultModel) config.defaultModel = discovered[0].id;
        }
      } catch (e) {
        log.warn('[AI] Auto model discovery failed:', e);
      }
    }

    this.config.providers.push(config);
    this.saveConfig(this.config);
    if (config.enabled) {
      await this.registry.addProvider(config, apiKeys);
    }
    // The registry fills empty/invalid slots with the best tools + vision
    // model when the provider starts; mirror that so chat is usable at once.
    this.syncSlotsFromRegistry();
  }

  async removeProvider(id: string): Promise<void> {
    this.config.providers = this.config.providers.filter(p => p.id !== id);
    await this.registry.removeProvider(id);
    // Registry is authoritative for slots after a removal.
    this.config.modelSlots = { ...this.config.modelSlots, ...this.registry.getAllModelSlots() };
    this.saveConfig(this.config);
  }

  async testProvider(id: string, apiKeys?: string[]): Promise<{ success: boolean; error?: string }> {
    const config = this.config.providers.find(p => p.id === id);
    if (!config) return { success: false, error: 'Provider not found' };

    try {
      // Test with first key if provided
      const health = await this.registry.testProvider(config, apiKeys?.[0]);
      return { success: health.healthy, error: health.error };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  async discoverModels(type: ProviderType, baseUrl: string, apiKey?: string): Promise<ModelMetadata[]> {
    const tempConfig: ProviderConfig = {
      id: '__discover__',
      name: 'Discover',
      type,
      baseUrl,
      enabled: true,
      models: [],
    };
    try {
      return await this.registry.discoverModels(tempConfig, apiKey);
    } catch (e) {
      log.error('discoverModels failed:', e);
      return [];
    }
  }

  async setApiKeys(providerId: string, apiKeys: string[]): Promise<void> {
    await this.registry.setApiKeys(providerId, apiKeys);
    const config = this.registry.getConfig(providerId);
    if (config) {
      this.saveConfig(this.config);
    }
  }

  async addApiKey(providerId: string, apiKey: string): Promise<void> {
    await this.registry.addApiKey(providerId, apiKey);
    const config = this.registry.getConfig(providerId);
    if (config) {
      this.saveConfig(this.config);
    }
  }

  async removeApiKey(providerId: string, keyIndex: number): Promise<void> {
    await this.registry.removeApiKey(providerId, keyIndex);
    const config = this.registry.getConfig(providerId);
    if (config) {
      this.saveConfig(this.config);
    }
  }

  getApiKeyCount(providerId: string): number {
    return this.registry.getApiKeyCount(providerId);
  }

  getMaskedApiKeys(providerId: string): Promise<string[]> {
    const config = this.registry.getConfig(providerId);
    const keyRefs = getProviderKeyRefs(config);
    if (keyRefs.length === 0) return Promise.resolve([]);
    return Promise.all(keyRefs.map(ref => 
      getCredential(providerId, ref).then(key => key ? maskApiKey(key) : '********')
    ));
  }

  getSystemPrompt(): string {
    return this.config.systemPrompt;
  }

  setSystemPrompt(prompt: string): void {
    this.config.systemPrompt = prompt;
    this.saveConfig(this.config);
  }

  setModelSlot(slot: ModelSlot, modelId: string): void {
    this.config.modelSlots[slot] = modelId;
    this.saveConfig(this.config);
    this.registry.setModelSlot(slot, modelId);
  }

  getModelSlot(slot: ModelSlot): string {
    return this.registry.getModelSlot(slot);
  }

  getModelForSlot(slot: ModelSlot): ModelMetadata | null {
    return this.registry.getModelForSlot(slot);
  }

  getAllModels(): ModelMetadata[] {
    return this.registry.getAllModels();
  }

  getProviderTypes(): ProviderType[] {
    return this.registry.getProviderTypes();
  }

  // Page extraction
  async extractPage(tabId: string) {
    return this.pageExtractor.extractPage(tabId);
  }

  // Register/unregister tabs with extractor
  registerTab(tabId: string, webContentsId: number, url: string, title: string, isPrivate: boolean): void {
    this.pageExtractor.registerTab(tabId, webContentsId, url, title, isPrivate);
  }

  unregisterTab(tabId: string): void {
    this.pageExtractor.unregisterTab(tabId);
    this.sessionContext.onTabClosed(tabId);
  }

  updateTab(tabId: string, url: string, title: string): void {
    this.pageExtractor.updateTab(tabId, url, title);
  }

  // Context retrieval
  async getContextForQuery(
    query: string,
    tabIds?: string[],
    scope?: { chatSessionId?: string; researchSessionId?: string }
  ): Promise<RetrievalResult> {
    return this.sessionContext.retrieve(query, {
      tabIds,
      chatSessionId: scope?.chatSessionId,
      researchSessionId: scope?.researchSessionId,
    });
  }

  async formatContextForLLM(
    query: string,
    tabIds?: string[],
    scope?: { chatSessionId?: string; researchSessionId?: string }
  ): Promise<string> {
    const result = await this.getContextForQuery(query, tabIds, scope);
    return this.sessionContext.formatForLLM(result);
  }

  /**
   * Retrieve ranked chunks and return both the formatted prompt block and the
   * source list so the UI can cite pages that actually contributed context.
   */
  async getRagContext(
    query: string,
    tabIds?: string[],
    options?: {
      maxChunks?: number;
      minScore?: number;
      includePrivate?: boolean;
      ensurePerTab?: boolean;
      chatSessionId?: string;
      researchSessionId?: string;
    }
  ): Promise<{
    context: string;
    sources: Array<{ tabId: string; title: string; url: string }>;
    totalChunks: number;
  }> {
    const result = await this.sessionContext.retrieve(query, { tabIds, ...options });
    const sources: Array<{ tabId: string; title: string; url: string }> = [];
    const seen = new Set<string>();
    for (const chunk of result.chunks) {
      if (!chunk.tabId || seen.has(chunk.tabId)) continue;
      seen.add(chunk.tabId);
      sources.push({ tabId: chunk.tabId, title: chunk.title, url: chunk.url });
    }
    return {
      context: this.sessionContext.formatForLLM(result),
      sources,
      totalChunks: result.totalChunks,
    };
  }

  async getTabsContext(tabIds: string[]): Promise<string> {
    return this.sessionContext.getTabsContext(tabIds);
  }

  // Ingest tab content into embedding store for a specific chat/research scope
  async ingestTab(
    tabId: string,
    scope?: { chatSessionId?: string; researchSessionId?: string }
  ): Promise<void> {
    return this.sessionContext.ingestTab(tabId, scope);
  }

  async shutdown(): Promise<void> {
    await this.registry.shutdown();
  }

  cancelChat(): void {
    this.registry.cancelActiveRequests();
  }

  // Agent state persistence
  getAgentStateManager() {
    return agentStateManager;
  }

  async createAgentSession(
    modelId: string,
    request: string,
    messages: ChatMessage[],
    maxSteps: number,
    tabId: string,
    windowId: number
  ): Promise<AgentSession> {
    return agentStateManager.createSession(modelId, request, messages, maxSteps, tabId, windowId);
  }

  updateAgentSession(
    sessionId: string,
    updates: Partial<Pick<AgentSession, 'messages' | 'steps' | 'toolCalls' | 'currentStep' | 'status' | 'updatedAt'>>
  ): AgentSession | null {
    return agentStateManager.updateSession(sessionId, updates);
  }

  getAgentSession(sessionId: string): AgentSession | undefined {
    return agentStateManager.getSession(sessionId);
  }

  getLastAgentSession(): AgentSession | undefined {
    return agentStateManager.getLastSession();
  }

  getAgentSessionsForTab(tabId: string): AgentSession[] {
    return agentStateManager.getSessionsForTab(tabId);
  }

  completeAgentSession(sessionId: string, status: 'completed' | 'failed' = 'completed'): void {
    agentStateManager.completeSession(sessionId, status);
  }

  pauseAgentSession(sessionId: string): void {
    agentStateManager.pauseSession(sessionId);
  }

  resumeAgentSession(sessionId: string): AgentSession | null {
    return agentStateManager.resumeSession(sessionId);
  }

  deleteAgentSession(sessionId: string): void {
    agentStateManager.deleteSession(sessionId);
  }
}

export const aiSystem = new AISystem();