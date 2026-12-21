export interface RetrievalScope {
  chatSessionId?: string;
  researchSessionId?: string;
}

export interface ScopeableChunk {
  chatSessionId?: string;
  researchSessionId?: string;
}

function cleanScopeId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function normalizeRetrievalScope(scope?: RetrievalScope | null): RetrievalScope | null {
  const chatSessionId = cleanScopeId(scope?.chatSessionId);
  const researchSessionId = cleanScopeId(scope?.researchSessionId);
  if (!chatSessionId && !researchSessionId) return null;
  return {
    ...(chatSessionId ? { chatSessionId } : {}),
    ...(researchSessionId ? { researchSessionId } : {}),
  };
}

export function hasRetrievalScope(scope?: RetrievalScope | null): boolean {
  return normalizeRetrievalScope(scope) !== null;
}

export function scopeHasOwner(chunk: ScopeableChunk | null | undefined): boolean {
  return Boolean(cleanScopeId(chunk?.chatSessionId) || cleanScopeId(chunk?.researchSessionId));
}

/**
 * Session-scoped matching: a chat only sees chunks owned by that chat (plus
 * research-only chunks from its linked workspace), and a research-only scope
 * only sees chunks tagged with that research session.
 */
export function embeddingChunkMatchesScope(
  chunk: ScopeableChunk,
  scope?: RetrievalScope | null
): boolean {
  const normalized = normalizeRetrievalScope(scope);
  if (!normalized) return false;
  const chunkChat = cleanScopeId(chunk.chatSessionId);
  const chunkResearch = cleanScopeId(chunk.researchSessionId);
  if (normalized.chatSessionId) {
    if (chunkChat === normalized.chatSessionId) return true;
    return Boolean(
      normalized.researchSessionId &&
        !chunkChat &&
        chunkResearch === normalized.researchSessionId
    );
  }
  return Boolean(normalized.researchSessionId && chunkResearch === normalized.researchSessionId);
}

/** Cache key isolating per-tab RAG freshness markers by chat/research scope. */
export function ragScopeCacheKey(scope: RetrievalScope, tabId: string): string {
  return `${cleanScopeId(scope.chatSessionId) || ''}::${cleanScopeId(scope.researchSessionId) || ''}::${tabId}`;
}
