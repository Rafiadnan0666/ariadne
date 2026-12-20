import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type {
  DocBlock,
  DocBlockType,
  DocCitation,
  DocDocument,
  DocImageBlock,
  DocOperation,
  DocsState,
  DocTableBlock,
} from '../../../shared/docs'
import {
  DOC_MARGINS,
  DOC_PAGE_SIZES,
  citationMarker,
  docOutline,
  docWordCount,
  escapeDocHtml,
  formatDocCitation,
  htmlToPlainText,
  markdownToDocBlocks,
  numberedListIndex,
  sanitizeDocHtml,
} from '../../../shared/docs'
import { Icon } from '../Icon'
import { ShareDialog } from './ShareDialog'
import { StudioModal } from './StudioModal'
import { useLiveSession } from './useLiveSession'

type NoticeKind = 'info' | 'success' | 'error' | 'warning'

interface DocsWorkspaceProps {
  active: boolean
  liveInvite?: string
  onPageChange: (page: 'ai' | 'design' | 'docs') => void
  onClose: () => void
  notify: (message: string, kind?: NoticeKind) => void
}

interface FocusTarget {
  id: string
  at: 'start' | 'end'
  token: number
}

const TEXT_BLOCK_TYPES = new Set<DocBlockType>([
  'title',
  'subtitle',
  'heading1',
  'heading2',
  'heading3',
  'paragraph',
  'bullet',
  'number',
  'quote',
  'code',
  'caption',
])

const BLOCK_LABELS: Record<DocBlockType, string> = {
  title: 'Title',
  subtitle: 'Subtitle',
  heading1: 'Heading 1',
  heading2: 'Heading 2',
  heading3: 'Heading 3',
  paragraph: 'Paragraph',
  bullet: 'Bullet',
  number: 'Numbered',
  quote: 'Quote',
  code: 'Code',
  caption: 'Caption',
  table: 'Table',
  image: 'Image',
  'page-break': 'Page break',
  divider: 'Divider',
}

const BLOCK_OPTIONS: DocBlockType[] = [
  'title',
  'subtitle',
  'heading1',
  'heading2',
  'heading3',
  'paragraph',
  'bullet',
  'number',
  'quote',
  'code',
  'caption',
  'table',
  'image',
  'divider',
  'page-break',
]

const QUICK_PROMPTS = [
  'A two-page project proposal with scope, milestones and budget',
  'A clear research report with an executive summary and recommendations',
  'A polished cover letter for a senior product design role',
  'Meeting notes with decisions, owners and next steps',
]

interface DocTemplatePreset {
  id: string
  title: string
  description: string
  markdown: string
}

const DOC_TEMPLATES: DocTemplatePreset[] = [
  {
    id: 'meeting-notes',
    title: 'Meeting notes',
    description: 'Agenda, decisions and action items',
    markdown: `## Attendees

List attendees and their roles.

## Agenda

1. Review progress since the last meeting
2. Discuss open decisions and blockers
3. Agree owners and deadlines

## Decisions

- Record each decision and the reasoning behind it.

## Action items

| Action | Owner | Due |
| --- | --- | --- |
|  |  |  |
|  |  |  |
`,
  },
  {
    id: 'project-proposal',
    title: 'Project proposal',
    description: 'Summary, scope, milestones and budget',
    markdown: `## Summary

Describe the opportunity in two or three sentences and what success looks like.

## Scope

**In scope**

- Core deliverable one
- Core deliverable two

**Out of scope**

- Items deferred to a later phase

## Milestones

1. Discovery and research — week 1
2. Design and build — weeks 2 to 4
3. Launch and review — week 5

## Budget

| Item | Estimate | Notes |
| --- | --- | --- |
| Design |  |  |
| Engineering |  |  |
| Contingency |  |  |

## Risks

- **Risk:** dependency on external review — **Mitigation:** schedule checkpoints early.
`,
  },
  {
    id: 'research-report',
    title: 'Research report',
    description: 'Summary, findings and recommendations',
    markdown: `## Executive summary

Summarise the question, the approach and the headline recommendation.

## Background

Explain why this matters and what the reader needs to know first.

## Findings

### Finding 1

Present the evidence and explain what it means.

### Finding 2

Add supporting detail, numbers or quotes.

## Recommendations

1. State the first recommendation clearly
2. Add the next step and who owns it
3. Note how success will be measured

## Method

Describe data sources, sample and limitations.
`,
  },
  {
    id: 'cover-letter',
    title: 'Cover letter',
    description: 'A polished letter ready to personalise',
    markdown: `Dear Hiring Manager,

I am writing to apply for the [role] position at [company]. [One sentence about why this role and company stand out to you.]

Over the past [number] years I have [describe your most relevant experience and a concrete result].

A few highlights from my background:

- [Relevant achievement with a measurable outcome]
- [Skill or project that matches the role]
- [Something that shows how you collaborate]

I would welcome the chance to discuss how I can contribute to your team. Thank you for your time and consideration.

Sincerely,

Your name
`,
  },
]

function blocksForTemplate(template: DocTemplatePreset): Array<Partial<DocBlock>> {
  return [
    { type: 'title', html: escapeDocHtml(template.title) },
    ...markdownToDocBlocks(template.markdown),
  ]
}

function editableHtml(element: HTMLDivElement): string {
  const html = element.innerHTML
  const text = (element.textContent || '').replace(/\u200b/g, '')
  // Browsers leave a stray <br> behind after deleting the last character.
  // Normalise it away so the CSS :empty placeholder returns.
  if (!text.trim() && !/<(img|table|hr)\b/i.test(html)) return ''
  return html
}

function splitEditable(element: HTMLDivElement): { before: string; after: string } {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) {
    return { before: element.innerHTML, after: '' }
  }
  const range = selection.getRangeAt(0)
  if (!element.contains(range.startContainer)) {
    return { before: element.innerHTML, after: '' }
  }
  const beforeRange = range.cloneRange()
  beforeRange.selectNodeContents(element)
  beforeRange.setEnd(range.startContainer, range.startOffset)
  const afterRange = range.cloneRange()
  afterRange.selectNodeContents(element)
  afterRange.setStart(range.endContainer, range.endOffset)
  const beforeHolder = document.createElement('div')
  beforeHolder.appendChild(beforeRange.cloneContents())
  const afterHolder = document.createElement('div')
  afterHolder.appendChild(afterRange.cloneContents())
  return { before: beforeHolder.innerHTML, after: afterHolder.innerHTML }
}

