/**
 * Ariadne Documents model.
 *
 * Blocks are stored as a small, sanitised subset of HTML so the editor can be
 * rich (bold/italic/links/colour) while DOCX export stays deterministic.
 */

export type DocBlockType =
  | 'title'
  | 'subtitle'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'paragraph'
  | 'bullet'
  | 'number'
  | 'quote'
  | 'code'
  | 'caption'
  | 'table'
  | 'image'
  | 'page-break'
  | 'divider'

export type DocAlign = 'left' | 'center' | 'right' | 'justify'

export interface DocTableBlock {
  rows: string[][]
  header: boolean
  widths?: number[]
}

export interface DocImageBlock {
  src: string
  alt: string
  width: number
  height: number
  caption: string
}

export interface DocBlock {
  id: string
  type: DocBlockType
  html: string
  align: DocAlign
  table?: DocTableBlock
  image?: DocImageBlock
  updatedAt: number
}

export interface DocPageSetup {
  size: 'letter' | 'a4'
  margins: 'normal' | 'narrow' | 'wide'
}

export interface DocCitation {
  id: string
  title: string
  url?: string
  author?: string
  year?: string
  publisher?: string
  accessed?: string
  /** Pre-formatted reference text (for example from a research session). */
  text?: string
  sourceId?: string
  addedAt: number
}

/** Formatting extracted from an uploaded Word template or imported DOCX. */
export interface DocTemplate {
  name: string
  sourcePath?: string
  uploadedAt: number
  /** Raw OOXML parts kept for high-fidelity re-export when available. */
  stylesXml?: string
  themeXml?: string
  headerXml?: string
  footerXml?: string
  fontFamily?: string
  headingFontFamily?: string
  fontSizePt?: number
  textColor?: string
  headingColor?: string
  accentColor?: string
  /** Page dimensions and margins in twentieths of a point (twips). */
  pageWidth?: number
  pageHeight?: number
  margins?: { top: number; right: number; bottom: number; left: number }
  pageSize?: 'letter' | 'a4'
  marginPreset?: 'normal' | 'narrow' | 'wide'
  headerText?: string
  footerText?: string
  hasPageNumbers?: boolean
}

export interface DocDocument {
  id: string
  title: string
  blocks: DocBlock[]
  page: DocPageSetup
  citations?: DocCitation[]
  template?: DocTemplate
  createdAt: number
  updatedAt: number
  revision: number
  source?: 'blank' | 'docx' | 'ai' | 'template'
  originalPath?: string
  /** Chat session that created or owns this document (if any). */
  chatSessionId?: string
  /** Research session whose findings/sources fed this document (if any). */
  researchSessionId?: string
}

export interface DocsState {
  documents: DocDocument[]
  activeDocumentId: string | null
}

export type DocOperation =
  | { op: 'insert'; index?: number; block: Partial<DocBlock> }
  | { op: 'update'; id: string; patch: Partial<DocBlock> }
  | { op: 'delete'; id: string }
  | { op: 'move'; id: string; index: number }
  | { op: 'title'; title: string }
  | { op: 'replace-blocks'; blocks: Array<Partial<DocBlock>> }
  | { op: 'page'; page: Partial<DocPageSetup> }
  | { op: 'add-citation'; citation: Partial<DocCitation> }
  | { op: 'update-citation'; id: string; patch: Partial<DocCitation> }
  | { op: 'delete-citation'; id: string }
  | { op: 'citations'; citations: Array<Partial<DocCitation>> }
  | { op: 'template'; template: Partial<DocTemplate> | null }

const ALIGNMENTS = new Set<DocAlign>(['left', 'center', 'right', 'justify'])

export function docUid(prefix = 'blk'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

const clipText = (value: unknown, max: number): string =>
  String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max)

export function createDocCitation(input: Partial<DocCitation> = {}): DocCitation {
  const safeUrl = (() => {
    const url = clipText(input.url, 2000)
    return /^https?:\/\//i.test(url) || /^mailto:/i.test(url) ? url : undefined
  })()
  return {
    id: clipText(input.id, 80) || docUid('cite'),
    title: clipText(input.title || input.text, 300) || 'Untitled source',
    url: safeUrl,
    author: clipText(input.author, 200) || undefined,
    year: clipText(input.year, 20) || undefined,
    publisher: clipText(input.publisher, 200) || undefined,
    accessed: clipText(input.accessed, 40) || undefined,
    text: clipText(input.text, 1200) || undefined,
    sourceId: clipText(input.sourceId, 120) || undefined,
    addedAt: Number(input.addedAt) || Date.now(),
  }
}

