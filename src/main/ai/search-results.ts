/**
 * Search-result normalisation shared by the agent tools and Ariadne Search.
 *
 * Search engines wrap almost every result in their own redirect URL:
 *   DuckDuckGo  //duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F...
 *   Google      /url?q=https://example.com/...
 *   Bing        /ck/a?...&u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS8...
 *   Yahoo       r.search.yahoo.com/.../RU=https%3a%2f%2f...
 *
 * The previous scraper discarded every link on a search-engine host, which
 * meant a normal DuckDuckGo results page produced zero results. This module
 * unwraps redirects, cleans titles/snippets and ranks results without throwing
 * away pages just because none of the query words appear verbatim (DuckDuckGo
 * often rewrites titles and snippets).
 */

export interface SearchCandidate {
  title?: string;
  url?: string;
  snippet?: string;
}

export interface RankedSearchResult {
  title: string;
  url: string;
  snippet?: string;
  score: number;
}

export interface RankSearchOptions {
  /** URL of the results page, used to resolve relative links and skip self-links. */
  pageUrl?: string;
  /** Base URL for relative links when pageUrl is not supplied. */
  baseUrl?: string;
  /** Skip Wikipedia/Fandom/Wikia results (when the user asked to exclude wikis). */
  excludeWiki?: boolean;
  limit?: number;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  middot: '·',
  bull: '•',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  copy: '©',
  reg: '®',
  trade: '™',
}

/** Decode the HTML entities search engines emit inside href/title/snippet text. */
export function decodeHtmlEntities(input: string): string {
  return String(input || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const hex = entity[1]?.toLowerCase() === 'x'
      const value = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (Number.isFinite(value) && value > 0 && value <= 0x10ffff) {
        try {
          return String.fromCodePoint(value)
        } catch {
          return match
        }
      }
      return match
    }
    const named = HTML_ENTITIES[entity.toLowerCase()]
    return named !== undefined ? named : match
  })
}

/** Strip tags and normalise whitespace, decoding entities. */
export function stripHtml(html: string): string {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function hostMatches(hostname: string, domain: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '')
  const target = domain.toLowerCase().replace(/^www\./, '')
  return host === target || host.endsWith(`.${target}`)
}

function isGoogleHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '')
  return hostMatches(host, 'google.com') || /^google\.[a-z]{2,3}(\.[a-z]{2})?$/.test(host)
}

/** True for the search engines whose result pages we scrape. */
export function isSearchEngineHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase()
  if (!host) return false
  if (isGoogleHost(host)) return true
  if (hostMatches(host, 'googleusercontent.com')) return true
  if (hostMatches(host, 'bing.com')) return true
  if (hostMatches(host, 'duckduckgo.com')) return true
  if (hostMatches(host, 'brave.com')) return true
  if (hostMatches(host, 'startpage.com')) return true
  if (hostMatches(host, 'search.yahoo.com') || hostMatches(host, 'search.yahoo.co.jp')) return true
  if (/^([a-z0-9-]+\.)*search\.yahoo\.com$/i.test(host)) return true
  return false
}

function tryParseUrl(raw: string, base?: string): URL | null {
  try {
    return new URL(raw, base)
  } catch {
    return null
  }
}

function cleanTargetUrl(raw: string | null | undefined, base?: string): string | null {
  if (!raw) return null
  const cleaned = decodeHtmlEntities(String(raw)).trim()
  if (!cleaned) return null
  const parsed = tryParseUrl(cleaned, base)
  if (!parsed) return null
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  return parsed.href
}

function decodeBingTarget(value: string): string | null {
  const raw = value.trim()
  if (!raw) return null
  if (/^https?:\/\//i.test(raw)) return cleanTargetUrl(raw)
  // Bing encodes the destination as base64url after the "a1" marker.
  const payload = /^a1/i.test(raw) ? raw.slice(2) : raw
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(payload)) return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const decoded = Buffer.from(padded, 'base64').toString('utf8')
    if (/^https?:\/\//i.test(decoded.trim())) return cleanTargetUrl(decoded.trim())
  } catch {
    // Fall through to the raw value check.
  }
  return cleanTargetUrl(raw)
}

