import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { app, shell } from 'electron'
import { log } from '../safe-logger'
import {
  DocBlock,
  DocDocument,
  DocOperation,
  DocsState,
  applyDocOperations,
  createDocBlock,
  createDocDocument,
  markdownToDocBlocks,
  sanitizeDocDocument,
} from '../../shared/docs'
import { readDocx, writeDocModel } from './docx-io'

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function safeFilename(value: string): string {
  return String(value || 'Untitled document')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90) || 'Untitled document'
}

class DocsStore {
  private state: DocsState = { documents: [], activeDocumentId: null }
  private loaded = false
  private saveTimer: NodeJS.Timeout | null = null
  onChange: (() => void) | null = null
  onRemoteUpdate: ((document: DocDocument) => void) | null = null

  private getStorageRoot(): string {
    try {
      const root = app?.getPath?.('userData')
      if (root) return root
    } catch {
      /* Running outside Electron (tests) */
    }
    return path.join(os.tmpdir(), 'ariadne-docs')
  }

  getDir(): string {
    const dir = path.join(this.getStorageRoot(), 'studio', 'documents')
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
    return dir
  }

  private getFile(): string {
    return path.join(this.getStorageRoot(), 'studio', 'docs.json')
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
              .map((document: unknown) => sanitizeDocDocument(document))
              .filter((document: DocDocument | null): document is DocDocument => Boolean(document))
          : []
        this.state = {
          documents,
          activeDocumentId:
            documents.find((document: DocDocument) => document.id === raw?.activeDocumentId)?.id ||
            documents[0]?.id ||
            null,
        }
      }
    } catch (error) {
      log.warn('[Docs] Could not read documents:', error)
    }

    if (this.state.documents.length === 0) {
      const welcome = createDocDocument('Welcome to Ariadne Documents', {
        source: 'template',
        blocks: [
          { type: 'title', html: 'Welcome to Ariadne Documents' },
          { type: 'subtitle', html: 'A real editor for real Word files' },
          { type: 'paragraph', html: 'This is a layouted document, not an export endpoint. Edit it here, ask the agent to draft sections, then export a <strong>.docx</strong> that opens in Word, Pages, LibreOffice and Google Docs.' },
          { type: 'heading1', html: 'What you can do' },
          { type: 'bullet', html: '<strong>Write rich text</strong> with headings, bold, italic, links, lists and quotes.' },
          { type: 'bullet', html: '<strong>Insert tables and images</strong>. Everything stays editable and round-trips through DOCX.' },
          { type: 'bullet', html: '<strong>Collaborate live</strong>. Host a session from the toolbar and share the invite with a teammate.' },
          { type: 'bullet', html: '<strong>Let the agent write</strong>. Ask for a report or letter and watch the document update in place.' },
          { type: 'heading2', html: 'A note on layout' },
          { type: 'paragraph', html: 'Page size, margins and typography are preserved when exporting. Import an existing <em>.docx</em> from the document menu to keep working on it.' },
          { type: 'divider', html: '' },
          { type: 'caption', html: 'Tip: press ⌘/Ctrl + Enter to add a new block at the end, or use the + button between blocks.' },
        ],
      })
      this.state = { documents: [welcome], activeDocumentId: welcome.id }
      this.persistNow()
    }
  }

  private persistNow(): void {
    try {
      const file = this.getFile()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = `${file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(this.state, null, 2), 'utf-8')
      fs.renameSync(temp, file)
      for (const document of this.state.documents) {
        try {
          this.writeMirror(document)
        } catch (error) {
          log.warn(`[Docs] Could not write DOCX mirror for ${document.id}:`, error)
        }
      }
    } catch (error) {
      log.error('[Docs] Could not save documents:', error)
    }
  }

  private schedulePersist(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.persistNow()
    }, 260)
    this.saveTimer.unref?.()
  }

  private changed(): void {
    this.schedulePersist()
    try {
      this.onChange?.()
    } catch (error) {
      log.warn('[Docs] Change listener failed:', error)
    }
  }

  private writeMirror(document: DocDocument): string {
    const file = path.join(this.getDir(), `${safeFilename(document.title)}-${document.id.slice(-6)}.docx`)
    writeDocModel(file, document)
    return file
  }

  getState(): DocsState {
    this.ensureLoaded()
    return deepClone(this.state)
  }

  getDocument(documentId?: string): DocDocument | null {
    this.ensureLoaded()
    const id = documentId || this.state.activeDocumentId
    const found = id ? this.state.documents.find((document) => document.id === id) : undefined
    return found ? deepClone(found) : null
  }

  getActiveDocument(): DocDocument | null {
    return this.getDocument()
  }

  createDocument(input: {
    title?: string
    markdown?: string
    blocks?: Array<Partial<DocBlock>>
    source?: DocDocument['source']
  } = {}): DocDocument {
    this.ensureLoaded()
    const title = String(input.title || 'Untitled document').slice(0, 200)
    const blocks =
      input.blocks && input.blocks.length > 0
        ? input.blocks
        : input.markdown
          ? [{ type: 'title', html: title } as Partial<DocBlock>, ...markdownToDocBlocks(input.markdown)]
          : undefined
    const document = createDocDocument(title, { blocks, source: input.source || 'blank' })
    this.state.documents.unshift(document)
    this.state.activeDocumentId = document.id
    this.changed()
    return deepClone(document)
  }

  applyOperations(documentId: string, operations: DocOperation[]): DocDocument | null {
    this.ensureLoaded()
    const index = this.state.documents.findIndex((document) => document.id === documentId)
    if (index === -1) return null
    const next = applyDocOperations(this.state.documents[index], Array.isArray(operations) ? operations : [])
    this.state.documents[index] = next
    this.state.activeDocumentId = next.id
    this.changed()
    return deepClone(next)
  }

  replaceDocument(input: unknown, options: { remote?: boolean } = {}): DocDocument | null {
    this.ensureLoaded()
    const document = sanitizeDocDocument(input)
    if (!document) return null
    const index = this.state.documents.findIndex((entry) => entry.id === document.id)
    if (index === -1) this.state.documents.unshift(document)
    else {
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
        log.warn('[Docs] Remote update listener failed:', error)
      }
    }
    return deepClone(document)
  }

  setActiveDocument(documentId: string): DocsState {
    this.ensureLoaded()
    if (this.state.documents.some((document) => document.id === documentId)) {
      this.state.activeDocumentId = documentId
      this.changed()
    }
    return this.getState()
  }

  deleteDocument(documentId: string): DocsState {
    this.ensureLoaded()
    const target = this.state.documents.find((document) => document.id === documentId)
    if (target) {
      try {
        const mirror = path.join(this.getDir(), `${safeFilename(target.title)}-${target.id.slice(-6)}.docx`)
        if (fs.existsSync(mirror)) fs.unlinkSync(mirror)
      } catch {
        // A locked mirror should not block deletion.
      }
    }
    this.state.documents = this.state.documents.filter((document) => document.id !== documentId)
    if (this.state.documents.length === 0) {
      const fallback = createDocDocument('Untitled document')
      this.state.documents.push(fallback)
      this.state.activeDocumentId = fallback.id
    } else if (!this.state.documents.some((document) => document.id === this.state.activeDocumentId)) {
      this.state.activeDocumentId = this.state.documents[0].id
    }
    this.changed()
    return this.getState()
  }

  duplicateDocument(documentId: string): DocDocument | null {
    this.ensureLoaded()
    const source = this.state.documents.find((document) => document.id === documentId)
    if (!source) return null
    const copy: DocDocument = {
      ...deepClone(source),
      id: `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      title: `${source.title} copy`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      revision: 1,
      originalPath: undefined,
    }
    this.state.documents.unshift(copy)
    this.state.activeDocumentId = copy.id
    this.changed()
    return deepClone(copy)
  }

  importDocx(filePath: string): DocDocument {
    this.ensureLoaded()
    const imported = readDocx(filePath)
    imported.id = `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    imported.title = imported.title || path.basename(filePath, path.extname(filePath))
    imported.originalPath = filePath
    this.state.documents.unshift(imported)
    this.state.activeDocumentId = imported.id
    this.changed()
    return deepClone(imported)
  }

  exportTo(documentId: string, targetPath: string): string {
    this.ensureLoaded()
    const document = this.state.documents.find((entry) => entry.id === documentId)
    if (!document) throw new Error('Document not found')
    if (!/\.docx$/i.test(targetPath)) targetPath = `${targetPath}.docx`
    writeDocModel(targetPath, document)
    return targetPath
  }

  getMirrorPath(documentId: string): string | null {
    this.ensureLoaded()
    const document = this.state.documents.find((entry) => entry.id === documentId)
    if (!document) return null
    return path.join(this.getDir(), `${safeFilename(document.title)}-${document.id.slice(-6)}.docx`)
  }

  async openFolder(): Promise<string> {
    const dir = this.getDir()
    await shell.openPath(dir)
    return dir
  }

  touchDocument(documentId: string): DocDocument | null {
    this.ensureLoaded()
    const document = this.state.documents.find((entry) => entry.id === documentId)
    if (!document) return null
    document.updatedAt = Date.now()
    document.revision += 1
    this.changed()
    return deepClone(document)
  }
}

export const docsStore = new DocsStore()