/** Human-readable reference line for a document citation. */
export function formatDocCitation(citation: DocCitation, index = 0): string {
  const prefix = `[${index + 1}] `
  if (citation.text) {
    const text = citation.text.trim()
    return /^\[\d+\]/.test(text) ? text : `${prefix}${text}`
  }
  const parts: string[] = []
  if (citation.author) parts.push(/[.!?]$/.test(citation.author) ? citation.author : `${citation.author}.`)
  if (citation.year) parts.push(`(${citation.year}).`)
  parts.push(/[.!?]$/.test(citation.title) ? citation.title : `${citation.title}.`)
  if (citation.publisher) parts.push(/[.!?]$/.test(citation.publisher) ? citation.publisher : `${citation.publisher}.`)
  if (citation.url) parts.push(citation.url)
  if (citation.accessed) parts.push(`Accessed ${citation.accessed}.`)
  return `${prefix}${parts.join(' ')}`
}

export function citationMarker(index: number): string {
  return `<sup>[${index + 1}]</sup>`
}

/**
 * Remove a citation marker and renumber any higher numeric `<sup>[n]</sup>`
 * markers after a citation is deleted. Used by `delete-citation`.
 */
export function removeCitationMarker(html: string, removedIndex: number): string {
  const removedNumber = removedIndex + 1
  return String(html || '').replace(/<sup>\s*\[\s*(\d+)\s*\]\s*<\/sup>/gi, (match, raw: string) => {
    const value = Number(raw)
    if (!Number.isFinite(value)) return match
    if (value === removedNumber) return ''
    if (value > removedNumber) return `<sup>[${value - 1}]</sup>`
    return `<sup>[${value}]</sup>`
  }).replace(/[ \t]{2,}/g, ' ').replace(/\s+([.,;:!?])/g, '$1')
}

export function normalizeDocTemplate(input: unknown): DocTemplate | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<DocTemplate>
  const clampTwips = (value: unknown, min: number, max: number): number | undefined => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? Math.min(max, Math.max(min, Math.round(number))) : undefined
  }
  const rawMargins = raw.margins
  const margins =
    rawMargins && typeof rawMargins === 'object'
      ? {
          top: clampTwips(rawMargins.top, 0, 6000) || 1440,
          right: clampTwips(rawMargins.right, 0, 6000) || 1440,
          bottom: clampTwips(rawMargins.bottom, 0, 6000) || 1440,
          left: clampTwips(rawMargins.left, 0, 6000) || 1440,
        }
      : undefined
  const color = (value: unknown): string | undefined => {
    const text = clipText(value, 20)
    return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : undefined
  }
  const xmlPart = (value: unknown, max: number): string | undefined => {
    const text = typeof value === 'string' ? value : ''
    return text.trim() ? text.slice(0, max) : undefined
  }
  const template: DocTemplate = {
    name: clipText(raw.name, 160) || 'Word template',
    sourcePath: clipText(raw.sourcePath, 600) || undefined,
    uploadedAt: Number(raw.uploadedAt) || Date.now(),
    stylesXml: xmlPart(raw.stylesXml, 500000),
    themeXml: xmlPart(raw.themeXml, 300000),
    headerXml: xmlPart(raw.headerXml, 300000),
    footerXml: xmlPart(raw.footerXml, 300000),
    fontFamily: clipText(raw.fontFamily, 120) || undefined,
    headingFontFamily: clipText(raw.headingFontFamily, 120) || undefined,
    fontSizePt: Number.isFinite(Number(raw.fontSizePt))
      ? Math.min(96, Math.max(5, Number(raw.fontSizePt)))
      : undefined,
    textColor: color(raw.textColor),
    headingColor: color(raw.headingColor),
    accentColor: color(raw.accentColor),
    pageWidth: clampTwips(raw.pageWidth, 5000, 30000),
    pageHeight: clampTwips(raw.pageHeight, 5000, 40000),
    margins,
    pageSize: raw.pageSize === 'a4' || raw.pageSize === 'letter' ? raw.pageSize : undefined,
    marginPreset:
      raw.marginPreset === 'narrow' || raw.marginPreset === 'wide' || raw.marginPreset === 'normal'
        ? raw.marginPreset
        : undefined,
    headerText: clipText(raw.headerText, 1000) || undefined,
    footerText: clipText(raw.footerText, 1000) || undefined,
    hasPageNumbers: raw.hasPageNumbers === true ? true : undefined,
  }
  if (!template.stylesXml && !template.themeXml && !template.fontFamily && !template.margins && !template.pageWidth) {
    // Still valid as an empty named template, but avoid persisting meaningless shells.
    if (!raw.name) return null
  }
  return template
}

