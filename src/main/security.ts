import { session, Session, app, safeStorage, BrowserWindow } from 'electron'
import * as path from 'path'
import * as fs from 'fs'
import * as crypto from 'crypto'
import { getSettings } from './index'
import { log } from './safe-logger'

function broadcast(channel: string, payload?: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}

// --- Types ---
export type SafeBrowsingMode = 'enhanced' | 'standard' | 'none'

export interface SecurityConfig {
  safeBrowsing: SafeBrowsingMode
  httpsOnly: boolean
  warnInsecure: boolean
  passwordBreachCheck: boolean
  blockAds: boolean
  blockTrackers: boolean
  downloadScanning: boolean
}

export interface ThreatMatch {
  threatType: string
  platformType: string
  threat: { url: string }
  cacheDuration: string
}

// --- Safe Browsing (Google hash lists + public keyless threat feeds) -----
const SAFE_BROWSING_API = 'https://safebrowsing.googleapis.com/v4'
const SB_CACHE_DIR = path.join(app.getPath('userData'), 'safe-browsing')
const SB_UPDATE_INTERVAL = 30 * 60 * 1000 // 30 min
const FEED_CACHE_FILE = path.join(SB_CACHE_DIR, 'threat-feeds.json')
const THREAT_FEEDS = [
  // URLhaus retired its public CSV exports in October 2026. The malware-filter
  // project republishes the same intelligence as keyless domain lists.
  {
    name: 'URLhaus domains',
    url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains.txt',
    kind: 'hosts',
  },
  {
    name: 'Phishing domains',
    url: 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-domains.txt',
    kind: 'hosts',
  },
  { name: 'OpenPhish', url: 'https://openphish.com/feed.txt', kind: 'openphish' },
] as const

let sbEnabled = false
let sbMode: SafeBrowsingMode = 'standard'
let sbUpdateTimer: NodeJS.Timeout | null = null
let threatLists: Map<string, Set<string>> = new Map()
const feedUrls = new Set<string>()
const feedHosts = new Set<string>()
const googleVerdicts = new Map<string, { expires: number; safe: boolean; threatType?: string }>()
let feedState: {
  feeds: number
  urls: number
  hosts: number
  updatedAt: number | null
  lastError?: string
} = { feeds: 0, urls: 0, hosts: 0, updatedAt: null }

export function getSecurityStatus(): {
  feeds: number
  urls: number
  hosts: number
  updatedAt: number | null
  lastError?: string
} {
  return { ...feedState }
}

/** Force a refresh of the public threat feeds and (when configured) Google lists. */
export async function refreshThreatFeeds(): Promise<ReturnType<typeof getSecurityStatus>> {
  await updateSafeBrowsingLists()
  return getSecurityStatus()
}

function safeBrowsingApiKey(): string {
  try {
    return String(getSettings().safeBrowsingApiKey || '').trim() || String(process.env.GOOGLE_SAFE_BROWSING_API_KEY || '').trim()
  } catch {
    return String(process.env.GOOGLE_SAFE_BROWSING_API_KEY || '').trim()
  }
}

function getSbConfig(): SecurityConfig {
  const s = getSettings()
  return {
    safeBrowsing: s.safeBrowsing,
    httpsOnly: s.httpsOnly,
    warnInsecure: s.warnInsecure,
    passwordBreachCheck: s.passwordBreachCheck,
    blockAds: s.blockAds,
    blockTrackers: s.blockTrackers,
    downloadScanning: s.downloadScanning,
  }
}

export function initSafeBrowsing(): void {
  if (sbUpdateTimer) {
    clearInterval(sbUpdateTimer)
    sbUpdateTimer = null
  }
  const cfg = getSbConfig()
  sbMode = cfg.safeBrowsing
  sbEnabled = sbMode !== 'none'

  if (!sbEnabled) return

  if (!fs.existsSync(SB_CACHE_DIR)) fs.mkdirSync(SB_CACHE_DIR, { recursive: true })

  // Load cached hash lists and public-feed entries before the first request.
  loadCachedThreatLists()
  loadCachedFeeds()

  sbUpdateTimer = setInterval(() => {
    void updateSafeBrowsingLists().catch((error) => log.warn('[SafeBrowsing] Refresh failed:', error))
  }, SB_UPDATE_INTERVAL)
  void updateSafeBrowsingLists().catch((error) => log.warn('[SafeBrowsing] Initial refresh failed:', error))
}

