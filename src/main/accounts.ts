import { session } from 'electron'
import Store from 'electron-store'
import { log } from './safe-logger'

export interface GoogleIdentity {
  email: string
  name: string
}

export interface AccountProfile {
  email: string
  name: string
  settings: Record<string, unknown>
  partition: string
  updatedAt: number
}

export interface AccountsState {
  autoApply: boolean
  activeEmail: string | null
  profiles: AccountProfile[]
  detected: GoogleIdentity[]
  lastCheckedAt: number | null
}

interface AccountsStoreShape {
  autoApply: boolean
  activeEmail: string | null
  profiles: AccountProfile[]
  lastCheckedAt: number | null
}

const store = new Store({
  name: 'accounts',
  defaults: {
    autoApply: true,
    activeEmail: null,
    profiles: [],
    lastCheckedAt: null,
  },
}) as unknown as {
  get<K extends keyof AccountsStoreShape>(key: K): AccountsStoreShape[K]
  set<K extends keyof AccountsStoreShape>(key: K, value: AccountsStoreShape[K]): void
}

const DEFAULT_PARTITION = 'persist:ariadne'

function defaultPartitionForEmail(email: string): string {
  const key = email.trim().toLowerCase()
  return `persist:ariadne-${key.replace(/[^a-z0-9]/g, '-')}`
}

let detected: GoogleIdentity[] = []
let lastCheckFailed = false

function nameFromEmail(email: string): string {
  const local = email.split('@')[0] || 'Google account'
  return local
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
    .slice(0, 80)
}

export function isGoogleAccountEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

function readProfiles(): AccountProfile[] {
  const profiles = store.get('profiles')
  if (!Array.isArray(profiles)) return []
  return profiles.filter(
    (profile): profile is AccountProfile =>
      Boolean(profile) &&
      typeof profile.email === 'string' &&
      typeof profile.name === 'string' &&
      Boolean(profile.settings) &&
      typeof profile.settings === 'object' &&
      typeof profile.partition === 'string'
  )
}

function writeProfiles(profiles: AccountProfile[]): void {
  const seen = new Set<string>()
  const cleaned: AccountProfile[] = []
  for (const profile of profiles) {
    const key = profile.email.trim().toLowerCase()
    if (!isGoogleAccountEmail(key) || seen.has(key)) continue
    seen.add(key)
    cleaned.push({ ...profile, email: key, partition: profile.partition || defaultPartitionForEmail(key) })
  }
  store.set('profiles', cleaned)
}

export function getAccountsState(): AccountsState {
  const activeEmail = store.get('activeEmail')
  const profiles = readProfiles()
  return {
    autoApply: store.get('autoApply') !== false,
    activeEmail: typeof activeEmail === 'string' ? activeEmail : null,
    profiles: profiles.sort((a, b) => b.updatedAt - a.updatedAt),
    detected,
    lastCheckedAt: store.get('lastCheckedAt') ?? null,
  }
}

export function getProfile(email: string): AccountProfile | undefined {
  const key = email.trim().toLowerCase()
  return readProfiles().find((profile) => profile.email === key)
}

export function getProfileByPartition(partition: string): AccountProfile | undefined {
  return readProfiles().find((profile) => profile.partition === partition)
}

export function upsertProfile(
  email: string,
  settings: Record<string, unknown>,
  name?: string,
  partition?: string
): AccountProfile | null {
  const key = email.trim().toLowerCase()
  if (!isGoogleAccountEmail(key)) return null
  const profiles = readProfiles()
  const index = profiles.findIndex((profile) => profile.email === key)
  const profile: AccountProfile = {
    email: key,
    name: name?.trim() || profiles[index]?.name || nameFromEmail(key),
    settings: { ...settings },
    partition: partition || profiles[index]?.partition || defaultPartitionForEmail(key),
    updatedAt: Date.now(),
  }
  if (index >= 0) profiles[index] = profile
  else profiles.push(profile)
  writeProfiles(profiles)
  return profile
}

export function updateProfileSettings(
  email: string,
  settings: Record<string, unknown>
): AccountProfile | null {
  const profile = getProfile(email)
  if (!profile) return null
  return upsertProfile(email, { ...profile.settings, ...settings }, profile.name)
}

export function removeProfile(email: string): void {
  const key = email.trim().toLowerCase()
  writeProfiles(readProfiles().filter((profile) => profile.email !== key))
  if (store.get('activeEmail') === key) store.set('activeEmail', null)
}

export function setActiveAccount(email: string | null): void {
  store.set('activeEmail', email ? email.trim().toLowerCase() : null)
}

