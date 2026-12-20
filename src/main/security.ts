import { Session, app, BrowserWindow, WebContents, webContents } from 'electron'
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

function requestDocumentHost(
  details: Electron.OnBeforeRequestListenerDetails,
  requestUrl: URL
): string {
  // `details.frame` and `referrer` are the most accurate initiator context.
  // Fall back to the tab URL only when the request metadata has none.
  try {
    const frameUrl = (details as any).frame?.url
    if (typeof frameUrl === 'string' && /^https?:/i.test(frameUrl)) {
      return new URL(frameUrl).hostname.toLowerCase()
    }
  } catch {}
  try {
    if (typeof details.referrer === 'string' && /^https?:/i.test(details.referrer)) {
      return new URL(details.referrer).hostname.toLowerCase()
    }
  } catch {}
  try {
    const id = (details as any).webContentsId
    const contents = typeof id === 'number' ? webContents.fromId(id) : null
    const pageUrl = contents && !contents.isDestroyed() ? contents.getURL() : ''
    if (pageUrl && /^https?:/i.test(pageUrl)) return new URL(pageUrl).hostname.toLowerCase()
  } catch {}
  return requestUrl.hostname.toLowerCase()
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
    let settled = false
    const finish = (response: { cancel?: boolean; redirectURL?: string }) => {
      if (settled) return
      settled = true
      callback(response)
    }
    try {
      const cfg = getSettings()
      let url: URL
      try {
        url = new URL(details.url)
      } catch {
        finish({})
        return
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        finish({})
        return
      }

      // Safe Browsing is a navigation-level check. Running an async threat
      // lookup for every image, font and script on a heavy page added latency
      // to hundreds of requests and made sites feel broken. Only top-level
      // documents and frames are checked; subresources use the static lists.
      const isNavigation = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame'
      if (cfg.safeBrowsing !== 'none' && isNavigation) {
        // A slow or offline threat lookup must never hold a navigation
        // hostage and leave the tab on a blank page.
        const timeout = new Promise<{ safe: boolean; threatType?: string }>((resolve) => {
          const timer = setTimeout(() => resolve({ safe: true }), 1500)
          timer.unref?.()
        })
        Promise.race([
          checkUrlSafe(details.url, { online: details.resourceType === 'mainFrame' }),
          timeout,
        ]).then(({ safe, threatType }) => {
          if (threatType) {
            log.warn(`[SafeBrowsing] ${safe ? 'Warning' : 'Blocked'} ${threatType}: ${details.url}`)
            broadcast('safe-browsing-warning', { url: details.url, threatType })
          }
          if (!safe) {
            finish({ cancel: true })
            return
          }
          continueRequestChecks(details, cfg, finish)
        }).catch(() => continueRequestChecks(details, cfg, finish))
        return
      }

      continueRequestChecks(details, cfg, finish)
    } catch {
      finish({})
    }
  })

  // Intentionally no response-header mutation. Injecting headers such as
  // X-Content-Type-Options or Referrer-Policy into every response broke some
  // sign-in/OAuth endpoints and strict content-type checks. Site headers are
  // left exactly as Chromium received them.
}

function continueRequestChecks(details: Electron.OnBeforeRequestListenerDetails, cfg: SecurityConfig, callback: (response: { cancel?: boolean; redirectURL?: string }) => void): void {
  try {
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

    const isMainFrame = details.resourceType === 'mainFrame'
    if (isMainFrame) {
      if (cfg.warnInsecure && url.protocol === 'http:' && !isPrivateHostname(url.hostname)) {
        log.warn('[Security] Insecure HTTP navigation:', details.url)
      }
      // Never block a top-level navigation with ad/tracker rules. The user
      // asked to open this site; blocking here produces a blank page.
      callback({})
      return
    }

    if ((cfg.blockAds || cfg.blockTrackers) && shouldBlockResourceRequest(details, url, cfg)) {
      callback({ cancel: true })
      return
    }
    callback({})
  } catch {
    callback({})
  }
}

// --- HTTPS-Only Mode ---
export function applyHttpsOnly(ses: Session, _enabled?: boolean): void {
  installNetworkHandlers(ses)
}