async function loadCachedThreatLists(): Promise<void> {
  const cacheFile = path.join(SB_CACHE_DIR, 'threat-lists.json')
  if (fs.existsSync(cacheFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'))
      for (const [listName, prefixes] of Object.entries(data)) {
        threatLists.set(listName, new Set(prefixes as string[]))
      }
      log.log(`[SafeBrowsing] Loaded ${threatLists.size} cached threat lists`)
    } catch (e) {
      log.warn('[SafeBrowsing] Failed to load cached lists:', e)
    }
  }
}

async function saveCachedThreatLists(): Promise<void> {
  const cacheFile = path.join(SB_CACHE_DIR, 'threat-lists.json')
  const data: Record<string, string[]> = {}
  for (const [listName, prefixes] of threatLists.entries()) {
    data[listName] = Array.from(prefixes)
  }
  fs.writeFileSync(cacheFile, JSON.stringify(data))
}

function loadCachedFeeds(): void {
  try {
    if (!fs.existsSync(FEED_CACHE_FILE)) return
    const data = JSON.parse(fs.readFileSync(FEED_CACHE_FILE, 'utf-8')) as {
      urls?: string[]
      hosts?: string[]
      feeds?: number
      updatedAt?: number | null
    }
    if (Array.isArray(data.urls)) for (const url of data.urls) if (typeof url === 'string') feedUrls.add(url)
    if (Array.isArray(data.hosts)) for (const host of data.hosts) if (typeof host === 'string') feedHosts.add(host)
    feedState = {
      feeds: Number(data.feeds) || 0,
      urls: feedUrls.size,
      hosts: feedHosts.size,
      updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : null,
    }
    log.log(`[SafeBrowsing] Loaded ${feedUrls.size} feed URLs and ${feedHosts.size} hosts`)
  } catch (error) {
    log.warn('[SafeBrowsing] Could not load cached threat feeds:', error)
  }
}

function saveCachedFeeds(): void {
  try {
    fs.writeFileSync(
      FEED_CACHE_FILE,
      JSON.stringify({
        urls: Array.from(feedUrls),
        hosts: Array.from(feedHosts),
        feeds: feedState.feeds,
        updatedAt: feedState.updatedAt,
      })
    )
  } catch (error) {
    log.warn('[SafeBrowsing] Could not persist threat feeds:', error)
  }
}

function normalizeFeedUrl(raw: string): { url: string; host: string } | null {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    parsed.hash = ''
    let normalized = parsed.href
    if (normalized.endsWith('/')) normalized = normalized.slice(0, -1)
    return { url: normalized.toLowerCase(), host: parsed.hostname.toLowerCase() }
  } catch {
    return null
  }
}

function addThreatEntry(rawUrl: string, rawHost?: string): boolean {
  let added = false
  if (rawHost) {
    const host = rawHost.trim().toLowerCase()
    if (host && host.includes('.') && !feedHosts.has(host)) {
      feedHosts.add(host)
      added = true
    }
  }
  if (rawUrl) {
    const normalized = normalizeFeedUrl(rawUrl)
    if (normalized) {
      if (!feedUrls.has(normalized.url)) {
        feedUrls.add(normalized.url)
        added = true
      }
      if (normalized.host && !feedHosts.has(normalized.host)) {
        feedHosts.add(normalized.host)
      }
    }
  }
  return added
}

async function fetchFeed(
  feed: (typeof THREAT_FEEDS)[number]
): Promise<{ name: string; added: number; error?: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const response = await fetch(feed.url, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Ariadne/0.3 (+https://github.com/ariadne-browser)', Accept: 'text/plain,text/csv,*/*' },
    })
    if (!response.ok) return { name: feed.name, added: 0, error: `HTTP ${response.status}` }
    const text = await response.text()
    let added = 0
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue
      if (feed.kind === 'hosts') {
        // Domain lists are either plain hosts, Adblock `||host^` rules, or
        // hosts-file rows such as `0.0.0.0 evil.example`.
        let host = trimmed
        if (host.startsWith('||')) host = host.slice(2)
        if (host.endsWith('^')) host = host.slice(0, -1)
        if (/^0\.0\.0\.0\s+/.test(host)) host = host.replace(/^0\.0\.0\.0\s+/, '')
        host = host.split(/[\s/]/)[0].toLowerCase()
        if (/^[a-z0-9._:-]+$/.test(host) && host.includes('.') && addThreatEntry('', host)) added += 1
      } else if (feed.kind === 'openphish') {
        if (/^https?:\/\//i.test(trimmed) && addThreatEntry(trimmed)) added += 1
      }
    }
    return { name: feed.name, added }
  } catch (error) {
    return {
      name: feed.name,
      added: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    clearTimeout(timer)
  }
}

