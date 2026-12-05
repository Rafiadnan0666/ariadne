import { log } from './safe-logger'

/**
 * Live omnibox suggestions. These are intentionally fetched in the main
 * process: the renderer never needs to know which engine endpoint is used and
 * the request is not tied to whatever page happens to be in a tab.
 */
const SUGGEST_ENDPOINTS: Record<string, (query: string) => string> = {
  google: (query) =>
    `https://suggestqueries.google.com/complete/search?client=firefox&hl=en&q=${encodeURIComponent(query)}`,
  duckduckgo: (query) =>
    `https://duckduckgo.com/ac/?q=${encodeURIComponent(query)}&type=list`,
  bing: (query) =>
    `https://api.bing.com/osjson.aspx?query=${encodeURIComponent(query)}&market=en-US`,
  brave: (query) =>
    `https://search.brave.com/api/suggest?q=${encodeURIComponent(query)}&source=web`,
}

const cache = new Map<string, { at: number; values: string[] }>()
const CACHE_TTL_MS = 60_000

function uniqueSuggestions(values: unknown[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (typeof value !== 'string') continue
    const text = value.trim()
    if (!text || text.length > 160) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
    if (out.length >= 8) break
  }
  return out
}

function parseGoogle(data: unknown): string[] {
  // ["query", ["suggestion", ...]]
  if (Array.isArray(data) && Array.isArray(data[1])) return uniqueSuggestions(data[1])
  return []
}

function parseDuckDuckGo(data: unknown): string[] {
  if (Array.isArray(data)) {
    return uniqueSuggestions(
      data.map((entry) => (entry && typeof entry === 'object' ? (entry as { phrase?: string }).phrase : entry))
    )
  }
  return []
}

function parseBing(data: unknown): string[] {
  // ["query", ["suggestion", ...]]
  if (Array.isArray(data) && Array.isArray(data[1])) return uniqueSuggestions(data[1])
  return []
}

function parseBrave(data: unknown): string[] {
  if (Array.isArray(data)) {
    return uniqueSuggestions(
      data.map((entry) =>
        entry && typeof entry === 'object' ? (entry as { query?: string; phrase?: string }).query || (entry as { phrase?: string }).phrase : entry
      )
    )
  }
  if (data && typeof data === 'object' && Array.isArray((data as { suggestions?: unknown[] }).suggestions)) {
    return uniqueSuggestions((data as { suggestions?: unknown[] }).suggestions as unknown[])
  }
  return []
}

const PARSERS: Record<string, (data: unknown) => string[]> = {
  google: parseGoogle,
  duckduckgo: parseDuckDuckGo,
  bing: parseBing,
  brave: parseBrave,
}

export async function fetchSearchSuggestions(query: string, engineId = 'google'): Promise<string[]> {
  const trimmed = query.trim()
  if (trimmed.length < 2) return []
  const key = `${engineId}:${trimmed.toLowerCase()}`
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.values

  const endpoint = SUGGEST_ENDPOINTS[engineId] || SUGGEST_ENDPOINTS.google
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3500)
    const response = await fetch(endpoint(trimmed), {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
        Accept: 'application/json,text/javascript,*/*',
      },
    })
    clearTimeout(timer)
    if (!response.ok) return []
    const text = await response.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return []
    }
    const parser = PARSERS[engineId] || parseGoogle
    const values = parser(parsed)
    cache.set(key, { at: Date.now(), values })
    if (cache.size > 200) {
      const oldest = Array.from(cache.entries()).sort((a, b) => a[1].at - b[1].at).slice(0, 50)
      for (const [oldKey] of oldest) cache.delete(oldKey)
    }
    return values
  } catch (error) {
    log.warn('[Search] Suggestion fetch failed:', error)
    return []
  }
}