// --- Insecure Site Warnings ---
export function applyInsecureWarnings(ses: Session, _enabled?: boolean, _warnPrivate?: boolean): void {
  installNetworkHandlers(ses)
}

// --- Ad/Tracker Blocking (EasyList network + cosmetic filters) ---
// Electron's Session has no declarativeNetRequest API on most platforms, so
// downloaded filter lists are compiled into a compact matcher used directly by
// webRequest.onBeforeRequest, with cosmetic rules injected as user CSS.
const ADBLOCK_RULES_FILE = path.join(app.getPath('userData'), 'adblock-rules.json')
type ListType = 'ads' | 'trackers' | 'annoyances'
const ADBLOCK_LIST_URLS: Array<{ url: string; type: ListType }> = [
  { url: 'https://easylist.to/easylist/easylist.txt', type: 'ads' },
  { url: 'https://easylist.to/easylist/easyprivacy.txt', type: 'trackers' },
  { url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/annoyances.txt', type: 'annoyances' },
]

const ADBLOCK_ALLOWLIST_FILE = path.join(app.getPath('userData'), 'adblock-allowlist.json')
const ADBLOCK_CACHE_VERSION = 2

interface StoredNetworkRule {
  exception: boolean
  category: ListType
  pattern: string
  types?: string[]
  notTypes?: string[]
  thirdParty?: boolean
  includeDomains?: string[]
  excludeDomains?: string[]
  matchCase?: boolean
}

interface StoredCosmeticRule {
  selector: string
  hide: string[]
  exclude: string[]
  exception: boolean
}

interface CompiledNetworkRule extends StoredNetworkRule {
  regex: RegExp | null
  host?: string
  literal?: string
}

interface RuleBuckets {
  host: Map<string, CompiledNetworkRule[]>
  generic: CompiledNetworkRule[]
}

interface CosmeticBucket {
  hide: Set<string>
  allow: Set<string>
  exclude: Set<string>
}

interface CompiledCosmetic {
  genericHides: Set<string>
  genericExceptions: Set<string>
  domains: Map<string, CosmeticBucket>
}

const EMPTY_BUCKETS = (): RuleBuckets => ({ host: new Map(), generic: [] })
const EMPTY_COSMETIC = (): CompiledCosmetic => ({
  genericHides: new Set(),
  genericExceptions: new Set(),
  domains: new Map(),
})

let storedNetworkRules: StoredNetworkRule[] = []
let storedCosmeticRules: StoredCosmeticRule[] = []
let blockBuckets: RuleBuckets = EMPTY_BUCKETS()
let exceptionBuckets: RuleBuckets = EMPTY_BUCKETS()
let compiledCosmetic: CompiledCosmetic = EMPTY_COSMETIC()
let filterListsLoaded = false
let filterLoadPromise: Promise<void> | null = null
let downloadPromise: Promise<void> | null = null
let adblockDownloadAttempted = false

let allowlist: string[] = []
let allowlistLoaded = false

function normalizeAllowlistDomain(domain: string): string {
  return String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .replace(/^www\./, '')
    .replace(/\.$/, '')
}

function ensureAllowlistLoaded(): void {
  if (allowlistLoaded) return
  allowlistLoaded = true
  if (!fs.existsSync(ADBLOCK_ALLOWLIST_FILE)) return
  try {
    const data = JSON.parse(fs.readFileSync(ADBLOCK_ALLOWLIST_FILE, 'utf-8'))
    if (Array.isArray(data?.sites)) {
      allowlist = Array.from(
        new Set(data.sites.map((site: unknown) => normalizeAllowlistDomain(String(site || ''))).filter(Boolean))
      )
      log.log(`[AdBlock] Loaded ${allowlist.length} sites from allowlist`)
    }
  } catch {
    allowlist = []
  }
}

async function loadAllowlist(): Promise<void> {
  ensureAllowlistLoaded()
}

async function saveAllowlist(): Promise<void> {
  fs.writeFileSync(ADBLOCK_ALLOWLIST_FILE, JSON.stringify({ sites: allowlist }, null, 2))
}

function compilePatternRegex(pattern: string, matchCase: boolean): RegExp | null {
  let source = ''
  let body = pattern
  try {
    if (body.startsWith('/') && body.lastIndexOf('/') > 0) {
      const last = body.lastIndexOf('/')
      const inner = body.slice(1, last)
      if (!inner || inner.length > 1200) return null
      return new RegExp(inner, matchCase ? '' : 'i')
    }
    if (body.startsWith('||')) {
      body = body.slice(2)
      source += '^[a-z][a-z0-9+.-]*:\\/\\/(?:[^\\/?#]*\\.)?'
    } else if (body.startsWith('|')) {
      body = body.slice(1)
      source += '^'
    }
    let endAnchored = false
    if (body.endsWith('|')) {
      endAnchored = true
      body = body.slice(0, -1)
    }
    for (const char of body) {
      if (char === '*') source += '.*'
      else if (char === '^') source += '(?:[^a-zA-Z0-9_.%-]|$)'
      else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
    if (endAnchored) source += '$'
    if (!source || source.length > 6000) return null
    return new RegExp(source, matchCase ? '' : 'i')
  } catch {
    return null
  }
}

const RESOURCE_OPTION_MAP: Record<string, string> = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  xmlhttprequest: 'xhr',
  xhr: 'xhr',
  subdocument: 'subFrame',
  frame: 'subFrame',
  document: 'mainFrame',
  doc: 'mainFrame',
  main_frame: 'mainFrame',
  font: 'font',
  media: 'media',
  object: 'object',
  'object-subrequest': 'object',
  websocket: 'webSocket',
  ping: 'ping',
  beacon: 'ping',
  other: 'other',
  csp_report: 'cspReport',
}

const UNSUPPORTED_OPTION_PREFIXES = [
  'csp=',
  'redirect',
  'removeparam',
  'rewrite',
  'denyallow=',
  'to=',
  'method=',
  'header=',
  'permissions=',
]

function parseDomainOption(value: string): { include: string[]; exclude: string[]; valid: boolean } {
  const include: string[] = []
  const exclude: string[] = []
  for (const raw of String(value || '').split('|')) {
    const entry = raw.trim().toLowerCase()
    if (!entry) continue
    const negated = entry.startsWith('~')
    const domain = negated ? entry.slice(1) : entry
    if (!domain || !/^[a-z0-9.-]+$/.test(domain)) return { include, exclude, valid: false }
    if (negated) exclude.push(domain)
    else include.push(domain)
  }
  return { include, exclude, valid: true }
}

function parseNetworkRule(line: string, category: ListType): StoredNetworkRule | null {
  let working = line.trim()
  if (!working) return null
  let exception = false
  if (working.startsWith('@@')) {
    exception = true
    working = working.slice(2)
  }
  if (!working) return null

  let pattern = working
  let optionText = ''
  if (working.startsWith('/')) {
    const close = working.lastIndexOf('/')
    if (close > 0) {
      pattern = working.slice(0, close + 1)
      if (working[close + 1] === '$') optionText = working.slice(close + 2)
    }
  } else {
    let escaped = false
    for (let index = 0; index < working.length; index += 1) {
      const char = working[index]
      if (char === '\\') {
        escaped = !escaped
        continue
      }
      if (char === '$' && !escaped) {
        pattern = working.slice(0, index)
        optionText = working.slice(index + 1)
        break
      }
      escaped = false
    }
  }
  if (!pattern || pattern.length < 2 || pattern.length > 3000) return null

  const rule: StoredNetworkRule = {
    exception,
    category,
    pattern,
    types: [],
    notTypes: [],
    includeDomains: [],
    excludeDomains: [],
  }

  if (optionText) {
    for (const rawOption of optionText.split(',')) {
      const option = rawOption.trim().toLowerCase()
      if (!option) continue
      if (option === 'third-party' || option === '3p') {
        rule.thirdParty = true
        continue
      }
      if (option === '~third-party' || option === 'first-party' || option === '1p') {
        rule.thirdParty = false
        continue
      }
      if (option === '~first-party' || option === 'strict3p') {
        rule.thirdParty = true
        continue
      }
      if (option === 'match-case') {
        rule.matchCase = true
        continue
      }
      if (option === 'important') continue
      if (
        option === 'badfilter' ||
        option === 'generichide' ||
        option === 'elemhide' ||
        option === 'specifichide' ||
        option === 'popup' ||
        option === 'all' ||
        option === 'empty' ||
        option === 'mp4' ||
        option === 'inline-script' ||
        option === 'inline-font' ||
        option === 'webrtc' ||
        option === 'strict1p' ||
        option === 'strict3p' ||
        UNSUPPORTED_OPTION_PREFIXES.some((prefix) => option.startsWith(prefix))
      ) {
        return null
      }
      if (option.startsWith('domain=') || option.startsWith('from=')) {
        const parsed = parseDomainOption(option.slice(option.indexOf('=') + 1))
        if (!parsed.valid) return null
        rule.includeDomains!.push(...parsed.include)
        rule.excludeDomains!.push(...parsed.exclude)
        continue
      }
      const negated = option.startsWith('~')
      const base = negated ? option.slice(1) : option
      const mapped = RESOURCE_OPTION_MAP[base]
      if (mapped) {
        if (negated) rule.notTypes!.push(mapped)
        else rule.types!.push(mapped)
        continue
      }
      // Unknown modifier/type: skip the filter instead of risking an
      // over-broad rule that breaks a site or sign-in flow.
      return null
    }
  }

  // Top-level document loads are never blocked by ad/tracker filters.
  if (rule.types!.length > 0 && rule.types!.every((type) => type === 'mainFrame')) return null
  if (rule.notTypes!.includes('mainFrame') && rule.types!.length === 0) {
    // Applies to everything except documents; documents are skipped anyway.
  }
  return rule
}

function compileNetworkRule(rule: StoredNetworkRule): CompiledNetworkRule | null {
  const regex = compilePatternRegex(rule.pattern, Boolean(rule.matchCase))
  if (!regex) return null
  const compiled: CompiledNetworkRule = { ...rule, regex }
  if (!rule.pattern.startsWith('/')) {
    if (rule.pattern.startsWith('||')) {
      const rest = rule.pattern.slice(2)
      const boundary = rest.search(/[\/^*|^?:]/)
      const candidate = (boundary >= 0 ? rest.slice(0, boundary) : rest).toLowerCase()
      if (candidate && candidate.includes('.') && /^[a-z0-9.-]+$/.test(candidate)) {
        compiled.host = candidate.replace(/\.$/, '')
      }
    }
    if (!compiled.host) {
      const body = rule.pattern.replace(/^(\|\||\|)/, '').replace(/\|$/, '')
      const parts = body.split(/[*^|]+/).filter((part) => part.length >= 3)
      parts.sort((a, b) => b.length - a.length)
      const literal = parts[0]
      if (literal) compiled.literal = (rule.matchCase ? literal : literal.toLowerCase())
    }
  }
  return compiled
}

function pushRule(buckets: RuleBuckets, rule: CompiledNetworkRule): void {
  if (rule.host) {
    const list = buckets.host.get(rule.host) || []
    list.push(rule)
    buckets.host.set(rule.host, list)
  } else {
    buckets.generic.push(rule)
  }
}

function compileCosmeticRules(rules: StoredCosmeticRule[]): CompiledCosmetic {
  const compiled: CompiledCosmetic = EMPTY_COSMETIC()
  const bucketFor = (domain: string): CosmeticBucket => {
    let bucket = compiled.domains.get(domain)
    if (!bucket) {
      bucket = { hide: new Set(), allow: new Set(), exclude: new Set() }
      compiled.domains.set(domain, bucket)
    }
    return bucket
  }
  for (const rule of rules) {
    if (!rule || typeof rule.selector !== 'string' || !rule.selector) continue
    const hide = Array.isArray(rule.hide) ? rule.hide : []
    const exclude = Array.isArray(rule.exclude) ? rule.exclude : []
    if (hide.length === 0) {
      if (rule.exception) compiled.genericExceptions.add(rule.selector)
      else {
        compiled.genericHides.add(rule.selector)
        for (const domain of exclude) bucketFor(domain).exclude.add(rule.selector)
      }
      continue
    }
    for (const domain of hide) {
      const bucket = bucketFor(domain)
      if (rule.exception) bucket.allow.add(rule.selector)
      else bucket.hide.add(rule.selector)
    }
    for (const domain of exclude) bucketFor(domain).exclude.add(rule.selector)
  }
  return compiled
}

function applyStoredFilterLists(network: StoredNetworkRule[], cosmetic: StoredCosmeticRule[]): void {
  storedNetworkRules = Array.isArray(network) ? network : []
  storedCosmeticRules = Array.isArray(cosmetic) ? cosmetic : []
  const blocks = EMPTY_BUCKETS()
  const exceptions = EMPTY_BUCKETS()
  for (const stored of storedNetworkRules) {
    if (!stored || typeof stored.pattern !== 'string') continue
    const compiled = compileNetworkRule(stored)
    if (!compiled) continue
    pushRule(compiled.exception ? exceptions : blocks, compiled)
  }
  blockBuckets = blocks
  exceptionBuckets = exceptions
  compiledCosmetic = compileCosmeticRules(storedCosmeticRules)
  log.log(
    `[AdBlock] Compiled ${storedNetworkRules.length} network rules (${blocks.generic.length + blocks.host.size} entries) and ${storedCosmeticRules.length} cosmetic rules`
  )
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`)
}

function domainListMatches(host: string, domains: string[] | undefined): boolean {
  if (!host || !domains || domains.length === 0) return false
  return domains.some((domain) => domainMatches(host, domain))
}

function registrableSite(host: string): string {
  const clean = host.toLowerCase().replace(/\.$/, '')
  const parts = clean.split('.')
  if (parts.length <= 2) return clean
  return parts.slice(-2).join('.')
}

function isThirdPartyRequest(requestHost: string, documentHost: string): boolean {
  if (!requestHost || !documentHost) return false
  if (requestHost === documentHost) return false
  return registrableSite(requestHost) !== registrableSite(documentHost)
}

function networkRuleMatches(
  rule: CompiledNetworkRule,
  url: string,
  urlLower: string,
  resourceType: string,
  documentHost: string,
  requestHost: string
): boolean {
  if (rule.types && rule.types.length > 0 && !rule.types.includes(resourceType)) return false
  if (rule.notTypes && rule.notTypes.includes(resourceType)) return false
  if (rule.thirdParty === true) {
    if (!documentHost || !isThirdPartyRequest(requestHost, documentHost)) return false
  } else if (rule.thirdParty === false) {
    if (!documentHost || isThirdPartyRequest(requestHost, documentHost)) return false
  }
  if (rule.includeDomains && rule.includeDomains.length > 0) {
    if (!domainListMatches(documentHost, rule.includeDomains)) return false
  }
  if (domainListMatches(documentHost, rule.excludeDomains)) return false
  if (rule.host && !domainMatches(requestHost, rule.host)) return false
  if (rule.literal) {
    const haystack = rule.matchCase ? url : urlLower
    if (!haystack.includes(rule.literal)) return false
  }
  try {
    return Boolean(rule.regex && rule.regex.test(url))
  } catch {
    return false
  }
}

function suffixHosts(host: string): string[] {
  const suffixes: string[] = []
  let current = host.toLowerCase().replace(/\.$/, '')
  while (current) {
    suffixes.push(current)
    const dot = current.indexOf('.')
    if (dot < 0) break
    current = current.slice(dot + 1)
  }
  return suffixes
}

function hasMatchingException(
  url: string,
  urlLower: string,
  resourceType: string,
  documentHost: string,
  requestHost: string
): boolean {
  const suffixes = suffixHosts(requestHost)
  for (const suffix of suffixes) {
    const rules = exceptionBuckets.host.get(suffix)
    if (!rules) continue
    for (const rule of rules) {
      if (networkRuleMatches(rule, url, urlLower, resourceType, documentHost, requestHost)) return true
    }
  }
  for (const rule of exceptionBuckets.generic) {
    if (rule.literal) {
      const haystack = rule.matchCase ? url : urlLower
      if (!haystack.includes(rule.literal)) continue
    }
    if (networkRuleMatches(rule, url, urlLower, resourceType, documentHost, requestHost)) return true
  }
  return false
}

function shouldBlockResourceRequest(
  details: Electron.OnBeforeRequestListenerDetails,
  url: URL,
  cfg: SecurityConfig
): boolean {
  ensureAllowlistLoaded()
  const requestHost = url.hostname.toLowerCase()
  const documentHost = requestDocumentHost(details, url)
  if (
    allowlist.some(
      (site) => domainMatches(requestHost, site) || (documentHost !== '' && domainMatches(documentHost, site))
    )
  ) {
    return false
  }

  // Built-in fallback host set keeps blocking working before/without a
  // downloaded EasyList cache.
  const resourceType = String(details.resourceType || 'other')
  const urlString = url.href
  const urlLower = urlString.toLowerCase()
  const suffixes = suffixHosts(requestHost)
  if (isBlockedHost(requestHost, cfg)) {
    // Explicit filter exceptions (for example a site's sign-in SDK script)
    // always win over the built-in fallback host list.
    return !hasMatchingException(urlString, urlLower, resourceType, documentHost, requestHost)
  }
  if (storedNetworkRules.length === 0) return false

  const tryRule = (rule: CompiledNetworkRule): boolean => {
    if (rule.category === 'trackers') {
      if (!cfg.blockTrackers) return false
    } else if (!cfg.blockAds) {
      return false
    }
    if (!networkRuleMatches(rule, urlString, urlLower, resourceType, documentHost, requestHost)) return false
    return !hasMatchingException(urlString, urlLower, resourceType, documentHost, requestHost)
  }

  for (const suffix of suffixes) {
    const rules = blockBuckets.host.get(suffix)
    if (!rules) continue
    for (const rule of rules) {
      if (tryRule(rule)) return true
    }
  }
  for (const rule of blockBuckets.generic) {
    if (tryRule(rule)) return true
  }
  return false
}

function parseCosmeticLine(line: string): StoredCosmeticRule | null {
  const marker = line.includes('#@#') ? '#@#' : '##'
  const index = line.indexOf(marker)
  if (index < 0) return null
  const domainPart = line.slice(0, index).trim()
  const selector = line.slice(index + marker.length).trim()
  if (!selector || selector.length > 420 || /[\r\n{}]/.test(selector)) return null
  if (
    selector.startsWith('+js(') ||
    selector.startsWith('^') ||
    /:(?:style|remove|upward|xpath|matches-css|matches-css-before|matches-css-after|contains|has-text|watch-attr|remove-attr|others|not\(:has-text|min-text-length|spath|nth-ancestor|upward)\(/.test(
      selector
    ) ||
    selector.includes(':-abp-') ||
    selector.includes(':has-text(') ||
    selector.includes(':contains(')
  ) {
    return null
  }

  const hide: string[] = []
  const exclude: string[] = []
  if (domainPart) {
    for (const raw of domainPart.split(',')) {
      const entry = raw.trim().toLowerCase()
      if (!entry) continue
      const negated = entry.startsWith('~')
      const domain = negated ? entry.slice(1) : entry
      if (!domain || domain.includes('*') || domain.includes('/') || !/^[a-z0-9.-]+$/.test(domain)) return null
      if (negated) exclude.push(domain)
      else hide.push(domain)
    }
  }
  return { selector, hide, exclude, exception: marker === '#@#' }
}

function parseFilterList(
  text: string,
  category: ListType
): { network: StoredNetworkRule[]; cosmetic: StoredCosmeticRule[] } {
  const network: StoredNetworkRule[] = []
  const cosmetic: StoredCosmeticRule[] = []
  const seenNetwork = new Set<string>()
  const seenCosmetic = new Set<string>()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('!') || line.startsWith('[')) continue
    if (line.includes('##') || line.includes('#@#')) {
      const parsed = parseCosmeticLine(line)
      if (parsed) {
        const key = `${parsed.exception ? '!' : ''}${parsed.hide.join(',')}~${parsed.exclude.join(',')}##${parsed.selector}`
        if (!seenCosmetic.has(key)) {
          seenCosmetic.add(key)
          cosmetic.push(parsed)
        }
      }
      continue
    }
    if (/#[?$%]#|#@[?$%]#/.test(line)) continue
    try {
      const parsed = parseNetworkRule(line, category)
      if (parsed) {
        const key = `${parsed.exception ? '@@' : ''}${parsed.pattern}$${(parsed.types || []).join(',')}|${(parsed.notTypes || []).join(',')}|${parsed.thirdParty ?? ''}|${(parsed.includeDomains || []).join(',')}|${(parsed.excludeDomains || []).join(',')}|${parsed.matchCase ? 'c' : ''}`
        if (!seenNetwork.has(key)) {
          seenNetwork.add(key)
          network.push(parsed)
        }
      }
    } catch {
      // A malformed third-party filter must never break the download loop.
    }
  }
  return { network, cosmetic }
}