async function updatePublicFeeds(): Promise<void> {
  let feeds = 0
  const errors: string[] = []
  for (const feed of THREAT_FEEDS) {
    const result = await fetchFeed(feed)
    if (result.error) errors.push(`${result.name}: ${result.error}`)
    else {
      feeds += 1
      if (result.added === 0) log.log(`[SafeBrowsing] ${result.name}: no new entries`)
    }
  }
  feedState = {
    feeds,
    urls: feedUrls.size,
    hosts: feedHosts.size,
    updatedAt: Date.now(),
    lastError: errors.length ? errors.join('; ') : undefined,
  }
  saveCachedFeeds()
  log.log(`[SafeBrowsing] Threat feeds ready: ${feedUrls.size} URLs, ${feedHosts.size} hosts`)
}

async function updateSafeBrowsingLists(): Promise<void> {
  const apiKey = safeBrowsingApiKey()
  if (apiKey) {
    const threatTypes = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION']
    for (const threatType of threatTypes) {
      try {
        const response = await fetch(`${SAFE_BROWSING_API}/threatListUpdates:fetch?key=${encodeURIComponent(apiKey)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            client: { clientId: 'ariadne', clientVersion: app.getVersion() },
            listUpdateRequests: [{
              threatType,
              platformType: 'ANY_PLATFORM',
              threatEntryType: 'URL',
              constraints: { supportedCompressions: ['RAW'] },
            }],
          }),
        })

        if (!response.ok) {
          log.warn(`[SafeBrowsing] Failed to fetch ${threatType}: ${response.status}`)
          continue
        }

        const data = (await response.json()) as {
          listUpdateResponses?: Array<{
            threatType?: string
            platformType?: string
            threatEntryType?: string
            additions?: Array<{ rawHashes?: { prefixSize?: number; rawHashes?: string } }>
          }>
        }
        for (const update of data.listUpdateResponses || []) {
          if (!update.threatType || !update.additions) continue
          const listName = `${update.threatType}_${update.platformType}_${update.threatEntryType}`
          const prefixes = new Set<string>()
          for (const addition of update.additions) {
            const raw = addition.rawHashes
            if (!raw?.rawHashes) continue
            const prefixSize = Number(raw.prefixSize) || 4
            const bytes = Buffer.from(raw.rawHashes, 'base64')
            for (let offset = 0; offset + prefixSize <= bytes.length; offset += prefixSize) {
              prefixes.add(bytes.subarray(offset, offset + prefixSize).toString('hex'))
            }
          }
          threatLists.set(listName, prefixes)
        }
      } catch (e) {
        log.error(`[SafeBrowsing] Error updating ${threatType}:`, e)
      }
    }

    if (threatLists.size > 0) await saveCachedThreatLists()
    log.log(`[SafeBrowsing] Updated ${threatLists.size} Google threat lists`)
  } else {
    log.log('[SafeBrowsing] No Google API key configured; using keyless public feeds')
  }

  await updatePublicFeeds()
}

function hashUrlPrefix(url: string, prefixSize: number = 4): string {
  // SHA-256 prefix matching per Safe Browsing API v4. `prefixSize` is bytes,
  // and hex output uses two characters per byte.
  const hash = crypto.createHash('sha256').update(url).digest('hex')
  return hash.substring(0, prefixSize * 2)
}

function checkLocalFeeds(url: URL): string | null {
  let normalized = url.href
  if (normalized.endsWith('/')) normalized = normalized.slice(0, -1)
  if (feedUrls.has(normalized.toLowerCase())) return 'phishing'
  const host = url.hostname.toLowerCase()
  const parts = host.split('.')
  for (let index = 0; index < parts.length - 1; index += 1) {
    const candidate = parts.slice(index).join('.')
    if (feedHosts.has(candidate)) return 'phishing'
  }
  return null
}

async function lookupGoogleSafeBrowsing(url: string): Promise<{ safe: boolean; threatType?: string } | null> {
  const apiKey = safeBrowsingApiKey()
  if (!apiKey) return null
  const cached = googleVerdicts.get(url)
  if (cached && cached.expires > Date.now()) return { safe: cached.safe, threatType: cached.threatType }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 4000)
  try {
    const response = await fetch(`${SAFE_BROWSING_API}/threatMatches:find?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        client: { clientId: 'ariadne', clientVersion: app.getVersion() },
        threatInfo: {
          threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
          platformTypes: ['ANY_PLATFORM'],
          threatEntryTypes: ['URL'],
          threatEntries: [{ url }],
        },
      }),
    })
    if (!response.ok) return null
    const data = (await response.json()) as {
      matches?: Array<{ threatType?: string }>
    }
    const threatType = data.matches?.[0]?.threatType?.toLowerCase()
    const verdict = threatType ? { safe: false, threatType } : { safe: true }
    googleVerdicts.set(url, { ...verdict, expires: Date.now() + 10 * 60 * 1000 })
    if (googleVerdicts.size > 500) {
      const now = Date.now()
      for (const [key, value] of googleVerdicts) if (value.expires <= now) googleVerdicts.delete(key)
    }
    return verdict
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function checkUrlSafe(
  url: string,
  options: { online?: boolean } = {}
): Promise<{ safe: boolean; threatType?: string }> {
  const cfg = getSbConfig()
  if (cfg.safeBrowsing === 'none') return { safe: true }

  let threatType: string | null = null
  try {
    threatType = checkLocalFeeds(new URL(url))
  } catch {
    return { safe: true }
  }

  if (!threatType) {
    const prefix = hashUrlPrefix(url, 4)
    const fullHash = crypto.createHash('sha256').update(url).digest('hex')
    for (const [listName, prefixes] of threatLists.entries()) {
      if (prefixes.has(prefix)) {
        threatType = listName.split('_')[0].toLowerCase()
        break
      }
    }
    if (!threatType) {
      for (const [listName, prefixes] of threatLists.entries()) {
        if (prefixes.has(fullHash)) {
          threatType = listName.split('_')[0].toLowerCase()
          break
        }
      }
    }
  }

  // Real-time Google lookup is only worth the latency for top-level
  // navigations, and only when the user supplied an API key.
  if (!threatType && options.online) {
    const verdict = await lookupGoogleSafeBrowsing(url)
    if (verdict && !verdict.safe) threatType = verdict.threatType || 'malware'
  }

  if (!threatType) return { safe: true }
  return sbMode === 'enhanced'
    ? { safe: false, threatType }
    : { safe: true, threatType }
}

// --- HTTPS-Only, DNT, ad/tracker blocking and insecure warnings ------------
// Electron allows a single webRequest listener per event per session. These
// used to register separately and overwrite one another (enabling HTTPS-only
// silently disabled ad blocking, and the security headers replaced the HTTP
// warning listener). Register once and read the current settings per request
// so every toggle in Settings takes effect immediately.
const configuredNetworkSessions = new WeakSet<Session>()
const liveSessions = new Set<Session>()

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  )
}

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

