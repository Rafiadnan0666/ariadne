/**
 * Shared research-workspace model.
 *
 * The session summary, findings, references and papers are plain data so they
 * can be edited by the user in the renderer, by the browser agent in the main
 * process, and exported to DOCX without lossy conversions.
 */

export type CitationStyle = 'apa' | 'mla' | 'chicago' | 'ieee' | 'vancouver' | 'harvard'

export const CITATION_STYLES: Array<{ id: CitationStyle; label: string; short: string }> = [
  { id: 'apa', label: 'APA 7th edition', short: 'APA' },
  { id: 'mla', label: 'MLA 9th edition', short: 'MLA' },
  { id: 'chicago', label: 'Chicago 17th (author-date)', short: 'Chicago' },
  { id: 'ieee', label: 'IEEE (numeric)', short: 'IEEE' },
  { id: 'vancouver', label: 'Vancouver (numeric)', short: 'Vancouver' },
  { id: 'harvard', label: 'Harvard (Cite Them Right)', short: 'Harvard' },
]

export type ReferenceType =
  | 'journal'
  | 'book'
  | 'chapter'
  | 'conference'
  | 'website'
  | 'report'
  | 'thesis'
  | 'news'
  | 'other'

export interface ResearchSource {
  id: string
  type: ReferenceType
  title: string
  authors: string
  year: string
  container: string
  publisher: string
  place: string
  volume: string
  issue: string
  pages: string
  url: string
  doi: string
  accessedAt: number
  notes: string
  createdAt: number
  updatedAt: number
}

export interface ResearchFinding {
  id: string
  title: string
  body: string
  sourceIds: string[]
  createdAt: number
  updatedAt: number
}

export interface ResearchPaperSection {
  id: string
  heading: string
  body: string
}

export interface ResearchPaper {
  id: string
  title: string
  subtitle: string
  abstract: string
  sections: ResearchPaperSection[]
  sourceIds: string[]
  citationStyle: CitationStyle
  createdAt: number
  updatedAt: number
}

export interface ResearchSession {
  id: string
  title: string
  topic: string
  summary: string
  findings: ResearchFinding[]
  sources: ResearchSource[]
  papers: ResearchPaper[]
  activePaperId: string | null
  createdAt: number
  updatedAt: number
  /** Chat session that created or is currently linked to this research. */
  chatSessionId?: string
}

export interface ResearchState {
  sessions: ResearchSession[]
  activeSessionId: string | null
}

export interface NewSourceInput {
  type?: ReferenceType
  title?: string
  authors?: string
  year?: string
  container?: string
  publisher?: string
  place?: string
  volume?: string
  issue?: string
  pages?: string
  url?: string
  doi?: string
  accessedAt?: number
  notes?: string
}

const NON_AUTHOR_DATE_STYLES = new Set<CitationStyle>(['ieee', 'vancouver'])

export function isNumericStyle(style: CitationStyle): boolean {
  return NON_AUTHOR_DATE_STYLES.has(style)
}

function clean(value: string | undefined | null): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function stripTrailingPeriod(value: string): string {
  return value.replace(/[.]+$/, '')
}

function splitAuthors(raw: string): string[] {
  const value = clean(raw)
  if (!value) return []
  // "Doe, Jane; Smith, John" uses semicolons. A single "Doe, Jane" contains
  // one comma but is still one author.
  if (value.includes(';')) return value.split(';').map((part) => part.trim()).filter(Boolean)
  if (/\band\b/.test(value)) return value.split(/\s+and\s+/).map((part) => part.trim()).filter(Boolean)
  return [value]
}

function authorParts(raw: string): { family: string; given: string } {
  const value = clean(raw)
  if (!value) return { family: '', given: '' }
  if (value.includes(',')) {
    const [family, ...rest] = value.split(',')
    return { family: clean(family), given: clean(rest.join(',')) }
  }
  const parts = value.split(/\s+/)
  if (parts.length === 1) return { family: parts[0], given: '' }
  const family = parts.pop() as string
  return { family, given: parts.join(' ') }
}

function initials(given: string): string {
  return clean(given)
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `${part[0].toUpperCase()}.`)
    .join(' ')
}

function surname(raw: string): string {
  return authorParts(raw).family || clean(raw)
}