export async function initAdBlocker(ses: Session): Promise<void> {
  // Always install the request handler: it reads the live blockAds /
  // blockTrackers settings on every request, so toggles take effect at once.
  installNetworkHandlers(ses)
  await loadAllowlist()
  if (!filterListsLoaded) {
    if (!filterLoadPromise) {
      filterLoadPromise = loadAdBlockRules().finally(() => {
        filterLoadPromise = null
      })
    }
    await filterLoadPromise
  }
}

export function getAdBlockAllowlist(): string[] {
  ensureAllowlistLoaded()
  return [...allowlist]
}

export async function addAdBlockAllowlistSite(domain: string): Promise<void> {
  ensureAllowlistLoaded()
  const normalized = normalizeAllowlistDomain(domain)
  if (normalized && !allowlist.includes(normalized)) {
    allowlist.push(normalized)
    await saveAllowlist()
    await reapplyCosmeticFilters()
  }
}

export async function removeAdBlockAllowlistSite(domain: string): Promise<void> {
  ensureAllowlistLoaded()
  const normalized = normalizeAllowlistDomain(domain)
  allowlist = allowlist.filter((site) => site !== normalized)
  await saveAllowlist()
  await reapplyCosmeticFilters()
}

function readFilterCache(): boolean {
  if (!fs.existsSync(ADBLOCK_RULES_FILE)) return false
  try {
    const data = JSON.parse(fs.readFileSync(ADBLOCK_RULES_FILE, 'utf-8'))
    if (!data || data.version !== ADBLOCK_CACHE_VERSION || !Array.isArray(data.network)) return false
    applyStoredFilterLists(data.network, Array.isArray(data.cosmetic) ? data.cosmetic : [])
    filterListsLoaded = true
    log.log(`[AdBlock] Loaded ${storedNetworkRules.length} network rules from cache`)
    const age = Date.now() - Number(data.updatedAt || 0)
    if (!adblockDownloadAttempted && age > 3 * 24 * 60 * 60 * 1000) {
      adblockDownloadAttempted = true
      void downloadAndParseLists().catch((error) => log.warn('[AdBlock] Background refresh failed:', error))
    }
    return true
  } catch (error) {
    log.warn('[AdBlock] Ignoring unreadable filter cache:', error)
    return false
  }
}

