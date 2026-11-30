import { session, Session, app, safeStorage } from 'electron'
import * as path from 'path'
import * as fs from 'fs'
import { getSettings } from './index'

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
  updateSafeBrowsingLists().catch(console.error)
}

async function loadCachedThreatLists(): Promise<void> {
  const cacheFile = path.join(SB_CACHE_DIR, 'threat-lists.json')
  if (fs.existsSync(cacheFile)) {
    try {
      const data = JSON.parse(fs.readFileSync(cacheFile, 'utf-8'))
      for (const [listName, prefixes] of Object.entries(data)) {
        threatLists.set(listName, new Set(prefixes as string[]))
      }
      console.log(`[SafeBrowsing] Loaded ${threatLists.size} cached threat lists`)
    } catch (e) {
      console.warn('[SafeBrowsing] Failed to load cached lists:', e)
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
    console.log('[SafeBrowsing] No API key, using cached lists only')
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
        console.warn(`[SafeBrowsing] Failed to fetch ${threatType}: ${response.status}`)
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
      console.error(`[SafeBrowsing] Error updating ${threatType}:`, e)
    }
  }

  await saveCachedThreatLists()
  console.log(`[SafeBrowsing] Updated ${threatLists.size} threat lists`)
}

function hashUrlPrefix(url: string, prefixSize: number = 4): string {
  // SHA-256 prefix matching per Safe Browsing API v4
  const crypto = require('crypto')
  const hash = crypto.createHash('sha256').update(url).digest('hex')
  return hash.substring(0, prefixSize)
}

export function checkUrlSafe(url: string): Promise<{ safe: boolean; threatType?: string }> {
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

// --- HTTPS-Only Mode ---
export function applyHttpsOnly(ses: Session, enabled: boolean): void {
  if (!enabled) return

  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*'] },
    (details, callback) => {
      const url = details.url.replace('http://', 'https://')
      callback({ redirectURL: url })
    }
  )
}

// --- Insecure Site Warnings ---
export function applyInsecureWarnings(ses: Session, enabled: boolean, warnPrivate: boolean): void {
  if (!enabled) return

  ses.webRequest.onHeadersReceived(
    { urls: ['http://*/*'] },
    (details, callback) => {
      const isPrivate = details.url.includes('localhost') || details.url.includes('127.0.0.1') || details.url.includes('192.168.') || details.url.includes('10.') || details.url.includes('172.16.')
      if (isPrivate && !warnPrivate) {
        return callback({ cancel: false })
      }
      console.warn('[Security] Insecure HTTP navigation:', details.url)
      callback({ cancel: false })
    }
  )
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
  const cfg = getSbConfig()
  if (!cfg.blockAds && !cfg.blockTrackers) return

  await loadAllowlist()
  await loadAdBlockRules()
  await applyAdBlockRules(ses)
}