export function setAutoApply(enabled: boolean): AccountsState {
  store.set('autoApply', enabled === true)
  return getAccountsState()
}

export function setDetectedAccounts(identities: GoogleIdentity[], checkedAt = Date.now()): void {
  const seen = new Set<string>()
  detected = identities
    .map((identity) => ({
      email: identity.email.trim().toLowerCase(),
      name: identity.name?.trim() || nameFromEmail(identity.email),
    }))
    .filter((identity) => {
      if (!isGoogleAccountEmail(identity.email) || seen.has(identity.email)) return false
      seen.add(identity.email)
      return true
    })
  store.set('lastCheckedAt', checkedAt)
  lastCheckFailed = false
}

export function markAccountCheckFailed(): void {
  lastCheckFailed = true
}

export function markAccountCheckSucceeded(): void {
  lastCheckFailed = false
}

export function didLastCheckFail(): boolean {
  return lastCheckFailed
}

function decodeEscapes(value: string): string {
  return value
    .replace(/\\u([0-9a-fA-F]{4})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/\\x([0-9a-fA-F]{2})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/\\\//g, '/')
}

function collectEmails(value: unknown, output: string[]): void {
  if (typeof value === 'string') {
    const decoded = decodeEscapes(value)
    const match = decoded.match(/^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i)
    if (!match) return
    const email = decoded.trim().toLowerCase()
    if (!isGoogleAccountEmail(email)) return
    if (/@(?:accounts\.google\.com|support\.google\.com|google\.com)$/i.test(email)) return
    if (output.includes(email)) return
    output.push(email)
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectEmails(entry, output)
    return
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value as Record<string, unknown>)) collectEmails(entry, output)
  }
}

/**
 * Ask Google's own account-list endpoint (the one Chromium uses for its
 * profile picker) which Google accounts are signed in for the browser
 * partition. This uses the existing cookie jar; no tokens leave the app.
 */
export async function detectGoogleAccounts(partition?: string): Promise<GoogleIdentity[]> {
  try {
    const activeProfile = partition ? getProfileByPartition(partition) : getAccountsState().activeEmail ? getProfile(getAccountsState().activeEmail!) : null
    const ses = session.fromPartition(partition || activeProfile?.partition || 'persist:ariadne')
    // Chromium requires the `origin` parameter (the endpoint answers 400
    // without it) and reads the account list from a postMessage payload.
    const endpoint = new URL('https://accounts.google.com/ListAccounts')
    endpoint.searchParams.set('gpsia', '1')
    endpoint.searchParams.set('source', 'ChromiumBrowser')
    endpoint.searchParams.set('json', 'standard')
    endpoint.searchParams.set('origin', 'https://www.google.com')
    const response = await ses.fetch(endpoint.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Cache-Control': 'no-cache',
        'User-Agent': ses.getUserAgent(),
      },
    })
    if (!response.ok) {
      log.warn(`[Accounts] Google account check returned HTTP ${response.status}`)
      markAccountCheckFailed()
      return []
    }
    // HTTP succeeded: an empty/HTML payload means signed out, not a network error.
    markAccountCheckSucceeded()
    const raw = await response.text()
    const trimmed = raw.trim()
    // Chromium receives the payload through a postMessage script tag:
    //   window.parent.postMessage('\x5b...\x5d', 'https://www.google.com');
    // Older XSSI responses use a `)]}'` guard instead.
    const postMessage = trimmed.match(/postMessage\(\s*'((?:[^'\\]|\\.)*)'/s)
    let text: string
    if (postMessage) {
      text = decodeEscapes(postMessage[1])
    } else if (trimmed.startsWith(")]}'")) {
      text = decodeEscapes(trimmed.replace(/^\)\]\}'\s*/, ''))
    } else {
      // A sign-in HTML page or consent wall contains no account data.
      log.log('[Accounts] Google account check returned no account payload.')
      return []
    }

    text = text.trim()
    if (!text.startsWith('[') && !text.startsWith('{')) {
      log.log('[Accounts] Google account check returned an unexpected payload.')
      return []
    }

    let payload: unknown
    try {
      payload = JSON.parse(text)
    } catch {
      // Some responses wrap extra whitespace; fall back to scanning strings.
      const emails: string[] = []
      collectEmails(text, emails)
      return emails.map((email) => ({ email, name: nameFromEmail(email) }))
    }

    const emails: string[] = []
    collectEmails(payload, emails)
    return emails.map((email) => ({ email, name: nameFromEmail(email) }))
  } catch (error) {
    markAccountCheckFailed()
    log.warn('[Accounts] Could not check Google accounts:', error)
    return []
  }
}