function apaAuthors(raw: string): string {
  const list = splitAuthors(raw)
  if (list.length === 0) return ''
  const formatted = list.map((author) => {
    const { family, given } = authorParts(author)
    if (!family) return ''
    return given ? `${family}, ${initials(given)}` : family
  }).filter(Boolean)
  if (formatted.length === 1) return formatted[0]
  if (formatted.length === 2) return `${formatted[0]}, & ${formatted[1]}`
  return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`
}

function ieeeAuthors(raw: string): string {
  const list = splitAuthors(raw)
  if (list.length === 0) return ''
  const formatted = list.map((author) => {
    const { family, given } = authorParts(author)
    if (!family) return ''
    const init = initials(given)
    return init ? `${init} ${family}` : family
  }).filter(Boolean)
  if (formatted.length === 1) return formatted[0]
  if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`
  return `${formatted.slice(0, -1).join(', ')}, and ${formatted[formatted.length - 1]}`
}

function yearOf(source: ResearchSource): string {
  return clean(source.year) || 'n.d.'
}

function dateOf(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
  } catch {
    return ''
  }
}

function containerOf(source: ResearchSource): string {
  return clean(source.container)
}

function linkOf(source: ResearchSource): string {
  if (clean(source.doi)) {
    const doi = clean(source.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    return `https://doi.org/${doi}`
  }
  return clean(source.url)
}

function pagesOf(source: ResearchSource): string {
  if (!clean(source.pages)) return ''
  const pages = clean(source.pages)
  return /^[A-Za-z]?\d/.test(pages) && !/pp?\./i.test(pages) ? `pp. ${pages}` : pages
}

/** Reference-list entry for one source in the selected style. */
export function formatBibliographyEntry(source: ResearchSource, style: CitationStyle): string {
  const title = stripTrailingPeriod(clean(source.title)) || 'Untitled source'
  const container = containerOf(source)
  const link = linkOf(source)
  const year = yearOf(source)
  const publisher = clean(source.publisher)
  const place = clean(source.place)
  const volume = clean(source.volume)
  const issue = clean(source.issue)
  const pages = pagesOf(source)
  const accessed = dateOf(source.accessedAt)

  switch (style) {
    case 'mla': {
      const authors = splitAuthors(source.authors)
      const authorText =
        authors.length === 0
          ? ''
          : authors.length > 2
            ? `${apaAuthors(authors[0])}, et al`
            : authors.map((author, index) => {
                const { family, given } = authorParts(author)
                if (index === 0) return given ? `${family}, ${given}` : family
                return given ? `${given} ${family}` : family
              }).join(', and ')
      const containerPart = container ? ` *${container}*,` : ''
      const pubPart = publisher ? ` ${publisher},` : ''
      return `${authorText ? `${authorText}. ` : ''}"${title}."${containerPart}${pubPart} ${year}${link ? `, ${link}` : ''}.${accessed ? ` Accessed ${accessed}.` : ''}`
    }
    case 'chicago': {
      const authorText = apaAuthors(source.authors)
      return `${authorText ? `${authorText} ` : ''}${year}. "${title}."${container ? ` *${container}*` : ''}${publisher ? `. ${place ? `${place}: ` : ''}${publisher}` : ''}${link ? `. ${link}` : ''}.`
    }
    case 'ieee': {
      const authorText = ieeeAuthors(source.authors)
      const bits: string[] = []
      if (container) bits.push(`*${container}*`)
      if (volume) bits.push(`vol. ${volume}`)
      if (issue) bits.push(`no. ${issue}`)
      if (source.pages) bits.push(`pp. ${clean(source.pages).replace(/^pp?\.\s*/i, '')}`)
      bits.push(year)
      if (publisher) bits.push(publisher)
      return `${authorText ? `${authorText}, ` : ''}"${title}," ${bits.join(', ')}${link ? `, doi: ${link}` : ''}.`
    }
    case 'vancouver': {
      const authorText = ieeeAuthors(source.authors)
      const pub = [year]
      if (volume) pub.push(`${volume}${issue ? `(${issue})` : ''}`)
      if (source.pages) pub.push(clean(source.pages))
      return `${authorText ? `${authorText}. ` : ''}${title}.${container ? ` ${container}.` : ''}${publisher ? ` ${publisher};` : ''} ${pub.join(':')}${link ? `. Available from: ${link}` : ''}`
    }
    case 'harvard': {
      const authorText = apaAuthors(source.authors)
      return `${authorText ? `${authorText} ` : ''}(${year}) '${title}',${container ? ` *${container}*` : ''}${publisher ? `. ${publisher}` : ''}.${link ? ` Available at: ${link}${accessed ? ` (Accessed: ${accessed})` : ''}.` : ''}`
    }
    case 'apa':
    default: {
      const authorText = apaAuthors(source.authors)
      const kind = source.type === 'journal' || source.type === 'news' || source.type === 'conference'
      const containerPart = container
        ? kind
          ? ` *${container}*${volume ? `, ${volume}` : ''}${issue ? `(${issue})` : ''}${source.pages ? `, ${clean(source.pages)}` : ''}.`
          : ` ${container}.`
        : ''
      const publisherPart = publisher ? ` ${publisher}.` : ''
      return `${authorText ? `${authorText} ` : ''}(${year}). ${title}.${containerPart}${publisherPart}${link ? ` ${link}` : ''}`
    }
  }
}

/** In-text author label used by author-date styles. */
export function authorDateLabel(source: ResearchSource): string {
  const authors = splitAuthors(source.authors)
  if (authors.length === 0) {
    const org = clean(source.publisher || source.container || source.title) || 'Anonymous'
    return org
  }
  if (authors.length === 1) return surname(authors[0])
  if (authors.length === 2) return `${surname(authors[0])} & ${surname(authors[1])}`
  return `${surname(authors[0])} et al.`
}

interface CitationIndex {
  order: string[]
  byId: Map<string, ResearchSource>
}

function buildIndex(sources: ResearchSource[]): CitationIndex {
  const byId = new Map<string, ResearchSource>()
  for (const source of sources) byId.set(source.id, source)
  return { order: [], byId }
}

function registerCitation(index: CitationIndex, id: string): number {
  let position = index.order.indexOf(id)
  if (position === -1) {
    index.order.push(id)
    position = index.order.length - 1
  }
  return position + 1
}

function numericGroup(ids: string[], index: CitationIndex): string {
  const numbers = Array.from(new Set(ids.filter((id) => index.byId.has(id)).map((id) => registerCitation(index, id)))).sort(
    (a, b) => a - b
  )
  if (numbers.length === 0) return ''
  const ranges: string[] = []
  let start = numbers[0]
  let end = start
  for (let i = 1; i <= numbers.length; i++) {
    const current = numbers[i]
    if (current === end + 1) {
      end = current
      continue
    }
    ranges.push(start === end ? String(start) : `${start}–${end}`)
    start = current
    end = current
  }
  return `[${ranges.join(', ')}]`
}

function authorDateGroup(ids: string[], index: CitationIndex): string {
  const seen = new Set<string>()
  const labels: string[] = []
  for (const id of ids) {
    const source = index.byId.get(id)
    if (!source || seen.has(id)) continue
    seen.add(id)
    labels.push(`${authorDateLabel(source)}, ${yearOf(source)}`)
  }
  if (labels.length === 0) return ''
  return `(${labels.join('; ')})`
}

const CITATION_TOKEN = /\[\[cite:([^\]]+)\]\]|\[@([^\]]+)\]/g