const TRACKER_HOSTS = new Set([
  'google-analytics.com',
  'googletagmanager.com',
  'googletagservices.com',
  'connect.facebook.net',
  'pixel.facebook.com',
  'an.facebook.com',
  'bat.bing.com',
  'clarity.ms',
  'analytics.yahoo.com',
  'analytics.twitter.com',
  'chartbeat.com',
  'chartbeat.net',
  'clicktale.net',
  'conviva.com',
  'demdex.net',
  'everesttech.net',
  'exelator.com',
  'hotjar.com',
  'mixpanel.com',
  'segment.com',
  'segment.io',
  'amplitude.com',
  'heap.io',
  'fullstory.com',
  'logrocket.com',
  'mouseflow.com',
  'crazyegg.com',
  'optimizely.com',
  'newrelic.com',
  'nr-data.net',
  'sentry.io',
  'adobedtm.com',
  'omniture.com',
  '2o7.net',
  'imrworldwide.com',
  'comscore.com',
  'scorecardresearch.com',
  'quantserve.com',
  'quantcast.com',
  'krxd.net',
  'bluekai.com',
  'tidaltv.com',
  'tynt.com',
  'nielsen.com',
  'omtrdc.net',
])

function isTrackerDomain(domain: string): boolean {
  for (const tracker of TRACKER_HOSTS) {
    if (hostMatches(domain, tracker)) return true
  }
  return false
}

