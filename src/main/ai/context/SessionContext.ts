import { PageExtractor, ExtractedPage } from './PageExtractor';
import { ContextChunk, EmbeddingStore } from './EmbeddingStore';
import { normalizeRetrievalScope, type RetrievalScope } from './rag-scope';

export interface RetrievalOptions extends RetrievalScope {
  tabIds?: string[];
  maxChunks?: number;
  minScore?: number;
  includePrivate?: boolean;
  ensurePerTab?: boolean;
}

export interface RetrievalResult {
  chunks: ContextChunk[];
  query: string;
  totalChunks: number;
}

export interface SessionContextConfig {
  maxContextTokens: number;
  maxChunks: number;
  embeddingProviderId: string;
}

const DEFAULT_CONFIG: SessionContextConfig = {
  maxContextTokens: 8000,
  maxChunks: 10,
  embeddingProviderId: 'none',
};

export class SessionContext {
  private pageExtractor: PageExtractor;
  private embeddingStore: EmbeddingStore;
  private config: SessionContextConfig;

  constructor() {
    this.pageExtractor = new PageExtractor();
    this.embeddingStore = new EmbeddingStore();
    this.config = DEFAULT_CONFIG;
  }

  setPageExtractor(extractor: PageExtractor): void {
    this.pageExtractor = extractor;
  }

  setEmbeddingStore(store: EmbeddingStore): void {
    this.embeddingStore = store;
  }

  getConfig(): SessionContextConfig {
    return { ...this.config };
  }

  updateConfig(config: Partial<SessionContextConfig>): void {
    this.config = { ...this.config, ...config };
    if (config.embeddingProviderId) {
      this.embeddingStore.setEmbeddingProvider(config.embeddingProviderId);
    }
  }

  // Extract page and store in embedding store. Every chunk belongs to a chat
  // or research workspace; unscoped ingestion is skipped rather than stored.
  async ingestTab(tabId: string, scope?: RetrievalScope): Promise<void> {
    const normalizedScope = normalizeRetrievalScope(scope);
    if (!normalizedScope) return;
    const page = await this.pageExtractor.extractPage(tabId);
    if (!page) return;

    // Chunk into focused ~400-token passages so retrieval can surface relevant sections.
    const chunkTokens = Math.min(400, Math.max(200, Math.floor(this.config.maxContextTokens / 8)));
    const chunks = await this.embeddingStore.chunkContent(page.readableText, chunkTokens);
    if (chunks.length === 0) return;

    // Re-ingesting a tab for the same chat/research replaces only that
    // scope's previous chunks instead of wiping other sessions' or
    // accumulating duplicates.
    this.embeddingStore.deleteByTabId(page.tabId, normalizedScope);

    const records = await Promise.all(
      chunks.map(async (chunk) => ({
        ...chunk,
        ...normalizedScope,
        tabId: page.tabId,
        url: page.url,
        title: page.title,
        embedding: await this.embeddingStore.generateEmbedding(chunk.content),
      }))
    );
    await this.embeddingStore.addChunks(records);
  }

  // Retrieve relevant context for a query (scoped to one chat/research session)
  async retrieve(query: string, options: RetrievalOptions = {}): Promise<RetrievalResult> {
    const maxChunks = options.maxChunks ?? this.config.maxChunks;
    const tabIds = options.tabIds;
    const minScore = options.minScore;
    const ensurePerTab = options.ensurePerTab ?? false;

    const chunks = await this.embeddingStore.retrieve(query, tabIds, maxChunks, {
      chatSessionId: options.chatSessionId,
      researchSessionId: options.researchSessionId,
    });

    // Filter by minScore if specified
    let scoredChunks = chunks;
    if (minScore !== undefined && minScore > 0) {
      scoredChunks = chunks.filter((chunk) => (chunk.score ?? 1) >= minScore);
    }

    // Filter by token budget
    let tokenCount = 0;
    const filteredChunks: ContextChunk[] = [];
    for (const chunk of scoredChunks) {
      if (tokenCount + chunk.tokenCount <= this.config.maxContextTokens) {
        filteredChunks.push(chunk);
        tokenCount += chunk.tokenCount;
      } else {
        break;
      }
    }

    // If ensurePerTab is requested, make sure we have at least one chunk per tab
    if (ensurePerTab && tabIds && tabIds.length > 1) {
      const tabsWithChunks = new Set(filteredChunks.map((c) => c.tabId));
      for (const tabId of tabIds) {
        if (!tabsWithChunks.has(tabId)) {
          const tabChunk = scoredChunks.find((c) => c.tabId === tabId);
          if (tabChunk && tokenCount + tabChunk.tokenCount <= this.config.maxContextTokens) {
            filteredChunks.push(tabChunk);
            tokenCount += tabChunk.tokenCount;
            tabsWithChunks.add(tabId);
          }
        }
      }
    }

    return {
      chunks: filteredChunks,
      query,
      totalChunks: filteredChunks.length,
    };
  }

  // Format chunks for LLM consumption
  formatForLLM(result: RetrievalResult): string {
    if (result.chunks.length === 0) return '';
    
    const parts: string[] = [];
    parts.push(`Relevant context from ${result.chunks.length} source(s):`);
    
    for (const chunk of result.chunks) {
      parts.push(`\n--- Source: ${chunk.title} (${chunk.url}) ---`);
      parts.push(chunk.content);
    }
    
    return parts.join('\n');
  }

  // Get combined context from multiple tabs for multi-tab queries
  async getTabsContext(tabIds: string[]): Promise<string> {
    const pages = await this.pageExtractor.extractMultiplePages(tabIds);
    if (pages.length === 0) return '';
    
    const parts: string[] = [];
    for (const page of pages) {
      parts.push(`[Tab: ${page.title}] ${page.url}`);
      parts.push(page.readableText.substring(0, 5000));
      parts.push('---');
    }
    return parts.join('\n');
  }

  // Clean up when tab is closed
  async onTabClosed(tabId: string): Promise<void> {
    this.embeddingStore.deleteByTabId(tabId);
    this.pageExtractor.unregisterTab(tabId);
  }

  getStats(): { embeddingStore: ReturnType<EmbeddingStore['getStats']> } {
    return {
      embeddingStore: this.embeddingStore.getStats(),
    };
  }
}

export const sessionContext = new SessionContext();