async function loadAllowlist(): Promise<void> {
  if (fs.existsSync(ADBLOCK_ALLOWLIST_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(ADBLOCK_ALLOWLIST_FILE, 'utf-8'))
      allowlist = data.sites || []
      console.log(`[AdBlock] Loaded ${allowlist.length} sites from allowlist`)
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
      console.log(`[AdBlock] Loaded ${adblockRules.length} rules from cache`)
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
  console.log('[AdBlock] Downloading filter lists...')
  let newRules = generateBuiltinRules()
  ruleIdCounter = newRules.length + 1
  
  for (const list of ADBLOCK_LIST_URLS) {
    try {
      const response = await fetch(list.url)
      if (!response.ok) {
        console.warn(`[AdBlock] Failed to download ${list.url}: ${response.status}`)
        continue
      }
      const text = await response.text()
      const parsed = parseEasyList(text, list.type)
      console.log(`[AdBlock] Parsed ${parsed.length} rules from ${list.type}`)
      newRules = newRules.concat(parsed)
    } catch (e) {
      console.error(`[AdBlock] Error downloading ${list.url}:`, e)
    }
  }
  
  // Apply allowlist exceptions
  newRules = applyAllowlistExceptions(newRules)
  
  adblockRules = newRules
  await saveAdBlockRules()
  console.log(`[AdBlock] Total rules: ${adblockRules.length}`)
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
  
  // Re-apply to all sessions
  for (const state of (global as any).windows?.values() || []) {
    try {
      await applyAdBlockRules(session.fromPartition(state.partition))
    } catch {}
  }
}

async function saveAdBlockRules(): Promise<void> {
  fs.writeFileSync(ADBLOCK_RULES_FILE, JSON.stringify({ rules: adblockRules, nextId: ruleIdCounter }))
}

function applyWebRequestAdBlock(ses: Session): void {
  const blockedDomains = [
    // Google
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
    // Facebook
    'connect.facebook.net',
    'pixel.facebook.com',
    'facebook.com/tr',
    'an.facebook.com',
    // Microsoft
    'bat.bing.com',
    'clarity.ms',
    // Yahoo
    'ads.yahoo.com',
    'analytics.yahoo.com',
    // Twitter/X
    'ads.twitter.com',
    'analytics.twitter.com',
    // Amazon
    'amazon-adsystem.com',
    'aax.amazon-adsystem.com',
    // Outbrain/Taboola
    'outbrain.com',
    'taboola.com',
    'trc.taboola.com',
    // Criteo
    'criteo.com',
    'static.criteo.net',
    // Rubicon
    'rubiconproject.com',
    'fastlane.rubiconproject.com',
    // Pubmatic
    'pubmatic.com',
    'image6.pubmatic.com',
    // OpenX
    'openx.net',
    'us.openx.net',
    // AppNexus
    'appnexus.com',
    'ib.adnxs.com',
    // Casale Media
    'casalemedia.com',
    'as.casalemedia.com',
    // Other ad networks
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
    // Analytics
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
    // Trackers
    'adobedtm.com',
    'omniture.com',
    '2o7.net',
    'imrworldwide.com',
    'comscore.com',
    'scorecardresearch.com',
  ]

  ses.webRequest.onBeforeRequest((details, callback) => {
    try {
      const url = new URL(details.url)
      const host = url.hostname.toLowerCase()
      const isBlocked = blockedDomains.some((domain) => host === domain || host.endsWith('.' + domain))
      if (isBlocked) {
        callback({ cancel: true })
        return
      }
      callback({ cancel: false })
    } catch {
      callback({ cancel: false })
    }
  })
  console.log(`[AdBlock] webRequest fallback active for ${blockedDomains.length} domains on session`)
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
      console.log(`[AdBlock] Applied ${adblockRules.length} declarative rules`)
    } else {
      console.warn('[AdBlock] declarativeNetRequest not available, using webRequest fallback')
    }
  } catch (e) {
    console.error('[AdBlock] Failed to apply rules:', e)
  }

  // Always apply webRequest-based blocking (works on all sessions including custom partitions)
  applyWebRequestAdBlock(ses)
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
  ses.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = details.responseHeaders || {}

    // Only add missing security headers, don't override site's CSP/X-Frame-Options
    // which could break embedded frames (sign-in, payment widgets)
    if (!responseHeaders['Content-Security-Policy']) {
      responseHeaders['Content-Security-Policy'] = ["default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https: data:; style-src 'self' 'unsafe-inline' https: data:; img-src 'self' https: data: blob:; font-src 'self' https: data:; connect-src 'self' https: wss: ws:; frame-src 'self' https:; frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self';"]
    }
    if (!responseHeaders['X-Frame-Options']) {
      responseHeaders['X-Frame-Options'] = ['SAMEORIGIN']
    }
    if (!responseHeaders['X-Content-Type-Options']) {
      responseHeaders['X-Content-Type-Options'] = ['nosniff']
    }
    if (!responseHeaders['Referrer-Policy']) {
      responseHeaders['Referrer-Policy'] = ['strict-origin-when-cross-origin']
    }
    if (!responseHeaders['Permissions-Policy']) {
      responseHeaders['Permissions-Policy'] = ['accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()']
    }

    callback({ responseHeaders })
  })
}

// --- Cleanup ---
export function shutdownSecurity(): void {
  if (sbUpdateTimer) {
    clearInterval(sbUpdateTimer)
    sbUpdateTimer = null
  }
}