export function createDocBlock(input: Partial<DocBlock> = {}): DocBlock {
  const type = (input.type || 'paragraph') as DocBlockType
  return {
    id: input.id || docUid('blk'),
    type,
    html: sanitizeDocHtml(input.html || ''),
    align: ALIGNMENTS.has(input.align as DocAlign) ? (input.align as DocAlign) : 'left',
    // Payloads are gated on the block type so converting image -> paragraph
    // (or table -> text) cannot resurrect stale image/table data later.
    table:
      type === 'table' && input.table
        ? {
            rows: normalizeRows(input.table.rows),
            header: input.table.header !== false,
            widths: Array.isArray(input.table.widths) ? input.table.widths.map((width) => Number(width) || 1) : undefined,
          }
        : type === 'table'
        ? {
            rows: [
              ['Column 1', 'Column 2', 'Column 3'],
              ['', '', ''],
              ['', '', ''],
            ],
            header: true,
          }
        : undefined,
    image:
      type === 'image' && input.image
        ? {
            src: String(input.image.src || ''),
            alt: String(input.image.alt || ''),
            width: Number(input.image.width) || 640,
            height: Number(input.image.height) || 360,
            caption: String(input.image.caption || ''),
          }
        : type === 'image'
        ? { src: '', alt: '', width: 640, height: 360, caption: '' }
        : undefined,
    updatedAt: input.updatedAt || Date.now(),
  }
}