// Host-level fallback used by the live webRequest handler. EasyList is still
// downloaded for Chromium's declarative rules where available, but Electron
// sessions do not consistently expose declarativeNetRequest, so the built-in
// set keeps blocking predictable across platforms.
const FALLBACK_BLOCKED_DOMAINS: string[] = [
  'doubleclick.net',
  'google-analytics.com',
  'googlesyndication.com',
  'adservice.google.com',
  'pagead2.googlesyndication.com',
  'analytics.google.com',
  'googleadservices.com',
  'googletagmanager.com',
  'googletagservices.com',
  'pagead1.googlesyndication.com',
  'pagead3.googlesyndication.com',
  'connect.facebook.net',
  'pixel.facebook.com',
  'an.facebook.com',
  'bat.bing.com',
  'clarity.ms',
  'ads.yahoo.com',
  'analytics.yahoo.com',
  'ads.twitter.com',
  'analytics.twitter.com',
  'amazon-adsystem.com',
  'aax.amazon-adsystem.com',
  'outbrain.com',
  'taboola.com',
  'trc.taboola.com',
  'criteo.com',
  'static.criteo.net',
  'rubiconproject.com',
  'fastlane.rubiconproject.com',
  'pubmatic.com',
  'image6.pubmatic.com',
  'openx.net',
  'us.openx.net',
  'appnexus.com',
  'ib.adnxs.com',
  'casalemedia.com',
  'as.casalemedia.com',
  'adnxs.com',
  'adroll.com',
  'adsrvr.org',
  'adtechus.com',
  'advertising.com',
  'bidswitch.net',
  'bluekai.com',
  'chartbeat.com',
  'chartbeat.net',
  'clicktale.net',
  'connatix.com',
  'contextweb.com',
  'conviva.com',
  'demdex.net',
  'dotomi.com',
  'everesttech.net',
  'exelator.com',
  'exoclick.com',
  'indexexchange.com',
  'insightexpressai.com',
  'krxd.net',
  'liverail.com',
  'mathtag.com',
  'mediamath.com',
  'mediaplex.com',
  'moatads.com',
  'mopub.com',
  'nexac.com',
  'nielsen.com',
  'omtrdc.net',
  'quantserve.com',
  'quantcast.com',
  'revsci.net',
  'rfihub.com',
  'scorecardresearch.com',
  'serving-sys.com',
  'sharethrough.com',
  'smartadserver.com',
  'sonobi.com',
  'spotxchange.com',
  'teads.tv',
  'tidaltv.com',
  'turn.com',
  'tynt.com',
  'undertone.com',
  'unrulymedia.com',
  'valueclick.com',
  'yieldmanager.com',
  'zedo.com',
  'zeta-global.com',
  'hotjar.com',
  'mixpanel.com',
  'segment.com',
  'segment.io',
  'amplitude.com',
  'heap.io',
  'fullstory.com',
  'logrocket.com',
  'mouseflow.com',
  'crazyegg.com',
  'optimizely.com',
  'newrelic.com',
  'nr-data.net',
  'sentry.io',
  'adobedtm.com',
  'omniture.com',
  '2o7.net',
  'imrworldwide.com',
  'comscore.com',
]

const FALLBACK_BLOCKED_SET = new Set(FALLBACK_BLOCKED_DOMAINS)

function isBlockedHost(host: string, cfg: SecurityConfig): boolean {
  if (!cfg.blockAds && !cfg.blockTrackers) return false
  const parts = host.split('.')
  for (let index = 0; index < parts.length - 1; index += 1) {
    const candidate = parts.slice(index).join('.')
    if (TRACKER_HOSTS.has(candidate)) return cfg.blockTrackers
    if (!cfg.blockAds) continue
    if (FALLBACK_BLOCKED_SET.has(candidate)) return cfg.blockAds
  }
  return false
}

function isAllowlisted(host: string, referrer?: string): boolean {
  let referrerHost = ''
  if (referrer) {
    try {
      referrerHost = new URL(referrer).hostname.toLowerCase()
    } catch {
      referrerHost = ''
    }
  }
  return allowlist.some(
    (site) => hostMatches(host, site) || (referrerHost !== '' && hostMatches(referrerHost, site))
  )
}

