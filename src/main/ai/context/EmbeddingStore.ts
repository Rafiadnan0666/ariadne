import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { log } from '../../safe-logger';
import { rankTextChunks } from '../../../shared/retrieval';

// Simple vector storage using cosine similarity
// Note: For production, use a proper vector DB. This is a lightweight implementation.

export interface ContextChunk {
  id: number;
  tabId: string;
  url: string;
  title: string;
  content: string;
  chunkIndex: number;
  embedding: number[]; // Vector representation
  tokenCount: number;
  timestamp: number;
  score?: number; // Similarity score (0-1)
}

export interface EmbeddingProviderConfig {
  enabled: boolean;
  providerId: string; // e.g., 'openai', 'openai-embedding', etc.
  model: string;
  apiKeyRef?: string;
}

export class EmbeddingStore {
  private dbPath: string;
  private chunks: Map<number, ContextChunk> = new Map<number, ContextChunk>();
  private nextId = 1;
  private embeddingProviderId: string = 'none'; // 'none', 'openai', 'custom'

  constructor() {
    this.dbPath = path.join(app.getPath('userData'), 'ariadne-embeddings.json');
    this.load();
  }

  private load(): void {
    try {
      if (fs.existsSync(this.dbPath)) {
        const data = JSON.parse(fs.readFileSync(this.dbPath, 'utf-8'));
        this.chunks = new Map<number, ContextChunk>(
          Object.entries(data.chunks || {}).map(([id, chunk]) => {
            const c = chunk as ContextChunk;
            // Older versions stored character length in tokenCount; normalize to ~chars/4.
            const maxExpectedTokens = Math.ceil((c.content?.length || 0) / 2) + 1;
            const tokenCount = c.tokenCount > maxExpectedTokens
              ? Math.ceil((c.content?.length || 0) / 4)
              : c.tokenCount;
            return [Number(id), { ...c, tokenCount }];
          })
        );
        this.nextId = Math.max(...this.chunks.keys(), 0) + 1;
      }
    } catch (error) {
      log.error('[EmbeddingStore] Failed to load:', error);
    }
  }

  private save(): void {
    try {
      const data = {
        chunks: Object.fromEntries(this.chunks.entries()),
      };
      fs.writeFileSync(this.dbPath, JSON.stringify(data, null, 2));
    } catch (error) {
      log.error('[EmbeddingStore] Failed to save:', error);
    }
  }

  setEmbeddingProvider(providerId: string): void {
    this.embeddingProviderId = providerId;
  }

  getEmbeddingProvider(): string {
    return this.embeddingProviderId;
  }

  // Compute cosine similarity between two vectors
  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length) return 0;
    
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;
    
    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    
    if (normA === 0 || normB === 0) return 0;
    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  // Store a chunk with its embedding
  async addChunk(chunk: Omit<ContextChunk, 'id' | 'timestamp'>): Promise<number> {
    const id = this.nextId++;
    const record: ContextChunk = {
      ...chunk,
      id,
      timestamp: Date.now(),
    };
    this.chunks.set(id, record);
    this.save();
    return id;
  }

  async addChunks(chunks: Array<Omit<ContextChunk, 'id' | 'timestamp'>>): Promise<number[]> {
    if (chunks.length === 0) return [];
    const now = Date.now();
    const ids: number[] = [];
    for (const chunk of chunks) {
      const id = this.nextId++;
      this.chunks.set(id, { ...chunk, id, timestamp: now });
      ids.push(id);
    }
    this.save();
    return ids;
  }

  // Retrieve most relevant chunks based on the query. Scores are normalized to
  // 0..1 so callers can apply a minScore threshold. This is a local BM25-style
  // ranker, not a network embedding call, so it works offline and instantly.
  async retrieve(query: string, tabIds?: string[], maxChunks: number = 10): Promise<ContextChunk[]> {
    const candidates = Array.from(this.chunks.values()).filter(
      (chunk) => !tabIds || tabIds.includes(chunk.tabId)
    );
    return rankTextChunks(query, candidates, maxChunks).map(({ chunk, score }) => ({
      ...chunk,
      score,
    }));
  }

  // Chunk content into smaller pieces for better retrieval
  async chunkContent(text: string, maxTokens: number = 400): Promise<ContextChunk[]> {
    const chunks: ContextChunk[] = [];
    const maxChars = Math.max(200, Math.floor(maxTokens * 4));
    const segments = text
      .split(/(?<=[.!?])\s+|\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const pushChunk = (content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      chunks.push({
        id: 0,
        tabId: '',
        url: '',
        title: '',
        content: trimmed,
        chunkIndex: chunks.length,
        embedding: [],
        tokenCount: Math.ceil(trimmed.length / 4),
        timestamp: 0,
      });
    };

    let currentChunk = '';
    for (const seg of segments) {
      if (seg.length > maxChars) {
        if (currentChunk) {
          pushChunk(currentChunk);
          currentChunk = '';
        }
        for (let i = 0; i < seg.length; i += maxChars) {
          pushChunk(seg.slice(i, i + maxChars));
        }
        continue;
      }
      if (currentChunk && currentChunk.length + 1 + seg.length > maxChars) {
        pushChunk(currentChunk);
        currentChunk = seg;
      } else {
        currentChunk = currentChunk ? `${currentChunk} ${seg}` : seg;
      }
    }
    if (currentChunk) pushChunk(currentChunk);

    return chunks;
  }

  // Placeholder for actual embedding generation
  // In Phase 4, this will call an embedding provider
  async generateEmbedding(text: string): Promise<number[]> {
    if (this.embeddingProviderId === 'none') return [];
    const hash = this.simpleHash(text);
    return Array.from({ length: 1536 }, (_, i) => (hash + i) % 1000 / 1000);
  }

  // Simple hash function for vector generation
  private simpleHash(text: string): number {
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return Math.abs(hash);
  }

  // Delete chunks for a tab
  deleteByTabId(tabId: string): void {
    for (const [id, chunk] of this.chunks) {
      if (chunk.tabId === tabId) {
        this.chunks.delete(id);
      }
    }
    this.save();
  }

  // Get all chunks for statistics
  getStats(): { totalChunks: number; tabs: number } {
    const tabs = new Set<string>();
    for (const chunk of this.chunks.values()) {
      tabs.add(chunk.tabId);
    }
    return { totalChunks: this.chunks.size, tabs: tabs.size };
  }
}

export const embeddingStore = new EmbeddingStore();