function normalizeRows(rows: unknown): string[][] {
  if (!Array.isArray(rows)) return [['', '', '']]
  const normalized = rows
    .slice(0, 200)
    .map((row) =>
      (Array.isArray(row) ? row : [])
        .slice(0, 30)
        .map((cell) => sanitizeDocHtml(String(cell ?? '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    )
  const cols = Math.max(1, ...normalized.map((row) => row.length))
  return normalized.map((row) => {
    while (row.length < cols) row.push('')
    return row
  })
}

export function createDocDocument(
  title = 'Untitled document',
  options: {
    blocks?: Array<Partial<DocBlock>>
    page?: Partial<DocPageSetup>
    citations?: Array<Partial<DocCitation>>
    template?: Partial<DocTemplate> | null
    source?: DocDocument['source']
    originalPath?: string
    chatSessionId?: string
    researchSessionId?: string
  } = {}
): DocDocument {
  const now = Date.now()
  const blocks =
    options.blocks && options.blocks.length > 0
      ? options.blocks.map((block) => createDocBlock(block))
      : [
          // A fresh document is genuinely blank: the title block shows its
          // placeholder until the user types, and the body has one empty
          // paragraph ready for the caret (like Word or Google Docs).
          createDocBlock({ type: 'title', html: '' }),
          createDocBlock({ type: 'paragraph', html: '' }),
        ]
  const template = normalizeDocTemplate(options.template)
  const citations = Array.isArray(options.citations)
    ? options.citations.slice(0, 500).map((citation) => createDocCitation(citation))
    : []
  return {
    id: docUid('doc'),
    title: String(title || 'Untitled document').slice(0, 200),
    blocks,
    page: {
      size: options.page?.size === 'a4' || template?.pageSize === 'a4' ? 'a4' : 'letter',
      margins:
        options.page?.margins === 'narrow' || template?.marginPreset === 'narrow'
          ? 'narrow'
          : options.page?.margins === 'wide' || template?.marginPreset === 'wide'
            ? 'wide'
            : 'normal',
    },
    citations: citations.length > 0 ? citations : undefined,
    template: template || undefined,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    source: options.source || 'blank',
    originalPath: options.originalPath,
    chatSessionId:
      typeof options.chatSessionId === 'string' && options.chatSessionId.trim()
        ? options.chatSessionId.trim().slice(0, 160)
        : undefined,
    researchSessionId:
      typeof options.researchSessionId === 'string' && options.researchSessionId.trim()
        ? options.researchSessionId.trim().slice(0, 160)
        : undefined,
  }
}

export function applyDocOperations(document: DocDocument, operations: DocOperation[]): DocDocument {
  const next: DocDocument = {
    ...document,
    blocks: document.blocks.map((block) => ({ ...block })),
    page: { ...document.page },
    citations: document.citations ? document.citations.map((citation) => ({ ...citation })) : undefined,
    template: document.template ? { ...document.template } : undefined,
  }
  let changed = false

  for (const operation of operations) {
    if (!operation || typeof operation !== 'object') continue
    switch (operation.op) {
      case 'insert': {
        const block = createDocBlock(operation.block || {})
        const requested = Number(operation.index)
        const index = Number.isFinite(requested)
          ? Math.max(0, Math.min(next.blocks.length, Math.round(requested)))
          : next.blocks.length
        next.blocks.splice(index, 0, block)
        changed = true
        break
      }
      case 'update': {
        const index = next.blocks.findIndex((block) => block.id === operation.id)
        if (index === -1) break
        next.blocks[index] = createDocBlock({ ...next.blocks[index], ...operation.patch, id: next.blocks[index].id })
        changed = true
        break
      }
      case 'delete': {
        if (next.blocks.length <= 1) break
        const before = next.blocks.length
        next.blocks = next.blocks.filter((block) => block.id !== operation.id)
        if (next.blocks.length !== before) changed = true
        break
      }
      case 'move': {
        const index = next.blocks.findIndex((block) => block.id === operation.id)
        if (index === -1) break
        const [block] = next.blocks.splice(index, 1)
        next.blocks.splice(Math.max(0, Math.min(next.blocks.length, Number(operation.index) || 0)), 0, block)
        changed = true
        break
      }
      case 'title': {
        next.title = String(operation.title || 'Untitled document').slice(0, 200)
        changed = true
        break
      }
      case 'replace-blocks': {
        next.blocks = (operation.blocks || []).slice(0, 1000).map((block) => createDocBlock(block))
        if (next.blocks.length === 0) next.blocks = [createDocBlock({ type: 'paragraph', html: '' })]
        changed = true
        break
      }
      case 'page': {
        if (operation.page?.size === 'a4' || operation.page?.size === 'letter') {
          next.page.size = operation.page.size
          if (next.template?.pageSize) next.template = { ...next.template, pageSize: operation.page.size }
        }
        if (
          operation.page?.margins === 'normal' ||
          operation.page?.margins === 'narrow' ||
          operation.page?.margins === 'wide'
        ) {
          next.page.margins = operation.page.margins
          if (next.template) {
            const preset = DOC_MARGINS[operation.page.margins].value * 15
            next.template = {
              ...next.template,
              marginPreset: operation.page.margins,
              margins: { top: preset, right: preset, bottom: preset, left: preset },
            }
          }
        }
        changed = true
        break
      }
      case 'add-citation': {
        const list = [...(next.citations || [])]
        const citation = createDocCitation(operation.citation || {})
        // Reassign duplicate ids so markers remain deterministic.
        if (list.some((entry) => entry.id === citation.id)) citation.id = docUid('cite')
        list.push(citation)
        next.citations = list.slice(0, 500)
        changed = true
        break
      }
      case 'update-citation': {
        const index = (next.citations || []).findIndex((citation) => citation.id === operation.id)
        if (index === -1) break
        const merged = createDocCitation({
          ...next.citations![index],
          ...(operation.patch || {}),
          id: next.citations![index].id,
          addedAt: next.citations![index].addedAt,
        })
        next.citations = next.citations!.map((citation, at) => (at === index ? merged : citation))
        changed = true
        break
      }
      case 'delete-citation': {
        const list = next.citations || []
        const index = list.findIndex((citation) => citation.id === operation.id)
        if (index === -1) break
        next.citations = list.filter((citation) => citation.id !== operation.id)
        next.blocks = next.blocks.map((block) => {
          if (!block.html.includes('<sup')) return block
          const html = sanitizeDocHtml(removeCitationMarker(block.html, index))
          return html === block.html ? block : { ...block, html, updatedAt: Date.now() }
        })
        changed = true
        break
      }
      case 'citations': {
        const seen = new Set<string>()
        next.citations = (operation.citations || []).slice(0, 500).map((entry) => {
          const citation = createDocCitation(entry)
          if (seen.has(citation.id)) citation.id = docUid('cite')
          seen.add(citation.id)
          return citation
        })
        changed = true
        break
      }
      case 'template': {
        if (operation.template === null) {
          next.template = undefined
        } else {
          const template = normalizeDocTemplate(operation.template)
          next.template = template || undefined
          if (template?.pageSize) next.page.size = template.pageSize
          if (template?.marginPreset) next.page.margins = template.marginPreset
        }
        changed = true
        break
      }
      default:
        break
    }
  }

  if (changed) {
    next.revision = document.revision + 1
    next.updatedAt = Date.now()
    // Keep the metadata title aligned with the visible title block, including
    // when the user clears the title back to the placeholder state.
    const titleBlock = next.blocks.find((block) => block.type === 'title')
    if (titleBlock) {
      const text = htmlToPlainText(titleBlock.html).trim()
      next.title = (text || 'Untitled document').slice(0, 200)
    }
  }
  return next
}

export function sanitizeDocHtml(input: string): string {
  let html = String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\sstyle\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
    .replace(/\sclass\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
  // Keep a deliberately small formatting vocabulary. Everything else becomes
  // its text content, which prevents pasted pages from injecting chrome.
  html = html
    .replace(/<\s*(b|strong)\b[^>]*>/gi, '<strong>')
    .replace(/<\s*\/\s*(b|strong)\s*>/gi, '</strong>')
    .replace(/<\s*(i|em)\b[^>]*>/gi, '<em>')
    .replace(/<\s*\/\s*(i|em)\s*>/gi, '</em>')
    .replace(/<\s*u\b[^>]*>/gi, '<u>')
    .replace(/<\s*\/\s*u\s*>/gi, '</u>')
    .replace(/<\s*(s|strike|del)\b[^>]*>/gi, '<s>')
    .replace(/<\s*\/\s*(s|strike|del)\s*>/gi, '</s>')
    .replace(/<\s*code\b[^>]*>/gi, '<code>')
    .replace(/<\s*\/\s*code\s*>/gi, '</code>')
    .replace(/<\s*sup\b[^>]*>/gi, '<sup>')
    .replace(/<\s*\/\s*sup\s*>/gi, '</sup>')
    .replace(/<\s*sub\b[^>]*>/gi, '<sub>')
    .replace(/<\s*\/\s*sub\s*>/gi, '</sub>')
    .replace(/<\s*br\s*\/?\s*>/gi, '<br>')
    .replace(/<\s*div\b[^>]*>/gi, '<br>')
    .replace(/<\s*\/\s*div\s*>/gi, '')
    .replace(/<\s*p\b[^>]*>/gi, '<br>')
    .replace(/<\s*\/\s*p\s*>/gi, '')
    .replace(/<\s*a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi, (_match, a: string, b: string) => {
      const href = sanitizeHref(a || b || '')
      return href ? `<a href="${href}">` : '<span>'
    })
    .replace(/<\s*\/\s*a\s*>/gi, '</a>')
    .replace(/<\s*(span|font|label|mark|small|big)\b[^>]*>/gi, '')
    .replace(/<\s*\/\s*(span|font|label|mark|small|big)\s*>/gi, '')
  // Protect the formatting whitelist while every other tag becomes text.
  // Without this pass the generic strip below erased strong/em/u/s/code,
  // links and line breaks, so rich text pasted from DOCX or HTML lost all
  // formatting as soon as it entered the block model.
  const preserved: string[] = []
  html = html.replace(
    /<\/?(?:strong|em|u|s|code|sup|sub|br)\s*>|<a\s+href="[^"]*"\s*>|<\/a>/gi,
    (tag) => {
      preserved.push(tag)
      return `\u0000${preserved.length - 1}\u0000`
    }
  )
  html = html.replace(/<[^>]+>/g, '')
  html = html.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => preserved[Number(index)] ?? '')
  // Remove links to unsafe schemes after the whitelist pass.
  html = html.replace(/<a\s+href="([^"]*)"\s*>/gi, (_match, href: string) => {
    const safe = sanitizeHref(href)
    return safe ? `<a href="${safe}">` : '<span>'
  })
  return html.trim().slice(0, 100000)
}

