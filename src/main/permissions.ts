import { BrowserWindow, Session, WebContents } from 'electron'
import Store from 'electron-store'
import { randomUUID } from 'crypto'

type PermissionSetting = 'grant' | 'deny'

interface PendingPermission {
  callback: (granted: boolean) => void
  windowId: number
  timeout: NodeJS.Timeout
}

const store = new Store({ name: 'permissions' }) as unknown as {
  get(key: string): unknown
  set(key: string, value: unknown): void
}

const decisions = new Map<string, PermissionSetting>()
// Grants given with "allow this once" live only in memory so media capture
// and clipboard reads keep working after the prompt closes.
const sessionGrants = new Map<string, number>()
const GRANT_TTL_MS = 12 * 60 * 60 * 1000
const pending = new Map<string, PendingPermission>()

// Permissions that cannot be abused to read user data or start recording.
const AUTO_ALLOWED_PERMISSIONS = new Set([
  'fullscreen',
  'clipboard-sanitized-write',
  'pointerLock',
])

function key(origin: string, permission: string): string {
  return `${origin}|${permission}`
}

function originOf(raw: string): string | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

export function initPermissions(): void {
  const saved = store.get('decisions')
  if (saved && typeof saved === 'object') {
    for (const [entry, value] of Object.entries(saved as Record<string, unknown>)) {
      if (value === 'grant' || value === 'deny') decisions.set(entry, value)
    }
  }
}

export function getPermissionDecisions(): Record<string, PermissionSetting> {
  return Object.fromEntries(decisions)
}

export function respondToPermission(id: string, granted: boolean, remember: boolean): boolean {
  const request = pending.get(id)
  if (!request) return false
  clearTimeout(request.timeout)
  pending.delete(id)
  request.callback(granted)

  if (remember) {
    const entry = pendingOrigins.get(id)
    if (entry) {
      decisions.set(key(entry.origin, entry.permission), granted ? 'grant' : 'deny')
      pendingOrigins.delete(id)
      persist()
    }
  } else {
    const entry = pendingOrigins.get(id)
    if (entry && granted) {
      sessionGrants.set(key(entry.origin, entry.permission), Date.now() + GRANT_TTL_MS)
    }
    pendingOrigins.delete(id)
  }
  return true
}

const pendingOrigins = new Map<string, { origin: string; permission: string }>()

function hasActiveSessionGrant(entry: string): boolean {
  const expires = sessionGrants.get(entry)
  if (!expires) return false
  if (expires <= Date.now()) {
    sessionGrants.delete(entry)
    return false
  }
  return true
}

function isGranted(entry: string): boolean {
  if (decisions.get(entry) === 'grant') return true
  return hasActiveSessionGrant(entry)
}

export function clearPermissionDecisions(origin?: string): void {
  if (!origin) {
    decisions.clear()
    sessionGrants.clear()
  } else {
    for (const entry of Array.from(decisions.keys())) {
      if (entry.startsWith(`${origin}|`)) decisions.delete(entry)
    }
    for (const entry of Array.from(sessionGrants.keys())) {
      if (entry.startsWith(`${origin}|`)) sessionGrants.delete(entry)
    }
  }
  persist()
}

function persist(): void {
  store.set('decisions', Object.fromEntries(decisions))
}

function shellWindowFor(contents: WebContents): BrowserWindow | null {
  const host = contents.hostWebContents
  if (host) return BrowserWindow.fromWebContents(host)
  return BrowserWindow.fromWebContents(contents)
}

export function configureSessionPermissions(session: Session, isPrivateWindow: (windowId: number) => boolean): void {
  // Chromium queries the check handler synchronously before firing the
  // request handler (and for APIs like media devices it may skip the prompt
  // when this returns false). Deny by default and honour remembered or
  // session grants so sign-in widgets, video calls and notifications behave
  // like a normal browser instead of silently failing.
  session.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (AUTO_ALLOWED_PERMISSIONS.has(permission)) return true
    let origin = originOf(requestingOrigin || '')
    if (!origin && webContents && !webContents.isDestroyed()) {
      origin = originOf(webContents.getURL())
    }
    if (!origin) return false
    return isGranted(key(origin, permission))
  })

  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    const origin = originOf(details.requestingUrl || contents.getURL())
    if (!origin) {
      callback(false)
      return
    }

    if (AUTO_ALLOWED_PERMISSIONS.has(permission)) {
      callback(true)
      return
    }

    const entry = key(origin, permission)
    const remembered = decisions.get(entry)
    if (remembered === 'grant') {
      callback(true)
      return
    }
    if (remembered === 'deny') {
      callback(false)
      return
    }
    if (hasActiveSessionGrant(entry)) {
      callback(true)
      return
    }

    const window = shellWindowFor(contents)
    if (!window || window.isDestroyed()) {
      callback(false)
      return
    }

    const id = randomUUID()
    pendingOrigins.set(id, { origin, permission })
    const timeout = setTimeout(() => {
      const request = pending.get(id)
      if (!request) return
      pending.delete(id)
      pendingOrigins.delete(id)
      request.callback(false)
    }, 30_000)

    pending.set(id, { callback, windowId: window.id, timeout })
    window.webContents.send('permission-request', { id, origin, permission })
    if (isPrivateWindow(window.id)) {
      // Never persist a decision made inside a private window.
      pendingOrigins.delete(id)
    }
  })
}

export function denyPendingForWindow(windowId: number): void {
  for (const [id, request] of Array.from(pending.entries())) {
    if (request.windowId !== windowId) continue
    clearTimeout(request.timeout)
    pending.delete(id)
    pendingOrigins.delete(id)
    request.callback(false)
  }
}
