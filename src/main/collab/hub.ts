import * as os from 'os'
import { WebSocket, WebSocketServer } from 'ws'
import { log } from '../safe-logger'

export type CollabKind = 'design' | 'docs'

export interface CollabParticipant {
  clientId: string
  name: string
  color: string
  isHost?: boolean
  cursor?: { x: number; y: number } | null
}

export interface CollabInvite {
  kind: CollabKind
  roomId: string
  url: string
  token: string
  invite: string
  documentId: string
  title: string
  participants: CollabParticipant[]
}

interface ClientState {
  socket: WebSocket
  id: string
  name: string
  color: string
  cursor: { x: number; y: number } | null
}

interface RoomState {
  kind: CollabKind
  roomId: string
  token: string
  documentId: string
  title: string
  payload: unknown
  revision: number
  clients: Map<string, ClientState>
  hostId: string
}

const COLORS = ['#7aa2f7', '#f78aa2', '#7ad4a7', '#e7b96e', '#b18aff', '#6ed0e7', '#e78a6e', '#8fd17a']
const MAX_CLIENTS = 12
const MAX_MESSAGE_BYTES = 12 * 1024 * 1024

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`
}

function lanAddress(): string {
  const interfaces = os.networkInterfaces()
  const candidates: Array<{ address: string; score: number }> = []
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      let score = 1
      if (/^192\.168\./.test(entry.address)) score = 4
      else if (/^10\./.test(entry.address)) score = 3
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(entry.address)) score = 2
      candidates.push({ address: entry.address, score })
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  return candidates[0]?.address || '127.0.0.1'
}

function safeName(value: unknown): string {
  return String(value || 'Guest').replace(/[\r\n<>]/g, ' ').slice(0, 48) || 'Guest'
}

/**
 * LAN live-session relay.
 *
 * A host Ariadne instance opens a token-protected WebSocket room. Guests join
 * from another Ariadne and receive the current document plus every subsequent
 * edit. The transport is deliberately plain JSON so a guest can also be a
 * future browser client; the relay, not the renderer, owns the room revision.
 */
export class CollabHub {
  private server: WebSocketServer | null = null
  private room: RoomState | null = null
  private applyingRemote = false
  onPresence: ((participants: CollabParticipant[]) => void) | null = null
  onRemoteDocument: ((kind: CollabKind, documentId: string, payload: unknown, revision: number) => void) | null = null
  onStopped: (() => void) | null = null

  isHosting(kind?: CollabKind, documentId?: string): boolean {
    if (!this.room) return false
    if (kind && this.room.kind !== kind) return false
    if (documentId && this.room.documentId !== documentId) return false
    return true
  }

  getInvite(): CollabInvite | null {
    if (!this.room) return null
    const address = this.server?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const url = `ws://${lanAddress()}:${port}`
    const kind = this.room.kind
    const invite = `ariadne://live?kind=${encodeURIComponent(kind)}&url=${encodeURIComponent(url)}&room=${encodeURIComponent(
      this.room.roomId
    )}&token=${encodeURIComponent(this.room.token)}&doc=${encodeURIComponent(this.room.documentId)}&title=${encodeURIComponent(
      this.room.title
    )}`
    return {
      kind,
      roomId: this.room.roomId,
      url,
      token: this.room.token,
      invite,
      documentId: this.room.documentId,
      title: this.room.title,
      participants: this.participants(),
    }
  }

  participants(): CollabParticipant[] {
    if (!this.room) return []
    return [
      { clientId: this.room.hostId, name: os.hostname() || 'Host', color: '#7aa2f7', isHost: true },
      ...Array.from(this.room.clients.values()).map((client) => ({
        clientId: client.id,
        name: client.name,
        color: client.color,
        cursor: client.cursor,
      })),
    ]
  }

  async host(input: {
    kind: CollabKind
    documentId: string
    title: string
    payload: unknown
    revision: number
  }): Promise<CollabInvite> {
    await this.stop()
    const room: RoomState = {
      kind: input.kind,
      roomId: uid('room'),
      token: uid('tok').replace(/[^a-z0-9-]/gi, ''),
      documentId: input.documentId,
      title: String(input.title || 'Untitled').slice(0, 160),
      payload: input.payload,
      revision: Number(input.revision) || 1,
      clients: new Map(),
      hostId: 'host',
    }
    this.room = room

    const start = (port: number): Promise<WebSocketServer> =>
      new Promise((resolve, reject) => {
        const server = new WebSocketServer({ host: '0.0.0.0', port, maxPayload: MAX_MESSAGE_BYTES })
        const onError = (error: Error) => {
          server.off('listening', onListening)
          reject(error)
        }
        const onListening = () => {
          server.off('error', onError)
          resolve(server)
        }
        server.once('error', onError)
        server.once('listening', onListening)
      })

    let server: WebSocketServer
    try {
      server = await start(7817)
    } catch (error) {
      log.warn('[Collab] Port 7817 unavailable; using a random port:', error)
      server = await start(0)
    }
    this.server = server
    server.on('connection', (socket, request) => this.onConnection(room, socket, request.url || ''))
    server.on('error', (error) => log.warn('[Collab] Server error:', error))
    this.broadcastParticipants()
    return this.getInvite() as CollabInvite
  }

  private onConnection(room: RoomState, socket: WebSocket, rawUrl: string): void {
    if (this.room !== room) {
      socket.close(1012, 'Session ended')
      return
    }
    let url: URL
    try {
      url = new URL(rawUrl, 'ws://localhost')
    } catch {
      socket.close(1008, 'Invalid session URL')
      return
    }
    if (url.searchParams.get('token') !== room.token) {
      socket.close(1008, 'Invalid invite token')
      return
    }
    if (room.clients.size >= MAX_CLIENTS) {
      socket.close(1013, 'This session is full')
      return
    }
    const id = uid('guest')
    const used = new Set(Array.from(room.clients.values()).map((client) => client.color))
    const color = COLORS.find((entry) => !used.has(entry)) || COLORS[room.clients.size % COLORS.length]
    const client: ClientState = {
      socket,
      id,
      name: safeName(url.searchParams.get('name')),
      color,
      cursor: null,
    }
    room.clients.set(id, client)
    this.send(socket, {
      type: 'welcome',
      clientId: id,
      roomId: room.roomId,
      title: room.title,
      kind: room.kind,
      documentId: room.documentId,
      revision: room.revision,
      payload: room.payload,
      participants: this.participants(),
      color,
    })
    this.broadcastParticipants()
    this.emitPresence()

    socket.on('message', (data) => {
      if (this.room !== room) return
      let message: any
      try {
        message = JSON.parse(data.toString())
      } catch {
        return
      }
      if (!message || typeof message !== 'object') return
      if (message.type === 'patch') {
        const payload = message.payload
        if (!payload || typeof payload !== 'object') return
        const revision = Number(message.revision) || room.revision + 1
        // Ignore stale snapshots from a slow guest. The relay is the revision
        // clock; this keeps all clients converging on the newest full document.
        if (revision < room.revision) {
          this.send(socket, {
            type: 'welcome',
            clientId: id,
            roomId: room.roomId,
            title: room.title,
            kind: room.kind,
            documentId: room.documentId,
            revision: room.revision,
            payload: room.payload,
            participants: this.participants(),
            color,
          })
          return
        }
        room.payload = payload
        room.revision = Math.max(room.revision, revision)
        this.broadcast({ type: 'patch', payload, revision: room.revision, from: id }, id)
        try {
          this.applyingRemote = true
          this.onRemoteDocument?.(room.kind, room.documentId, payload, room.revision)
        } catch (error) {
          log.warn('[Collab] Remote document apply failed:', error)
        } finally {
          this.applyingRemote = false
        }
        return
      }
      if (message.type === 'cursor') {
        const x = Number(message.x)
        const y = Number(message.y)
        if (!Number.isFinite(x) || !Number.isFinite(y)) return
        client.cursor = { x, y }
        this.broadcast(
          { type: 'cursor', clientId: id, name: client.name, color: client.color, x, y },
          id
        )
        this.emitPresence()
        return
      }
      if (message.type === 'pointer-leave') {
        client.cursor = null
        this.broadcast({ type: 'cursor-leave', clientId: id }, id)
        this.emitPresence()
        return
      }
      if (message.type === 'hello') {
        client.name = safeName(message.name || client.name)
        this.broadcastParticipants()
        this.emitPresence()
      }
    })

    socket.on('close', () => {
      room.clients.delete(id)
      this.broadcastParticipants()
      this.emitPresence()
    })
    socket.on('error', () => {
      room.clients.delete(id)
    })
  }

  /** Called by the main process when the host edits the shared document. */
  publishLocal(payload: unknown, revision: number): void {
    if (!this.room || this.applyingRemote) return
    this.room.payload = payload
    this.room.revision = Math.max(this.room.revision, Number(revision) || this.room.revision + 1)
    this.broadcast({ type: 'patch', payload, revision: this.room.revision, from: 'host' })
  }

  broadcastHostCursor(x: number, y: number): void {
    if (!this.room) return
    this.broadcast({ type: 'cursor', clientId: 'host', name: os.hostname() || 'Host', color: '#7aa2f7', x, y })
  }

  private broadcastParticipants(): void {
    if (!this.room) return
    this.broadcast({ type: 'participants', participants: this.participants() })
  }

  private emitPresence(): void {
    try {
      this.onPresence?.(this.participants())
    } catch (error) {
      log.warn('[Collab] Presence listener failed:', error)
    }
  }

  private send(socket: WebSocket, payload: unknown): void {
    if (socket.readyState !== WebSocket.OPEN) return
    try {
      socket.send(JSON.stringify(payload))
    } catch (error) {
      log.warn('[Collab] Could not send message:', error)
    }
  }

  private broadcast(payload: unknown, exceptId?: string): void {
    if (!this.room) return
    for (const client of this.room.clients.values()) {
      if (client.id === exceptId) continue
      this.send(client.socket, payload)
    }
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    const room = this.room
    this.room = null
    if (room) {
      for (const client of room.clients.values()) {
        try {
          client.socket.close(1001, 'Host ended the session')
        } catch {
          // Already closed.
        }
      }
      room.clients.clear()
    }
    if (server) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        // Do not wait forever for a half-open client socket.
        setTimeout(resolve, 800).unref?.()
      })
    }
    try {
      this.onStopped?.()
    } catch {
      // The window may be closing.
    }
  }
}

export const collabHub = new CollabHub()