function sanitizeHref(href: string): string {
  const value = String(href || '').trim()
  if (/^https?:\/\//i.test(value) || /^mailto:/i.test(value)) return value.replace(/"/g, '&quot;')
  return ''
}

export function escapeDocHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export function htmlToPlainText(html: string): string {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
}

export function docWordCount(document: DocDocument): number {
  const body = document.blocks
    .map((block) => {
      if (block.type === 'table' && block.table) return block.table.rows.flat().join(' ')
      if (block.type === 'image') return block.image?.caption || ''
      return htmlToPlainText(block.html)
    })
    .join(' ')
  const words = body.trim().match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu)
  return words?.length || 0
}

export function docOutline(document: DocDocument): Array<{ id: string; label: string; level: number }> {
  return document.blocks
    .filter((block) => ['title', 'heading1', 'heading2', 'heading3'].includes(block.type))
    .map((block) => ({ block, label: htmlToPlainText(block.html).trim() }))
    // Empty headings (for example a blank title placeholder) are noise in the
    // outline; only list headings that actually contain text.
    .filter((entry) => entry.label.length > 0)
    .map(({ block, label }) => ({
      id: block.id,
      label,
      level: block.type === 'title' ? 0 : block.type === 'heading1' ? 1 : block.type === 'heading2' ? 2 : 3,
    }))
}

