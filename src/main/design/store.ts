import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { app } from 'electron'
import { log } from '../safe-logger'
import {
  DesignDocument,
  DesignOperation,
  DesignState,
  applyDesignOperations,
  buildDesignTemplate,
  createDesignDocument,
  htmlToDesign,
  sanitizeDesignDocument,
} from '../../shared/design'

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
      const template = buildDesignTemplate('Ariadne Studio — design at the speed of thought', {
        width: 1440,
        height: 1024,
        kind: 'landing',
      })
      const welcome = createDesignDocument('Northstar — product landing', {
        width: template.width,
        height: template.height,
        nodes: template.nodes,
        background: '#0b0d12',
        source: 'template',
      })
      // Lightweight sample so the canvas is never an empty mystery box.
      const mobile = buildDesignTemplate('A mobile productivity app called Northstar', {
        width: 390,
        height: 844,
        kind: 'mobile',
      })
      const mobileDoc = createDesignDocument('Northstar — mobile app', {
        width: mobile.width,
        height: mobile.height,
        nodes: mobile.nodes,
        background: '#071018',
        source: 'template',
      })
      this.state = { documents: [welcome, mobileDoc], activeDocumentId: welcome.id }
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
    source?: DesignDocument['source']
  } = {}): DesignDocument {
    this.ensureLoaded()
    let document: DesignDocument
    if (input.template === 'html-import') {
      document = createDesignDocument(input.title || 'HTML import')
    } else if (input.template) {
      const built = buildDesignTemplate(input.template, {
        width: Number(input.width) || undefined,
        height: Number(input.height) || undefined,
      })
      document = createDesignDocument(input.title || 'New design', {
        width: built.width,
        height: built.height,
        nodes: built.nodes,
        background: '#0b0d12',
        source: 'template',
      })
    } else {
      document = createDesignDocument(input.title || 'Untitled design', {
        width: input.width,
        height: input.height,
        source: input.source || 'blank',
      })
    }
    this.state.documents.unshift(document)
    this.state.activeDocumentId = document.id
    this.changed()
    return deepClone(document)
  }

  createFromTemplate(prompt: string, title?: string): DesignDocument {
    const built = buildDesignTemplate(prompt)
    const document = createDesignDocument(title || prompt.slice(0, 70) || 'New design', {
      width: built.width,
      height: built.height,
      nodes: built.nodes,
      background: '#0b0d12',
      source: 'template',
    })
    this.ensureLoaded()
    this.state.documents.unshift(document)
    this.state.activeDocumentId = document.id
    this.changed()
    return deepClone(document)
  }

  createFromHtml(html: string, title?: string, options: { width?: number; height?: number; replaceId?: string } = {}): DesignDocument {
    this.ensureLoaded()
    const converted = htmlToDesign(html, {
      width: options.width,
      height: options.height,
      title: title || 'HTML import',
    })
    const document = converted.document
    if (options.replaceId) {
      const index = this.state.documents.findIndex((entry) => entry.id === options.replaceId)
      if (index !== -1) {
        const existing = this.state.documents[index]
        document.id = existing.id
        document.createdAt = existing.createdAt
        document.revision = existing.revision + 1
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
}

export const designStore = new DesignStore()