/**
 * If `url` is a search-engine redirect, return its destination. Returns
 * `undefined` when it is not a redirect link and `null` when a redirect was
 * detected but could not be decoded.
 */
function extractRedirectTarget(url: URL): string | null | undefined {
  const host = url.hostname.toLowerCase()
  const path = url.pathname || '/'

  if (hostMatches(host, 'duckduckgo.com')) {
    if (/^\/l\/?$/i.test(path) || url.searchParams.has('uddg')) {
      const target = url.searchParams.get('uddg') || url.searchParams.get('u')
      return cleanTargetUrl(target, 'https://duckduckgo.com')
    }
  }

  if (isGoogleHost(host)) {
    if (/^\/url\/?$/i.test(path) || /^\/goto\/?$/i.test(path)) {
      for (const key of ['q', 'url', 'target', 'dest', 'destination']) {
        const value = url.searchParams.get(key)
        if (!value) continue
        const target = cleanTargetUrl(value, 'https://www.google.com')
        if (target) return target
      }
      return null
    }
  }

  if (hostMatches(host, 'bing.com')) {
    if (/^\/ck\/a\/?$/i.test(path) || /^\/aclick\/?$/i.test(path)) {
      const value = url.searchParams.get('u') || url.searchParams.get('url')
      if (value) {
        const target = decodeBingTarget(value)
        if (target) return target
      }
      return null
    }
  }

  if (hostMatches(host, 'search.yahoo.com') || /^([a-z0-9-]+\.)*search\.yahoo\.com$/i.test(host)) {
    const pathMatch = path.match(/\/RU=([^/]+)/i)
    if (pathMatch?.[1]) {
      let value = pathMatch[1]
      try {
        value = decodeURIComponent(value)
      } catch {
        // Keep the raw value; cleanTargetUrl will validate it.
      }
      const target = cleanTargetUrl(value)
      if (target) return target
    }
    const param = url.searchParams.get('RU') || url.searchParams.get('ru') || url.searchParams.get('url')
    if (param) return cleanTargetUrl(param)
    if (pathMatch) return null
  }

  // Generic redirect endpoints used by Startpage/Brave layouts and other engines.
  if (isSearchEngineHost(host) && /^\/(?:url|redirect|interstitial|out|away|r|l)\/?$/i.test(path)) {
    for (const key of ['uddg', 'url', 'q', 'u', 'target', 'dest', 'destination', 'redirect', 'redirect_url', 'to', 'link', 'href']) {
      const value = url.searchParams.get(key)
      if (!value) continue
      const target = cleanTargetUrl(value, url.origin)
      if (target) return target
    }
    return null
  }

  return undefined
}

/**
 * Resolve a result href from a search results page into the final external URL.
 * Returns null for non-http(s) links and unreadable search-engine redirects.
 */
export function unwrapSearchResultUrl(rawUrl: string, baseUrl?: string): string | null {
  const initial = cleanTargetUrl(rawUrl, baseUrl)
  if (!initial) return null
  let current = initial
  for (let depth = 0; depth < 4; depth++) {
    const parsed = tryParseUrl(current)
    if (!parsed) return null
    const target = extractRedirectTarget(parsed)
    if (target === undefined) return parsed.href
    if (!target) return null
    const normalized = cleanTargetUrl(target)
    if (!normalized) return null
    if (normalized === current) return normalized
    current = normalized
  }
  const final = tryParseUrl(current)
  return final ? final.href : null
}

