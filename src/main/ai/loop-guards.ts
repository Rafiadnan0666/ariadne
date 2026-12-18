import type { ChatMessage } from './types'

/**
 * Deterministic JSON serialization with recursively sorted object keys.
 * Unlike JSON.stringify(value, sortedKeys), this keeps nested object keys so
 * two calls with different nested arguments never collide in the duplicate
 * guard.
 */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
  }
  return 'null'
}

/** Stable identity for duplicate-call detection. */
export function toolCallSignature(toolCall: {
  function: { name: string; arguments?: string }
}): string {
  const raw = toolCall.function.arguments || '{}'
  try {
    return `${toolCall.function.name}:${stableStringify(JSON.parse(raw))}`
  } catch {
    return `${toolCall.function.name}:${raw.replace(/\s+/g, ' ').trim()}`
  }
}

/**
 * Truncate older, large tool results while keeping the most recent ones
 * intact. Long continuous runs otherwise grow the prompt until the model
 * starts losing the thread (or hits its context window).
 */
export function compactOldToolResults(
  messages: ChatMessage[],
  options: { keepRecent?: number; maxChars?: number } = {}
): number {
  const keepRecent = Math.max(1, options.keepRecent ?? 6)
  const maxChars = Math.max(600, options.maxChars ?? 4000)
  const toolIndexes: number[] = []
  messages.forEach((message, index) => {
    if (message.role === 'tool') toolIndexes.push(index)
  })
  const cutoff = toolIndexes.length - keepRecent
  if (cutoff <= 0) return 0

  let compacted = 0
  for (let position = 0; position < cutoff; position++) {
    const index = toolIndexes[position]
    const message = messages[index]
    if (!message || typeof message.content !== 'string') continue
    if (message.content.length <= maxChars) continue
    const head = message.content.slice(0, maxChars - 150)
    messages[index] = {
      ...message,
      content: `${head}…\n[Earlier tool result truncated to save context. It already ran; do not repeat the same call.]`,
    }
    compacted++
  }
  return compacted
}
