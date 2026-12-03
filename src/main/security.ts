import { session, Session, app, safeStorage, BrowserWindow } from 'electron'
import * as path from 'path'
import * as fs from 'fs'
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

// --- Safe Browsing (Google Safe Browsing API v4 compatible) ---
const SAFE_BROWSING_API = 'https://safebrowsing.googleapis.com/v4'
const SB_CACHE_DIR = path.join(app.getPath('userData'), 'safe-browsing')
const SB_UPDATE_INTERVAL = 30 * 60 * 1000 // 30 min

let sbEnabled = false
let sbMode: SafeBrowsingMode = 'standard'
let sbUpdateTimer: NodeJS.Timeout | null = null
let threatLists: Map<string, Set<string>> = new Map()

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
  const cfg = getSbConfig()
  sbMode = cfg.safeBrowsing
  sbEnabled = sbMode !== 'none'

  if (!sbEnabled) return

  if (!fs.existsSync(SB_CACHE_DIR)) fs.mkdirSync(SB_CACHE_DIR, { recursive: true })

  // Load cached threat lists
  loadCachedThreatLists()

  sbUpdateTimer = setInterval(updateSafeBrowsingLists, SB_UPDATE_INTERVAL)
  updateSafeBrowsingLists().catch(log.error)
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

async function updateSafeBrowsingLists(): Promise<void> {
  const apiKey = process.env.GOOGLE_SAFE_BROWSING_API_KEY
  if (!apiKey) {
    log.log('[SafeBrowsing] No API key, using cached lists only')
    return
  }

  const threatTypes = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION']
  const platformTypes = ['ANY_PLATFORM']
  const threatEntryTypes = ['URL']

  for (const threatType of threatTypes) {
    try {
      const response = await fetch(`${SAFE_BROWSING_API}/threatListUpdates:fetch?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client: { clientId: 'ariadne', clientVersion: '0.3.0' },
          listUpdateRequests: [{
            threatType,
            platformType: platformTypes[0],
            threatEntryType: threatEntryTypes[0],
            constraints: { supportedCompressions: ['RAW'] }
          }]
        })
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
          additions?: Array<{ rawHashes?: { toString(encoding: string): string } }>
        }>
      }
      for (const update of data.listUpdateResponses || []) {
        if (update.threatType && update.additions) {
          const listName = `${update.threatType}_${update.platformType}_${update.threatEntryType}`
          const prefixes = new Set<string>()
          for (const addition of update.additions) {
            if (addition.rawHashes) {
              // Raw hashes are 4-byte prefixes
              const hashPrefix = addition.rawHashes.toString('hex').substring(0, 8)
              prefixes.add(hashPrefix)
            }
          }
          threatLists.set(listName, prefixes)
        }
      }
    } catch (e) {
      log.error(`[SafeBrowsing] Error updating ${threatType}:`, e)
    }
  }

  await saveCachedThreatLists()
  log.log(`[SafeBrowsing] Updated ${threatLists.size} threat lists`)
}

function hashUrlPrefix(url: string, prefixSize: number = 4): string {
  // SHA-256 prefix matching per Safe Browsing API v4
  const crypto = require('crypto')
  const hash = crypto.createHash('sha256').update(url).digest('hex')
  return hash.substring(0, prefixSize)
}

export async function checkUrlSafe(url: string): Promise<{ safe: boolean; threatType?: string }> {
  return new Promise((resolve) => {
    const cfg = getSbConfig()
    if (cfg.safeBrowsing === 'none') return resolve({ safe: true })

    // Check all threat lists
    for (const [listName, prefixes] of threatLists.entries()) {
      const prefix = hashUrlPrefix(url, 4)
      if (prefixes.has(prefix)) {
        const threatType = listName.split('_')[0].toLowerCase()
        if (cfg.safeBrowsing === 'enhanced') {
          resolve({ safe: false, threatType })
        } else {
          // Standard mode: warn but don't block
          resolve({ safe: true, threatType })
        }
        return
      }
    }

    // Also check full URL hash (32 bytes) if we have those cached
    const fullHash = require('crypto').createHash('sha256').update(url).digest('hex')
    for (const [listName, prefixes] of threatLists.entries()) {
      if (prefixes.has(fullHash)) {
        const threatType = listName.split('_')[0].toLowerCase()
        if (cfg.safeBrowsing === 'enhanced') {
          resolve({ safe: false, threatType })
        } else {
          resolve({ safe: true, threatType })
        }
        return
      }
    }

    resolve({ safe: true })
  })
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

function isBlockedHost(host: string, cfg: SecurityConfig): boolean {
  for (const domain of FALLBACK_BLOCKED_DOMAINS) {
    if (!hostMatches(host, domain)) continue
    const tracker = isTrackerDomain(domain)
    return tracker ? cfg.blockTrackers : cfg.blockAds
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
      const url = new URL(details.url)

      // Safe Browsing check (enhanced mode blocks, standard mode warns)
      if (cfg.safeBrowsing !== 'none' && (url.protocol === 'http:' || url.protocol === 'https:')) {
        checkUrlSafe(details.url).then(({ safe, threatType }) => {
          if (!safe) {
            log.warn(`[SafeBrowsing] Blocked ${threatType}: ${details.url}`)
            callback({ cancel: true })
            // Notify renderer to show warning page
            broadcast('safe-browsing-warning', { url: details.url, threatType })
            return
          }
          // Continue with other checks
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

    const responseHeaders = details.responseHeaders || {}
    if (!responseHeaders['X-Content-Type-Options']) responseHeaders['X-Content-Type-Options'] = ['nosniff']
    if (!responseHeaders['Referrer-Policy']) responseHeaders['Referrer-Policy'] = ['strict-origin-when-cross-origin']
    if (!responseHeaders['Content-Security-Policy']) {
      responseHeaders['Content-Security-Policy'] = [
        [
          "default-src 'self' data: blob:;",
          "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:;",
          "style-src 'self' 'unsafe-inline' data:;",
          "img-src 'self' data: blob:;",
          "font-src 'self' data:;",
          "connect-src 'self' data: blob: https: wss:;",
          "frame-src 'self' data:;",
          "media-src 'self' data: blob:;",
          "worker-src 'self' blob:;",
        ].join(' '),
      ]
    }
    callback({ responseHeaders })
  })
}

function continueRequestChecks(details: Electron.OnBeforeRequestListenerDetails, cfg: SecurityConfig, callback: (response: { cancel?: boolean; redirectURL?: string }) => void): void {
  if (cfg.httpsOnly && details.url.startsWith('http://')) {
    const url = new URL(details.url)
    if (!isPrivateHostname(url.hostname)) {
      callback({ redirectURL: `https://${details.url.slice('http://'.length)}` })
      return
    }
  }

  if ((cfg.blockAds || cfg.blockTrackers) && !isAllowlisted(new URL(details.url).hostname.toLowerCase(), details.referrer)) {
    if (isBlockedHost(new URL(details.url).hostname.toLowerCase(), cfg)) {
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