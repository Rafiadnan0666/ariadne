/**
 * Tiny deterministic BM25-style ranking for the agent's cross-tab RAG store.
 *
 * The browser context picker has its own richer chunk model; this helper keeps
 * the agent retrieval path dependency-free and testable while reusing the same
 * tokenizer/stopword rules.
 */
import { queryTerms, tokenize } from '../context/ranking'

export interface RankableTextChunk {
  id: number
  content: string
  title?: string
}

export interface RankedTextChunk<T extends RankableTextChunk> {
  chunk: T
  score: number
}

const K1 = 1.2
const B = 0.75

function termFrequency(tokens: readonly string[]): Map<string, number> {
  const tf = new Map<string, number>()
  for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1)
  return tf
}

/**
 * Rank chunks by BM25, then normalize scores to 0..1 so callers can apply a
 * predictable `minScore` threshold. When the query has no content terms (for
 * example "what is this"), return the input order with score 0 instead of
 * pretending there was no context at all.
 */
export function rankTextChunks<T extends RankableTextChunk>(
  query: string,
  chunks: readonly T[],
  maxChunks = 10
): RankedTextChunk<T>[] {
  if (!chunks.length || maxChunks <= 0) return []

  const terms = queryTerms(query)
  if (terms.length === 0) {
    return chunks.slice(0, maxChunks).map((chunk) => ({ chunk, score: 0 }))
  }

  const documents = chunks.map((chunk) => ({
    chunk,
    tokens: tokenize(`${chunk.title || ''} ${chunk.content}`),
    titleTokens: new Set(tokenize(chunk.title || '')),
  }))
  const averageLength =
    documents.reduce((sum, document) => sum + document.tokens.length, 0) /
      documents.length || 1

  const documentFrequency = new Map<string, number>()
  for (const document of documents) {
    const unique = new Set(document.tokens)
    for (const term of terms) {
      if (unique.has(term)) {
        documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1)
      }
    }
  }

  const normalizedQuery = query.toLowerCase().replace(/\s+/g, ' ').trim()
  const raw = documents.map((document) => {
    const tf = termFrequency(document.tokens)
    let score = 0
    let matched = 0

    for (const term of terms) {
      const frequency = tf.get(term) || 0
      if (frequency === 0) continue
      const df = documentFrequency.get(term) || 0
      const idf = Math.log(1 + (documents.length - df + 0.5) / (df + 0.5))
      const lengthNorm = K1 * (1 - B + (B * document.tokens.length) / averageLength)
      score += idf * ((frequency * (K1 + 1)) / (frequency + lengthNorm))
      matched += 1
      if (document.titleTokens.has(term)) score += 0.35
    }

    if (
      normalizedQuery.length > 3 &&
      `${document.chunk.title || ''} ${document.chunk.content}`
        .toLowerCase()
        .includes(normalizedQuery)
    ) {
      score += 1.5
    }
    if (matched > 0) score += matched * 0.05

    return { chunk: document.chunk, score }
  })

  const maxScore = raw.reduce((max, item) => Math.max(max, item.score), 0)
  if (maxScore <= 0) {
    return chunks.slice(0, maxChunks).map((chunk) => ({ chunk, score: 0 }))
  }

  return raw
    .map((item) => ({ ...item, score: item.score / maxScore }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.chunk.id - b.chunk.id)
    .slice(0, maxChunks)
}