export interface CitationRenderResult {
  text: string
  /** Source ids in the order they were first cited. */
  citedIds: string[]
}

/**
 * Replace `[[cite:id]]` / `[@id]` tokens with a formatted citation and return
 * the citation order used to build a numeric reference list.
 */
export function renderCitations(
  markdown: string,
  sources: ResearchSource[],
  style: CitationStyle
): CitationRenderResult {
  const index = buildIndex(sources)
  const text = String(markdown ?? '').replace(CITATION_TOKEN, (_match, first: string, second: string) => {
    const raw = clean(first || second)
    if (!raw) return ''
    const ids = raw
      .split(/[;,]\s*|\s+/)
      .map((id) => id.trim())
      .filter(Boolean)
    if (ids.length === 0) return ''
    if (isNumericStyle(style)) {
      const rendered = numericGroup(ids, index)
      return rendered || ''
    }
    const rendered = authorDateGroup(ids, index)
    return rendered || ''
  })
  return { text, citedIds: index.order }
}

/**
 * Build the reference list. Numeric styles follow citation order; author-date
 * styles are alphabetised like a conventional reference manager.
 */
export function buildBibliography(
  sources: ResearchSource[],
  style: CitationStyle,
  citedIds?: string[]
): Array<{ id: string; text: string; number?: number }> {
  const byId = new Map(sources.map((source) => [source.id, source]))
  let ordered: ResearchSource[]
  if (isNumericStyle(style) && citedIds && citedIds.length > 0) {
    ordered = citedIds.map((id) => byId.get(id)).filter((source): source is ResearchSource => Boolean(source))
    // Include uncited sources at the end so the reference manager never hides
    // material the user explicitly saved.
    for (const source of sources) {
      if (!citedIds.includes(source.id)) ordered.push(source)
    }
  } else {
    ordered = [...sources].sort((a, b) => {
      const aKey = `${surname(splitAuthors(a.authors)[0] || a.title)} ${yearOf(a)}`.toLowerCase()
      const bKey = `${surname(splitAuthors(b.authors)[0] || b.title)} ${yearOf(b)}`.toLowerCase()
      return aKey.localeCompare(bKey)
    })
  }
  return ordered.map((source, index) => ({
    id: source.id,
    text: formatBibliographyEntry(source, style),
    number: isNumericStyle(style) ? index + 1 : undefined,
  }))
}

