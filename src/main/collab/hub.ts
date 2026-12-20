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

export interface CollabRoomRef {
  kind: CollabKind
  roomId: string
  documentId: string
  title: string
}

export interface CollabPresenceEvent extends CollabRoomRef {
  participants: CollabParticipant[]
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
  /** True while applying a guest snapshot into the local store so the store
   *  change handler does not echo it straight back to the room. */
  applyingRemote: boolean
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

function roomRef(room: RoomState): CollabRoomRef {
  return { kind: room.kind, roomId: room.roomId, documentId: room.documentId, title: room.title }
}

/**
 * LAN live-session relay.
 *
 * A single host WebSocket server can carry several isolated rooms at once, so
 * a Design live session and a Documents live session can run side by side
 * without stopping each other or crossing presence/stopped events. Each
 * token-protected room owns its own revision clock and document snapshot.
 */
export class CollabHub {
  private server: WebSocketServer | null = null
  private serverPromise: Promise<WebSocketServer> | null = null
  private rooms = new Map<string, RoomState>()
  onPresence: ((room: CollabRoomRef, participants: CollabParticipant[]) => void) | null = null
  onRemoteDocument: ((kind: CollabKind, documentId: string, payload: unknown, revision: number) => void) | null = null
  onStopped: ((room: CollabRoomRef) => void) | null = null

  isHosting(kind?: CollabKind, documentId?: string): boolean {
    return this.matchingRooms(kind, documentId).length > 0
  }

  private matchingRooms(kind?: CollabKind, documentId?: string): RoomState[] {
    const matches: RoomState[] = []
    for (const room of this.rooms.values()) {
      if (kind && room.kind !== kind) continue
      if (documentId && room.documentId !== documentId) continue
      matches.push(room)
    }
    return matches
  }

  private inviteFor(room: RoomState): CollabInvite {
    const address = this.server?.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const url = `ws://${lanAddress()}:${port}`
    const invite = `ariadne://live?kind=${encodeURIComponent(room.kind)}&url=${encodeURIComponent(url)}&room=${encodeURIComponent(
      room.roomId
    )}&token=${encodeURIComponent(room.token)}&doc=${encodeURIComponent(room.documentId)}&title=${encodeURIComponent(
      room.title
    )}`
    return {
      kind: room.kind,
      roomId: room.roomId,
      url,
      token: room.token,
      invite,
      documentId: room.documentId,
      title: room.title,
      participants: this.participantsFor(room),
    }
  }

  getInvite(roomId?: string): CollabInvite | null {
    const room = roomId ? this.rooms.get(roomId) : this.rooms.values().next().value
    if (!room) return null
    return this.inviteFor(room)
  }

  participants(roomId?: string): CollabParticipant[] {
    const room = roomId ? this.rooms.get(roomId) : this.rooms.values().next().value
    return room ? this.participantsFor(room) : []
  }

  private participantsFor(room: RoomState): CollabParticipant[] {
    return [
      { clientId: room.hostId, name: os.hostname() || 'Host', color: '#7aa2f7', isHost: true },
      ...Array.from(room.clients.values()).map((client) => ({
        clientId: client.id,
        name: client.name,
        color: client.color,
        cursor: client.cursor,
      })),
    ]
  }

  private async ensureServer(): Promise<WebSocketServer> {
    if (this.server) return this.server
    if (this.serverPromise) return this.serverPromise
    this.serverPromise = (async () => {
      const start = (port: number): Promise<WebSocketServer> =>
        new Promise((resolve, reject) => {
          const candidate = new WebSocketServer({ host: '0.0.0.0', port, maxPayload: MAX_MESSAGE_BYTES })
          const onError = (error: Error) => {
            candidate.off('listening', onListening)
            reject(error)
          }
          const onListening = () => {
            candidate.off('error', onError)
            resolve(candidate)
          }
          candidate.once('error', onError)
          candidate.once('listening', onListening)
        })

      let server: WebSocketServer
      try {
        server = await start(7817)
      } catch (error) {
        log.warn('[Collab] Port 7817 unavailable; using a random port:', error)
        server = await start(0)
      }
      server.on('connection', (socket, request) => {
        let url: URL
        try {
          url = new URL(request.url || '', 'ws://localhost')
        } catch {
          socket.close(1008, 'Invalid session URL')
          return
        }
        const room = this.rooms.get(url.searchParams.get('room') || '')
        if (!room) {
          socket.close(1008, 'Session not found')
          return
        }
        this.onConnection(room, socket, request.url || '')
      })
      server.on('error', (error) => log.warn('[Collab] Server error:', error))
      server.on('close', () => {
        if (this.server === server) this.server = null
      })
      this.server = server
      return server
    })().finally(() => {
      this.serverPromise = null
    })
    return this.serverPromise
  }