const QUERY_STOP_WORDS = new Set([
  'across', 'using', 'independent', 'reputable', 'sources', 'source', 'exclude', 'excluding',
  'wikipedia', 'wikis', 'interviews', 'career', 'awards', 'compare', 'open', 'read', 'search',
  'research', 'several', 'multiple', 'every', 'claim', 'short', 'paper', 'write', 'save',
  'find', 'five', 'three', 'tabs', 'separate', 'about', 'from', 'with', 'that', 'this',
  'what', 'when', 'where', 'which', 'their', 'there', 'these', 'those', 'into', 'over',
  'under', 'after', 'before', 'between', 'within', 'without', 'through', 'during', 'against',
  'have', 'been', 'will', 'would', 'could', 'should', 'look', 'lookup', 'give', 'tell',
  'latest', 'current', 'today', 'recent', 'best', 'good', 'more', 'most', 'some', 'other',
  'than', 'then', 'them', 'they', 'also', 'just', 'like', 'need', 'want', 'please',
])

export function extractQueryTerms(query: string): string[] {
  const terms: string[] = []
  const seen = new Set<string>()
  for (const raw of String(query || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const term = raw.trim()
    if (term.length <= 3) continue
    if (QUERY_STOP_WORDS.has(term)) continue
    if (seen.has(term)) continue
    seen.add(term)
    terms.push(term)
    if (terms.length >= 8) break
  }
  return terms
}

function canonicalUrlKey(url: string): string {
  const parsed = tryParseUrl(url)
  if (!parsed) return url
  parsed.hash = ''
  const keys = Array.from(parsed.searchParams.keys())
  for (const key of keys) {
    if (/^(?:utm_[a-z]+|ga_[a-z]+|mc_[a-z]+|fbclid|gclid|dclid|yclid|igshid|ref_src|ref_url)$/i.test(key)) {
      parsed.searchParams.delete(key)
    }
  }
  let key = parsed.href
  if (parsed.pathname !== '/' && key.endsWith('/')) key = key.slice(0, -1)
  return key
}

function collapseWhitespace(value: string): string {
  return decodeHtmlEntities(String(value || '')).replace(/\s+/g, ' ').trim()
}

function buildSnippet(snippet: string, title: string): string {
  if (!snippet) return ''
  if (title) {
    const lowerSnippet = snippet.toLowerCase()
    const lowerTitle = title.toLowerCase()
    if (lowerSnippet.startsWith(lowerTitle)) {
      return snippet
        .slice(title.length)
        .replace(/^[\s\-–—:|·.]+/, '')
        .trim()
    }
  }
  return snippet
}

/**
 * Normalise, deduplicate and rank scraped search candidates.
 *
 * Ranking is preferred over hard filtering: a page with zero literal query-term
 * matches is still returned (at the bottom of the list) instead of the tool
 * reporting "0 results" for a perfectly valid search page.
 */
export function rankSearchResults(
  candidates: SearchCandidate[],
  query: string,
  options: RankSearchOptions = {}
): RankedSearchResult[] {
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 12)))
  const base = options.baseUrl || options.pageUrl
  let pageHost = ''
  if (options.pageUrl || base) {
    const page = tryParseUrl(options.pageUrl || base || '')
    if (page) pageHost = page.hostname.replace(/^www\./i, '').toLowerCase()
  }
  const pageIsWiki = pageHost.endsWith('wikipedia.org')
  const terms = extractQueryTerms(query)
  const normalizedQuery = collapseWhitespace(query).toLowerCase()

  interface Scored {
    result: RankedSearchResult
    key: string
    order: number
  }
  const scored: Scored[] = []

  ;(Array.isArray(candidates) ? candidates : []).forEach((candidate, order) => {
    if (!candidate || typeof candidate.url !== 'string') return
    const url = unwrapSearchResultUrl(candidate.url, base)
    if (!url) return
    const parsed = tryParseUrl(url)
    if (!parsed) return
    const host = parsed.hostname.replace(/^www\./i, '').toLowerCase()
    if (isSearchEngineHost(parsed.hostname)) return
    if (pageHost && host === pageHost && !pageIsWiki) return
    if (
      options.excludeWiki &&
      (hostMatches(host, 'wikipedia.org') ||
        hostMatches(host, 'fandom.com') ||
        hostMatches(host, 'wikia.com'))
    ) {
      return
    }

    const rawTitle = collapseWhitespace(stripHtml(String(candidate.title || '')))
    if (options.excludeWiki && /\bwiki\b/i.test(rawTitle)) return
    const title = (rawTitle || parsed.hostname).slice(0, 200)
    if (title.length < 2) return

    const rawSnippet = collapseWhitespace(stripHtml(String(candidate.snippet || ''))).slice(0, 400)
    const snippet = buildSnippet(rawSnippet, title)

    const titleLower = title.toLowerCase()
    const snippetLower = snippet.toLowerCase()
    const titleMatches = terms.filter((term) => titleLower.includes(term)).length
    const matchingTerms = terms.filter((term) => titleLower.includes(term) || snippetLower.includes(term)).length
    let score = titleMatches * 4 + matchingTerms * 2
    if (normalizedQuery.length >= 3) {
      if (titleLower.includes(normalizedQuery)) score += 6
      else if (snippetLower.includes(normalizedQuery)) score += 2
    }
    if (terms.length > 0 && titleMatches === terms.length) score += 4

    scored.push({
      result: {
        title,
        url: parsed.href,
        snippet: snippet || undefined,
        score,
      },
      key: canonicalUrlKey(parsed.href),
      order,
    })
  })

  scored.sort((a, b) => b.result.score - a.result.score || a.order - b.order)
  const seen = new Set<string>()
  const output: RankedSearchResult[] = []
  for (const entry of scored) {
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    output.push(entry.result)
    if (output.length >= limit) break
  }
  return output
}