/** A compact source summary the agent can inspect without reading every field. */
export function describeSource(source: ResearchSource): string {
  const bits = [source.title || 'Untitled']
  if (source.authors) bits.push(source.authors)
  if (source.year) bits.push(source.year)
  if (source.url) bits.push(source.url)
  return `[${source.id}] ${bits.join(' · ')}`
}

export type InternalPage = 'ai' | 'summary' | 'findings' | 'papers' | 'references' | 'personality' | 'design' | 'docs'

export interface InternalRoute {
  page: InternalPage
  sessionId?: string
  /** Raw query string for `ariadne://live?...` invite links. */
  live?: string
}

/**
 * Ariadne's in-app links. `//ariadne/session/summary` is the canonical
 * shareable findings link; the other routes make the workspace navigable from
 * the address bar and from agent messages.
 */
export function parseInternalRoute(input: string): InternalRoute | null {
  const raw = String(input ?? '').trim()
  if (!raw) return null
  let path = raw
  const prefix = /^(?:https?:)?\/\/ariadne\/?/i
  if (/^ariadne:\/\//i.test(path)) path = path.replace(/^ariadne:\/\//i, '')
  else if (prefix.test(path)) path = path.replace(prefix, '')
  else return null
  const [pathname, query = ''] = path.split('?')
  const parts = pathname.replace(/\/+$/, '').toLowerCase().split('/').filter(Boolean)
  const params = new URLSearchParams(query)
  const sessionId = params.get('session') || undefined
  if (parts.length === 0) return { page: 'ai', sessionId }
  if (parts[0] === 'design' || parts[0] === 'studio') return { page: 'design', sessionId }
  if (parts[0] === 'docs' || parts[0] === 'documents') return { page: 'docs', sessionId }
  if (parts[0] === 'live') {
    return { page: params.get('kind') === 'docs' ? 'docs' : 'design', sessionId, live: query }
  }
  if (parts[0] === 'ai' || parts[0] === 'chat') return { page: 'ai', sessionId }
  if (parts[0] === 'personality') return { page: 'personality', sessionId }
  if (parts[0] === 'papers' || (parts[0] === 'session' && parts[1] === 'papers')) {
    return { page: 'papers', sessionId }
  }
  if (parts[0] === 'references' || (parts[0] === 'session' && parts[1] === 'references')) {
    return { page: 'references', sessionId }
  }
  if (parts[0] === 'findings' || (parts[0] === 'session' && parts[1] === 'findings')) {
    return { page: 'findings', sessionId }
  }
  if (parts[0] === 'session' && (parts[1] === 'summary' || parts.length === 1)) {
    return { page: 'summary', sessionId }
  }
  if (parts[0] === 'summary') return { page: 'summary', sessionId }
  return null
}

export function citationToken(sourceId: string): string {
  return `[[cite:${sourceId}]]`
}