function caretAtStart(element: HTMLDivElement): boolean {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  if (!range.collapsed || !element.contains(range.startContainer)) return false
  const before = range.cloneRange()
  before.selectNodeContents(element)
  before.setEnd(range.startContainer, range.startOffset)
  return before.toString().length === 0
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Replace text inside an HTML string without disturbing formatting tags. */
function replaceHtmlText(
  html: string,
  find: string,
  replacement: string,
  caseSensitive: boolean
): { html: string; count: number } {
  if (!find) return { html, count: 0 }
  const holder = document.createElement('div')
  holder.innerHTML = html
  const walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  const needle = caseSensitive ? find : find.toLowerCase()
  let count = 0
  for (const node of nodes) {
    const text = node.nodeValue || ''
    const haystack = caseSensitive ? text : text.toLowerCase()
    if (!haystack.includes(needle)) continue
    let result = ''
    let cursor = 0
    while (cursor <= haystack.length) {
      const at = haystack.indexOf(needle, cursor)
      if (at === -1) break
      result += text.slice(cursor, at) + replacement
      cursor = at + needle.length
      count += 1
    }
    result += text.slice(cursor)
    node.nodeValue = result
  }
  return { html: holder.innerHTML, count }
}

function replacePlainText(
  text: string,
  find: string,
  replacement: string,
  caseSensitive: boolean
): { text: string; count: number } {
  if (!find) return { text, count: 0 }
  const regex = new RegExp(escapeRegExp(find), caseSensitive ? 'g' : 'gi')
  let count = 0
  const next = text.replace(regex, () => {
    count += 1
    return replacement
  })
  return { text: next, count }
}

function countPlainMatches(text: string, find: string, caseSensitive: boolean): number {
  if (!find) return 0
  const regex = new RegExp(escapeRegExp(find), caseSensitive ? 'g' : 'gi')
  return text.match(regex)?.length || 0
}

function readImageFile(file: File): Promise<{ src: string; width: number; height: number; alt: string } | null> {
  return new Promise((resolve) => {
    if (!/^image\//i.test(file.type)) {
      resolve(null)
      return
    }
    const reader = new FileReader()
    reader.onerror = () => resolve(null)
    reader.onload = () => {
      const src = String(reader.result || '')
      if (!/^data:image\//i.test(src)) {
        resolve(null)
        return
      }
      const probe = new Image()
      probe.onerror = () => resolve(null)
      probe.onload = () => {
        const naturalWidth = probe.naturalWidth || 640
        const naturalHeight = probe.naturalHeight || 360
        const maxWidth = 640
        const scale = Math.min(1, maxWidth / Math.max(1, naturalWidth))
        resolve({
          src,
          width: Math.round(naturalWidth * scale),
          height: Math.round(naturalHeight * scale),
          alt: file.name.replace(/\.[^.]+$/, ''),
        })
      }
      probe.src = src
    }
    reader.readAsDataURL(file)
  })
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`))
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.readAsDataURL(file)
  })
}

interface EditableProps {
  block: DocBlock
  className: string
  placeholder: string
  focus?: FocusTarget
  onFocus: (block: DocBlock, element: HTMLDivElement) => void
  onBlur: (block: DocBlock) => void
  onChange: (block: DocBlock, html: string) => void
  onSplit: (block: DocBlock, before: string, after: string) => void
  onMerge: (block: DocBlock) => void
  onSlash?: (block: DocBlock, rect: DOMRect) => void
}

const Editable: React.FC<EditableProps> = React.memo(function Editable({
  block,
  className,
  placeholder,
  focus,
  onFocus,
  onBlur,
  onChange,
  onSplit,
  onMerge,
  onSlash,
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  const focusedRef = useRef(false)

  const setElement = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element
      if (element && !focusedRef.current && element.innerHTML !== block.html) {
        element.innerHTML = block.html
      }
    },
    [block.html]
  )

  useEffect(() => {
    const element = ref.current
    if (!element || focusedRef.current) return
    if (element.innerHTML !== block.html) element.innerHTML = block.html
  }, [block.html])

  useEffect(() => {
    const element = ref.current
    if (!element || !focus) return
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    range.collapse(focus.at === 'start')
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    // The token changes for every request so focusing the same block twice works.
  }, [focus?.token, focus])

  return (
    <div
      ref={setElement}
      className={className}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      data-placeholder={placeholder}
      spellCheck
      onFocus={() => {
        focusedRef.current = true
        if (ref.current) onFocus(block, ref.current)
      }}
      onBlur={() => {
        focusedRef.current = false
        if (ref.current) onChange(block, editableHtml(ref.current))
        onBlur(block)
      }}
      onInput={() => {
        if (ref.current) onChange(block, editableHtml(ref.current))
      }}
      onKeyDown={(event) => {
        if (event.key === '/' && ref.current && (ref.current.textContent || '').trim() === '' && onSlash) {
          event.preventDefault()
          onSlash(block, ref.current.getBoundingClientRect())
          return
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          if (ref.current) {
            const { before, after } = splitEditable(ref.current)
            onSplit(block, before, after)
          }
          return
        }
        if (event.key === 'Backspace' && ref.current && caretAtStart(ref.current)) {
          event.preventDefault()
          onMerge(block)
          return
        }
        // Let Cmd/Ctrl shortcuts reach the document-level handler; only block
        // editor-specific keys after handling Enter/Backspace/slash locally.
        if (event.ctrlKey || event.metaKey) return
      }}
    />
  )
})

interface TableCellProps {
  value: string
  placeholder: string
  onChange: (value: string) => void
}

const TableCell: React.FC<TableCellProps> = React.memo(function TableCell({ value, placeholder, onChange }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const focusedRef = useRef(false)
  const emittedRef = useRef(value)
  const setElement = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element
      if (element && !focusedRef.current && element.textContent !== value) {
        element.textContent = value
      }
    },
    [value]
  )
  useEffect(() => {
    const element = ref.current
    if (!element || focusedRef.current) return
    if (element.textContent !== value) element.textContent = value
  }, [value])
  return (
    <div
      ref={setElement}
      className="doc-table-cell"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      data-placeholder={placeholder}
      onFocus={() => {
        focusedRef.current = true
      }}
      onBlur={() => {
        focusedRef.current = false
        const current = ref.current?.textContent || ''
        // Input already emitted this value (debounced upstream) — don't commit twice.
        if (current !== emittedRef.current) {
          emittedRef.current = current
          onChange(current)
        }
      }}
      onInput={() => {
        const current = ref.current?.textContent || ''
        emittedRef.current = current
        onChange(current)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Tab') {
          event.preventDefault()
          onChange(ref.current?.textContent || '')
          const cells = Array.from(
            ref.current?.closest('table')?.querySelectorAll<HTMLDivElement>('.doc-table-cell') || []
          )
          const index = ref.current ? cells.indexOf(ref.current) : -1
          const next = cells[index + (event.shiftKey ? -1 : 1)]
          if (next) {
            next.focus()
            const range = document.createRange()
            range.selectNodeContents(next)
            range.collapse(false)
            const selection = window.getSelection()
            selection?.removeAllRanges()
            selection?.addRange(range)
          }
          return
        }
        if (event.ctrlKey || event.metaKey) return
      }}
    />
  )
})

export const DocsWorkspace: React.FC<DocsWorkspaceProps> = ({
  active,
  liveInvite,
  onPageChange,
  onClose,
  notify,
}) => {
  const [state, setState] = useState<DocsState | null>(null)
  const [doc, setDoc] = useState<DocDocument | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null)
  const [manualZoom, setManualZoom] = useState<number | null>(null)
  const [fitZoom, setFitZoom] = useState(0.9)
  const [history, setHistory] = useState<DocDocument[]>([])
  const [future, setFuture] = useState<DocDocument[]>([])
  const [inspectorTab, setInspectorTab] = useState<'document' | 'ai'>('document')
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [showLeft, setShowLeft] = useState(true)
  const [showRight, setShowRight] = useState(true)
  const [titleDraft, setTitleDraft] = useState('')
  const [dragBlockId, setDragBlockId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<{ id: string; position: 'before' | 'after' } | null>(null)
  const [docsMenu, setDocsMenu] = useState<{ x: number; y: number; blockId: string } | null>(null)
  const [slashMenu, setSlashMenu] = useState<{ x: number; y: number; blockId: string } | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [replaceQuery, setReplaceQuery] = useState('')
  const [findCase, setFindCase] = useState(false)
  const [findCursor, setFindCursor] = useState(0)
  const [citationOpen, setCitationOpen] = useState(false)
  const [editingCitationId, setEditingCitationId] = useState<string | null>(null)
  const [citationDraft, setCitationDraft] = useState({ title: '', author: '', year: '', url: '' })
  const [newDocMenu, setNewDocMenu] = useState<{ x: number; y: number } | null>(null)
  const [linkDialog, setLinkDialog] = useState<{ url: string } | null>(null)
  const [imageEdit, setImageEdit] = useState<{ blockId: string; field: 'src' | 'alt'; value: string } | null>(null)
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string
    message: string
    confirmLabel: string
    action: () => void | Promise<void>
  } | null>(null)
  // AI: 'block' improves the selected block in place, 'edit' rewrites this
  // document, 'new' drafts a fresh document. Editing is the default — a
  // prompt must never silently spawn a new file when a document is open.
  const [aiMode, setAiMode] = useState<'block' | 'edit' | 'new'>('edit')
  const [docDropActive, setDocDropActive] = useState(false)
  const [improveFor, setImproveFor] = useState<string | null>(null)
  const [improveText, setImproveText] = useState('')
  const [improveBusy, setImproveBusy] = useState(false)

  const docRef = useRef<DocDocument | null>(null)
  const selectedRef = useRef<string | null>(null)
  const historyRef = useRef<DocDocument[]>([])
  const futureRef = useRef<DocDocument[]>([])
  const chainRef = useRef<Promise<DocDocument | null>>(Promise.resolve(null))
  const typingRef = useRef<Map<string, string>>(new Map())
  const typingSnapshotRef = useRef<DocDocument | null>(null)
  const typingTimerRef = useRef<number | null>(null)
  const pendingOpsRef = useRef(0)
  const activeEditorRef = useRef<{ block: DocBlock; element: HTMLDivElement } | null>(null)
  const autoJoinRef = useRef('')
  const focusTokenRef = useRef(0)
  const titleRef = useRef<HTMLInputElement | null>(null)
  const dragStateRef = useRef<string | null>(null)
  const dropTargetRef = useRef<{ id: string; position: 'before' | 'after' } | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const imageTargetRef = useRef<string | null>(null)
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const linkTargetRef = useRef<{ block: DocBlock; element: HTMLDivElement; range: Range } | null>(null)
  const patchQueueRef = useRef<Map<string, Partial<DocBlock>>>(new Map())
  const patchTimerRef = useRef<number | null>(null)

  docRef.current = doc
  selectedRef.current = selectedId
  historyRef.current = history
  futureRef.current = future

  const applyState = useCallback((next: DocsState) => {
    const activeId = next.activeDocumentId
    const incoming = next.documents.find((entry) => entry.id === activeId) || next.documents[0] || null
    const local = docRef.current
    // docs:updated can arrive while a contentEditable debounce is pending.
    // Preserve those in-flight block edits instead of replacing the editor DOM
    // with the older persisted snapshot.
    const dirtyHtml = new Map(typingRef.current)
    const target = incoming && local?.id === incoming.id && dirtyHtml.size > 0
      ? {
          ...incoming,
          blocks: incoming.blocks.map((block) =>
            dirtyHtml.has(block.id) ? { ...block, html: dirtyHtml.get(block.id)! } : block
          ),
        }
      : incoming
    setState(next)
    setDoc(target)
  }, [])

  const onNotice = useCallback(
    (message: string, kind: NoticeKind = 'info') => notify(message, kind),
    [notify]
  )

  const applyRemote = useCallback(async (payload: unknown) => {
    const next = await window.electronAPI.docs.replace(payload as DocDocument)
    if (next) setDoc(next)
  }, [])

  const live = useLiveSession({
    kind: 'docs',
    documentId: doc?.id || null,
    document: doc ? { id: doc.id, revision: doc.revision } : null,
    applyRemote,
    onNotice,
  })

  const pageSize = doc ? DOC_PAGE_SIZES[doc.page.size] : DOC_PAGE_SIZES.letter
  const margin = doc ? DOC_MARGINS[doc.page.margins].value : DOC_MARGINS.normal.value
  const zoom = manualZoom ?? Math.min(0.9, fitZoom)
  const words = useMemo(() => (doc ? docWordCount(doc) : 0), [doc])
  const outline = useMemo(() => (doc ? docOutline(doc) : []), [doc])
  const selectedBlock = doc && selectedId ? doc.blocks.find((block) => block.id === selectedId) || null : null

  const measureFitZoom = useCallback(() => {
    const element = scrollRef.current
    if (!element) return
    const styles = window.getComputedStyle(element)
    const padding = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0)
    const available = Math.max(240, element.clientWidth - padding)
    setFitZoom(Math.max(0.4, Math.min(1.6, available / pageSize.width)))
  }, [pageSize.width])

  useEffect(() => {
    measureFitZoom()
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measureFitZoom)
    observer.observe(element)
    return () => observer.disconnect()
  }, [measureFitZoom, showLeft, showRight])

  const stepZoom = useCallback(
    (delta: number) => {
      setManualZoom((current) => {
        const base = current ?? zoom
        return Math.max(0.4, Math.min(1.8, Math.round((base + delta) * 10) / 10))
      })
    },
    [zoom]
  )

  // Keep the AI target honest: "This block" falls back to editing the
  // document when the selection disappears, and an empty workspace defaults
  // to drafting a new document instead of an active-but-disabled mode.
  useEffect(() => {
    if (loading) return
    if (!doc) {
      if (aiMode !== 'new') setAiMode('new')
      return
    }
    if (aiMode === 'block' && !selectedBlock) setAiMode('edit')
  }, [loading, doc, selectedBlock, aiMode])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const next = await window.electronAPI.docs.state()
        if (!cancelled) applyState(next)
      } catch (error) {
        if (!cancelled) notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    const unsubscribe = window.electronAPI.docs.onUpdated((next) => applyState(next))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [applyState, notify])

  useEffect(() => {
    setTitleDraft(doc?.title || '')
  }, [doc?.id, doc?.title])

  useEffect(() => {
    setHistory([])
    setFuture([])
    setSelectedId(null)
    setFocusTarget(null)
    setNewDocMenu(null)
    setLinkDialog(null)
    setImageEdit(null)
    setCitationOpen(false)
    setEditingCitationId(null)
    setCitationDraft({ title: '', author: '', year: '', url: '' })
    typingRef.current.clear()
    typingSnapshotRef.current = null
    historyRef.current = []
    futureRef.current = []
  }, [doc?.id])

  const requestFocus = useCallback((id: string, at: 'start' | 'end') => {
    focusTokenRef.current += 1
    setFocusTarget({ id, at, token: focusTokenRef.current })
  }, [])

  const applyOps = useCallback(
    (operations: DocOperation[], previous?: DocDocument): Promise<DocDocument | null> => {
      const run = async (): Promise<DocDocument | null> => {
        const current = docRef.current
        if (!current || operations.length === 0) return null
        const snapshot = previous || current
        pendingOpsRef.current += 1
        setSaving(true)
        try {
          const next = await window.electronAPI.docs.apply(current.id, operations)
          if (next) {
            setDoc(next)
            const entries = [...historyRef.current.slice(-79), snapshot]
            historyRef.current = entries
            setHistory(entries)
            futureRef.current = []
            setFuture([])
            setSavedAt(Date.now())
          }
          return next
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error), 'error')
          return null
        } finally {
          pendingOpsRef.current = Math.max(0, pendingOpsRef.current - 1)
          if (pendingOpsRef.current === 0) setSaving(false)
        }
      }
      const result = chainRef.current.then(run, run)
      chainRef.current = result.then(
        (value) => value,
        () => null
      )
      return result
    },
    [notify]
  )

  const flushTyping = useCallback((): Promise<DocDocument | null> => {
    if (typingTimerRef.current) {
      window.clearTimeout(typingTimerRef.current)
      typingTimerRef.current = null
    }
    const entries = Array.from(typingRef.current.entries())
    typingRef.current.clear()
    const snapshot = typingSnapshotRef.current || undefined
    typingSnapshotRef.current = null
    if (entries.length === 0) return Promise.resolve(null)
    return applyOps(
      entries.map(([id, html]) => ({ op: 'update', id, patch: { html } }) as DocOperation),
      snapshot
    )
  }, [applyOps])

  const handleEdit = useCallback(
    (block: DocBlock, html: string) => {
      if (!typingSnapshotRef.current) typingSnapshotRef.current = docRef.current
      typingRef.current.set(block.id, html)
      setDoc((current) => {
        if (!current) return current
        const titleBlock = current.blocks.find((entry) => entry.id === block.id)
        const nextBlocks = current.blocks.map((entry) => (entry.id === block.id ? { ...entry, html } : entry))
        return {
          ...current,
          blocks: nextBlocks,
          title:
            titleBlock?.type === 'title'
              ? htmlToPlainText(html).trim().slice(0, 200) || 'Untitled document'
              : current.title,
        }
      })
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
      typingTimerRef.current = window.setTimeout(() => {
        typingTimerRef.current = null
        void flushTyping()
      }, 320)
    },
    [flushTyping]
  )

  const handleEditPatch = useCallback(
    (id: string, patch: Partial<DocBlock>) => {
      if (!typingSnapshotRef.current) typingSnapshotRef.current = docRef.current
      setDoc((current) => {
        if (!current) return current
        return {
          ...current,
          blocks: current.blocks.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
        }
      })
      // Non-text patches are queued through the same debounce so a colour or
      // table edit does not fight the typing stream.
      const element =
        activeEditorRef.current && activeEditorRef.current.block.id === id
          ? activeEditorRef.current.element
          : null
      if (element && patch.html !== undefined) {
        typingRef.current.set(id, element.innerHTML)
      } else {
        const current = typingRef.current.get(id)
        if (current !== undefined) typingRef.current.set(id, current)
        // Table/image patches are committed immediately below.
        void applyOps([{ op: 'update', id, patch }], typingSnapshotRef.current || undefined).then(() => {
          typingSnapshotRef.current = null
        })
        return
      }
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
      typingTimerRef.current = window.setTimeout(() => {
        typingTimerRef.current = null
        void flushTyping()
      }, 220)
    },
    [applyOps, flushTyping]
  )

  // Table/image/metadata edits do not need the debounce indirection.
  const commitPatch = useCallback(
    (id: string, patch: Partial<DocBlock>) => {
      setDoc((current) => {
        if (!current) return current
        return {
          ...current,
          blocks: current.blocks.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
        }
      })
      void applyOps([{ op: 'update', id, patch }])
    },
    [applyOps]
  )

  /** Debounced patch queue for high-frequency edits (table cells, image
   *  captions): local state updates instantly, one IPC write per pause —
   *  instead of a docs:apply round-trip per keystroke. */
  const flushPatches = useCallback(
    async (onlyId?: string): Promise<DocDocument | null> => {
      if (patchTimerRef.current) {
        window.clearTimeout(patchTimerRef.current)
        patchTimerRef.current = null
      }
      const entries = Array.from(patchQueueRef.current.entries()).filter(([id]) => !onlyId || id === onlyId)
      if (entries.length === 0) return Promise.resolve(null)
      for (const [id] of entries) patchQueueRef.current.delete(id)
      const snapshot = typingSnapshotRef.current || undefined
      typingSnapshotRef.current = null
      return applyOps(
        entries.map(([id, patch]) => ({ op: 'update', id, patch }) as DocOperation),
        snapshot
      )
    },
    [applyOps]
  )

  const queuePatch = useCallback(
    (id: string, patch: Partial<DocBlock>) => {
      if (!typingSnapshotRef.current) typingSnapshotRef.current = docRef.current
      patchQueueRef.current.set(id, { ...patchQueueRef.current.get(id), ...patch })
      setDoc((current) => {
        if (!current) return current
        return {
          ...current,
          blocks: current.blocks.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
        }
      })
      if (patchTimerRef.current) window.clearTimeout(patchTimerRef.current)
      patchTimerRef.current = window.setTimeout(() => {
        patchTimerRef.current = null
        void flushPatches()
      }, 320)
    },
    [flushPatches]
  )

  const splitBlock = useCallback(
    async (block: DocBlock, before: string, after: string) => {
      await flushTyping()
      const current = docRef.current
      if (!current) return
      const index = current.blocks.findIndex((entry) => entry.id === block.id)
      if (index === -1) return
      // Enter on an empty list item exits the list instead of endlessly
      // spawning empty bullets.
      const isList = block.type === 'bullet' || block.type === 'number'
      if (
        isList &&
        htmlToPlainText(before).trim() === '' &&
        htmlToPlainText(after).trim() === '' &&
        htmlToPlainText(block.html).trim() === ''
      ) {
        typingRef.current.delete(block.id)
        await applyOps([{ op: 'update', id: block.id, patch: { type: 'paragraph', html: '' } }])
        requestFocus(block.id, 'start')
        return
      }
      const nextType: DocBlockType =
        block.type === 'bullet' || block.type === 'number' || block.type === 'code' ? block.type : 'paragraph'
      typingRef.current.delete(block.id)
      const next = await applyOps([
        { op: 'update', id: block.id, patch: { html: before } },
        { op: 'insert', index: index + 1, block: { type: nextType, html: after } },
      ])
      if (next) {
        const inserted = next.blocks[index + 1]
        if (inserted) requestFocus(inserted.id, 'start')
      }
    },
    [applyOps, flushTyping, requestFocus]
  )

  const mergeBlock = useCallback(
    async (block: DocBlock) => {
      await flushTyping()
      const current = docRef.current
      if (!current) return
      const index = current.blocks.findIndex((entry) => entry.id === block.id)
      if (index <= 0) return
      const previous = current.blocks[index - 1]
      typingRef.current.delete(block.id)
      if (TEXT_BLOCK_TYPES.has(previous.type)) {
        const next = await applyOps([
          { op: 'update', id: previous.id, patch: { html: previous.html + block.html } },
          { op: 'delete', id: block.id },
        ])
        if (next) requestFocus(previous.id, 'end')
      } else {
        // Previous block is a table/image/divider: Backspace at the start of
        // this block must not silently delete the current block. Just select
        // the object above so the user can delete it deliberately.
        setSelectedId(previous.id)
      }
    },
    [applyOps, flushTyping, requestFocus]
  )

  const undo = useCallback(async () => {
    await flushTyping()
    const previous = historyRef.current[historyRef.current.length - 1]
    const current = docRef.current
    if (!previous || !current) return
    const entries = historyRef.current.slice(0, -1)
    historyRef.current = entries
    setHistory(entries)
    const nextFuture = [current, ...futureRef.current].slice(0, 80)
    futureRef.current = nextFuture
    setFuture(nextFuture)
    setDoc(previous)
    try {
      const restored = await window.electronAPI.docs.replace(previous)
      if (restored) setDoc(restored)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [flushTyping, notify])

  const redo = useCallback(async () => {
    await flushTyping()
    const next = futureRef.current[0]
    const current = docRef.current
    if (!next || !current) return
    const futureEntries = futureRef.current.slice(1)
    futureRef.current = futureEntries
    setFuture(futureEntries)
    const entries = [...historyRef.current.slice(-79), current]
    historyRef.current = entries
    setHistory(entries)
    setDoc(next)
    try {
      const restored = await window.electronAPI.docs.replace(next)
      if (restored) setDoc(restored)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [flushTyping, notify])

  const selectDocument = useCallback(
    async (id: string) => {
      await flushTyping()
      const found = state?.documents.find((entry) => entry.id === id)
      if (found) {
        setDoc(found)
        setAiMode('edit')
      }
      setSelectedId(null)
      setFocusTarget(null)
      try {
        await window.electronAPI.docs.setActive(id)
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [state, flushTyping, notify]
  )

  const installDocument = useCallback((created: DocDocument) => {
    setDoc(created)
    setState((previous) => {
      if (!previous) return { documents: [created], activeDocumentId: created.id }
      return {
        documents: [created, ...previous.documents.filter((entry) => entry.id !== created.id)],
        activeDocumentId: created.id,
      }
    })
    setTitleDraft(created.title || 'Untitled document')
    setAiMode('edit')
    setSelectedId(null)
    setFocusTarget(null)
    setNewDocMenu(null)
  }, [])

  const createDocument = useCallback(async () => {
    try {
      await flushTyping()
      setBusy('create')
      const created = await window.electronAPI.docs.create({
        title: 'Untitled document',
        blocks: [
          { type: 'title', html: '' },
          { type: 'paragraph', html: '' },
        ],
      })
      if (created) {
        installDocument(created)
        setTimeout(() => requestFocus(created.blocks[0]?.id || '', 'end'), 80)
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [flushTyping, installDocument, notify, requestFocus])

  const createFromTemplate = useCallback(
    async (template: DocTemplatePreset) => {
      try {
        await flushTyping()
        setBusy('create')
        const created = await window.electronAPI.docs.create({
          title: template.title,
          blocks: blocksForTemplate(template),
          source: 'template',
        })
        if (created) {
          installDocument(created)
          notify(`Created “${template.title}” from a template`, 'success')
        }
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setBusy(null)
      }
    },
    [flushTyping, installDocument, notify]
  )

  const duplicateDocument = useCallback(
    async (id: string) => {
      try {
        const copy = await window.electronAPI.docs.duplicate(id)
        if (copy) notify(`Duplicated "${copy.title}"`, 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [notify]
  )

  const deleteDocument = useCallback(
    (id: string, title: string) => {
      setConfirmDialog({
        title: 'Delete document',
        message: `Delete “${title}”? Its blocks, citations and automatic DOCX mirror will be removed. This cannot be undone.`,
        confirmLabel: 'Delete document',
        action: async () => {
          try {
            await window.electronAPI.docs.delete(id)
            notify('Document deleted', 'info')
          } catch (error) {
            notify(error instanceof Error ? error.message : String(error), 'error')
          }
        },
      })
    },
    [notify]
  )

  const importDocument = useCallback(async () => {
    try {
      await flushTyping()
      setBusy('import')
      const result = await window.electronAPI.docs.import()
      if (!result.canceled && result.document) {
        setDoc(result.document)
        setSelectedId(null)
        notify(`Imported "${result.document.title}"`, 'success')
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [flushTyping, notify])

  const pickDocumentImport = useCallback(() => {
    const input = importInputRef.current
    if (input) {
      input.value = ''
      input.click()
    }
  }, [])

  const handleDocumentFiles = useCallback(
    async (files: File[] | FileList | null) => {
      const list = Array.from(files || [])
      const uploadable = list.filter((file) => /\.(docx|txt|md|markdown)$/i.test(file.name))
      if (uploadable.length === 0) {
        if (list.length > 0) notify('Drop a DOCX, TXT, MD or Markdown file to import it.', 'warning')
        return
      }
      try {
        await flushTyping()
        setBusy('import')
        let imported = 0
        for (const file of uploadable.slice(0, 5)) {
          if (file.size > 60 * 1024 * 1024) {
            notify(`"${file.name}" is over 60 MB and was skipped.`, 'warning')
            continue
          }
          const dataBase64 = await readFileBase64(file)
          const result = await window.electronAPI.docs.importBuffer({ name: file.name, dataBase64 })
          if (result?.document) {
            setDoc(result.document)
            setSelectedId(null)
            imported += 1
            notify(`Imported "${result.document.title}"`, 'success')
          }
        }
        if (imported === 0 && uploadable.length > 0) notify('No documents were imported.', 'info')
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setBusy(null)
      }
    },
    [flushTyping, notify]
  )

  const exportDocument = useCallback(async () => {
    if (!docRef.current) return
    try {
      await flushTyping()
      setBusy('export')
      const current = docRef.current
      if (!current) return
      const result = await window.electronAPI.docs.export({ documentId: current.id, title: current.title })
      if (!result.canceled && result.path) notify(`DOCX exported to ${result.path}`, 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [flushTyping, notify])

  const openMirrorFolder = useCallback(async () => {
    try {
      await window.electronAPI.docs.openFolder()
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [notify])

  const renameDocument = useCallback(async () => {
    const current = docRef.current
    if (!current) return
    const title = titleDraft.trim() || 'Untitled document'
    if (title === current.title) {
      setTitleDraft(current.title || 'Untitled document')
      return
    }
    const titleBlock = current.blocks.find((block) => block.type === 'title')
    const operations: DocOperation[] = []
    if (titleBlock) operations.push({ op: 'update', id: titleBlock.id, patch: { html: escapeDocHtml(title) } })
    operations.push({ op: 'title', title })
    await applyOps(operations)
  }, [titleDraft, applyOps])

  const insertBlock = useCallback(
    async (type: DocBlockType, atIndex?: number, seed: Partial<DocBlock> = {}) => {
      const current = docRef.current
      if (!current) return
      await flushTyping()
      const selectedIndex = selectedRef.current
        ? current.blocks.findIndex((block) => block.id === selectedRef.current)
        : -1
      const index = atIndex !== undefined ? atIndex : selectedIndex >= 0 ? selectedIndex + 1 : current.blocks.length
      const next = await applyOps([{ op: 'insert', index, block: { type, html: '', ...seed } }])
      if (next) {
        const inserted = next.blocks[Math.min(index, next.blocks.length - 1)]
        if (inserted) {
          setSelectedId(inserted.id)
          if (TEXT_BLOCK_TYPES.has(type)) requestFocus(inserted.id, 'end')
        }
      }
    },
    [applyOps, flushTyping, requestFocus]
  )

  const pickImage = useCallback((targetBlockId?: string) => {
    imageTargetRef.current = targetBlockId || null
    const input = imageInputRef.current
    if (input) {
      input.value = ''
      input.click()
    }
  }, [])

  const handleImageFiles = useCallback(
    async (files: File[] | FileList | null, targetBlockId?: string) => {
      const images = Array.from(files || []).filter((file) => /^image\//i.test(file.type))
      if (images.length === 0) return
      let target = targetBlockId
      for (const file of images.slice(0, 4)) {
        const loaded = await readImageFile(file)
        if (!loaded) {
          notify(`Could not read image "${file.name}"`, 'error')
          continue
        }
        if (target) {
          const block = docRef.current?.blocks.find((entry) => entry.id === target)
          if (block) {
            await flushTyping()
            const previous = block.image || { src: '', alt: '', width: 640, height: 360, caption: '' }
            await applyOps([
              {
                op: 'update',
                id: block.id,
                patch: {
                  image: {
                    ...previous,
                    src: loaded.src,
                    width: loaded.width,
                    height: loaded.height,
                    alt: previous.alt || loaded.alt,
                  },
                },
              },
            ])
            notify(`Updated image from ${file.name}`, 'success')
          }
          target = undefined
        } else {
          await insertBlock('image', undefined, {
            image: { src: loaded.src, width: loaded.width, height: loaded.height, alt: loaded.alt, caption: '' },
          })
          notify(`Inserted image ${file.name}`, 'success')
        }
      }
    },
    [applyOps, flushTyping, insertBlock, notify]
  )

  const insertImage = useCallback(async () => {
    pickImage()
  }, [pickImage])

  const handleDroppedFiles = useCallback(
    (files: File[] | FileList | null) => {
      const list = Array.from(files || [])
      if (list.length === 0) return
      const documents = list.filter((file) => /\.(docx|txt|md|markdown)$/i.test(file.name))
      const images = list.filter((file) => /^image\//i.test(file.type))
      if (documents.length > 0) void handleDocumentFiles(documents)
      if (images.length > 0) void handleImageFiles(images)
      if (documents.length === 0 && images.length === 0) {
        notify('Drop images or DOCX, TXT, MD / Markdown files onto the page.', 'warning')
      }
    },
    [handleDocumentFiles, handleImageFiles, notify]
  )

  const setImageSource = useCallback((block: DocBlock) => {
    const currentSrc = block.image?.src || ''
    setImageEdit({
      blockId: block.id,
      field: 'src',
      // Base64 data URLs are far too long to edit by hand — start blank.
      value: /^data:/i.test(currentSrc) ? '' : currentSrc,
    })
    setSelectedId(block.id)
  }, [])

  const applyImageEdit = useCallback(
    (
      block: DocBlock,
      edit: { blockId: string; field: 'src' | 'alt'; value: string }
    ) => {
      const value = edit.value.trim()
      if (edit.field === 'src' && !/^(https?:\/\/|data:image\/)/i.test(value)) {
        notify('Enter an http(s) image URL, or upload an image file.', 'warning')
        return
      }
      const previous: DocImageBlock = block.image || { src: '', alt: '', width: 640, height: 360, caption: '' }
      const patch: DocImageBlock =
        edit.field === 'src'
          ? {
              ...previous,
              src: value,
              width: value !== previous.src ? 640 : previous.width,
              height: value !== previous.src ? 360 : previous.height,
            }
          : { ...previous, alt: value }
      commitPatch(block.id, { image: patch })
      setImageEdit(null)
    },
    [commitPatch, notify]
  )

  const convertBlockById = useCallback(
    async (id: string, type: DocBlockType) => {
      await flushTyping()
      setSelectedId(id)
      await applyOps([{ op: 'update', id, patch: { type } }])
    },
    [applyOps, flushTyping]
  )

  const convertBlock = useCallback(
    async (type: DocBlockType) => {
      const block = selectedRef.current ? docRef.current?.blocks.find((entry) => entry.id === selectedRef.current) : null
      if (!block) {
        notify('Place the cursor in a block first.', 'warning')
        return
      }
      await convertBlockById(block.id, type)
    },
    [convertBlockById, notify]
  )

  const moveBlock = useCallback(
    async (block: DocBlock, delta: number) => {
      const current = docRef.current
      if (!current) return
      const index = current.blocks.findIndex((entry) => entry.id === block.id)
      const target = Math.max(0, Math.min(current.blocks.length - 1, index + delta))
      if (index === target) return
      await applyOps([{ op: 'move', id: block.id, index: target }])
    },
    [applyOps]
  )

  const reorderBlock = useCallback(
    async (dragId: string, targetId: string, position: 'before' | 'after') => {
      const current = docRef.current
      if (!current || dragId === targetId) return
      const without = current.blocks.filter((block) => block.id !== dragId)
      const targetIndex = without.findIndex((block) => block.id === targetId)
      if (targetIndex === -1) return
      const index = position === 'before' ? targetIndex : targetIndex + 1
      const fromIndex = current.blocks.findIndex((block) => block.id === dragId)
      if (fromIndex === index) return
      await flushTyping()
      await applyOps([{ op: 'move', id: dragId, index }])
    },
    [applyOps, flushTyping]
  )

  const insertRelative = useCallback(
    async (blockId: string, type: DocBlockType, where: 'before' | 'after') => {
      const current = docRef.current
      if (!current) return
      const index = current.blocks.findIndex((block) => block.id === blockId)
      if (index === -1) return
      await insertBlock(type, where === 'before' ? index : index + 1)
    },
    [insertBlock]
  )

  const duplicateBlock = useCallback(
    async (block: DocBlock) => {
      const current = docRef.current
      if (!current) return
      const index = current.blocks.findIndex((entry) => entry.id === block.id)
      await insertBlock(block.type, index + 1, {
        html: block.html,
        align: block.align,
        table: block.table,
        image: block.image,
      })
    },
    [insertBlock]
  )

  const deleteBlock = useCallback(
    async (block: DocBlock) => {
      const current = docRef.current
      if (!current || current.blocks.length <= 1) return
      const index = current.blocks.findIndex((entry) => entry.id === block.id)
      await applyOps([{ op: 'delete', id: block.id }])
      setSelectedId(null)
      const fallback = current.blocks[index - 1] || current.blocks[index + 1]
      if (fallback) requestFocus(fallback.id, 'end')
    },
    [applyOps, requestFocus]
  )

  const updateTable = useCallback(
    (block: DocBlock, table: DocTableBlock) => {
      // Structural edits (add/remove row) commit immediately; drop any queued
      // cell typing for this block so a late flush can't rewind the table.
      patchQueueRef.current.delete(block.id)
      commitPatch(block.id, { table })
    },
    [commitPatch]
  )

  const addTableRow = useCallback(
    (block: DocBlock) => {
      const table = block.table
      if (!table) return
      const columns = Math.max(1, ...table.rows.map((row) => row.length))
      updateTable(block, { ...table, rows: [...table.rows.map((row) => [...row]), Array(columns).fill('')] })
    },
    [updateTable]
  )

  const addTableColumn = useCallback(
    (block: DocBlock) => {
      const table = block.table
      if (!table) return
      updateTable(block, { ...table, rows: table.rows.map((row) => [...row, '']) })
    },
    [updateTable]
  )

  const removeTableRow = useCallback(
    (block: DocBlock) => {
      const table = block.table
      if (!table || table.rows.length <= 1) return
      updateTable(block, { ...table, rows: table.rows.slice(0, -1).map((row) => [...row]) })
    },
    [updateTable]
  )

  const removeTableColumn = useCallback(
    (block: DocBlock) => {
      const table = block.table
      if (!table) return
      const columns = Math.max(1, ...table.rows.map((row) => row.length))
      if (columns <= 1) return
      updateTable(block, { ...table, rows: table.rows.map((row) => row.slice(0, -1)) })
    },
    [updateTable]
  )

  const setPage = useCallback(
    async (patch: { size?: 'letter' | 'a4'; margins?: 'normal' | 'narrow' | 'wide' }) => {
      await flushTyping()
      await applyOps([{ op: 'page', page: patch }])
    },
    [applyOps, flushTyping]
  )

  const runInline = useCallback(
    (command: string, value?: string) => {
      const current = activeEditorRef.current
      if (!current) {
        notify('Click into the document, select text, then use formatting.', 'warning')
        return
      }
      current.element.focus()
      document.execCommand(command, false, value)
      handleEdit(current.block, current.element.innerHTML)
    },
    [handleEdit, notify]
  )

  const addLink = useCallback(() => {
    const current = activeEditorRef.current
    if (!current) {
      notify('Click into the document, select text, then add a link.', 'warning')
      return
    }
    const selection = window.getSelection()
    if (
      !selection ||
      selection.isCollapsed ||
      selection.rangeCount === 0 ||
      !current.element.contains(selection.anchorNode)
    ) {
      notify('Select the text you want to turn into a link.', 'warning')
      return
    }
    // Opening the dialog blurs the editable; remember the exact selection so
    // createLink can be applied to the same characters when the URL is saved.
    linkTargetRef.current = {
      block: current.block,
      element: current.element,
      range: selection.getRangeAt(0).cloneRange(),
    }
    setLinkDialog({ url: '' })
  }, [notify])

  const closeLinkDialog = useCallback(() => {
    linkTargetRef.current = null
    setLinkDialog(null)
  }, [])

  const applyLink = useCallback(() => {
    const target = linkTargetRef.current
    const url = (linkDialog?.url || '').trim()
    if (!target) {
      setLinkDialog(null)
      return
    }
    if (!/^(https?:\/\/|mailto:)/i.test(url)) {
      notify('Enter a valid http(s):// or mailto: link.', 'warning')
      return
    }
    target.element.focus()
    const selection = window.getSelection()
    if (selection) {
      selection.removeAllRanges()
      selection.addRange(target.range)
      document.execCommand('createLink', false, url)
    }
    handleEdit(target.block, target.element.innerHTML)
    linkTargetRef.current = null
    setLinkDialog(null)
  }, [handleEdit, linkDialog, notify])

  const addInlineCode = useCallback(() => {
    const current = activeEditorRef.current
    if (!current) return
    current.element.focus()
    const selection = window.getSelection()
    const text = selection?.toString() || ''
    document.execCommand('insertHTML', false, `<code>${escapeDocHtml(text)}</code>`)
    handleEdit(current.block, current.element.innerHTML)
  }, [handleEdit])

  const openImprove = useCallback((blockId: string) => {
    setSelectedId(blockId)
    setImproveFor(blockId)
    setImproveText('')
    setInspectorTab('document')
  }, [])

  /** Copilot-style: rewrite the anchored block in place; the document id never changes. */
  const runImprove = useCallback(
    async (blockId: string, instruction: string): Promise<boolean> => {
      const current = docRef.current
      if (!current || improveBusy) return false
      const clean = instruction.trim() || 'Improve this: clearer, tighter, more polished.'
      try {
        await flushTyping()
        await flushPatches()
        setImproveBusy(true)
        const previous = docRef.current
        const result = await window.electronAPI.docs.improveBlock({
          documentId: current.id,
          blockId,
          instruction: clean,
        })
        if (result.document) {
          if (previous) {
            const entries = [...historyRef.current.slice(-79), previous]
            historyRef.current = entries
            setHistory(entries)
            futureRef.current = []
            setFuture([])
          }
          setDoc(result.document)
          setSavedAt(Date.now())
        }
        setImproveFor(null)
        setImproveText('')
        notify('Block updated by AI — Undo is in the toolbar if you prefer the old version.', 'success')
        return true
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
        return false
      } finally {
        setImproveBusy(false)
      }
    },
    [flushPatches, flushTyping, improveBusy, notify]
  )

  const saveOriginal = useCallback(async () => {
    const current = docRef.current
    if (!current?.originalPath) return
    try {
      await flushTyping()
      await flushPatches()
      setBusy('save-original')
      const result = await window.electronAPI.docs.saveOriginal(current.id)
      if (result.path) notify(`Saved over ${result.path}`, 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [flushPatches, flushTyping, notify])

  const generateDocument = useCallback(async () => {
    const cleanPrompt = prompt.trim()
    if (!cleanPrompt) {
      notify('Describe what Ariadne should do.', 'warning')
      return
    }
    try {
      await flushTyping()
      await flushPatches()
      setBusy('ai')
      if (aiMode === 'block') {
        const block = selectedRef.current ? docRef.current?.blocks.find((entry) => entry.id === selectedRef.current) : null
        if (!block) {
          notify('Select a block first, then describe how AI should change it.', 'warning')
          return
        }
        if (await runImprove(block.id, cleanPrompt)) setPrompt('')
        return
      }
      const current = docRef.current
      if (aiMode === 'edit') {
        if (!current) {
          notify('Open or create a document first — or switch to “New document”.', 'warning')
          return
        }
        const result = await window.electronAPI.docs.generate(cleanPrompt, {
          documentId: current.id,
          mode: 'edit',
        })
        if (result.document) setDoc(result.document)
        notify('This document was rewritten in place.', 'success')
        setPrompt('')
        return
      }
      const result = await window.electronAPI.docs.generate(cleanPrompt, {
        title: cleanPrompt.split(/[.\n]/)[0].slice(0, 80),
        mode: 'new',
      })
      if (result.document) setDoc(result.document)
      notify(
        result.engine === 'ai'
          ? 'Ariadne drafted a new document.'
          : result.note || 'A structured local draft was created.',
        result.engine === 'ai' ? 'success' : 'info'
      )
      setSelectedId(null)
      // Continue iterating on the fresh draft instead of leaving "New
      // document" active and spawning duplicates on the next prompt.
      setPrompt('')
      setAiMode('edit')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [aiMode, prompt, flushPatches, flushTyping, notify, runImprove])

  const applyTemplate = useCallback(async () => {
    const current = docRef.current
    if (!current) return
    try {
      await flushTyping()
      setBusy('template')
      const result = await window.electronAPI.docs.importTemplate(current.id)
      if (!result.canceled && result.document) {
        const nextState = await window.electronAPI.docs.state()
        setState(nextState)
        setDoc(result.document)
        notify(`Applied template "${result.template?.name || 'Word template'}"`, 'success')
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [flushTyping, notify])

  const removeTemplate = useCallback(() => {
    setConfirmDialog({
      title: 'Remove template',
      message:
        'Remove the Word template from this document? Its content stays, but exported files will use Ariadne defaults.',
      confirmLabel: 'Remove template',
      action: async () => {
        await flushTyping()
        await applyOps([{ op: 'template', template: null }])
        notify('Template removed', 'info')
      },
    })
  }, [applyOps, flushTyping, notify])

  const closeCitationForm = useCallback(() => {
    setCitationOpen(false)
    setEditingCitationId(null)
    setCitationDraft({ title: '', author: '', year: '', url: '' })
  }, [])

  const addCitation = useCallback(async () => {
    const title = citationDraft.title.trim()
    if (!title) {
      notify('Add a citation title first.', 'warning')
      return
    }
    await flushTyping()
    const draft = {
      title,
      author: citationDraft.author.trim() || undefined,
      year: citationDraft.year.trim() || undefined,
      url: citationDraft.url.trim() || undefined,
    }
    const operation: DocOperation = editingCitationId
      ? { op: 'update-citation', id: editingCitationId, patch: draft }
      : { op: 'add-citation', citation: draft }
    const next = await applyOps([operation])
    if (next) {
      const wasEditing = Boolean(editingCitationId)
      closeCitationForm()
      notify(
        wasEditing ? 'Citation updated' : `Added citation [${next.citations?.length || 1}]`,
        'success'
      )
    }
  }, [applyOps, citationDraft, closeCitationForm, editingCitationId, flushTyping, notify])

  const insertCitationMarker = useCallback(
    async (index: number) => {
      const marker = citationMarker(index)
      const active = activeEditorRef.current
      if (active) {
        active.element.focus()
        const selection = window.getSelection()
        if (selection && selection.rangeCount > 0 && active.element.contains(selection.anchorNode)) {
          document.execCommand('insertHTML', false, marker)
        } else {
          active.element.insertAdjacentHTML('beforeend', marker)
        }
        handleEdit(active.block, active.element.innerHTML)
        notify(`Inserted citation [${index + 1}]`, 'success')
        return
      }
      const target = selectedRef.current
        ? docRef.current?.blocks.find((block) => block.id === selectedRef.current)
        : null
      if (target && TEXT_BLOCK_TYPES.has(target.type)) {
        await flushTyping()
        const html = sanitizeDocHtml(`${target.html}${marker}`)
        await applyOps([{ op: 'update', id: target.id, patch: { html } }])
        notify(`Inserted citation [${index + 1}]`, 'success')
        return
      }
      notify('Click into a text block where the citation marker should go.', 'warning')
    },
    [applyOps, flushTyping, handleEdit, notify]
  )

  const editCitation = useCallback((citation: DocCitation) => {
    setEditingCitationId(citation.id)
    setCitationDraft({
      title: citation.title || '',
      author: citation.author || '',
      year: citation.year || '',
      url: citation.url || '',
    })
    setCitationOpen(true)
    setInspectorTab('document')
    setShowRight(true)
  }, [])

  const deleteCitation = useCallback(
    (citation: DocCitation) => {
      setConfirmDialog({
        title: 'Delete citation',
        message: `Remove citation “${citation.title}”? Its inline marker is removed and later citations renumber.`,
        confirmLabel: 'Delete citation',
        action: async () => {
          await flushTyping()
          await applyOps([{ op: 'delete-citation', id: citation.id }])
          if (editingCitationId === citation.id) closeCitationForm()
          notify('Citation removed and markers renumbered', 'info')
        },
      })
    },
    [applyOps, closeCitationForm, editingCitationId, flushTyping, notify]
  )

  const findMatches = useMemo(() => {
    const query = findQuery
    if (!doc || !query) return [] as Array<{ blockId: string; count: number }>
    const entries: Array<{ blockId: string; count: number }> = []
    for (const block of doc.blocks) {
      let count = 0
      if (block.type === 'table' && block.table) {
        count = block.table.rows.flat().reduce((total, cell) => total + countPlainMatches(cell, query, findCase), 0)
      } else if (block.type === 'image') {
        count = countPlainMatches(block.image?.caption || '', query, findCase)
      } else {
        count = countPlainMatches(htmlToPlainText(block.html), query, findCase)
      }
      if (count > 0) entries.push({ blockId: block.id, count })
    }
    return entries
  }, [doc, findQuery, findCase])

  const jumpToMatch = useCallback(
    (step: number) => {
      if (findMatches.length === 0) return
      const next = (findCursor + step + findMatches.length) % findMatches.length
      setFindCursor(next)
      const target = findMatches[next]
      setSelectedId(target.blockId)
      document
        .getElementById(`doc-block-${target.blockId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      if (TEXT_BLOCK_TYPES.has(doc?.blocks.find((block) => block.id === target.blockId)?.type || 'paragraph')) {
        requestFocus(target.blockId, 'end')
      }
    },
    [doc, findCursor, findMatches, requestFocus]
  )

  const replaceAllMatches = useCallback(async () => {
    const find = findQuery
    if (!find) return
    const current = docRef.current
    if (!current) return
    await flushTyping()
    const operations: DocOperation[] = []
    let total = 0
    for (const block of current.blocks) {
      if (block.type === 'table' && block.table) {
        let blockCount = 0
        const rows = block.table.rows.map((row) =>
          row.map((cell) => {
            const replaced = replacePlainText(cell, find, replaceQuery, findCase)
            blockCount += replaced.count
            return replaced.text
          })
        )
        if (blockCount > 0) {
          total += blockCount
          operations.push({ op: 'update', id: block.id, patch: { table: { ...block.table, rows } } })
        }
      } else if (block.type === 'image') {
        const caption = block.image?.caption || ''
        const replaced = replacePlainText(caption, find, replaceQuery, findCase)
        if (replaced.count > 0) {
          total += replaced.count
          operations.push({
            op: 'update',
            id: block.id,
            patch: { image: { ...(block.image || { src: '', alt: '', width: 640, height: 360, caption: '' }), caption: replaced.text } },
          })
        }
      } else {
        const replaced = replaceHtmlText(block.html, find, escapeDocHtml(replaceQuery), findCase)
        if (replaced.count > 0) {
          total += replaced.count
          operations.push({ op: 'update', id: block.id, patch: { html: replaced.html } })
        }
      }
    }
    if (operations.length === 0) {
      notify('No matches to replace.', 'info')
      return
    }
    await applyOps(operations)
    notify(`Replaced ${total} ${total === 1 ? 'match' : 'matches'}`, 'success')
  }, [applyOps, findCase, findQuery, flushTyping, notify, replaceQuery])

  useEffect(() => {
    if (!active || !liveInvite || autoJoinRef.current === liveInvite) return
    autoJoinRef.current = liveInvite
    void live.join(`ariadne://live?${liveInvite}`)
  }, [active, liveInvite, live])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      // Dialogs own their own keyboard handling (Esc closes, Enter applies).
      if (target?.closest('.studio-modal')) return
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      const meta = event.ctrlKey || event.metaKey
      if (meta && event.key === 'Enter') {
        event.preventDefault()
        void insertBlock('paragraph', docRef.current?.blocks.length)
        return
      }
      if (meta && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
        return
      }
      if (meta && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void flushTyping()
        return
      }
      if (meta && event.key.toLowerCase() === 'z' && !typing) {
        event.preventDefault()
        void undo()
        return
      }
      if (meta && event.key.toLowerCase() === 'y' && !typing) {
        event.preventDefault()
        void redo()
        return
      }
      if (event.key === 'Escape') {
        if (docsMenu || slashMenu || newDocMenu || findOpen) {
          setDocsMenu(null)
          setSlashMenu(null)
          setNewDocMenu(null)
          if (findOpen) setFindOpen(false)
          return
        }
        setSelectedId(null)
        if (target instanceof HTMLElement) target.blur()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, docsMenu, findOpen, flushTyping, insertBlock, newDocMenu, redo, slashMenu, undo])

  // Flush pending edits when the workspace is hidden or unmounted so switching
  // to Design (or closing Studio) never drops the last debounce window.
  useEffect(() => {
    if (active) return
    const activeElement = document.activeElement as HTMLElement | null
    if (activeElement?.closest?.('.docs-workspace')) activeElement.blur()
    setFindOpen(false)
    setDocsMenu(null)
    setSlashMenu(null)
    setNewDocMenu(null)
    setImproveFor(null)
    setLinkDialog(null)
    setImageEdit(null)
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
    if (patchTimerRef.current) window.clearTimeout(patchTimerRef.current)
    void flushTyping()
    void flushPatches()
  }, [active, flushPatches, flushTyping])

  // Unmount/flush: commit pending typing and table/caption patches instead
  // of dropping the last ~300ms of edits when the workspace closes.
  useEffect(() => {
    return () => {
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
      if (patchTimerRef.current) window.clearTimeout(patchTimerRef.current)
      void flushTyping()
      void flushPatches()
    }
  }, [flushPatches, flushTyping])

  useEffect(() => {
    if (!active || (!docsMenu && !slashMenu)) return
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.docs-context-menu, .docs-slash-menu')) return
      setDocsMenu(null)
      setSlashMenu(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [active, docsMenu, slashMenu])

  useEffect(() => {
    setFindCursor(0)
  }, [findQuery, doc?.id])

  // Paint all find matches with the CSS Custom Highlight API (no DOM edits).
  useEffect(() => {
    const highlightApi = (window as unknown as { CSS?: { highlights?: Map<string, unknown> }; Highlight?: any }).CSS
      ?.highlights
    const HighlightCtor = (window as unknown as { Highlight?: any }).Highlight
    if (!highlightApi || !HighlightCtor) return
    try {
      highlightApi.delete('docs-find')
      highlightApi.delete('docs-find-current')
      if (!active || !findOpen || !findQuery || !doc) return
      const root = document.querySelector('.docs-workspace.is-active .docs-page')
      if (!root) return
      const ranges: Range[] = []
      const currentRanges: Range[] = []
      const currentBlockId = findMatches[findCursor]?.blockId || null
      const needle = findCase ? findQuery : findQuery.toLowerCase()
      if (!needle) return
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let node: Node | null
      while ((node = walker.nextNode())) {
        const text = node.nodeValue || ''
        if (!text) continue
        const haystack = findCase ? text : text.toLowerCase()
        let start = 0
        while (start <= haystack.length) {
          const at = haystack.indexOf(needle, start)
          if (at === -1) break
          const range = document.createRange()
          range.setStart(node, at)
          range.setEnd(node, at + needle.length)
          ranges.push(range)
          const blockElement = node.parentElement?.closest('.doc-block')
          if (currentBlockId && blockElement?.id === `doc-block-${currentBlockId}`) currentRanges.push(range)
          start = at + needle.length
        }
      }
      if (ranges.length > 0) highlightApi.set('docs-find', new HighlightCtor(...ranges))
      if (currentRanges.length > 0) highlightApi.set('docs-find-current', new HighlightCtor(...currentRanges))
    } catch {
      // Progressive enhancement — older Chromium builds simply skip highlights.
    }
    return () => {
      try {
        highlightApi.delete('docs-find')
        highlightApi.delete('docs-find-current')
      } catch {
        // ignore cleanup failures
      }
    }
  }, [active, doc, findCase, findCursor, findMatches, findOpen, findQuery])

  useEffect(() => {
    if (!active || !newDocMenu) return
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.docs-template-menu, .docs-template-trigger')) return
      setNewDocMenu(null)
    }
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [active, newDocMenu])

  const startBlockDrag = useCallback((event: React.DragEvent, blockId: string) => {
    event.stopPropagation()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', blockId)
    dragStateRef.current = blockId
    setDragBlockId(blockId)
    setDocsMenu(null)
  }, [])

  const onBlockDragOver = useCallback((event: React.DragEvent, blockId: string) => {
    if (!dragStateRef.current || dragStateRef.current === blockId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const position: 'before' | 'after' = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    const current = dropTargetRef.current
    if (!current || current.id !== blockId || current.position !== position) {
      const next = { id: blockId, position }
      dropTargetRef.current = next
      setDropTarget(next)
    }
  }, [])

  const onBlockDrop = useCallback(
    (event: React.DragEvent, blockId: string) => {
      const dragId = dragStateRef.current
      if (!dragId) return
      event.preventDefault()
      event.stopPropagation()
      const current = dropTargetRef.current
      const position = current?.id === blockId ? current.position : event.clientY < event.currentTarget.getBoundingClientRect().top + event.currentTarget.getBoundingClientRect().height / 2 ? 'before' : 'after'
      dragStateRef.current = null
      dropTargetRef.current = null
      setDragBlockId(null)
      setDropTarget(null)
      if (dragId !== blockId) void reorderBlock(dragId, blockId, position)
    },
    [reorderBlock]
  )

  const endBlockDrag = useCallback(() => {
    dragStateRef.current = null
    dropTargetRef.current = null
    setDragBlockId(null)
    setDropTarget(null)
  }, [])

  const openBlockMenu = useCallback((event: React.MouseEvent, blockId: string) => {
    event.preventDefault()
    event.stopPropagation()
    setSelectedId(blockId)
    setSlashMenu(null)
    const x = Math.min(event.clientX, window.innerWidth - 240)
    const y = Math.min(event.clientY, window.innerHeight - 360)
    setDocsMenu({ x: Math.max(8, x), y: Math.max(8, y), blockId })
  }, [])

  const closeMenus = useCallback(() => {
    setDocsMenu(null)
    setSlashMenu(null)
  }, [])

  /** Copilot-style prompt anchored to one block: type an instruction, AI rewrites that block in place. */
  const renderImproveBar = (block: DocBlock) => {
    if (improveFor !== block.id) return null
    const chips =
      block.type === 'table'
        ? ['Add a totals row', 'Shorten the labels', 'Reorder columns logically', 'Make cells concise']
        : block.type === 'image'
          ? ['Write a precise caption', 'Make the caption shorter']
          : ['Improve writing', 'Shorten it', 'Expand it', 'Fix grammar', 'Make it more direct', 'Turn into a heading']
    return (
      <div className="docs-ai-bar" onMouseDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <Icon name="sparkle" size={14} />
        <input
          className="docs-ai-bar-input"
          autoFocus
          value={improveText}
          placeholder={
            block.type === 'table'
              ? 'Tell AI how to change this table…'
              : block.type === 'image'
                ? 'Tell AI how to rewrite this caption…'
                : 'Tell AI how to change this block…'
          }
          aria-label="Instruction for AI to change this block"
          onChange={(event) => setImproveText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              void runImprove(block.id, improveText)
            }
            if (event.key === 'Escape') {
              setImproveFor(null)
              setImproveText('')
            }
          }}
        />
        <button
          className="docs-ai-bar-apply"
          disabled={improveBusy}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void runImprove(block.id, improveText)}
        >
          {improveBusy ? 'Improving…' : 'Improve'}
        </button>
        <button
          className="docs-ai-bar-cancel"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setImproveFor(null)
            setImproveText('')
          }}
        >
          Esc
        </button>
        <div className="docs-ai-bar-chips">
          {chips.map((chip) => (
            <button
              key={chip}
              disabled={improveBusy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void runImprove(block.id, chip)}
            >
              {chip}
            </button>
          ))}
        </div>
      </div>
    )
  }

  const wordLabel = words === 1 ? '1 word' : `${words.toLocaleString()} words`
  const savedLabel = saving ? 'Saving…' : savedAt ? 'Saved' : 'Autosave on'
  const findTotal = findMatches.reduce((total, entry) => total + entry.count, 0)
  const menuBlock = docsMenu && doc ? doc.blocks.find((block) => block.id === docsMenu.blockId) || null : null
  const dragHandle = (blockId: string) => (
    <span
      className="doc-drag-handle"
      draggable
      title="Drag to reorder block"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDragStart={(event) => startBlockDrag(event, blockId)}
      onDragEnd={endBlockDrag}
    >
      ⋮⋮
    </span>
  )

  const insertButtons: Array<{ type: DocBlockType; label: string; title: string }> = [
    { type: 'title', label: 'Title', title: 'Title block' },
    { type: 'heading1', label: 'H1', title: 'Heading 1' },
    { type: 'heading2', label: 'H2', title: 'Heading 2' },
    { type: 'heading3', label: 'H3', title: 'Heading 3' },
    { type: 'paragraph', label: '¶', title: 'Paragraph' },
    { type: 'bullet', label: '•', title: 'Bullet list' },
    { type: 'number', label: '1.', title: 'Numbered list' },
    { type: 'quote', label: '❝', title: 'Quote' },
    { type: 'code', label: '</>', title: 'Code block' },
  ]

  return (
    <div className={`docs-workspace ${active ? 'is-active' : ''}`}>
      <div className="studio-toolbar docs-toolbar">
        <div className="studio-toolbar-group">
          <button className="studio-tool" onClick={() => void undo()} disabled={history.length === 0} title="Undo (Ctrl+Z)">
            <Icon name="undo" size={14} />
          </button>
          <button className="studio-tool" onClick={() => void redo()} disabled={future.length === 0} title="Redo (Ctrl+Y)">
            <Icon name="redo" size={14} />
          </button>
          <span className="studio-toolbar-divider" />
          {insertButtons.map((entry) => (
            <button
              key={entry.type}
              className={`docs-type-btn ${selectedBlock?.type === entry.type ? 'active' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void insertBlock(entry.type)}
              title={`Insert ${entry.title}`}
            >
              {entry.label}
            </button>
          ))}
          <span className="studio-toolbar-divider" />
          <button className="docs-format-btn" onMouseDown={(event) => event.preventDefault()} onClick={() => runInline('bold')} title="Bold">
            <strong>B</strong>
          </button>
          <button className="docs-format-btn" onMouseDown={(event) => event.preventDefault()} onClick={() => runInline('italic')} title="Italic">
            <em>I</em>
          </button>
          <button
            className="docs-format-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => runInline('underline')}
            title="Underline"
          >
            <span style={{ textDecoration: 'underline' }}>U</span>
          </button>
          <button
            className="docs-format-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={addLink}
            title="Insert link"
          >
            <Icon name="external" size={13} />
          </button>
          <button
            className="docs-format-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={addInlineCode}
            title="Inline code"
          >
            <span className="docs-mono">&lt;/&gt;</span>
          </button>
          <span className="studio-toolbar-divider" />
          <button className="docs-format-btn" onMouseDown={(event) => event.preventDefault()} onClick={() => void insertBlock('table')} title="Insert table">
            <Icon name="table" size={14} />
          </button>
          <button className="docs-format-btn" onMouseDown={(event) => event.preventDefault()} onClick={() => void insertImage()} title="Insert image">
            <Icon name="image" size={14} />
          </button>
          <button className="docs-format-btn" onMouseDown={(event) => event.preventDefault()} onClick={() => void insertBlock('divider')} title="Insert divider">
            —
          </button>
          <button
            className="docs-format-btn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void insertBlock('page-break')}
            title="Insert page break"
          >
            ⇩
          </button>
        </div>

        <div className="studio-title-wrap docs-title-wrap">
          <span className="studio-title-label" title={doc?.title || 'Untitled document'}>
            {doc?.title || 'Untitled document'}
          </span>
          <span className="studio-title-meta">
            {wordLabel} · {savedLabel}
          </span>
        </div>

        <div className="studio-toolbar-group">
          <button
            className={`studio-tool ${findOpen ? 'active' : ''}`}
            onClick={() => setFindOpen((value) => !value)}
            title="Find & replace (Ctrl+F)"
          >
            <Icon name="search" size={14} />
          </button>
          <button
            className={`studio-tool ${doc?.template ? 'active' : ''}`}
            onClick={() => void applyTemplate()}
            disabled={!doc || busy === 'template'}
            title={doc?.template ? `Template: ${doc.template.name} — click to replace` : 'Apply a Word template (.docx)'}
          >
            <span className="docs-tool-glyph">Aa</span>
          </button>
          <span className="studio-toolbar-divider" />
          <button
            className="studio-tool"
            onClick={() => void importDocument()}
            title="Open a document (.docx, .txt, .md)"
            disabled={busy === 'import'}
          >
            <Icon name="folder" size={15} />
          </button>
          <button
            className="studio-tool"
            onClick={pickDocumentImport}
            title="Upload a document (.docx, .txt, .md)"
            disabled={busy === 'import'}
          >
            <Icon name="paperclip" size={15} />
          </button>
          {doc?.originalPath && (
            <button
              className="studio-tool"
              onClick={() => void saveOriginal()}
              title={`Save over the original file (${doc.originalPath})`}
              disabled={busy === 'save-original'}
              aria-label="Save over original file"
            >
              <Icon name="check" size={15} />
            </button>
          )}
          <button className="studio-tool" onClick={() => void exportDocument()} title="Export as .docx" disabled={busy === 'export' || !doc}>
            <Icon name="download" size={15} />
          </button>
          <button
            className={`studio-tool ${live.session ? 'live' : ''}`}
            onClick={() => setShareOpen(true)}
            title="Share or join a live session"
          >
            <Icon name="globe" size={15} />
          </button>
          <button
            className="studio-tool"
            onClick={() => {
              setInspectorTab('ai')
              setShowRight(true)
            }}
            title="Write with AI"
          >
            <Icon name="sparkle" size={15} />
          </button>
          <button
            className={`studio-tool ${showLeft ? 'active' : ''}`}
            onClick={() => setShowLeft((value) => !value)}
            title="Toggle document list"
            aria-pressed={showLeft}
          >
            <Icon name="panel" size={15} />
          </button>
          <button
            className={`studio-tool ${showRight ? 'active' : ''}`}
            onClick={() => setShowRight((value) => !value)}
            title="Toggle inspector"
            aria-pressed={showRight}
          >
            <Icon name="layout" size={15} />
          </button>
        </div>
      </div>

      <div className="studio-layout docs-layout">
        {showLeft && (
          <aside className="studio-sidebar docs-sidebar">
            <div className="studio-panel-section">
              <div className="studio-panel-head">
                <span>Documents</span>
                <div className="docs-panel-actions">
                  <button
                    className="icon-btn docs-template-trigger"
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect()
                      setNewDocMenu((current) =>
                        current
                          ? null
                          : {
                              x: Math.max(8, Math.min(rect.left, window.innerWidth - 286)),
                              y: Math.min(rect.bottom + 6, window.innerHeight - 280),
                            }
                      )
                    }}
                    title="New document from a template"
                    aria-haspopup="menu"
                    aria-expanded={Boolean(newDocMenu)}
                  >
                    <Icon name="book" size={13} />
                  </button>
                  <button className="icon-btn" onClick={() => void createDocument()} title="New blank document" disabled={busy === 'create'}>
                    <Icon name="plus" size={13} />
                  </button>
                </div>
              </div>
              <div className="studio-doc-list">
                {(state?.documents || []).map((entry) => {
                  const liveEntry = doc && entry.id === doc.id ? doc : entry
                  const blockCount = liveEntry.blocks.length
                  return (
                    <div
                      key={entry.id}
                      className={`studio-doc-row ${entry.id === doc?.id ? 'active' : ''}`}
                      onClick={() => void selectDocument(entry.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void selectDocument(entry.id)
                      }}
                    >
                      <span className="studio-doc-thumb docs-thumb">
                        <span className="docs-thumb-line long" />
                        <span className="docs-thumb-line" />
                        <span className="docs-thumb-line short" />
                      </span>
                      <span className="studio-doc-copy">
                        <strong>{liveEntry.title}</strong>
                        <small>
                          {blockCount} {blockCount === 1 ? 'block' : 'blocks'} ·{' '}
                          {docWordCount(liveEntry).toLocaleString()} words
                        </small>
                      </span>
                      <span className="studio-row-actions">
                        <button
                          className="studio-mini-btn"
                          onClick={(event) => {
                            event.stopPropagation()
                            void duplicateDocument(entry.id)
                          }}
                          title="Duplicate document"
                        >
                          <Icon name="copy" size={12} />
                        </button>
                        <button
                          className="studio-mini-btn danger"
                          onClick={(event) => {
                            event.stopPropagation()
                            void deleteDocument(entry.id, entry.title)
                          }}
                          title="Delete document"
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>

            <div className="studio-panel-section">
              <div className="studio-panel-head">
                <span>Outline</span>
                <small>{outline.length}</small>
              </div>
              <div className="docs-outline">
                {outline.map((entry) => (
                  <button
                    key={entry.id}
                    className={`docs-outline-row level-${entry.level} ${selectedId === entry.id ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedId(entry.id)
                      requestFocus(entry.id, 'end')
                      document.getElementById(`doc-block-${entry.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                    }}
                    title={entry.label}
                  >
                    {entry.label}
                  </button>
                ))}
                {outline.length === 0 && <p className="studio-empty-note">Headings you add appear here.</p>}
              </div>
            </div>

            <div className="studio-panel-section docs-stats">
              <div className="studio-panel-head">
                <span>Document</span>
              </div>
              <dl>
                <div><dt>Words</dt><dd>{words.toLocaleString()}</dd></div>
                <div><dt>Blocks</dt><dd>{doc?.blocks.length || 0}</dd></div>
                <div><dt>Page</dt><dd>{pageSize.label}</dd></div>
                <div><dt>Margins</dt><dd>{DOC_MARGINS[doc?.page.margins || 'normal'].label}</dd></div>
              </dl>
              <button className="secondary-btn small studio-wide-btn" onClick={() => void openMirrorFolder()}>
                <Icon name="folder" size={13} /> Open DOCX folder
              </button>
            </div>
          </aside>
        )}

        <div className="docs-canvas-wrap">
          {findOpen && (
            <div className="docs-find-bar" role="search">
              <input
                autoFocus
                className="docs-find-input"
                value={findQuery}
                onChange={(event) => setFindQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    jumpToMatch(event.shiftKey ? -1 : 1)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setFindOpen(false)
                  }
                }}
                placeholder="Find in document"
                aria-label="Find in document"
              />
              <span className="docs-find-count">
                {findQuery ? (findTotal > 0 ? `${findTotal} ${findTotal === 1 ? 'match' : 'matches'}` : 'No matches') : ''}
              </span>
              <button onClick={() => jumpToMatch(-1)} disabled={findMatches.length === 0} title="Previous match">
                ↑
              </button>
              <button onClick={() => jumpToMatch(1)} disabled={findMatches.length === 0} title="Next match">
                ↓
              </button>
              <button
                className={`docs-find-case ${findCase ? 'active' : ''}`}
                onClick={() => setFindCase((value) => !value)}
                title="Match case"
                aria-pressed={findCase}
              >
                Aa
              </button>
              <input
                className="docs-find-input"
                value={replaceQuery}
                onChange={(event) => setReplaceQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void replaceAllMatches()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setFindOpen(false)
                  }
                }}
                placeholder="Replace with"
                aria-label="Replace with"
              />
              <button onClick={() => void replaceAllMatches()} disabled={!findQuery}>
                Replace all
              </button>
              <button
                onClick={() => {
                  setFindOpen(false)
                  setFindQuery('')
                  setReplaceQuery('')
                }}
                title="Close find"
              >
                ×
              </button>
            </div>
          )}
          <div
            ref={scrollRef}
            className={`docs-scroll ${docDropActive ? 'is-file-drag' : ''}`}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes('Files')) {
                event.preventDefault()
                if (!dragStateRef.current) setDocDropActive(true)
              }
            }}
            onDragLeave={(event) => {
              if (event.currentTarget === event.target) setDocDropActive(false)
            }}
            onDrop={(event) => {
              if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
                event.preventDefault()
                setDocDropActive(false)
                handleDroppedFiles(event.dataTransfer.files)
              }
            }}
          >
            {doc ? (
              <div
                className="docs-page"
                style={
                  {
                    width: pageSize.width,
                    minHeight: pageSize.height,
                    padding: margin,
                    zoom,
                  } as React.CSSProperties
                }
                onDragOver={(event) => {
                  if (event.dataTransfer.types.includes('Files')) {
                    event.preventDefault()
                    if (!dragStateRef.current) setDocDropActive(true)
                  }
                }}
                onDrop={(event) => {
                  if (event.dataTransfer.files && event.dataTransfer.files.length > 0) {
                    event.preventDefault()
                    event.stopPropagation()
                    setDocDropActive(false)
                    handleDroppedFiles(event.dataTransfer.files)
                  }
                }}
                onPaste={(event) => {
                  const files = Array.from(event.clipboardData?.files || []).filter((file) =>
                    /^image\//i.test(file.type)
                  )
                  if (files.length > 0) {
                    event.preventDefault()
                    void handleImageFiles(files)
                  }
                }}
              >
                {doc.blocks.map((block, index) => {
                  const isSelected = selectedId === block.id
                  const focus = focusTarget?.id === block.id ? focusTarget : undefined
                  const numberIndex = block.type === 'number' ? numberedListIndex(doc.blocks, index) : 0
                  const className = `doc-block doc-block-${block.type} ${isSelected ? 'is-selected' : ''} doc-align-${block.align} ${
                    dragBlockId === block.id ? 'is-dragging' : ''
                  } ${dropTarget?.id === block.id ? `drop-${dropTarget.position}` : ''}`
                  const blockDropHandlers = {
                    onContextMenu: (event: React.MouseEvent) => openBlockMenu(event, block.id),
                    onDragOver: (event: React.DragEvent) => onBlockDragOver(event, block.id),
                    onDrop: (event: React.DragEvent) => onBlockDrop(event, block.id),
                  }

                  if (block.type === 'divider') {
                    return (
                      <div
                        key={block.id}
                        id={`doc-block-${block.id}`}
                        className={className}
                        onClick={() => setSelectedId(block.id)}
                        role="separator"
                        {...blockDropHandlers}
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
                        {dragHandle(block.id)}
                        <hr />
                      </div>
                    )
                  }

                  if (block.type === 'page-break') {
                    return (
                      <div
                        key={block.id}
                        id={`doc-block-${block.id}`}
                        className={className}
                        onClick={() => setSelectedId(block.id)}
                        {...blockDropHandlers}
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
                        {dragHandle(block.id)}
                        <div className="doc-page-break"><span>Page break</span></div>
                      </div>
                    )
                  }

                  if (block.type === 'table') {
                    const table = block.table || { rows: [['', '', '']], header: true }
                    return (
                      <div
                        key={block.id}
                        id={`doc-block-${block.id}`}
                        className={className}
                        onClick={() => setSelectedId(block.id)}
                        {...blockDropHandlers}
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
                        {dragHandle(block.id)}
                        <table className="doc-table">
                          <tbody>
                            {table.rows.map((row, rowIndex) => (
                              <tr key={`${block.id}-row-${rowIndex}`}>
                                {row.map((cell, columnIndex) => {
                                  const CellTag = rowIndex === 0 && table.header ? 'th' : 'td'
                                  return (
                                    <CellTag key={`${block.id}-${rowIndex}-${columnIndex}`}>
                                      <TableCell
                                        value={cell}
                                        placeholder={rowIndex === 0 && table.header ? `Column ${columnIndex + 1}` : ''}
                                        onChange={(value) => {
                                          const rows = table.rows.map((entry) => [...entry])
                                          rows[rowIndex][columnIndex] = value
                                          queuePatch(block.id, { table: { ...table, rows } })
                                        }}
                                      />
                                    </CellTag>
                                  )
                                })}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {isSelected && (
                          <div className="doc-block-tools">
                            <button onMouseDown={(event) => event.preventDefault()} onClick={() => addTableRow(block)}>+ Row</button>
                            <button onMouseDown={(event) => event.preventDefault()} onClick={() => addTableColumn(block)}>+ Column</button>
                            <button onMouseDown={(event) => event.preventDefault()} onClick={() => removeTableRow(block)}>− Row</button>
                            <button onMouseDown={(event) => event.preventDefault()} onClick={() => removeTableColumn(block)}>− Column</button>
                            <label className="doc-inline-check">
                              <input
                                type="checkbox"
                                checked={table.header}
                                onChange={(event) => updateTable(block, { ...table, header: event.target.checked })}
                              />
                              Header row
                            </label>
                            <button
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => openImprove(block.id)}
                              title="Ask AI to change this table in place"
                            >
                              ✦ Improve table
                            </button>
                          </div>
                        )}
                        {renderImproveBar(block)}
                      </div>
                    )
                  }

                  if (block.type === 'image') {
                    const image = block.image || { src: '', alt: '', width: 640, height: 360, caption: '' }
                    return (
                      <div
                        key={block.id}
                        id={`doc-block-${block.id}`}
                        className={className}
                        onClick={() => setSelectedId(block.id)}
                        {...blockDropHandlers}
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
                        {dragHandle(block.id)}
                        {image.src ? (
                          <img
                            className="doc-image"
                            src={image.src}
                            alt={image.alt}
                            style={{ width: Math.min(image.width || 640, pageSize.width - margin * 2) }}
                            draggable={false}
                          />
                        ) : (
                          <div className="doc-image-empty">
                            <Icon name="layout" size={18} />
                            <div className="doc-image-empty-actions">
                              <button
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  pickImage(block.id)
                                }}
                              >
                                Upload an image
                              </button>
                              <button
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void setImageSource(block)
                                }}
                              >
                                Use an image URL
                              </button>
                            </div>
                          </div>
                        )}
                        <input
                          className="doc-image-caption"
                          value={image.caption}
                          placeholder="Add a caption"
                          onChange={(event) =>
                            queuePatch(block.id, { image: { ...image, caption: event.target.value } })
                          }
                          onBlur={() => void flushPatches(block.id)}
                        />
                        {isSelected && (
                          <div className="doc-block-tools">
                            <button onMouseDown={(event) => event.preventDefault()} onClick={() => pickImage(block.id)}>
                              Upload image
                            </button>
                            <button onMouseDown={(event) => event.preventDefault()} onClick={() => setImageSource(block)}>
                              Set image URL
                            </button>
                            <button
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => {
                                setSelectedId(block.id)
                                setImageEdit({ blockId: block.id, field: 'alt', value: image.alt || '' })
                              }}
                            >
                              Alt text
                            </button>
                            <button
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => openImprove(block.id)}
                              title="Ask AI to rewrite this caption"
                            >
                              ✦ Improve caption
                            </button>
                          </div>
                        )}
                        {imageEdit?.blockId === block.id && (
                          <div className="doc-inline-edit" onClick={(event) => event.stopPropagation()}>
                            <span>{imageEdit.field === 'src' ? 'Image URL' : 'Alt text'}</span>
                            <input
                              autoFocus
                              value={imageEdit.value}
                              placeholder={
                                imageEdit.field === 'src'
                                  ? 'https://example.com/photo.jpg'
                                  : 'Describe the image for screen readers'
                              }
                              aria-label={imageEdit.field === 'src' ? 'Image URL' : 'Alt text'}
                              onChange={(event) => setImageEdit({ ...imageEdit, value: event.target.value })}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') {
                                  event.preventDefault()
                                  applyImageEdit(block, imageEdit)
                                } else if (event.key === 'Escape') {
                                  event.preventDefault()
                                  setImageEdit(null)
                                }
                              }}
                            />
                            <button
                              className="primary-btn small"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => applyImageEdit(block, imageEdit)}
                            >
                              Save
                            </button>
                            <button
                              className="secondary-btn small"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => setImageEdit(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                        {renderImproveBar(block)}
                      </div>
                    )
                  }

                  const editableClass = `doc-editable doc-${block.type}`
                  const content = (
                    <Editable
                      block={block}
                      className={editableClass}
                      placeholder={
                        block.type === 'title'
                          ? 'Untitled document'
                          : block.type === 'code'
                            ? 'Code…'
                            : block.type === 'quote'
                              ? 'Quote…'
                              : 'Start writing…'
                      }
                      focus={focus}
                      onFocus={(entry, element) => {
                        setSelectedId(entry.id)
                        activeEditorRef.current = { block: entry, element }
                      }}
                      onBlur={(entry) => {
                        if (activeEditorRef.current?.block.id === entry.id) activeEditorRef.current = null
                        void flushTyping()
                      }}
                      onChange={handleEdit}
                      onSplit={(entry, before, after) => void splitBlock(entry, before, after)}
                      onMerge={(entry) => void mergeBlock(entry)}
                      onSlash={(entry, rect) => {
                        setSelectedId(entry.id)
                        setDocsMenu(null)
                        setSlashMenu({
                          x: Math.min(Math.max(8, rect.left), window.innerWidth - 260),
                          y: Math.min(rect.bottom + 6, window.innerHeight - 320),
                          blockId: entry.id,
                        })
                      }}
                    />
                  )

                  return (
                    <div
                      key={block.id}
                      id={`doc-block-${block.id}`}
                      className={className}
                      onClick={() => setSelectedId(block.id)}
                      {...blockDropHandlers}
                    >
                      <span
                        className="doc-insert-handle"
                        onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}
                        title="Insert paragraph below"
                      >
                        +
                      </span>
                      {dragHandle(block.id)}
                      {block.type === 'bullet' && <span className="doc-list-marker">•</span>}
                      {block.type === 'number' && <span className="doc-list-marker">{numberIndex + 1}.</span>}
                      {content}
                      {renderImproveBar(block)}
                    </div>
                  )
                })}

                {(doc.citations?.length || 0) > 0 && (
                  <section className="doc-references" aria-label="References">
                    <h2>References</h2>
                    <ol>
                      {(doc.citations || []).map((citation, index) => (
                        <li key={citation.id}>
                          <span className="doc-ref-number">[{index + 1}]</span>
                          <span>{formatDocCitation(citation, index).replace(/^\[\d+\]\s*/, '')}</span>
                        </li>
                      ))}
                    </ol>
                    <small>Rendered automatically in DOCX exports from this citation list.</small>
                  </section>
                )}

                <button
                  className="docs-add-block"
                  onClick={() => void insertBlock('paragraph', doc.blocks.length)}
                  onDragOver={(event) => {
                    if (!dragStateRef.current) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    dropTargetRef.current = { id: '__end__', position: 'after' }
                  }}
                  onDrop={(event) => {
                    const dragId = dragStateRef.current
                    if (!dragId) return
                    event.preventDefault()
                    event.stopPropagation()
                    dragStateRef.current = null
                    dropTargetRef.current = null
                    setDragBlockId(null)
                    setDropTarget(null)
                    const last = doc.blocks[doc.blocks.length - 1]
                    if (last && dragId !== last.id) void reorderBlock(dragId, last.id, 'after')
                  }}
                >
                  <Icon name="plus" size={13} /> Add block
                </button>
              </div>
            ) : (
              <div className="studio-canvas-empty">
                <span className="studio-canvas-empty-mark">
                  <Icon name="book" size={26} />
                </span>
                <strong>{loading ? 'Opening Documents…' : 'No document open'}</strong>
                <p>Create a blank page, import a Word file, or ask Ariadne to write one.</p>
                <button className="primary-btn small" onClick={() => void createDocument()}>
                  <Icon name="plus" size={13} /> New document
                </button>
              </div>
            )}
          </div>

          <div className="design-status docs-status">
            <span>
              {doc
                ? `${doc.blocks.length} ${doc.blocks.length === 1 ? 'block' : 'blocks'}`
                : 'No document'}
            </span>
            <span>{wordLabel}</span>
            <span className="studio-status-spacer" />
            <span title={manualZoom === null ? 'Fit to width' : 'Custom zoom'}>
              {Math.round(zoom * 100)}%{manualZoom === null ? ' fit' : ''}
            </span>
            {live.session && (
              <button className="studio-live-chip" onClick={() => setShareOpen(true)}>
                <span className="studio-live-pulse" />
                {live.hosting ? 'Hosting' : 'Live'} · {live.participants.length}
              </button>
            )}
            <span className={saving ? 'docs-saving' : ''}>{savedLabel}</span>
            <span>{pageSize.label}</span>
          </div>
        </div>

        {showRight && (
          <aside className="studio-inspector docs-inspector">
            <div className="studio-tabs">
              <button className={inspectorTab === 'document' ? 'active' : ''} onClick={() => setInspectorTab('document')}>
                Document
              </button>
              <button className={inspectorTab === 'ai' ? 'active' : ''} onClick={() => setInspectorTab('ai')}>
                <Icon name="sparkle" size={12} /> AI writer
              </button>
            </div>

            {inspectorTab === 'document' ? (
              <div className="studio-inspector-body">
                <label className="studio-field">
                  <span>Document title</span>
                  <input
                    ref={titleRef}
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onBlur={() => void renameDocument()}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur()
                    }}
                  />
                </label>

                <div className="studio-panel-head">
                  <span>Page setup</span>
                </div>
                <label className="studio-field">
                  <span>Size</span>
                  <select
                    value={doc?.page.size || 'letter'}
                    onChange={(event) => void setPage({ size: event.target.value as 'letter' | 'a4' })}
                  >
                    <option value="letter">US Letter · 8.5 × 11 in</option>
                    <option value="a4">A4 · 210 × 297 mm</option>
                  </select>
                </label>
                <label className="studio-field">
                  <span>Margins</span>
                  <select
                    value={doc?.page.margins || 'normal'}
                    onChange={(event) =>
                      void setPage({ margins: event.target.value as 'normal' | 'narrow' | 'wide' })
                    }
                  >
                    <option value="normal">Normal · 1 in</option>
                    <option value="narrow">Narrow · 0.56 in</option>
                    <option value="wide">Wide · 1.37 in</option>
                  </select>
                </label>
                <div className="studio-segmented docs-zoom-control" role="group" aria-label="Page zoom">
                  <button onClick={() => stepZoom(-0.1)} title="Zoom out">
                    −
                  </button>
                  <button
                    className={manualZoom === null ? 'active' : ''}
                    onClick={() => setManualZoom(null)}
                    title="Fit to width"
                  >
                    {Math.round(zoom * 100)}%{manualZoom === null ? ' fit' : ''}
                  </button>
                  <button onClick={() => stepZoom(0.1)} title="Zoom in">
                    +
                  </button>
                </div>

                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Word template</span>
                  <small>{doc?.template ? doc.template.name : 'None'}</small>
                </div>
                {doc?.template ? (
                  <div className="docs-template-card">
                    <strong>{doc.template.name}</strong>
                    <span>
                      {doc.template.fontFamily ? `Body: ${doc.template.fontFamily}` : 'Theme & styles preserved'}
                      {doc.template.headingFontFamily ? ` · Headings: ${doc.template.headingFontFamily}` : ''}
                    </span>
                    <span>
                      {doc.template.pageWidth && doc.template.pageHeight
                        ? `Page ${Math.round((doc.template.pageWidth / 1440) * 10) / 10} × ${Math.round((doc.template.pageHeight / 1440) * 10) / 10} in`
                        : `${pageSize.label} page`}
                      {doc.template.headerText ? ' · header' : ''}
                      {doc.template.footerText || doc.template.hasPageNumbers ? ' · footer' : ''}
                    </span>
                    <div className="studio-inspector-actions">
                      <button
                        className="secondary-btn small"
                        onClick={() => void applyTemplate()}
                        disabled={busy === 'template'}
                      >
                        <Icon name="folder" size={12} /> {busy === 'template' ? 'Reading…' : 'Replace'}
                      </button>
                      <button className="secondary-btn small danger" onClick={() => void removeTemplate()}>
                        <Icon name="trash" size={12} /> Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    className="secondary-btn small studio-wide-btn"
                    onClick={() => void applyTemplate()}
                    disabled={!doc || busy === 'template'}
                  >
                    <Icon name="folder" size={13} /> {busy === 'template' ? 'Reading template…' : 'Apply Word template'}
                  </button>
                )}
                <p className="studio-hint">
                  Upload a .docx to keep its fonts, styles, theme, header, footer and page setup in exports and
                  agent-written documents.
                </p>

                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Export</span>
                  <small>Word compatible</small>
                </div>
                <button className="primary-btn small studio-wide-btn" onClick={() => void exportDocument()} disabled={!doc || busy === 'export'}>
                  <Icon name="download" size={13} /> {busy === 'export' ? 'Exporting…' : 'Export .docx'}
                </button>
                <button className="secondary-btn small studio-wide-btn" onClick={() => void importDocument()} disabled={busy === 'import'}>
                  <Icon name="folder" size={13} /> Import a document
                </button>
                <p className="studio-hint">
                  Every edit also updates an automatic <code>.docx</code> mirror in the Ariadne documents folder.
                  Export writes a fresh copy wherever you choose.
                </p>

                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Citations</span>
                  <small>{doc?.citations?.length || 0}</small>
                  <button
                    className="icon-btn"
                    onClick={() => {
                      if (citationOpen) {
                        closeCitationForm()
                      } else {
                        setEditingCitationId(null)
                        setCitationDraft({ title: '', author: '', year: '', url: '' })
                        setCitationOpen(true)
                      }
                    }}
                    title={citationOpen ? 'Close citation form' : 'Add a citation'}
                  >
                    <Icon name={citationOpen ? 'close' : 'plus'} size={12} />
                  </button>
                </div>
                {citationOpen && (
                  <div className="docs-citation-form">
                    <div className="docs-citation-form-head">
                      <strong>{editingCitationId ? 'Edit citation' : 'New citation'}</strong>
                      <button className="icon-btn" onClick={closeCitationForm} title="Cancel">
                        <Icon name="close" size={11} />
                      </button>
                    </div>
                    <input
                      autoFocus
                      value={citationDraft.title}
                      onChange={(event) => setCitationDraft({ ...citationDraft, title: event.target.value })}
                      placeholder="Title (required)"
                      aria-label="Citation title"
                    />
                    <div className="docs-citation-grid">
                      <input
                        value={citationDraft.author}
                        onChange={(event) => setCitationDraft({ ...citationDraft, author: event.target.value })}
                        placeholder="Author"
                        aria-label="Citation author"
                      />
                      <input
                        value={citationDraft.year}
                        onChange={(event) => setCitationDraft({ ...citationDraft, year: event.target.value })}
                        placeholder="Year"
                        aria-label="Citation year"
                      />
                    </div>
                    <input
                      value={citationDraft.url}
                      onChange={(event) => setCitationDraft({ ...citationDraft, url: event.target.value })}
                      placeholder="URL (https://…)"
                      aria-label="Citation URL"
                    />
                    <button
                      className="primary-btn small studio-wide-btn"
                      onClick={() => void addCitation()}
                      disabled={!citationDraft.title.trim()}
                    >
                      <Icon name={editingCitationId ? 'check' : 'plus'} size={12} />{' '}
                      {editingCitationId ? 'Save citation' : 'Add citation'}
                    </button>
                  </div>
                )}
                <div className="docs-citation-list">
                  {(doc?.citations || []).map((citation, index) => (
                    <div key={citation.id} className="docs-citation-row">
                      <p className="docs-citation-text">{formatDocCitation(citation, index)}</p>
                      <div className="docs-citation-actions">
                        <button
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void insertCitationMarker(index)}
                          title="Insert this numbered marker at the cursor"
                        >
                          Cite [{index + 1}]
                        </button>
                        <button onClick={() => editCitation(citation)}>Edit</button>
                        <button className="danger" onClick={() => deleteCitation(citation)}>
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                  {(doc?.citations?.length || 0) === 0 && (
                    <p className="studio-hint">
                      No citations yet. Add one here, then place its numbered marker in the text — deleting a
                      citation removes its marker and renumbers the rest.
                    </p>
                  )}
                </div>

                {selectedBlock && (
                  <>
                    <div className="studio-inspector-divider" />
                    <div className="studio-panel-head">
                      <span>Selected block</span>
                      <small>{BLOCK_LABELS[selectedBlock.type]}</small>
                    </div>
                    <label className="studio-field">
                      <span>Type</span>
                      <select
                        value={selectedBlock.type}
                        onChange={(event) => void convertBlock(event.target.value as DocBlockType)}
                      >
                        {BLOCK_OPTIONS.map((type) => (
                          <option key={type} value={type}>
                            {BLOCK_LABELS[type]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="studio-segmented">
                      {(['left', 'center', 'right', 'justify'] as const).map((align) => (
                        <button
                          key={align}
                          className={selectedBlock.align === align ? 'active' : ''}
                          onClick={() => commitPatch(selectedBlock.id, { align })}
                        >
                          {align === 'left' ? 'Left' : align === 'center' ? 'Center' : align === 'right' ? 'Right' : 'Justify'}
                        </button>
                      ))}
                    </div>
                    <div className="studio-inspector-actions">
                      <button className="secondary-btn small" onClick={() => void moveBlock(selectedBlock, -1)}>
                        <Icon name="back" size={12} /> Up
                      </button>
                      <button className="secondary-btn small" onClick={() => void moveBlock(selectedBlock, 1)}>
                        Down <Icon name="forward" size={12} />
                      </button>
                    </div>
                    <div className="studio-inspector-actions">
                      <button className="secondary-btn small" onClick={() => void duplicateBlock(selectedBlock)}>
                        <Icon name="copy" size={12} /> Duplicate
                      </button>
                      <button className="secondary-btn small danger" onClick={() => void deleteBlock(selectedBlock)}>
                        <Icon name="trash" size={12} /> Delete
                      </button>
                    </div>
                    {selectedBlock.type !== 'page-break' && selectedBlock.type !== 'divider' && (
                      <button
                        className="primary-btn small studio-wide-btn"
                        onClick={() => openImprove(selectedBlock.id)}
                      >
                        <Icon name="sparkle" size={13} /> Improve this block with AI
                      </button>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="studio-inspector-body">
                <div className="studio-ai-head">
                  <span className="studio-ai-orb">
                    <Icon name="sparkle" size={16} />
                  </span>
                  <div>
                    <strong>Write with AI</strong>
                    <span>Applied where you point it — no surprise new files.</span>
                  </div>
                </div>
                <div className="studio-segmented docs-ai-mode" role="group" aria-label="Where AI applies changes">
                  <button
                    className={aiMode === 'block' ? 'active' : ''}
                    aria-pressed={aiMode === 'block'}
                    disabled={!selectedBlock}
                    onClick={() => setAiMode('block')}
                    title="Rewrite only the selected block"
                  >
                    This block
                  </button>
                  <button
                    className={aiMode === 'edit' ? 'active' : ''}
                    aria-pressed={aiMode === 'edit'}
                    disabled={!doc}
                    onClick={() => setAiMode('edit')}
                    title="Rewrite this document in place"
                  >
                    This document
                  </button>
                  <button
                    className={aiMode === 'new' ? 'active' : ''}
                    aria-pressed={aiMode === 'new'}
                    onClick={() => setAiMode('new')}
                    title="Create a brand-new document"
                  >
                    New document
                  </button>
                </div>
                {aiMode === 'new' && (
                  <div className="docs-quick-prompts">
                    {QUICK_PROMPTS.map((entry) => (
                      <button key={entry} onClick={() => setPrompt(entry)} title={entry}>
                        {entry.split(' ').slice(0, 4).join(' ')}
                      </button>
                    ))}
                  </div>
                )}
                <label className="studio-field">
                  <span>{aiMode === 'block' ? 'How should AI change this block?' : aiMode === 'edit' ? 'How should AI change this document?' : 'Prompt'}</span>
                  <textarea
                    rows={6}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder={
                      aiMode === 'block'
                        ? 'e.g. Make it shorter and more direct…'
                        : aiMode === 'edit'
                          ? 'e.g. Add an executive summary and tighten the intro…'
                          : 'Write a 1200-word report on…'
                    }
                  />
                </label>
                <button className="primary-btn small studio-wide-btn" onClick={() => void generateDocument()} disabled={busy === 'ai'}>
                  <Icon name="sparkle" size={13} />{' '}
                  {busy === 'ai'
                    ? 'Working…'
                    : aiMode === 'block'
                      ? 'Improve selected block'
                      : aiMode === 'edit'
                        ? 'Rewrite this document'
                        : 'Draft a new document'}
                </button>
                <p className="studio-hint">
                  {aiMode === 'block'
                    ? 'Only the selected block changes, in place. Undo (toolbar) restores it.'
                    : aiMode === 'edit'
                      ? 'Same document, new revision — id, page setup and citations are kept.'
                      : 'Creates a separate document in the list; with no model configured it falls back to a structured local draft.'}{' '}
                  In-place edits ask for a model instead of overwriting your prose.
                </p>
                <div className="studio-inspector-divider" />
                <button className="secondary-btn small studio-wide-btn" onClick={() => onPageChange('ai')}>
                  <Icon name="sparkle" size={13} /> Ask the agent in Research
                </button>
                <p className="studio-hint">
                  Agent tools like <code>docs_create</code> and <code>docs_edit</code> update this page live — even
                  while a live session is open.
                </p>
              </div>
            )}
          </aside>
        )}
      </div>

      <input
        ref={importInputRef}
        type="file"
        accept=".docx,.txt,.md,.markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => {
          const files = Array.from(event.target.files || [])
          event.target.value = ''
          if (files.length > 0) void handleDocumentFiles(files)
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => {
          const files = Array.from(event.target.files || [])
          const target = imageTargetRef.current || undefined
          imageTargetRef.current = null
          event.target.value = ''
          void handleImageFiles(files, target)
        }}
      />

      {docsMenu && menuBlock && (
        <div
          className="docs-context-menu"
          style={{ left: docsMenu.x, top: docsMenu.y }}
          role="menu"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span className="docs-menu-label">{BLOCK_LABELS[menuBlock.type]} block</span>
          <button onClick={() => { closeMenus(); void insertRelative(menuBlock.id, 'paragraph', 'before') }}>
            Insert paragraph above
          </button>
          <button onClick={() => { closeMenus(); void insertRelative(menuBlock.id, 'paragraph', 'after') }}>
            Insert paragraph below
          </button>
          {menuBlock.type !== 'page-break' && menuBlock.type !== 'divider' && (
            <button onClick={() => { closeMenus(); openImprove(menuBlock.id) }}>✦ Improve with AI…</button>
          )}
          <button onClick={() => { closeMenus(); void duplicateBlock(menuBlock) }}>Duplicate block</button>
          <button onClick={() => { closeMenus(); void moveBlock(menuBlock, -1) }}>Move up</button>
          <button onClick={() => { closeMenus(); void moveBlock(menuBlock, 1) }}>Move down</button>
          {TEXT_BLOCK_TYPES.has(menuBlock.type) && (
            <>
              <span className="docs-menu-label">Turn into</span>
              <div className="docs-menu-grid">
                {(
                  [
                    'paragraph',
                    'title',
                    'heading1',
                    'heading2',
                    'heading3',
                    'bullet',
                    'number',
                    'quote',
                    'code',
                    'caption',
                  ] as DocBlockType[]
                ).map((type) => (
                  <button
                    key={type}
                    className={menuBlock.type === type ? 'active' : ''}
                    onClick={() => {
                      closeMenus()
                      void convertBlockById(menuBlock.id, type)
                    }}
                  >
                    {BLOCK_LABELS[type]}
                  </button>
                ))}
              </div>
            </>
          )}
          <button
            className="danger"
            onClick={() => {
              closeMenus()
              void deleteBlock(menuBlock)
            }}
          >
            Delete block
          </button>
        </div>
      )}

      {slashMenu && (
        <div
          className="docs-slash-menu"
          style={{ left: slashMenu.x, top: slashMenu.y }}
          role="menu"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span className="docs-menu-label">Turn into…</span>
          <button
            onClick={() => {
              const id = slashMenu.blockId
              closeMenus()
              openImprove(id)
            }}
          >
            ✦ Improve with AI…
          </button>
          <div className="docs-slash-grid">
            {(
              [
                'paragraph',
                'title',
                'heading1',
                'heading2',
                'heading3',
                'bullet',
                'number',
                'quote',
                'code',
                'caption',
                'divider',
                'table',
                'image',
              ] as DocBlockType[]
            ).map((type) => (
              <button
                key={type}
                onClick={() => {
                  const id = slashMenu.blockId
                  closeMenus()
                  void convertBlockById(id, type)
                }}
              >
                {BLOCK_LABELS[type]}
              </button>
            ))}
          </div>
        </div>
      )}

      {newDocMenu && (
        <div
          className="docs-template-menu"
          style={{ left: newDocMenu.x, top: newDocMenu.y }}
          role="menu"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span className="docs-menu-label">New from template</span>
          {DOC_TEMPLATES.map((template) => (
            <button
              key={template.id}
              className="docs-template-menu-item"
              onClick={() => {
                setNewDocMenu(null)
                void createFromTemplate(template)
              }}
              disabled={busy === 'create'}
            >
              <strong>{template.title}</strong>
              <span>{template.description}</span>
            </button>
          ))}
          <p className="docs-template-menu-note">Starter content you can edit freely.</p>
        </div>
      )}

      {linkDialog && (
        <StudioModal
          title="Insert link"
          subtitle="Turn the selected text into a clickable link"
          onClose={closeLinkDialog}
          footer={
            <>
              <button className="secondary-btn small" onClick={closeLinkDialog}>
                Cancel
              </button>
              <button
                className="primary-btn small"
                onClick={applyLink}
                disabled={!linkDialog.url.trim()}
              >
                Add link
              </button>
            </>
          }
        >
          <label className="studio-field">
            <span>URL</span>
            <input
              autoFocus
              type="url"
              value={linkDialog.url}
              placeholder="https://example.com"
              onChange={(event) => setLinkDialog({ url: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  applyLink()
                }
              }}
            />
          </label>
          <p className="studio-confirm-copy">
            Links open in the browser and are preserved in DOCX exports. Use mailto:name@example.com for
            email links.
          </p>
        </StudioModal>
      )}

      {confirmDialog && (
        <StudioModal
          title={confirmDialog.title}
          onClose={() => setConfirmDialog(null)}
          footer={
            <>
              <button className="secondary-btn small" onClick={() => setConfirmDialog(null)}>
                Cancel
              </button>
              <button
                className="primary-btn small danger"
                onClick={() => {
                  const action = confirmDialog.action
                  setConfirmDialog(null)
                  void action()
                }}
              >
                {confirmDialog.confirmLabel}
              </button>
            </>
          }
        >
          <p className="studio-confirm-copy">{confirmDialog.message}</p>
        </StudioModal>
      )}

      {shareOpen && (
        <ShareDialog controller={live} kind="docs" onClose={() => setShareOpen(false)} notify={notify} />
      )}
    </div>
  )
}
