import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { app } from 'electron'
import { log } from '../safe-logger'

interface ChatSession {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messages: Array<Record<string, unknown>>
  modelId?: string
  agentMode?: boolean
  [key: string]: unknown
}

interface ChatStoreState {
  sessions: ChatSession[]
  activeSessionId: string | null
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
        ? source.sessions.filter((session): session is ChatSession =>
            Boolean(session && typeof session.id === 'string' && Array.isArray(session.messages))
          )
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

  list(): Array<Pick<ChatSession, 'id' | 'title' | 'createdAt' | 'updatedAt'> & {
    messageCount: number
    preview: string
  }> {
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