async function loadAdBlockRules(): Promise<void> {
  ensureAllowlistLoaded()
  if (filterListsLoaded) return
  if (readFilterCache()) return
  // Built-in fallback host lists are active immediately; download EasyList in
  // the background so the first run gets real rules without blocking startup.
  applyStoredFilterLists([], [])
  filterListsLoaded = true
  if (!adblockDownloadAttempted) {
    adblockDownloadAttempted = true
    void downloadAndParseLists().catch((error) => log.warn('[AdBlock] Initial list download failed:', error))
  }
}

function buildCosmeticCss(host: string): string {
  const selected = new Set(compiledCosmetic.genericHides)
  const excludes = new Set<string>()
  const allows = new Set<string>()
  for (const suffix of suffixHosts(host)) {
    const bucket = compiledCosmetic.domains.get(suffix)
    if (!bucket) continue
    for (const selector of bucket.hide) selected.add(selector)
    for (const selector of bucket.exclude) excludes.add(selector)
    for (const selector of bucket.allow) allows.add(selector)
  }
  for (const selector of excludes) selected.delete(selector)
  for (const selector of allows) selected.delete(selector)
  for (const selector of compiledCosmetic.genericExceptions) selected.delete(selector)
  if (selected.size === 0) return ''
  const selectors = Array.from(selected).slice(0, 3500)
  return selectors.map((selector) => `${selector}{display:none!important}`).join('\n')
}