/**
 * Zero-based position of a numbered block inside its contiguous numbered run.
 * The renderer displays `index + 1`, so the first item in a list is 1 even if
 * the list starts after other blocks (the old reverse-findIndex logic showed 2).
 */
export function numberedListIndex(
  blocks: Array<Pick<DocBlock, 'type'>>,
  index: number
): number {
  if (blocks[index]?.type !== 'number') return -1
  let count = 0
  for (let cursor = index; cursor >= 0 && blocks[cursor]?.type === 'number'; cursor--) count += 1
  return count - 1
}

const escapePipeCell = (value: string): string => value.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()

/** One block as Markdown — the exact form the block-AI sends to / receives from the model. */
export function docBlockToMarkdown(block: DocBlock): string {
  if (block.type === 'table' && block.table) {
    const rows = block.table.rows.map((row) => row.map((cell) => escapePipeCell(htmlToPlainText(cell))))
    if (rows.length === 0) return ''
    const width = Math.max(...rows.map((row) => row.length))
    const padded = rows.map((row) => [...row, ...Array(Math.max(0, width - row.length)).fill('')])
    const [head, ...rest] = padded
    return [
      `| ${head.join(' | ')} |`,
      `| ${head.map(() => '---').join(' | ')} |`,
      ...rest.map((row) => `| ${row.join(' | ')} |`),
    ].join('\n')
  }
  if (block.type === 'image') {
    return block.image?.caption?.trim() || block.image?.alt?.trim() || '[image]'
  }
  if (block.type === 'divider' || block.type === 'page-break') return ''
  const text = htmlToPlainText(block.html).trim()
  if (!text) return ''
  switch (block.type) {
    case 'title':
      return `# ${text}`
    case 'heading1':
      return `## ${text}`
    case 'heading2':
      return `### ${text}`
    case 'heading3':
      return `#### ${text}`
    case 'quote':
      return `> ${text}`
    case 'bullet':
      return `- ${text}`
    case 'number':
      return `1. ${text}`
    case 'code':
      return '```\n' + text + '\n```'
    default:
      return text
  }
}

/** Whole document as Markdown (context for whole-document AI rewrites). */
export function docDocumentToMarkdown(document: DocDocument): string {
  return document.blocks
    .map(docBlockToMarkdown)
    .filter(Boolean)
    .join('\n\n')
}