function installNetworkHandlers(ses: Session): void {
  if (configuredNetworkSessions.has(ses)) return
  configuredNetworkSessions.add(ses)
  liveSessions.add(ses)

  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    if (getSettings().doNotTrack) details.requestHeaders['DNT'] = '1'
    callback({ requestHeaders: details.requestHeaders })
  })

  ses.webRequest.onBeforeRequest((details, callback) => {
    try {
      const cfg = getSettings()
      let url: URL
      try {
        url = new URL(details.url)
      } catch {
        callback({})
        return
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        callback({})
        return
      }

      // Safe Browsing is a navigation-level check. Running an async threat
      // lookup for every image, font and script on a heavy page added latency
      // to hundreds of requests and made sites feel broken. Only top-level
      // documents and frames are checked; subresources use the static lists.
      const isNavigation = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame'
      if (cfg.safeBrowsing !== 'none' && isNavigation) {
        checkUrlSafe(details.url, { online: details.resourceType === 'mainFrame' }).then(({ safe, threatType }) => {
          if (threatType) {
            log.warn(`[SafeBrowsing] ${safe ? 'Warning' : 'Blocked'} ${threatType}: ${details.url}`)
            broadcast('safe-browsing-warning', { url: details.url, threatType })
          }
          if (!safe) {
            callback({ cancel: true })
            return
          }
          continueRequestChecks(details, cfg, callback)
        }).catch(() => continueRequestChecks(details, cfg, callback))
        return
      }

      continueRequestChecks(details, cfg, callback)
    } catch {
      callback({})
    }
  })

  ses.webRequest.onHeadersReceived((details, callback) => {
    try {
      const cfg = getSettings()
      if (cfg.warnInsecure && details.url.startsWith('http://')) {
        const host = new URL(details.url).hostname
        if (!isPrivateHostname(host)) log.warn('[Security] Insecure HTTP navigation:', details.url)
      }
    } catch {
      /* ignore malformed URLs in the warning path */
    }

    const responseHeaders = { ...(details.responseHeaders || {}) }
    // Header names are case-insensitive. Writing a second "Content-Security-
    // Policy" key next to a site's lowercase `content-security-policy` made
    // Chromium enforce BOTH policies, which blocked cross-origin images,
    // fonts, frames and scripts on many sites. A browser must never invent a
    // CSP for the open web: fill in only conservative headers that are absent.
    const hasHeader = (name: string): boolean =>
      Object.keys(responseHeaders).some((key) => key.toLowerCase() === name.toLowerCase())
    if (!hasHeader('X-Content-Type-Options')) responseHeaders['X-Content-Type-Options'] = ['nosniff']
    if (!hasHeader('Referrer-Policy')) responseHeaders['Referrer-Policy'] = ['strict-origin-when-cross-origin']
    callback({ responseHeaders })
  })
}

function continueRequestChecks(details: Electron.OnBeforeRequestListenerDetails, cfg: SecurityConfig, callback: (response: { cancel?: boolean; redirectURL?: string }) => void): void {
  let url: URL
  try {
    url = new URL(details.url)
  } catch {
    callback({})
    return
  }

  if (cfg.httpsOnly && url.protocol === 'http:' && !isPrivateHostname(url.hostname)) {
    callback({ redirectURL: `https://${details.url.slice('http://'.length)}` })
    return
  }

  // Never block a top-level navigation with the ad/tracker fallback. If the
  // user explicitly opens a domain, that is their decision; blocking here just
  // produces a blank page with no explanation. Subresources still follow the
  // configured lists.
  const isMainFrame = details.resourceType === 'mainFrame'
  if (!isMainFrame && (cfg.blockAds || cfg.blockTrackers)) {
    const host = url.hostname.toLowerCase()
    if (!isAllowlisted(host, details.referrer) && isBlockedHost(host, cfg)) {
      callback({ cancel: true })
      return
    }
  }

  callback({})
}

// --- HTTPS-Only Mode ---
export function applyHttpsOnly(ses: Session, _enabled?: boolean): void {
  installNetworkHandlers(ses)
}

// --- Insecure Site Warnings ---
export function applyInsecureWarnings(ses: Session, _enabled?: boolean, _warnPrivate?: boolean): void {
  installNetworkHandlers(ses)
}

// --- Ad/Tracker Blocking (declarativeNetRequest) ---
const ADBLOCK_RULES_FILE = path.join(app.getPath('userData'), 'adblock-rules.json')
type ListType = 'ads' | 'trackers' | 'annoyances'
const ADBLOCK_LIST_URLS: Array<{ url: string; type: ListType }> = [
  { url: 'https://easylist.to/easylist/easylist.txt', type: 'ads' },
  { url: 'https://easylist.to/easylist/easyprivacy.txt', type: 'trackers' },
  { url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances.txt', type: 'annoyances' },
]

const ADBLOCK_ALLOWLIST_FILE = path.join(app.getPath('userData'), 'adblock-allowlist.json')

let adblockRules: any[] = []
let ruleIdCounter = 1
let allowlist: string[] = []

export async function initAdBlocker(ses: Session): Promise<void> {
  // Always install and load the rules: the request handler checks the live
  // blockAds/blockTrackers settings, so turning either toggle back on must not
  // require an app restart.
  installNetworkHandlers(ses)
  await loadAllowlist()
  if (adblockRules.length === 0) await loadAdBlockRules()
  await applyAdBlockRules(ses)
}

async function loadAllowlist(): Promise<void> {
  if (fs.existsSync(ADBLOCK_ALLOWLIST_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(ADBLOCK_ALLOWLIST_FILE, 'utf-8'))
      allowlist = data.sites || []
      log.log(`[AdBlock] Loaded ${allowlist.length} sites from allowlist`)
    } catch {}
  }
}