  async host(input: {
    kind: CollabKind
    documentId: string
    title: string
    payload: unknown
    revision: number
  }): Promise<CollabInvite> {
    // Re-hosting the same document replaces only that room; any live room for
    // the other workspace stays untouched.
    const existing = this.matchingRooms(input.kind, input.documentId)
    for (const room of existing) this.removeRoom(room)
    if (existing.length > 0 && this.rooms.size === 0) await this.closeServer()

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
      applyingRemote: false,
    }
    this.rooms.set(room.roomId, room)
    try {
      await this.ensureServer()
    } catch (error) {
      this.rooms.delete(room.roomId)
      throw error
    }
    this.broadcastParticipants(room)
    this.emitPresence(room)
    return this.inviteFor(room)
  }

  private onConnection(room: RoomState, socket: WebSocket, rawUrl: string): void {
    if (this.rooms.get(room.roomId) !== room) {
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
    if (url.searchParams.get('room') && url.searchParams.get('room') !== room.roomId) {
      socket.close(1008, 'Room mismatch')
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
      participants: this.participantsFor(room),
      color,
    })
    this.broadcastParticipants(room)
    this.emitPresence(room)

    socket.on('message', (data) => {
      if (this.rooms.get(room.roomId) !== room) return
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
            participants: this.participantsFor(room),
            color,
          })
          return
        }
        room.payload = payload
        room.revision = Math.max(room.revision, revision)
        this.broadcast(room, { type: 'patch', payload, revision: room.revision, from: id }, id)
        try {
          room.applyingRemote = true
          this.onRemoteDocument?.(room.kind, room.documentId, payload, room.revision)
        } catch (error) {
          log.warn('[Collab] Remote document apply failed:', error)
        } finally {
          room.applyingRemote = false
        }
        return
      }
      if (message.type === 'cursor') {
        const x = Number(message.x)
        const y = Number(message.y)
        if (!Number.isFinite(x) || !Number.isFinite(y)) return
        client.cursor = { x, y }
        this.broadcast(room, { type: 'cursor', clientId: id, name: client.name, color: client.color, x, y }, id)
        this.emitPresence(room)
        return
      }
      if (message.type === 'pointer-leave') {
        client.cursor = null
        this.broadcast(room, { type: 'cursor-leave', clientId: id }, id)
        this.emitPresence(room)
        return
      }
      if (message.type === 'hello') {
        client.name = safeName(message.name || client.name)
        this.broadcastParticipants(room)
        this.emitPresence(room)
      }
    })

    socket.on('close', () => {
      if (room.clients.delete(id)) {
        if (this.rooms.get(room.roomId) === room) {
          this.broadcastParticipants(room)
          this.emitPresence(room)
        }
      }
    })
    socket.on('error', () => {
      room.clients.delete(id)
    })
  }

  /** Called by the main process when the host edits a shared document. */
  publishLocal(kind: CollabKind, documentId: string, payload: unknown, revision: number): void {
    for (const room of this.matchingRooms(kind, documentId)) {
      if (room.applyingRemote) continue
      room.payload = payload
      room.revision = Math.max(room.revision, Number(revision) || room.revision + 1)
      this.broadcast(room, { type: 'patch', payload, revision: room.revision, from: 'host' })
    }
  }

  broadcastHostCursor(kind: CollabKind, documentId: string, x: number, y: number): void {
    for (const room of this.matchingRooms(kind, documentId)) {
      this.broadcast(room, { type: 'cursor', clientId: room.hostId, name: os.hostname() || 'Host', color: '#7aa2f7', x, y })
    }
  }

  private broadcastParticipants(room: RoomState): void {
    this.broadcast(room, { type: 'participants', roomId: room.roomId, participants: this.participantsFor(room) })
  }

  private emitPresence(room: RoomState): void {
    try {
      this.onPresence?.(roomRef(room), this.participantsFor(room))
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

  private broadcast(room: RoomState, payload: unknown, exceptId?: string): void {
    for (const client of room.clients.values()) {
      if (client.id === exceptId) continue
      this.send(client.socket, payload)
    }
  }

  private removeRoom(room: RoomState): void {
    if (this.rooms.get(room.roomId) !== room) return
    this.rooms.delete(room.roomId)
    for (const client of room.clients.values()) {
      try {
        client.socket.close(1001, 'Host ended the session')
      } catch {
        // Already closed.
      }
    }
    room.clients.clear()
    try {
      this.onStopped?.(roomRef(room))
    } catch {
      // The window may be closing.
    }
  }

  private async closeServer(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      // Do not wait forever for a half-open client socket.
      setTimeout(resolve, 800).unref?.()
    })
  }

  /**
   * Stop one room, a selection by kind/document, or every room when no target
   * is supplied. Other live rooms keep running on the same server.
   */
  async stop(target?: { roomId?: string; kind?: CollabKind; documentId?: string }): Promise<void> {
    const hasTarget = Boolean(target && (target.roomId || target.kind || target.documentId))
    const rooms = hasTarget
      ? Array.from(this.rooms.values()).filter((room) => {
          if (target?.roomId && room.roomId !== target.roomId) return false
          if (target?.kind && room.kind !== target.kind) return false
          if (target?.documentId && room.documentId !== target.documentId) return false
          return true
        })
      : Array.from(this.rooms.values())
    if (rooms.length === 0) return
    for (const room of rooms) this.removeRoom(room)
    if (this.rooms.size === 0) await this.closeServer()
  }
}

export const collabHub = new CollabHub()