/** Markdown -> blocks, used by the AI document writer. */
export function markdownToDocBlocks(markdown: string): Array<Partial<DocBlock>> {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n')
  const blocks: Array<Partial<DocBlock>> = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const trimmed = line.trim()
    if (!trimmed) {
      index++
      continue
    }
    if (/^```/.test(trimmed)) {
      index++
      const code: string[] = []
      while (index < lines.length && !/^```/.test(lines[index].trim())) {
        code.push(lines[index])
        index++
      }
      if (index < lines.length) index++
      blocks.push({ type: 'code', html: escapeDocHtml(code.join('\n')).replace(/\n/g, '<br>') })
      continue
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/)
    if (heading) {
      const level = heading[1].length
      blocks.push({
        type: level === 1 ? 'heading1' : level === 2 ? 'heading2' : 'heading3',
        html: inlineMarkdown(heading[2]),
      })
      index++
      continue
    }
    if (/^>\s?/.test(trimmed)) {
      const quote: string[] = []
      while (index < lines.length && /^>\s?/.test(lines[index].trim())) {
        quote.push(lines[index].trim().replace(/^>\s?/, ''))
        index++
      }
      blocks.push({ type: 'quote', html: inlineMarkdown(quote.join(' ')) })
      continue
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (index < lines.length && /^[-*+]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^[-*+]\s+/, ''))
        index++
      }
      for (const item of items) blocks.push({ type: 'bullet', html: inlineMarkdown(item) })
      continue
    }
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = []
      while (index < lines.length && /^\d+[.)]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+[.)]\s+/, ''))
        index++
      }
      for (const item of items) blocks.push({ type: 'number', html: inlineMarkdown(item) })
      continue
    }
    if (trimmed.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*\|?\s*$/.test(lines[index + 1] || '')) {
      const header = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
      index += 2
      const rows = [header]
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(lines[index].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()))
        index++
      }
      blocks.push({ type: 'table', html: '', table: { rows, header: true } })
      continue
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'divider', html: '' })
      index++
      continue
    }
    const paragraph = [line.trim()]
    index++
    while (index < lines.length) {
      const next = lines[index].trim()
      if (!next) break
      if (/^(#{1,3})\s+|^```|^>\s?|^[-*+]\s+|^\d+[.)]\s+/.test(next)) break
      paragraph.push(next)
      index++
    }
    blocks.push({ type: 'paragraph', html: inlineMarkdown(paragraph.join(' ')) })
  }
  return blocks
}

function inlineMarkdown(value: string): string {
  return escapeDocHtml(value)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/_([^_]+)_/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>')
}

export function sanitizeDocDocument(input: unknown): DocDocument | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<DocDocument>
  if (!raw.title || !Array.isArray(raw.blocks)) return null
  const blocks = raw.blocks.slice(0, 1000).map((block) => createDocBlock(block as Partial<DocBlock>))
  const template = normalizeDocTemplate(raw.template)
  const citations = Array.isArray(raw.citations)
    ? raw.citations.slice(0, 500).map((citation) => createDocCitation(citation as Partial<DocCitation>))
    : []
  return {
    id: String(raw.id || docUid('doc')),
    title: String(raw.title || 'Untitled document').slice(0, 200),
    blocks: blocks.length > 0 ? blocks : [createDocBlock({ type: 'paragraph', html: '' })],
    page: {
      size: raw.page?.size === 'a4' || template?.pageSize === 'a4' ? 'a4' : 'letter',
      margins:
        raw.page?.margins === 'narrow' || template?.marginPreset === 'narrow'
          ? 'narrow'
          : raw.page?.margins === 'wide' || template?.marginPreset === 'wide'
            ? 'wide'
            : 'normal',
    },
    citations: citations.length > 0 ? citations : undefined,
    template: template || undefined,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    revision: Number(raw.revision) || 1,
    source: raw.source || 'blank',
    originalPath: raw.originalPath ? String(raw.originalPath) : undefined,
    chatSessionId:
      typeof raw.chatSessionId === 'string' && raw.chatSessionId.trim()
        ? raw.chatSessionId.trim().slice(0, 160)
        : undefined,
    researchSessionId:
      typeof raw.researchSessionId === 'string' && raw.researchSessionId.trim()
        ? raw.researchSessionId.trim().slice(0, 160)
        : undefined,
  }
}

export const DOC_PAGE_SIZES = {
  letter: { label: 'US Letter', width: 816, height: 1056, docxWidth: 12240, docxHeight: 15840 },
  a4: { label: 'A4', width: 794, height: 1123, docxWidth: 11906, docxHeight: 16838 },
} as const

export const DOC_MARGINS = {
  normal: { label: 'Normal', value: 96 },
  narrow: { label: 'Narrow', value: 54 },
  wide: { label: 'Wide', value: 132 },
} as const