async function saveAllowlist(): Promise<void> {
  fs.writeFileSync(ADBLOCK_ALLOWLIST_FILE, JSON.stringify({ sites: allowlist }, null, 2))
}

export function getAdBlockAllowlist(): string[] {
  return [...allowlist]
}

export async function addAdBlockAllowlistSite(domain: string): Promise<void> {
  const normalized = domain.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '')
  if (!allowlist.includes(normalized)) {
    allowlist.push(normalized)
    await saveAllowlist()
    await refreshAdBlockLists()
  }
}

export async function removeAdBlockAllowlistSite(domain: string): Promise<void> {
  const normalized = domain.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '')
  allowlist = allowlist.filter(s => s !== normalized)
  await saveAllowlist()
  await refreshAdBlockLists()
}

async function loadAdBlockRules(): Promise<void> {
  if (fs.existsSync(ADBLOCK_RULES_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(ADBLOCK_RULES_FILE, 'utf-8'))
      adblockRules = data.rules || []
      ruleIdCounter = data.nextId || 1
      log.log(`[AdBlock] Loaded ${adblockRules.length} rules from cache`)
      return
    } catch {}
  }

  adblockRules = generateBuiltinRules()
  await saveAdBlockRules()
}

function generateBuiltinRules(): any[] {
  const rules: any[] = []
  let id = 1

  const blockDomains = [
    'doubleclick.net',
    'google-analytics.com',
    'googlesyndication.com',
    'facebook.net/tr',
    'adservice.google.com',
    'pagead2.googlesyndication.com',
    'analytics.google.com',
    'connect.facebook.net',
    'pixel.facebook.com',
    'bat.bing.com',
    'ads.yahoo.com',
  ]

  for (const domain of blockDomains) {
    rules.push({
      id: id++,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: `||${domain}^`, resourceTypes: ['script', 'image', 'xmlhttprequest', 'sub_frame'] },
    })
  }

  ruleIdCounter = id
  return rules
}

function parseEasyList(text: string, listType: 'ads' | 'trackers' | 'annoyances'): any[] {
  const rules: any[] = []
  const lines = text.split('\n')
  
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('!') || trimmed.startsWith('[')) continue
    
    // Skip exception rules (@@) for now
    if (trimmed.startsWith('@@')) continue
    
    // Convert Adblock Plus filter to declarativeNetRequest rule
    let urlFilter = trimmed
    
    // Handle domain restrictions (e.g., "||example.com^$domain=example.org")
    const domainMatch = trimmed.match(/\$domain=([^,\s]+)/)
    const domains = domainMatch ? domainMatch[1].split('|') : undefined
    
    // Clean up the filter
    urlFilter = trimmed
      .replace(/\$.*$/, '') // Remove options
      .replace(/^\|\|/, '||') // Keep domain anchor
      .replace(/\^$/, '') // Remove separator anchor
      .replace(/^\|/, '') // Remove start anchor
      .replace(/\|$/, '') // Remove end anchor
    
    if (!urlFilter || urlFilter.length < 3) continue
    
    // Determine resource types based on list type
    const resourceTypes = listType === 'trackers' 
      ? ['script', 'xmlhttprequest', 'image', 'sub_frame']
      : ['script', 'image', 'xmlhttprequest', 'sub_frame', 'stylesheet']
    
    rules.push({
      id: ruleIdCounter++,
      priority: 1,
      action: { type: 'block' },
      condition: {
        urlFilter,
        resourceTypes,
        ...(domains ? { domains } : {}),
        ...(domains ? { excludedDomains: domains.filter(d => d.startsWith('~')).map(d => d.substring(1)) } : {}),
      },
    })
  }
  
  return rules
}

