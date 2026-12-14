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
  DocDocument,
  DocOperation,
  DocsState,
  DocTableBlock,
} from '../../../shared/docs'
import {
  DOC_MARGINS,
  DOC_PAGE_SIZES,
  docOutline,
  docWordCount,
  escapeDocHtml,
  htmlToPlainText,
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

interface EditableProps {
  block: DocBlock
  className: string
  placeholder: string
  focus?: FocusTarget
  onFocus: (block: DocBlock, element: HTMLDivElement) => void
  onBlur: () => void
  onChange: (block: DocBlock, html: string) => void
  onSplit: (block: DocBlock, before: string, after: string) => void
  onMerge: (block: DocBlock) => void
}

const Editable: React.FC<EditableProps> = ({
  block,
  className,
  placeholder,
  focus,
  onFocus,
  onBlur,
  onChange,
  onSplit,
  onMerge,
}) => {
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
        if (ref.current) onChange(block, ref.current.innerHTML)
        onBlur()
      }}
      onInput={() => {
        if (ref.current) onChange(block, ref.current.innerHTML)
      }}
      onKeyDown={(event) => {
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
        event.stopPropagation()
      }}
    />
  )
}

interface TableCellProps {
  value: string
  placeholder: string
  onChange: (value: string) => void
}

const TableCell: React.FC<TableCellProps> = ({ value, placeholder, onChange }) => {
  const ref = useRef<HTMLDivElement | null>(null)
  const focusedRef = useRef(false)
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
        onChange(ref.current?.textContent || '')
      }}
      onInput={() => onChange(ref.current?.textContent || '')}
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
        event.stopPropagation()
      }}
    />
  )
}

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
  const [zoom, setZoom] = useState(0.9)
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

  docRef.current = doc
  selectedRef.current = selectedId
  historyRef.current = history
  futureRef.current = future

  const applyState = useCallback((next: DocsState) => {
    setState(next)
    const id = next.activeDocumentId
    const target = next.documents.find((entry) => entry.id === id) || next.documents[0] || null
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
  const words = doc ? docWordCount(doc) : 0
  const outline = doc ? docOutline(doc) : []
  const selectedBlock = doc && selectedId ? doc.blocks.find((block) => block.id === selectedId) || null : null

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
          title: titleBlock?.type === 'title' ? htmlToPlainText(html).slice(0, 200) || current.title : current.title,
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

  const splitBlock = useCallback(
    async (block: DocBlock, before: string, after: string) => {
      const current = docRef.current
      if (!current) return
      const index = current.blocks.findIndex((entry) => entry.id === block.id)
      if (index === -1) return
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
    [applyOps, requestFocus]
  )

  const mergeBlock = useCallback(
    async (block: DocBlock) => {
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
        const next = await applyOps([{ op: 'delete', id: block.id }])
        if (next) requestFocus(previous.id, 'end')
      }
    },
    [applyOps, requestFocus]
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
      if (found) setDoc(found)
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

  const createDocument = useCallback(async () => {
    try {
      await flushTyping()
      setBusy('create')
      const created = await window.electronAPI.docs.create({ title: 'Untitled document' })
      if (created) {
        setDoc(created)
        setSelectedId(null)
        setTimeout(() => requestFocus(created.blocks[0]?.id || '', 'end'), 80)
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [flushTyping, notify, requestFocus])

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
    async (id: string, title: string) => {
      if (!window.confirm(`Delete the document "${title}"? This cannot be undone.`)) return
      try {
        await window.electronAPI.docs.delete(id)
        notify('Document deleted', 'info')
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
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
    const title = titleDraft.trim()
    if (!current || !title || title === current.title) return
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

  const insertImage = useCallback(async () => {
    const src = window.prompt('Image URL (https://… or a data URL)')
    if (src === null) return
    await insertBlock('image', undefined, {
      image: { src: src.trim(), alt: '', width: 640, height: 360, caption: '' },
    })
  }, [insertBlock])

  const setImageSource = useCallback(
    async (block: DocBlock) => {
      const src = window.prompt('Image URL', block.image?.src || '')
      if (src === null) return
      commitPatch(block.id, {
        image: { ...(block.image || { alt: '', width: 640, height: 360, caption: '' }), src: src.trim() },
      })
    },
    [commitPatch]
  )

  const convertBlock = useCallback(
    async (type: DocBlockType) => {
      const block = selectedRef.current ? docRef.current?.blocks.find((entry) => entry.id === selectedRef.current) : null
      if (!block) {
        notify('Place the cursor in a block first.', 'warning')
        return
      }
      await flushTyping()
      await applyOps([{ op: 'update', id: block.id, patch: { type } }])
    },
    [applyOps, flushTyping, notify]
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
      notify('Select some text in the document first.', 'warning')
      return
    }
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed) {
      notify('Select the text you want to turn into a link.', 'warning')
      return
    }
    const url = window.prompt('Link URL (https://…)')
    if (!url) return
    runInline('createLink', url)
  }, [notify, runInline])

  const addInlineCode = useCallback(() => {
    const current = activeEditorRef.current
    if (!current) return
    current.element.focus()
    const selection = window.getSelection()
    const text = selection?.toString() || ''
    document.execCommand('insertHTML', false, `<code>${escapeDocHtml(text)}</code>`)
    handleEdit(current.block, current.element.innerHTML)
  }, [handleEdit])

  const generateDocument = useCallback(async () => {
    const cleanPrompt = prompt.trim()
    if (!cleanPrompt) {
      notify('Describe the document you want Ariadne to write.', 'warning')
      return
    }
    try {
      await flushTyping()
      setBusy('ai')
      const result = await window.electronAPI.docs.generate(cleanPrompt, {
        title: cleanPrompt.split(/[.\n]/)[0].slice(0, 80),
      })
      if (result.document) setDoc(result.document)
      notify(
        result.engine === 'ai'
          ? 'Ariadne drafted a new document.'
          : result.note || 'A structured local draft was created.',
        result.engine === 'ai' ? 'success' : 'info'
      )
      setSelectedId(null)
      setInspectorTab('document')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [prompt, flushTyping, notify])

  useEffect(() => {
    if (!active || !liveInvite || autoJoinRef.current === liveInvite) return
    autoJoinRef.current = liveInvite
    void live.join(`ariadne://live?${liveInvite}`)
  }, [active, liveInvite, live])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      const meta = event.ctrlKey || event.metaKey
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
        setSelectedId(null)
        if (target instanceof HTMLElement) target.blur()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, flushTyping, undo, redo])

  // A document switch is a safe moment to flush pending typing.
  useEffect(() => {
    return () => {
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current)
    }
  }, [])

  const wordLabel = words === 1 ? '1 word' : `${words.toLocaleString()} words`
  const savedLabel = saving ? 'Saving…' : savedAt ? 'Saved' : 'Autosave on'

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
          <button className="studio-tool" onClick={() => void undo()} disabled={history.length === 0} title="Undo">
            <Icon name="back" size={14} />
          </button>
          <button className="studio-tool" onClick={() => void redo()} disabled={future.length === 0} title="Redo">
            <Icon name="forward" size={14} />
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
            <Icon name="layout" size={13} />
          </button>
          <button className="docs-format-btn" onMouseDown={(event) => event.preventDefault()} onClick={() => void insertImage()} title="Insert image">
            <Icon name="external" size={13} />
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
          <span className="studio-title-label">{doc?.title || 'Untitled document'}</span>
          <span className="studio-title-meta">
            {wordLabel} · {savedLabel}
          </span>
        </div>

        <div className="studio-toolbar-group">
          <button className="studio-tool" onClick={() => void importDocument()} title="Import a .docx file" disabled={busy === 'import'}>
            <Icon name="download" size={15} />
          </button>
          <button className="studio-tool" onClick={() => void exportDocument()} title="Export as .docx" disabled={busy === 'export' || !doc}>
            <Icon name="external" size={15} />
          </button>
          <button
            className={`studio-tool ${live.session ? 'live' : ''}`}
            onClick={() => setShareOpen(true)}
            title="Share or join a live session"
          >
            <Icon name="globe" size={15} />
          </button>
          <button className="studio-tool" onClick={() => setInspectorTab('ai')} title="Write with AI">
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
                <button className="icon-btn" onClick={() => void createDocument()} title="New document" disabled={busy === 'create'}>
                  <Icon name="plus" size={13} />
                </button>
              </div>
              <div className="studio-doc-list">
                {(state?.documents || []).map((entry) => (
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
                      <strong>{entry.title}</strong>
                      <small>
                        {entry.blocks.length} blocks · {docWordCount(entry).toLocaleString()} words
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
                ))}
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
          <div className="docs-scroll">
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
              >
                {doc.blocks.map((block, index) => {
                  const isSelected = selectedId === block.id
                  const focus = focusTarget?.id === block.id ? focusTarget : undefined
                  const numberIndex =
                    block.type === 'number'
                      ? doc.blocks
                          .slice(0, index + 1)
                          .reverse()
                          .findIndex((entry) => entry.type !== 'number')
                      : 0
                  const className = `doc-block doc-block-${block.type} ${isSelected ? 'is-selected' : ''} doc-align-${block.align}`

                  if (block.type === 'divider') {
                    return (
                      <div
                        key={block.id}
                        id={`doc-block-${block.id}`}
                        className={className}
                        onClick={() => setSelectedId(block.id)}
                        role="separator"
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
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
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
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
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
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
                                          updateTable(block, { ...table, rows })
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
                          </div>
                        )}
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
                      >
                        <span className="doc-insert-handle" onClick={(event) => {
                          event.stopPropagation()
                          void insertBlock('paragraph', index + 1)
                        }}>+</span>
                        {image.src ? (
                          <img
                            className="doc-image"
                            src={image.src}
                            alt={image.alt}
                            style={{ width: Math.min(image.width || 640, pageSize.width - margin * 2) }}
                            draggable={false}
                          />
                        ) : (
                          <button
                            className="doc-image-empty"
                            onClick={(event) => {
                              event.stopPropagation()
                              void setImageSource(block)
                            }}
                          >
                            <Icon name="layout" size={18} />
                            Add an image URL
                          </button>
                        )}
                        <input
                          className="doc-image-caption"
                          value={image.caption}
                          placeholder="Add a caption"
                          onChange={(event) =>
                            commitPatch(block.id, { image: { ...image, caption: event.target.value } })
                          }
                        />
                        {isSelected && (
                          <div className="doc-block-tools">
                            <button onMouseDown={(event) => event.preventDefault()} onClick={() => void setImageSource(block)}>
                              Set image URL
                            </button>
                            <button
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => {
                                const alt = window.prompt('Alt text for accessibility', image.alt)
                                if (alt !== null) commitPatch(block.id, { image: { ...image, alt } })
                              }}
                            >
                              Alt text
                            </button>
                          </div>
                        )}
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
                      onBlur={() => {
                        activeEditorRef.current = null
                        void flushTyping()
                      }}
                      onChange={handleEdit}
                      onSplit={(entry, before, after) => void splitBlock(entry, before, after)}
                      onMerge={(entry) => void mergeBlock(entry)}
                    />
                  )

                  return (
                    <div
                      key={block.id}
                      id={`doc-block-${block.id}`}
                      className={className}
                      onClick={() => setSelectedId(block.id)}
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
                      {block.type === 'bullet' && <span className="doc-list-marker">•</span>}
                      {block.type === 'number' && <span className="doc-list-marker">{numberIndex + 1}.</span>}
                      {content}
                    </div>
                  )
                })}

                <button
                  className="docs-add-block"
                  onClick={() => void insertBlock('paragraph', doc.blocks.length)}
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
            <span>{doc ? `${doc.blocks.length} blocks` : 'No document'}</span>
            <span>{wordLabel}</span>
            <span className="studio-status-spacer" />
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
                <div className="studio-segmented">
                  <button onClick={() => setZoom((value) => Math.max(0.5, Math.round((value - 0.1) * 10) / 10))}>
                    −
                  </button>
                  <button onClick={() => setZoom(0.9)}>{Math.round(zoom * 100)}%</button>
                  <button onClick={() => setZoom((value) => Math.min(1.6, Math.round((value + 0.1) * 10) / 10))}>
                    +
                  </button>
                </div>

                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Export</span>
                  <small>Word compatible</small>
                </div>
                <button className="primary-btn small studio-wide-btn" onClick={() => void exportDocument()} disabled={!doc || busy === 'export'}>
                  <Icon name="download" size={13} /> {busy === 'export' ? 'Exporting…' : 'Export .docx'}
                </button>
                <button className="secondary-btn small studio-wide-btn" onClick={() => void importDocument()} disabled={busy === 'import'}>
                  <Icon name="folder" size={13} /> Import a Word file
                </button>
                <p className="studio-hint">
                  Every edit also updates an automatic <code>.docx</code> mirror in the Ariadne documents folder.
                  Export writes a fresh copy wherever you choose.
                </p>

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
                    <strong>Write a document</strong>
                    <span>Ariadne drafts finished prose you can edit.</span>
                  </div>
                </div>
                <div className="docs-quick-prompts">
                  {QUICK_PROMPTS.map((entry) => (
                    <button key={entry} onClick={() => setPrompt(entry)} title={entry}>
                      {entry.split(' ').slice(0, 4).join(' ')}
                    </button>
                  ))}
                </div>
                <label className="studio-field">
                  <span>Prompt</span>
                  <textarea
                    rows={6}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder="Write a 1200-word report on…"
                  />
                </label>
                <button className="primary-btn small studio-wide-btn" onClick={() => void generateDocument()} disabled={busy === 'ai'}>
                  <Icon name="sparkle" size={13} /> {busy === 'ai' ? 'Writing…' : 'Draft a new document'}
                </button>
                <p className="studio-hint">
                  The draft arrives as real blocks with headings, lists and tables where they help. With no model
                  configured, a structured local draft is created instead.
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

      {shareOpen && (
        <ShareDialog controller={live} kind="docs" onClose={() => setShareOpen(false)} notify={notify} />
      )}
    </div>
  )
}
