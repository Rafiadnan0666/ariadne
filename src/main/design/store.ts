import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { app, BrowserWindow } from 'electron'
import { log } from '../safe-logger'
import {
  DesignDocument,
  DesignNode,
  DesignOperation,
  DesignPage,
  DesignState,
  applyDesignOperations,
  buildDesignTemplate,
  createDesignDocument,
  designExportBounds,
  designNodeIsVisible,
  htmlToDesign,
  sanitizeDesignDocument,
} from '../../shared/design'
import { writePptxFromDesign } from '../docs/pptx-io'

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/**
 * Local-first design document store. Every window receives `onChange` so the
 * canvas, the agent and a live-session guest all see the same document.
 */
class DesignStore {
  private state: DesignState = { documents: [], activeDocumentId: null }
  private loaded = false
  private saveTimer: NodeJS.Timeout | null = null
  onChange: (() => void) | null = null
  onRemoteUpdate: ((document: DesignDocument) => void) | null = null

  private getStorageRoot(): string {
    try {
      const root = app?.getPath?.('userData')
      if (root) return root
    } catch {
      /* Running outside Electron (tests) */
    }
    return path.join(os.tmpdir(), 'ariadne-studio')
  }

  private getDir(): string {
    const dir = path.join(this.getStorageRoot(), 'studio')
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  private getFile(): string {
    return path.join(this.getDir(), 'designs.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    try {
      const file = this.getFile()
      if (fs.existsSync(file)) {
        const raw = JSON.parse(fs.readFileSync(file, 'utf-8'))
        const documents = Array.isArray(raw?.documents)
          ? raw.documents
              .map((document: unknown) => sanitizeDesignDocument(document))
              .filter((document: DesignDocument | null): document is DesignDocument => Boolean(document))
          : []
        this.state = {
          documents,
          activeDocumentId:
            documents.find((document: DesignDocument) => document.id === raw?.activeDocumentId)?.id ||
            documents[0]?.id ||
            null,
        }
      }
    } catch (error) {
      log.warn('[Design] Could not read design store:', error)
    }

    if (this.state.documents.length === 0) {
      const blank = createDesignDocument('Untitled design', { source: 'blank' })
      this.state = { documents: [blank], activeDocumentId: blank.id }
      this.persistNow()
    }
  }

  private persistNow(): void {
    try {
      const file = this.getFile()
      const temp = `${file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(this.state, null, 2), 'utf-8')
      fs.renameSync(temp, file)
    } catch (error) {
      log.error('[Design] Could not save designs:', error)
    }
  }

  private schedulePersist(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.persistNow()
    }, 180)
    // Never hold the process open because of a pending autosave.
    this.saveTimer.unref?.()
  }

  private changed(): void {
    this.schedulePersist()
    try {
      this.onChange?.()
    } catch (error) {
      log.warn('[Design] Change listener failed:', error)
    }
  }

  getState(): DesignState {
    this.ensureLoaded()
    return deepClone(this.state)
  }

  getDocument(documentId?: string): DesignDocument | null {
    this.ensureLoaded()
    const id = documentId || this.state.activeDocumentId
    const found = id ? this.state.documents.find((document) => document.id === id) : undefined
    return found ? deepClone(found) : null
  }

  getActiveDocument(): DesignDocument | null {
    return this.getDocument()
  }

  createDocument(input: {
    title?: string
    width?: number
    height?: number
    template?: string
    nodes?: Array<Partial<DesignNode>>
    background?: string
    source?: DesignDocument['source']
    chatSessionId?: string
    researchSessionId?: string
  } = {}): DesignDocument {
    this.ensureLoaded()
    const linkOptions = {
      chatSessionId: input.chatSessionId,
      researchSessionId: input.researchSessionId,
    }
    let document: DesignDocument
    if (input.template === 'html-import') {
      document = createDesignDocument(input.title || 'HTML import', linkOptions)
    } else if (Array.isArray(input.nodes)) {
      document = createDesignDocument(input.title || 'Untitled design', {
        width: input.width,
        height: input.height,
        nodes: input.nodes,
        background: input.background,
        source: input.source || 'template',
        ...linkOptions,
      })
    } else if (input.template) {
      const built = buildDesignTemplate(input.template, {
        width: Number(input.width) || undefined,
        height: Number(input.height) || undefined,
      })
      document = createDesignDocument(input.title || 'New design', {
        width: built.width,
        height: built.height,
        nodes: built.nodes,
        background: input.background || '#0b0d12',
        source: 'template',
        ...linkOptions,
      })
    } else {
      document = createDesignDocument(input.title || 'Untitled design', {
        width: input.width,
        height: input.height,
        background: input.background,
        source: input.source || 'blank',
        ...linkOptions,
      })
    }
    this.state.documents.unshift(document)
    this.state.activeDocumentId = document.id
    this.changed()
    return deepClone(document)
  }

  createFromTemplate(
    prompt: string,
    title?: string,
    links: { chatSessionId?: string; researchSessionId?: string } = {}
  ): DesignDocument {
    const built = buildDesignTemplate(prompt)
    const document = createDesignDocument(title || prompt.slice(0, 70) || 'New design', {
      width: built.width,
      height: built.height,
      nodes: built.nodes,
      background: '#0b0d12',
      source: 'template',
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    })
    this.ensureLoaded()
    this.state.documents.unshift(document)
    this.state.activeDocumentId = document.id
    this.changed()
    return deepClone(document)
  }

  createFromHtml(
    html: string,
    title?: string,
    options: {
      width?: number
      height?: number
      replaceId?: string
      chatSessionId?: string
      researchSessionId?: string
    } = {}
  ): DesignDocument {
    this.ensureLoaded()
    const converted = htmlToDesign(html, {
      width: options.width,
      height: options.height,
      title: title || 'HTML import',
    })
    const document = converted.document
    document.chatSessionId = options.chatSessionId || undefined
    document.researchSessionId = options.researchSessionId || undefined
    if (options.replaceId) {
      const index = this.state.documents.findIndex((entry) => entry.id === options.replaceId)
      if (index !== -1) {
        const existing = this.state.documents[index]
        document.id = existing.id
        document.createdAt = existing.createdAt
        document.revision = existing.revision + 1
        // A replacement keeps the original session ownership unless the caller
        // explicitly supplied a new link.
        document.chatSessionId = options.chatSessionId || existing.chatSessionId
        document.researchSessionId = options.researchSessionId || existing.researchSessionId
        this.state.documents[index] = document
        this.state.activeDocumentId = document.id
        this.changed()
        return deepClone(document)
      }
    }
    this.state.documents.unshift(document)
    this.state.activeDocumentId = document.id
    this.changed()
    return deepClone(document)
  }

  applyOperations(documentId: string, operations: DesignOperation[]): DesignDocument | null {
    this.ensureLoaded()
    const index = this.state.documents.findIndex((document) => document.id === documentId)
    if (index === -1) return null
    const next = applyDesignOperations(this.state.documents[index], Array.isArray(operations) ? operations : [])
    this.state.documents[index] = next
    this.state.activeDocumentId = next.id
    this.changed()
    return deepClone(next)
  }

  replaceDocument(input: unknown, options: { remote?: boolean } = {}): DesignDocument | null {
    this.ensureLoaded()
    const document = sanitizeDesignDocument(input)
    if (!document) return null
    const index = this.state.documents.findIndex((entry) => entry.id === document.id)
    if (index === -1) {
      this.state.documents.unshift(document)
    } else {
      // A remote snapshot is authoritative for content but must not rewind the
      // local revision counter used to ignore duplicate broadcasts.
      const local = this.state.documents[index]
      document.revision = Math.max(document.revision, local.revision)
      document.chatSessionId = document.chatSessionId || local.chatSessionId
      document.researchSessionId = document.researchSessionId || local.researchSessionId
      this.state.documents[index] = document
    }
    this.state.activeDocumentId = document.id
    this.changed()
    if (options.remote) {
      try {
        this.onRemoteUpdate?.(deepClone(document))
      } catch (error) {
        log.warn('[Design] Remote update listener failed:', error)
      }
    }
    return deepClone(document)
  }

  setActiveDocument(documentId: string): DesignState {
    this.ensureLoaded()
    if (this.state.documents.some((document) => document.id === documentId)) {
      this.state.activeDocumentId = documentId
      this.changed()
    }
    return this.getState()
  }

  /** Attach (or clear with null) chat/research session links on a design. */
  linkSession(
    documentId: string,
    links: { chatSessionId?: string | null; researchSessionId?: string | null }
  ): DesignDocument | null {
    this.ensureLoaded()
    const document = this.state.documents.find((entry) => entry.id === documentId)
    if (!document) return null
    let mutated = false
    if (links.chatSessionId !== undefined) {
      const next = links.chatSessionId ? String(links.chatSessionId).trim().slice(0, 160) || undefined : undefined
      if (document.chatSessionId !== next) {
        if (next) document.chatSessionId = next
        else delete document.chatSessionId
        mutated = true
      }
    }
    if (links.researchSessionId !== undefined) {
      const next = links.researchSessionId
        ? String(links.researchSessionId).trim().slice(0, 160) || undefined
        : undefined
      if (document.researchSessionId !== next) {
        if (next) document.researchSessionId = next
        else delete document.researchSessionId
        mutated = true
      }
    }
    if (!mutated) return deepClone(document)
    document.updatedAt = Date.now()
    this.changed()
    return deepClone(document)
  }

  /** Clear links to a deleted chat session from every design. */
  unlinkChatSession(chatSessionId: string): number {
    this.ensureLoaded()
    let count = 0
    for (const document of this.state.documents) {
      if (document.chatSessionId !== chatSessionId) continue
      delete document.chatSessionId
      count += 1
    }
    if (count > 0) this.changed()
    return count
  }

  /** Clear links to a deleted research session from every design. */
  unlinkResearchSession(researchSessionId: string): number {
    this.ensureLoaded()
    let count = 0
    for (const document of this.state.documents) {
      if (document.researchSessionId !== researchSessionId) continue
      delete document.researchSessionId
      count += 1
    }
    if (count > 0) this.changed()
    return count
  }

  renameDocument(documentId: string, title: string): DesignDocument | null {
    this.ensureLoaded()
    const document = this.state.documents.find((entry) => entry.id === documentId)
    if (!document) return null
    document.title = String(title || 'Untitled design').slice(0, 160)
    document.updatedAt = Date.now()
    document.revision += 1
    this.changed()
    return deepClone(document)
  }

  deleteDocument(documentId: string): DesignState {
    this.ensureLoaded()
    this.state.documents = this.state.documents.filter((document) => document.id !== documentId)
    if (this.state.documents.length === 0) {
      const fallback = createDesignDocument('Untitled design')
      this.state.documents.push(fallback)
      this.state.activeDocumentId = fallback.id
    } else if (!this.state.documents.some((document) => document.id === this.state.activeDocumentId)) {
      this.state.activeDocumentId = this.state.documents[0].id
    }
    this.changed()
    return this.getState()
  }

  duplicateDocument(documentId: string): DesignDocument | null {
    this.ensureLoaded()
    const source = this.state.documents.find((document) => document.id === documentId)
    if (!source) return null
    const copy: DesignDocument = {
      ...deepClone(source),
      id: `design-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      title: `${source.title} copy`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      revision: 1,
    }
    this.state.documents.unshift(copy)
    this.state.activeDocumentId = copy.id
    this.changed()
    return deepClone(copy)
  }

  /** Export a design document to PNG, JPG or PDF via an offscreen renderer. */
  async exportDesign(
    documentId: string,
    format: 'png' | 'jpg' | 'pdf' = 'png',
    options: { scale?: number; pageId?: string; selectedFrameIds?: string[] } = {}
  ): Promise<{ path: string; paths?: string[]; format: 'png' | 'jpg' | 'pdf'; title: string }> {
    const document = this.getDocument(documentId)
    if (!document) throw new Error(`Design document ${documentId} not found`)

    const page = options.pageId
      ? document.pages.find((p) => p.id === options.pageId)
      : document.pages.find((p) => p.id === document.activePageId) || document.pages[0]
    if (!page) throw new Error('No page to export')

    if (options.selectedFrameIds && options.selectedFrameIds.length > 1) {
      const paths: string[] = []
      let firstResult: Awaited<ReturnType<DesignStore['exportDesign']>> | null = null
      for (const id of options.selectedFrameIds) {
        const result = await this.exportDesign(documentId, format, {
          ...options,
          selectedFrameIds: [id],
        })
        if (!firstResult) firstResult = result
        paths.push(result.path)
      }
      if (!firstResult) throw new Error('No frames selected for export')
      return { ...firstResult, paths }
    }

    const downloads = app.getPath('downloads')
    // Precompute node map for O(1) lookups
    const nodeMap = new Map(page.nodes.map((n) => [n.id, n]))
    const selectedFrame = options.selectedFrameIds?.length === 1
      ? nodeMap.get(options.selectedFrameIds[0])
      : undefined
    if (options.selectedFrameIds?.length === 1 && (!selectedFrame || selectedFrame.type !== 'frame')) {
      throw new Error(`Selected frame ${options.selectedFrameIds[0]} was not found on the active page`)
    }
    const frameSuffix = selectedFrame
      ? `-${selectedFrame.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'frame'}`
      : ''
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const baseName = `${document.title.replace(/[^a-z0-9]+/gi, '-').slice(0, 80)}${frameSuffix}-${uniqueSuffix}`
    const ext = format === 'pdf' ? 'pdf' : format
    const filePath = path.join(downloads, `${baseName}.${ext}`)

    const scale = Math.max(1, Math.min(4, Number(options.scale) || 2))
    let bounds: { x: number; y: number; width: number; height: number }
    let exportPage = page
    if (options.selectedFrameIds && options.selectedFrameIds.length > 0) {
      bounds = designExportBounds(page, options.selectedFrameIds)
      const selectedFrames = options.selectedFrameIds.map((id) => {
        const frame = nodeMap.get(id)
        if (!frame || frame.type !== 'frame') throw new Error(`Selected frame ${id} was not found on the active page`)
        return frame
      })
      const includedIds = new Set<string>()
      const addSubtree = (nodeId: string) => {
        const node = nodeMap.get(nodeId)
        if (!node || includedIds.has(node.id)) return
        includedIds.add(node.id)
        for (const child of page.nodes.filter((entry) => entry.parentId === node.id)) addSubtree(child.id)
      }
      for (const frame of selectedFrames) {
        addSubtree(frame.id)
        let parentId = frame.parentId
        const seen = new Set<string>()
        while (parentId && !seen.has(parentId)) {
          seen.add(parentId)
          const parent = nodeMap.get(parentId)
          if (!parent) break
          if (parent.type === 'frame') includedIds.add(parent.id)
          parentId = parent.parentId
        }
      }
      const filteredNodes = page.nodes.filter((n) => includedIds.has(n.id))
      exportPage = { ...page, nodes: filteredNodes }
    } else {
      bounds = designExportBounds(page)
    }

    const widthPx = Math.max(1, Math.round(bounds.width * scale))
    const heightPx = Math.max(1, Math.round(bounds.height * scale))
    const html = buildDesignExportHtml(exportPage, scale, bounds)
    const tempPath = path.join(this.getDir(), `export-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.html`)
    fs.writeFileSync(tempPath, html, 'utf-8')

    const win = new BrowserWindow({
      show: false,
      width: widthPx,
      height: heightPx,
      useContentSize: true,
      transparent: true,
      backgroundColor: '#00000000',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        offscreen: true,
      },
    })

    try {
      await win.loadFile(tempPath)
      // Wait for images to load
      await win.webContents.executeJavaScript(`
        new Promise((resolve) => {
          const images = Array.from(document.images);
          if (images.length === 0) return resolve();
          Promise.all(images.map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; }))).then(resolve);
        })
      `)

      if (format === 'pdf') {
        // Electron printToPDF pageSize is in inches (CSS 96px/in).
        const pdf = await win.webContents.printToPDF({
          printBackground: true,
          pageSize: {
            width: Math.max(1, bounds.width / 96),
            height: Math.max(1, bounds.height / 96),
          },
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
          generateTaggedPDF: false,
        })
        fs.writeFileSync(filePath, pdf)
      } else {
        const image = await win.webContents.capturePage({ x: 0, y: 0, width: widthPx, height: heightPx })
        const buffer = format === 'jpg' ? image.toJPEG(90) : image.toPNG()
        fs.writeFileSync(filePath, buffer)
      }
      return { path: filePath, format, title: document.title }
    } finally {
      if (!win.isDestroyed()) win.destroy()
      try {
        fs.unlinkSync(tempPath)
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  /** Export a design document to PPTX via the OOXML writer. */
  async exportPptx(documentId: string): Promise<{ path: string; format: 'pptx'; title: string }> {
    const document = this.getDocument(documentId)
    if (!document) throw new Error(`Design document ${documentId} not found`)

    const downloads = app.getPath('downloads')
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const baseName = `${document.title.replace(/[^a-z0-9]+/gi, '-').slice(0, 80)}-${uniqueSuffix}`
    const filePath = path.join(downloads, `${baseName}.pptx`)

    writePptxFromDesign(filePath, document)
    return { path: filePath, format: 'pptx', title: document.title }
  }
}

function safeCssValue(value: string | undefined, fallback: string): string {
  const cleaned = String(value ?? '').replace(/[;"'<>\\]/g, '').trim()
  return cleaned || fallback
}

function safeImageSrc(src: string | undefined): string {
  const raw = String(src ?? '').trim()
  if (/^(https?:\/\/|data:image\/)/i.test(raw)) return escapeHtml(raw)
  return ''
}

/** Build a self-contained HTML page that renders a design page for export. */
function buildDesignExportHtml(
  page: DesignPage,
  scale: number,
  bounds: { x: number; y: number; width: number; height: number }
): string {
  const nodeMap = new Map(page.nodes.map((n) => [n.id, n]))
  const layersHtml = page.nodes
    .filter((node) => designNodeIsVisible(node, page))
    .map((node) => `<div class="node-wrap" style="${nodeToCss(node, nodeMap, bounds)}">${nodeContent(node)}</div>`)
    .join('')

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${bounds.width * scale}px; height: ${bounds.height * scale}px; overflow: hidden; background: transparent; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
  .design-export { position: relative; width: ${bounds.width}px; height: ${bounds.height}px; transform: scale(${scale}); transform-origin: top left; background: transparent; }
  .node-wrap { position: absolute; box-sizing: border-box; }
  .node { position: absolute; inset: 0; width: 100%; height: 100%; box-sizing: border-box; }
  .node-text { white-space: pre-wrap; word-break: break-word; overflow: hidden; }
  .node-image { width: 100%; height: 100%; display: block; }
  @page { size: ${bounds.width}px ${bounds.height}px; margin: 0; }
  @media print {
    html, body { width: ${bounds.width}px; height: ${bounds.height}px; }
    .design-export { transform: none; }
  }
</style>
</head>
<body>
<div class="design-export">${layersHtml}</div>
</body>
</html>`
}

function strokeCss(node: DesignNode): string {
  const style = node.strokeStyle === 'dashed' ? 'dashed' : node.strokeStyle === 'dotted' ? 'dotted' : 'solid'
  return `${node.strokeWidth}px ${style} ${safeCssValue(node.stroke, 'transparent')}`
}

function clipCssForNode(node: DesignNode, nodeMap: Map<string, DesignNode>): string {
  let parentId = node.parentId
  const guard = new Set<string>()
  let clip: { x: number; y: number; width: number; height: number; radius: number } | null = null
  while (parentId && !guard.has(parentId)) {
    guard.add(parentId)
    const parent = nodeMap.get(parentId)
    if (!parent) break
    if (parent.type === 'frame' && parent.clipContent !== false) {
      if (!clip) {
        clip = { x: parent.x, y: parent.y, width: parent.width, height: parent.height, radius: Math.max(0, parent.radius) }
      } else {
        const x = Math.max(clip.x, parent.x)
        const y = Math.max(clip.y, parent.y)
        const right = Math.min(clip.x + clip.width, parent.x + parent.width)
        const bottom = Math.min(clip.y + clip.height, parent.y + parent.height)
        clip = {
          x,
          y,
          width: Math.max(1, right - x),
          height: Math.max(1, bottom - y),
          radius: Math.min(clip.radius, Math.max(0, parent.radius)),
        }
      }
    }
    parentId = parent.parentId
  }
  if (!clip) return ''
  const top = Math.max(0, clip.y - node.y)
  const left = Math.max(0, clip.x - node.x)
  const right = Math.max(0, node.x + node.width - (clip.x + clip.width))
  const bottom = Math.max(0, node.y + node.height - (clip.y + clip.height))
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${clip.radius}px)`
}

function nodeToCss(
  node: DesignNode,
  nodeMap: Map<string, DesignNode>,
  origin: { x: number; y: number } = { x: 0, y: 0 }
): string {
  const parts = [
    `left: ${node.x - origin.x}px`,
    `top: ${node.y - origin.y}px`,
    `width: ${node.width}px`,
    `height: ${node.height}px`,
  ]
  if (node.rotation) parts.push(`transform: rotate(${node.rotation}deg)`, 'transform-origin: center center')
  if (node.opacity < 1) parts.push(`opacity: ${node.opacity}`)
  if (node.shadow) {
    parts.push(
      `box-shadow: ${node.shadow.x}px ${node.shadow.y}px ${node.shadow.blur}px ${node.shadow.spread}px ${safeCssValue(node.shadow.color, 'rgba(0,0,0,0.3)')}`
    )
  }
  if (node.radius > 0) parts.push(`border-radius: ${node.radius}px`)
  if (node.blur && node.blur > 0) parts.push(`filter: blur(${Math.min(200, node.blur)}px)`)
  if (node.backdropBlur && node.backdropBlur > 0) {
    parts.push(
      `-webkit-backdrop-filter: blur(${Math.min(100, node.backdropBlur)}px)`,
      `backdrop-filter: blur(${Math.min(100, node.backdropBlur)}px)`
    )
  }
  if (nodeMap) {
    const clip = clipCssForNode(node, nodeMap)
    if (clip) parts.push(`clip-path: ${clip}`)
  }
  return parts.join('; ')
}

function nodeContent(node: DesignNode): string {
  const border =
    node.stroke && node.stroke !== 'transparent' && node.strokeWidth > 0
      ? `border: ${strokeCss(node)};`
      : ''
  const radius = node.radius > 0 ? `border-radius: ${node.radius}px;` : ''
  switch (node.type) {
    case 'rect':
    case 'frame': {
      const bg = node.fill && node.fill !== 'transparent' ? `background: ${safeCssValue(node.fill, 'transparent')};` : ''
      return bg || border ? `<div class="node" style="${bg} ${border} ${radius}"></div>` : ''
    }
    case 'ellipse': {
      const bg = `background: ${safeCssValue(node.fill && node.fill !== 'transparent' ? node.fill : '#7aa2f7', '#7aa2f7')};`
      return `<div class="node" style="${bg} border-radius: 50%; ${border}"></div>`
    }
    case 'line':
      return `<div class="node" style="height: ${Math.max(1, node.strokeWidth || 1)}px; background: ${safeCssValue(node.stroke && node.stroke !== 'transparent' ? node.stroke : '#7aa2f7', '#7aa2f7')};"></div>`
    case 'text': {
      const bg = node.fill && node.fill !== 'transparent' ? `background: ${safeCssValue(node.fill, 'transparent')};` : ''
      const textStyle = [
        bg,
        border,
        radius,
        `font-size: ${node.fontSize ?? 14}px`,
        `font-weight: ${node.fontWeight ?? 400}`,
        `line-height: ${node.lineHeight ?? 1.4}`,
        `letter-spacing: ${node.letterSpacing ?? 0}px`,
        `text-align: ${node.textAlign ?? 'left'}`,
        `color: ${safeCssValue(node.color, '#ffffff')}`,
        node.fontFamily ? `font-family: ${safeCssValue(node.fontFamily, 'sans-serif')}` : '',
      ]
        .filter(Boolean)
        .join('; ')
      return `<div class="node node-text" style="${textStyle}">${escapeHtml(node.text || '')}</div>`
    }
    case 'image': {
      const src = safeImageSrc(node.src)
      return src
        ? `<img class="node node-image" src="${src}" alt="" style="object-fit: ${node.objectFit ?? 'cover'}; ${radius}">`
        : ''
    }
    default:
      return ''
  }
}

function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export const designStore = new DesignStore()