const cosmeticKeys = new WeakMap<WebContents, string>()
const cosmeticGeneration = new WeakMap<WebContents, number>()

export async function applyCosmeticFiltering(contents: WebContents): Promise<void> {
  if (!contents || contents.isDestroyed()) return
  const generation = (cosmeticGeneration.get(contents) || 0) + 1
  cosmeticGeneration.set(contents, generation)
  const previousKey = cosmeticKeys.get(contents)
  cosmeticKeys.delete(contents)
  if (previousKey) {
    try {
      await contents.removeInsertedCSS(previousKey)
    } catch {
      // Navigation can invalidate the old key automatically.
    }
  }
  if (contents.isDestroyed() || cosmeticGeneration.get(contents) !== generation) return
  const cfg = getSettings()
  if (!cfg.blockAds && !cfg.blockTrackers) return
  ensureAllowlistLoaded()
  let host = ''
  try {
    const pageUrl = new URL(contents.getURL())
    if (pageUrl.protocol !== 'http:' && pageUrl.protocol !== 'https:') return
    host = pageUrl.hostname.toLowerCase()
  } catch {
    return
  }
  if (allowlist.some((site) => domainMatches(host, site))) return
  const css = buildCosmeticCss(host)
  if (!css) return
  try {
    const key = await contents.insertCSS(css, { cssOrigin: 'user' })
    if (contents.isDestroyed() || cosmeticGeneration.get(contents) !== generation) {
      try {
        await contents.removeInsertedCSS(key)
      } catch {}
      return
    }
    cosmeticKeys.set(contents, key)
  } catch {
    // The page can navigate while the CSS is being inserted.
  }
}

