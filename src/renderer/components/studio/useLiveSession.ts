import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export interface LiveParticipant {
  clientId: string
  name: string
  color: string
  isHost?: boolean
  cursor?: { x: number; y: number } | null
}

export interface LiveCursor {
  clientId: string
  name: string
  color: string
  x: number
  y: number
}

export interface LiveSessionInfo {
  kind: 'design' | 'docs'
  roomId: string
  url: string
  token: string
  invite: string
  documentId: string
  title: string
}

interface UseLiveSessionOptions {
  kind: 'design' | 'docs'
  documentId: string | null
  document: { id: string; revision: number } | null
  applyRemote: (payload: unknown) => Promise<unknown>
  onNotice?: (message: string, kind?: 'info' | 'success' | 'error' | 'warning') => void
}

function guestName(): string {
  try {
    return window.localStorage.getItem('ariadne.studio.name') || `Ariadne ${Math.floor(Math.random() * 900 + 100)}`
  } catch {
    return 'Ariadne guest'
  }
}

export function useLiveSession({ kind, documentId, document, applyRemote, onNotice }: UseLiveSessionOptions) {
  const [session, setSession] = useState<LiveSessionInfo | null>(null)
  const [hosting, setHosting] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState('')
  const [participants, setParticipants] = useState<LiveParticipant[]>([])
  const [cursors, setCursors] = useState<Record<string, LiveCursor>>({})
  const socketRef = useRef<WebSocket | null>(null)
  const lastRemoteRef = useRef('')
  const sessionRef = useRef<LiveSessionInfo | null>(null)
  const documentRef = useRef(document)
  const appliedRevisionRef = useRef(0)

  documentRef.current = document
  sessionRef.current = session

  const clearCursors = useCallback(() => setCursors({}), [])

  const closeSocket = useCallback(() => {
    const socket = socketRef.current
    socketRef.current = null
    if (socket) {
      try {
        socket.close()
      } catch {
        // Already closed.
      }
    }
  }, [])

  const stop = useCallback(async () => {
    closeSocket()
    if (hosting) {
      try {
        await window.electronAPI.collab.stop()
      } catch {
        // The host may have already stopped from another window.
      }
    }
    setSession(null)
    setHosting(false)
    setParticipants([])
    clearCursors()
    setError('')
  }, [hosting, closeSocket, clearCursors])

  const host = useCallback(async () => {
    if (!documentId) return null
    setConnecting(true)
    setError('')
    try {
      const invite = await window.electronAPI.collab.host({ kind, documentId })
      const info: LiveSessionInfo = {
        kind: invite.kind,
        roomId: invite.roomId,
        url: invite.url,
        token: invite.token,
        invite: invite.invite,
        documentId: invite.documentId,
        title: invite.title,
      }
      setSession(info)
      setHosting(true)
      setParticipants(invite.participants || [])
      onNotice?.('Live session started. Share the invite with your teammate.', 'success')
      return info
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      onNotice?.(message, 'error')
      return null
    } finally {
      setConnecting(false)
    }
  }, [kind, documentId, onNotice])

  const join = useCallback(
    async (rawInvite: string, name?: string) => {
      const trimmed = String(rawInvite || '').trim()
      if (!trimmed) {
        setError('Paste an invite link first.')
        return null
      }
      let invite: URL
      try {
        invite = new URL(trimmed)
      } catch {
        setError('That does not look like an Ariadne live invite.')
        return null
      }
      const params = invite.searchParams
      const url = params.get('url') || ''
      const room = params.get('room') || ''
      const token = params.get('token') || ''
      const invitedKind = params.get('kind') === 'docs' ? 'docs' : 'design'
      const docId = params.get('doc') || ''
      const title = params.get('title') || 'Live session'
      if (!/^wss?:\/\//i.test(url) || !room || !token) {
        setError('The invite is missing its connection details.')
        return null
      }
      if (invitedKind !== kind) {
        setError(`This invite is for Ariadne ${invitedKind === 'docs' ? 'Documents' : 'Studio'}. Open the matching workspace and try again.`)
        return null
      }
      if (name) {
        try {
          window.localStorage.setItem('ariadne.studio.name', name)
        } catch {
          // Private mode or storage denied: a generated name is fine.
        }
      }
      await stop()
      setConnecting(true)
      setError('')
      const info: LiveSessionInfo = {
        kind: invitedKind,
        roomId: room,
        url,
        token,
        invite: trimmed,
        documentId: docId,
        title,
      }
      try {
        const socket = new WebSocket(
          `${url}?room=${encodeURIComponent(room)}&token=${encodeURIComponent(token)}&name=${encodeURIComponent(
            name || guestName()
          )}`
        )
        socketRef.current = socket
        setSession(info)
        setHosting(false)

        socket.onopen = () => {
          setConnecting(false)
          onNotice?.(`Connected to "${title}".`, 'success')
        }
        socket.onmessage = (event) => {
          let message: any
          try {
            message = JSON.parse(String(event.data))
          } catch {
            return
          }
          if (!message || typeof message !== 'object') return
          if (message.type === 'welcome' || message.type === 'patch') {
            if (message.payload && typeof message.payload === 'object') {
              lastRemoteRef.current = JSON.stringify(message.payload)
              appliedRevisionRef.current = Number(message.revision) || appliedRevisionRef.current
              void applyRemote(message.payload)
                .then(() => {
                  if (message.type === 'welcome') {
                    onNotice?.(`Joined "${message.title || title}" live.`, 'success')
                  }
                })
                .catch((err) => {
                  const errorMessage = err instanceof Error ? err.message : String(err)
                  setError(errorMessage)
                  onNotice?.(errorMessage, 'error')
                })
            }
            if (Array.isArray(message.participants)) setParticipants(message.participants)
            return
          }
          if (message.type === 'participants' && Array.isArray(message.participants)) {
            setParticipants(message.participants)
            return
          }
          if (message.type === 'cursor') {
            const id = String(message.clientId || '')
            if (!id) return
            setCursors((current) => ({
              ...current,
              [id]: {
                clientId: id,
                name: String(message.name || 'Guest'),
                color: String(message.color || '#7aa2f7'),
                x: Number(message.x) || 0,
                y: Number(message.y) || 0,
              },
            }))
            return
          }
          if (message.type === 'cursor-leave') {
            const id = String(message.clientId || '')
            setCursors((current) => {
              if (!current[id]) return current
              const next = { ...current }
              delete next[id]
              return next
            })
          }
        }
        socket.onerror = () => {
          setError('Could not reach the live session host.')
        }
        socket.onclose = (event) => {
          if (socketRef.current !== socket) return
          socketRef.current = null
          setConnecting(false)
          if (event.code === 1001) {
            setSession(null)
            setParticipants([])
            clearCursors()
            onNotice?.('The host ended the live session.', 'info')
            return
          }
          if (event.code !== 1000 && event.code !== 1001) {
            const message = event.reason || 'The live session ended.'
            setError(message)
            onNotice?.(message, 'warning')
          }
        }
        return info
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setError(message)
        onNotice?.(message, 'error')
        setConnecting(false)
        return null
      }
    },
    [kind, applyRemote, onNotice, stop]
  )

  // Push local changes from a guest to the relay. The host is published by the
  // main process directly from the store, which also covers agent edits.
  useEffect(() => {
    if (!session || hosting || !document) return
    const socket = socketRef.current
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    const json = JSON.stringify(document)
    if (json === lastRemoteRef.current) return
    lastRemoteRef.current = json
    try {
      socket.send(JSON.stringify({ type: 'patch', payload: document, revision: document.revision }))
    } catch {
      // The socket will report its own error.
    }
  }, [document, session, hosting])

  useEffect(() => {
    if (!session || hosting) return
    if (session.documentId && documentId && session.documentId !== documentId) {
      void stop()
    }
  }, [session, hosting, documentId, stop])

  useEffect(() => {
    const unsubscribePresence = window.electronAPI.collab.onPresence((list) => {
      setParticipants(Array.isArray(list) ? list : [])
    })
    const unsubscribeStopped = window.electronAPI.collab.onStopped(() => {
      if (hosting) {
        setSession(null)
        setHosting(false)
        setParticipants([])
        onNotice?.('The live session was stopped.', 'info')
      }
    })
    return () => {
      unsubscribePresence()
      unsubscribeStopped()
    }
  }, [hosting, onNotice])

  useEffect(() => {
    return () => {
      closeSocket()
      // Do not call stop() here: React strict-mode double mounts would kill a
      // freshly started host session. The main process closes it on quit or
      // when the user explicitly stops sharing.
    }
  }, [closeSocket])

  const sendCursor = useCallback(
    (x: number, y: number) => {
      if (!session) return
      if (hosting) {
        void window.electronAPI.collab.cursor({ x, y }).catch(() => undefined)
        return
      }
      const socket = socketRef.current
      if (!socket || socket.readyState !== WebSocket.OPEN) return
      try {
        socket.send(JSON.stringify({ type: 'cursor', x, y }))
      } catch {
        // Ignore transient socket failures.
      }
    },
    [session, hosting]
  )

  const participantsWithHost = useMemo(() => {
    if (hosting && session && !participants.some((entry) => entry.isHost)) {
      return [{ clientId: 'host', name: 'You (host)', color: '#7aa2f7', isHost: true }, ...participants]
    }
    return participants
  }, [hosting, session, participants])

  return {
    session,
    hosting,
    connecting,
    error,
    participants: participantsWithHost,
    cursors,
    host,
    join,
    stop,
    sendCursor,
  }
}

export type LiveSessionController = ReturnType<typeof useLiveSession>
