import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { app } from 'electron'
import { log } from '../safe-logger'
import { cleanSessionId, cleanSessionIds } from '../../shared/sessions'

export type ChatLinkKind = 'research' | 'design' | 'docs'

export interface ChatReference {
  id: string
  title: string
  url?: string
  addedAt: number
}

export interface ChatSession {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: Array<Record<string, unknown>>
  modelId?: string
  agentMode?: boolean
  researchSessionIds: string[]
  designDocumentIds: string[]
  docDocumentIds: string[]
  references: ChatReference[]
  [key: string]: unknown
}

export interface ChatSessionListEntry {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  preview: string
  researchSessionIds: string[]
  designDocumentIds: string[]
  docDocumentIds: string[]
  references: ChatReference[]
}

interface ChatStoreState {
  sessions: ChatSession[]
  activeSessionId: string | null
}

function normalizeReferences(value: unknown): ChatReference[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const references: ChatReference[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Partial<ChatReference>
    const title = String(raw.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 240)
    const url = typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url.trim()) ? raw.url.trim().slice(0, 2000) : undefined
    if (!title && !url) continue
    const id = String(raw.id ?? '').trim().slice(0, 160) || url || title.toLowerCase()
    const key = `${url || ''}|${title.toLowerCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    references.push({
      id,
      title: title || url || 'Untitled source',
      url,
      addedAt: Number(raw.addedAt) || Date.now(),
    })
    if (references.length >= 200) break
  }
  return references
}

class ChatSessionStore {
  private state: ChatStoreState = { sessions: [], activeSessionId: null }
  private loaded = false

  private getRoot(): string {
    try {
      const root = app?.getPath?.('userData')
      if (root) return root
    } catch {
      // Unit tests may run without Electron.
    }
    return path.join(os.tmpdir(), 'ariadne-browser')
  }

  private getFile(): string {
    return path.join(this.getRoot(), 'ai', 'chat-sessions.json')
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    const file = this.getFile()
    if (!fs.existsSync(file)) return

    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (!parsed || typeof parsed !== 'object') throw new Error('Invalid chat-session store format')
      const source = parsed as Partial<ChatStoreState>
      const sessions = Array.isArray(source.sessions)
        ? source.sessions
            .filter((session): session is ChatSession =>
              Boolean(session && typeof session.id === 'string' && Array.isArray(session.messages))
            )
            .map((session) => ({
              ...session,
              researchSessionIds: cleanSessionIds(session.researchSessionIds),
              designDocumentIds: cleanSessionIds(session.designDocumentIds),
              docDocumentIds: cleanSessionIds(session.docDocumentIds),
              references: normalizeReferences(session.references),
            }))
        : []
      this.state = {
        sessions,
        activeSessionId: sessions.some((session) => session.id === source.activeSessionId)
          ? source.activeSessionId || null
          : null,
      }
    } catch (error) {
      log.error('[AI] Could not read chat-session store:', error)
    }
  }

  private persist(): void {
    const file = this.getFile()
    const directory = path.dirname(file)
    const temporaryFile = `${file}.${randomUUID()}.tmp`
    try {
      fs.mkdirSync(directory, { recursive: true })
      fs.writeFileSync(temporaryFile, JSON.stringify(this.state), 'utf8')
      fs.renameSync(temporaryFile, file)
    } catch (error) {
      try {
        if (fs.existsSync(temporaryFile)) fs.unlinkSync(temporaryFile)
      } catch (cleanupError) {
        log.warn('[AI] Could not clean up temporary chat-session file:', cleanupError)
      }
      throw error
    }
  }

  list(): ChatSessionListEntry[] {
    this.ensureLoaded()
    return [...this.state.sessions]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((session) => {
        const lastMessage = [...session.messages].reverse().find(
          (message) => typeof message.content === 'string' && message.role !== 'system'
        )
        return {
          id: session.id,
          title: session.title,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          messageCount: session.messages.length,
          preview: typeof lastMessage?.content === 'string' ? lastMessage.content.slice(0, 120) : '',
          researchSessionIds: cleanSessionIds(session.researchSessionIds),
          designDocumentIds: cleanSessionIds(session.designDocumentIds),
          docDocumentIds: cleanSessionIds(session.docDocumentIds),
          references: normalizeReferences(session.references),
        }
      })
  }

  getState(): ChatStoreState {
    this.ensureLoaded()
    return {
      sessions: [...this.state.sessions].sort((a, b) => b.updatedAt - a.updatedAt),
      activeSessionId: this.state.activeSessionId,
    }
  }

  get(sessionId: string): ChatSession | null {
    this.ensureLoaded()
    return this.state.sessions.find((session) => session.id === sessionId) || null
  }

  create(input: Partial<ChatSession>): ChatSession {
    this.ensureLoaded()
    const now = Date.now()
    const session: ChatSession = {
      ...input,
      id: randomUUID(),
      title: this.normalizeTitle(input.title),
      createdAt: now,
      updatedAt: now,
      messages: Array.isArray(input.messages) ? input.messages : [],
      researchSessionIds: cleanSessionIds(input.researchSessionIds),
      designDocumentIds: cleanSessionIds(input.designDocumentIds),
      docDocumentIds: cleanSessionIds(input.docDocumentIds),
      references: normalizeReferences(input.references),
    }
    this.state.sessions.push(session)
    this.state.activeSessionId = session.id
    this.persist()
    return session
  }

  save(input: Partial<ChatSession>): ChatSession {
    this.ensureLoaded()
    const id = typeof input.id === 'string' ? input.id : ''
    const existing = this.state.sessions.find((session) => session.id === id)
    if (!existing) return this.create(input)

    const updated: ChatSession = {
      ...existing,
      ...input,
      id,
      title: this.normalizeTitle(input.title || existing.title),
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
      messages: Array.isArray(input.messages) ? input.messages : existing.messages,
      researchSessionIds:
        input.researchSessionIds !== undefined
          ? cleanSessionIds(input.researchSessionIds)
          : cleanSessionIds(existing.researchSessionIds),
      designDocumentIds:
        input.designDocumentIds !== undefined
          ? cleanSessionIds(input.designDocumentIds)
          : cleanSessionIds(existing.designDocumentIds),
      docDocumentIds:
        input.docDocumentIds !== undefined
          ? cleanSessionIds(input.docDocumentIds)
          : cleanSessionIds(existing.docDocumentIds),
      references:
        input.references !== undefined ? normalizeReferences(input.references) : normalizeReferences(existing.references),
    }
    this.state.sessions = this.state.sessions.map((session) => (session.id === id ? updated : session))
    this.state.activeSessionId = id
    this.persist()
    return updated
  }

  delete(sessionId: string): boolean {
    this.ensureLoaded()
    const count = this.state.sessions.length
    this.state.sessions = this.state.sessions.filter((session) => session.id !== sessionId)
    if (this.state.sessions.length === count) return false
    if (this.state.activeSessionId === sessionId) {
      this.state.activeSessionId = this.state.sessions[0]?.id || null
    }
    this.persist()
    return true
  }

  setActive(sessionId: string | null): ChatStoreState {
    this.ensureLoaded()
    if (sessionId !== null && !this.state.sessions.some((session) => session.id === sessionId)) {
      throw new Error(`Chat session ${sessionId} not found`)
    }
    this.state.activeSessionId = sessionId
    this.persist()
    return this.getState()
  }

  rename(sessionId: string, title: string): ChatSession {
    this.ensureLoaded()
    const session = this.state.sessions.find((entry) => entry.id === sessionId)
    if (!session) throw new Error(`Chat session ${sessionId} not found`)
    session.title = this.normalizeTitle(title)
    session.updatedAt = Date.now()
    this.persist()
    return session
  }

  /** Attach a research session, design or document to a chat session. */
  linkArtifact(chatSessionId: string, kind: ChatLinkKind, artifactId: string): ChatSession | null {
    this.ensureLoaded()
    const chatId = cleanSessionId(chatSessionId)
    const targetId = cleanSessionId(artifactId)
    if (!chatId || !targetId) return null
    const session = this.state.sessions.find((entry) => entry.id === chatId)
    if (!session) return null
    const field = kind === 'research' ? 'researchSessionIds' : kind === 'design' ? 'designDocumentIds' : 'docDocumentIds'
    const current = cleanSessionIds(session[field])
    if (current.includes(targetId)) return session
    session[field] = [...current, targetId]
    this.persist()
    return session
  }

  /** Remove an artifact reference from a specific chat session. */
  unlinkArtifact(chatSessionId: string, kind: ChatLinkKind, artifactId: string): ChatSession | null {
    this.ensureLoaded()
    const session = this.state.sessions.find((entry) => entry.id === chatSessionId)
    if (!session) return null
    const field = kind === 'research' ? 'researchSessionIds' : kind === 'design' ? 'designDocumentIds' : 'docDocumentIds'
    const current = cleanSessionIds(session[field])
    const next = current.filter((id) => id !== artifactId)
    if (next.length === current.length) return session
    session[field] = next
    this.persist()
    return session
  }

  /** Remove a deleted artifact/research session from every chat session. */
  unlinkArtifactEverywhere(kind: ChatLinkKind, artifactId: string): void {
    this.ensureLoaded()
    const field = kind === 'research' ? 'researchSessionIds' : kind === 'design' ? 'designDocumentIds' : 'docDocumentIds'
    let mutated = false
    for (const session of this.state.sessions) {
      const current = cleanSessionIds(session[field])
      if (!current.includes(artifactId)) continue
      session[field] = current.filter((id) => id !== artifactId)
      mutated = true
    }
    if (mutated) this.persist()
  }

  addReference(chatSessionId: string, reference: Partial<ChatReference>): ChatSession | null {
    this.ensureLoaded()
    const session = this.state.sessions.find((entry) => entry.id === chatSessionId)
    if (!session) return null
    const incoming = normalizeReferences([{ ...reference, addedAt: reference.addedAt || Date.now() }])
    if (incoming.length === 0) return session
    const existing = normalizeReferences(session.references)
    const urlKey = (incoming[0].url || '').toLowerCase()
    const titleKey = incoming[0].title.toLowerCase()
    const duplicate = existing.some(
      (entry) =>
        (urlKey && (entry.url || '').toLowerCase() === urlKey) ||
        (!urlKey && entry.title.toLowerCase() === titleKey)
    )
    if (duplicate) return session
    session.references = [...existing, ...incoming].slice(-200)
    this.persist()
    return session
  }

  saveTempAttachment(payload: { name?: string; type?: string; dataBase64: string }): { path: string; size: number } {
    const encoded = String(payload?.dataBase64 || '').replace(/\s/g, '')
    if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
      throw new Error('Attachment data must be valid base64.')
    }
    const data = Buffer.from(encoded, 'base64')
    if (data.length === 0 || data.length > 25 * 1024 * 1024) {
      throw new Error('Attachment must be between 1 byte and 25 MB.')
    }

    const name = path.basename(String(payload.name || 'attachment')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    const extension = path.extname(name).slice(0, 16)
    const directory = path.join(this.getRoot(), 'ai', 'attachments')
    fs.mkdirSync(directory, { recursive: true })
    const destination = path.join(directory, `${randomUUID()}${extension}`)
    fs.writeFileSync(destination, data, { flag: 'wx' })
    return { path: destination, size: data.length }
  }

  private normalizeTitle(value: unknown): string {
    const title = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 120)
    return title || 'New chat'
  }
}

export const chatSessionStore = new ChatSessionStore()