export async function reapplyCosmeticFilters(): Promise<void> {
  for (const contents of webContents.getAllWebContents()) {
    if (contents.isDestroyed()) continue
    const url = contents.getURL()
    if (!/^https?:/i.test(url)) continue
    void applyCosmeticFiltering(contents)
  }
}

async function performListDownload(): Promise<void> {
  log.log('[AdBlock] Downloading filter lists...')
  const network: StoredNetworkRule[] = []
  const cosmetic: StoredCosmeticRule[] = []
  let succeeded = 0
  await Promise.all(
    ADBLOCK_LIST_URLS.map(async (list) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 25_000)
      try {
        const response = await fetch(list.url, {
          signal: controller.signal,
          headers: { 'User-Agent': 'Ariadne/0.5 (+https://github.com/ariadne-browser)', Accept: 'text/plain,*/*' },
        })
        if (!response.ok) {
          log.warn(`[AdBlock] Failed to download ${list.url}: ${response.status}`)
          return
        }
        const text = await response.text()
        const parsed = parseFilterList(text, list.type)
        network.push(...parsed.network)
        cosmetic.push(...parsed.cosmetic)
        succeeded += 1
        log.log(`[AdBlock] Parsed ${list.type}: ${parsed.network.length} network, ${parsed.cosmetic.length} cosmetic`)
      } catch (error) {
        log.warn(`[AdBlock] Error downloading ${list.url}:`, error)
      } finally {
        clearTimeout(timer)
      }
    })
  )
  if (succeeded === 0) {
    log.warn('[AdBlock] Could not download any filter list; keeping existing/built-in rules')
    return
  }
  applyStoredFilterLists(network, cosmetic)
  filterListsLoaded = true
  try {
    fs.writeFileSync(
      ADBLOCK_RULES_FILE,
      JSON.stringify({
        version: ADBLOCK_CACHE_VERSION,
        updatedAt: Date.now(),
        network,
        cosmetic,
      })
    )
  } catch (error) {
    log.warn('[AdBlock] Could not save compiled filter cache:', error)
  }
  log.log(`[AdBlock] Saved ${network.length} network and ${cosmetic.length} cosmetic rules`)
  await reapplyCosmeticFilters()
}

export async function downloadAndParseLists(): Promise<void> {
  if (downloadPromise) return downloadPromise
  downloadPromise = performListDownload().finally(() => {
    downloadPromise = null
  })
  return downloadPromise
}

export async function refreshAdBlockLists(): Promise<void> {
  await downloadAndParseLists()
  await reapplyCosmeticFilters()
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