export async function downloadAndParseLists(): Promise<void> {
  log.log('[AdBlock] Downloading filter lists...')
  let newRules = generateBuiltinRules()
  ruleIdCounter = newRules.length + 1
  
  for (const list of ADBLOCK_LIST_URLS) {
    try {
      const response = await fetch(list.url)
      if (!response.ok) {
        log.warn(`[AdBlock] Failed to download ${list.url}: ${response.status}`)
        continue
      }
      const text = await response.text()
      const parsed = parseEasyList(text, list.type)
      log.log(`[AdBlock] Parsed ${parsed.length} rules from ${list.type}`)
      newRules = newRules.concat(parsed)
    } catch (e) {
      log.error(`[AdBlock] Error downloading ${list.url}:`, e)
    }
  }
  
  // Apply allowlist exceptions
  newRules = applyAllowlistExceptions(newRules)
  
  adblockRules = newRules
  await saveAdBlockRules()
  log.log(`[AdBlock] Total rules: ${adblockRules.length}`)
}

function applyAllowlistExceptions(rules: any[]): any[] {
  if (allowlist.length === 0) return rules
  
  // For each rule, add excludedDomains for allowlisted sites
  return rules.map(rule => {
    if (rule.condition && rule.condition.urlFilter) {
      return {
        ...rule,
        condition: {
          ...rule.condition,
          excludedDomains: [...(rule.condition.excludedDomains || []), ...allowlist],
        },
      }
    }
    return rule
  })
}

export async function refreshAdBlockLists(): Promise<void> {
  await downloadAndParseLists()
  await saveAdBlockRules()

  // Re-apply declarative rules to every session we have configured.
  for (const ses of liveSessions) {
    try {
      await applyAdBlockRules(ses)
    } catch {
      // Session may have been destroyed while the app was shutting down.
    }
  }
}

async function saveAdBlockRules(): Promise<void> {
  fs.writeFileSync(ADBLOCK_RULES_FILE, JSON.stringify({ rules: adblockRules, nextId: ruleIdCounter }))
}

async function applyAdBlockRules(ses: Session): Promise<void> {
  if (adblockRules.length === 0) return

  try {
    // Try declarativeNetRequest first (works on defaultSession)
    let dnr = (ses as any).declarativeNetRequest
    if (!dnr) {
      try { dnr = (session as any).defaultSession?.declarativeNetRequest } catch {}
    }
    if (!dnr && (ses as any).webContents) {
      dnr = (ses as any).webContents.session?.declarativeNetRequest
    }
    
    if (dnr && typeof dnr.getDynamicRules === 'function') {
      const existing = await dnr.getDynamicRules()
      await dnr.updateDynamicRules({
        removeRuleIds: existing.map((r: any) => r.id),
        addRules: adblockRules,
      })
      log.log(`[AdBlock] Applied ${adblockRules.length} declarative rules`)
    } else {
      log.warn('[AdBlock] declarativeNetRequest not available, using webRequest fallback')
    }
  } catch (e) {
    log.error('[AdBlock] Failed to apply rules:', e)
  }
}

// --- Download Scanning ---
export function initDownloadScanner(): void {
  // Hook into download manager to scan files
  // Uses local YARA rules or uploads hash to VirusTotal (privacy: hash only)
}

// --- Password Breach Checking (HaveIBeenPwned k-anonymity) ---
const HIBP_API = 'https://api.pwnedpasswords.com/range/'

export async function checkPasswordBreach(password: string): Promise<{ breached: boolean; count: number }> {
  const cfg = getSbConfig()
  if (!cfg.passwordBreachCheck) return { breached: false, count: 0 }

  const crypto = await import('crypto')
  const sha1 = crypto.createHash('sha1').update(password).digest('hex').toUpperCase()
  const prefix = sha1.substring(0, 5)
  const suffix = sha1.substring(5)

  try {
    const response = await fetch(`${HIBP_API}${prefix}`)
    if (!response.ok) return { breached: false, count: 0 }
    const text = await response.text()
    const lines = text.split('\n')
    for (const line of lines) {
      const [hashSuffix, count] = line.split(':')
      if (hashSuffix === suffix) {
        return { breached: true, count: parseInt(count, 10) }
      }
    }
    return { breached: false, count: 0 }
  } catch {
    return { breached: false, count: 0 }
  }
}

// --- Certificate Management ---
// Note: Electron's Session doesn't expose getCertificate/importCertificate directly
// These are available via webContents or require native modules

// --- Security Headers ---
export function applySecurityHeaders(ses: Session): void {
  installNetworkHandlers(ses)
}

// --- Cleanup ---
export function shutdownSecurity(): void {
  if (sbUpdateTimer) {
    clearInterval(sbUpdateTimer)
    sbUpdateTimer = null
  }
}