function attrValue(attributes: string, name: string): string | undefined {
  const pattern = new RegExp(
    '\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'=<>`]+))',
    'i'
  )
  const match = attributes.match(pattern)
  if (!match) return undefined
  return match[1] ?? match[2] ?? match[3]
}

function snippetNear(html: string, start: number): string {
  const window = html.slice(start, start + 1800)
  const classSnippet = window.match(
    /<(?:a|div|p|span|section)[^>]*class\s*=\s*["'][^"']*(?:result__snippet|snippet|b_caption|description|abstract|text)[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|p|span|section)>/i
  )
  const paragraph = window.match(/<(?:p|div)[^>]*>([\s\S]*?)<\/(?:p|div)>/i)
  const raw = classSnippet?.[1] || paragraph?.[1] || ''
  return stripHtml(raw).slice(0, 400)
}

/** Extract balanced `<li class="b_algo">…</li>` result blocks from a Bing page. */
function extractBingResultBlocks(source: string): string[] {
  const blocks: string[] = []
  const openPattern = /<li\b([^>]*)>/gi
  let match: RegExpExecArray | null
  while ((match = openPattern.exec(source)) !== null) {
    const className = attrValue(match[1] || '', 'class') || ''
    if (!/\bb_algo\b/i.test(className)) continue
    let depth = 1
    const tagPattern = /<(\/?)li\b[^>]*>/gi
    tagPattern.lastIndex = openPattern.lastIndex
    let tag: RegExpExecArray | null
    while ((tag = tagPattern.exec(source)) !== null) {
      if (tag[1] === '/') depth -= 1
      else depth += 1
      if (depth === 0) {
        blocks.push(source.slice(match.index, tag.index + tag[0].length))
        openPattern.lastIndex = tagPattern.lastIndex
        break
      }
    }
    if (blocks.length >= 40) break
  }
  return blocks
}

/**
 * Bing's result blocks have a reliable structure: an optional `.tilk` site
 * attribution link (whose text is "domain.com https://…") comes BEFORE the real
 * `<h2><a>` title, followed by `.b_caption` with a `<p>`. Reading the whole
 * page as generic anchors used to keep the attribution link's title and then
 * dedupe away the real h2 result. Footer links (Privacy/Terms via fwlink) are
 * outside `.b_algo` and are ignored by restricting to these blocks.
 */
function extractBingCandidates(source: string): SearchCandidate[] {
  const candidates: SearchCandidate[] = []
  for (const block of extractBingResultBlocks(source)) {
    const heading = block.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i)
    const anchorMatch =
      (heading ? heading[1].match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i) : null) ||
      block.match(/<a\b([^>]*)>([\s\S]*?)<\/a>/i)
    if (!anchorMatch) continue
    const href = attrValue(anchorMatch[1] || '', 'href')
    const title = stripHtml(anchorMatch[2] || '')
    if (!href || title.length < 2) continue
    const after = heading ? block.slice((heading.index ?? 0) + heading[0].length) : block
    const paragraph = after.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)
    let snippet = paragraph ? stripHtml(paragraph[1]) : ''
    if (!snippet) {
      const caption = block.match(/class=["'][^"']*\bb_caption\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)
      snippet = caption ? stripHtml(caption[1]) : ''
    }
    candidates.push({ title, url: decodeHtmlEntities(href), snippet: snippet.slice(0, 400) })
    if (candidates.length >= 40) break
  }
  return candidates
}

/**
 * Parse raw search-results HTML (no DOM needed) into ranked external results.
 * Used by Ariadne Search and by tests/fixtures.
 */
export function parseSearchResultsFromHtml(
  html: string,
  baseUrl: string,
  query: string,
  options: Omit<RankSearchOptions, 'pageUrl' | 'baseUrl'> = {}
): RankedSearchResult[] {
  const source = String(html || '')
  if (!source) return []
  if (isChallengePage(source)) return []
  if (/\bb_algo\b/i.test(source)) {
    const bingCandidates = extractBingCandidates(source)
    if (bingCandidates.length > 0) {
      return rankSearchResults(bingCandidates, query, {
        ...options,
        pageUrl: baseUrl,
        baseUrl,
      })
    }
  }
  const candidates: SearchCandidate[] = []
  const anchorPattern = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchorPattern.exec(source)) !== null) {
    if (candidates.length >= 240) break
    const attributes = match[1] || ''
    const href = attrValue(attributes, 'href')
    if (!href) continue
    if (/^(?:javascript|mailto|tel|data):/i.test(href.trim())) continue
    if (/go\.microsoft\.com\/fwlink/i.test(href)) continue
    const className = attrValue(attributes, 'class') || ''
    // DuckDuckGo wraps snippets in a second anchor to the same target; treating
    // it as a title candidate would replace the real title with snippet prose.
    if (/result__snippet|(?:^|[\s_-])snippet(?:$|[\s_-])|b_caption/i.test(className)) continue
    // Bing site-attribution anchors contain "domain https://…" rather than a title.
    if (/\btilk\b/i.test(className)) continue
    const title = stripHtml(match[2] || '')
    if (!title) continue
    const snippet = snippetNear(source, anchorPattern.lastIndex)
    candidates.push({ title, url: decodeHtmlEntities(href), snippet })
  }
  return rankSearchResults(candidates, query, {
    ...options,
    pageUrl: baseUrl,
    baseUrl,
  })
}

/** Strip non-visible HTML blocks and tags so challenge detection ignores scripts/styles. */
function visibleChallengeText(input: string): string {
  return String(input || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** Detect search-engine challenge / CAPTCHA / block pages so callers can fall back. */
export function isChallengePage(html: string): boolean {
  const text = visibleChallengeText(html)
  if (!text) return false
  if (
    /bots use duckduckgo too|please complete the following challenge|select all squares containing|unusual traffic from your computer|our systems have detected unusual traffic|verify you are human|confirm you are human|checking your browser before accessing|just a moment\.\.\.|attention required! \| cloudflare|cf-chl-|error-lite@duckduckgo\.com|please enable javascript and cookies to continue/i.test(
      text
    )
  ) {
    return true
  }
  // Short interstitials that mention CAPTCHA/block/rate-limit phrases without real results.
  if (text.length < 1800) {
    return (
      /\b(i am not a robot|solve (?:the|this) captcha|enter the characters you see|access denied|you have been blocked|rate[- ]?limited|too many requests)\b/i.test(
        text
      ) ||
      (text.includes('duckduckgo') && /\b(challenge|captcha|verify)\b/i.test(text))
    )
  }
  return false
}
