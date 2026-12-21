// Must stay first: config stores and the AI registry read userData at import.
import './profile'
import { autoUpdater } from 'electron-updater'
import { log } from './safe-logger'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  IpcMainInvokeEvent,
  Menu,
  Notification,
  safeStorage,
  session,
  Session,
  shell,
  webContents,
  WebContentsView,
} from 'electron'
import * as path from 'path'
import * as fs from 'fs'
import Store from 'electron-store'
import { randomUUID } from 'crypto'
import {
  init as initTabs,
  closeDatabase,
  createTab,
  closeTab,
  setActiveTab,
  setUrl,
  addHistory,
  getHistory,
  deleteHistoryEntry,
  clearHistory,
  getTabs,
  getTabById,
  setTabWebContents,
  setTabTitle,
  setTabFavicon,
  setTabLoading,
  setTabNavState,
  updateTab,
  duplicateTab,
  pinTab,
  muteTab,
  reopenClosedTab,
  getClosedTabs,
  setTabZoom,
  findInPage,
  stopFinding,
  printTab,
  reorderTab,
  closeTabsForWindow,
  moveTabToWindow,
  ensureActiveTab,
  type CreateTabOptions,
  type TabState,
} from './tabs'
import { aiSystem } from './ai'
import { cleanUserAgent, getBrowserUserAgent } from './user-agent'
import { chatSessionStore } from './ai/chat-sessions'
import { RetrievalScope, ragScopeCacheKey } from './ai/context/rag-scope'
import { getAgentRunTimeoutMs } from './ai/registry'
import { type AgentTabInfo, type AgentToolContext } from './ai/agent-tools'
import { initToolApprovals, isToolAllowed, setToolAllowed, getToolApprovalDecisions, clearToolApprovals } from './ai/tool-approvals'
import { storeCredential } from './ai/credentials'
import { contextService } from './context/service'
import { openDocument, detectDocumentType } from './documents'
import { search as ariadneSearch } from './search-engine'
import { fetchSearchSuggestions } from './search-suggestions'
import { translateText, translatePage, restorePage, TRANSLATE_LANGUAGES } from './translate'
import { downloadManager, type DownloadRecord } from './downloads'
import {
  initExtensions,
  installExtension,
  installExtensionPackage,
  extensionPage,
  listExtensions,
  reloadExtension,
  uninstallExtension,
  searchCws,
  getCwsDetail,
  installFromCws,
  EXTENSION_PARTITION,
  type InstalledExtension,
  type CwsSearchResult,
  type CwsExtensionDetail,
} from './extensions'
import {
  detectGoogleAccounts,
  didLastCheckFail,
  getAccountsState,
  getProfile,
  removeProfile,
  setActiveAccount,
  setAutoApply,
  setDetectedAccounts,
  updateProfileSettings,
  upsertProfile,
  isGoogleAccountEmail,
  type AccountsState,
} from './accounts'
import {
  initPermissions,
  configureSessionPermissions,
  respondToPermission,
  clearPermissionDecisions,
  denyPendingForWindow,
  getPermissionDecisions,
} from './permissions'
import { installApplicationMenu, type ShortcutAction } from './menu'
import { SEARCH_ENGINES, type SearchEngine } from '../shared/search-engines'
import { AgentPermissions, normalizeAgentPermissions } from '../shared/agent'
import { researchStore } from './research/store'
import { designStore } from './design/store'
import { docsStore } from './docs/store'
import {
  cleanupArtifact,
  cleanupChatSession,
  ensureResearchForChat,
  getActiveChatSessionId,
  linkArtifactToSession,
  linkResearchToChat,
  resolveLinkContext,
  syncArtifactChatLink,
  withChatSessionLinks,
  type LinkContext,
} from './sessions/links'
import { cleanSessionId, type SessionLinkOptions } from '../shared/sessions'
import { createDocDocument, escapeDocHtml, markdownToDocBlocks, type DocBlock, type DocTemplate } from '../shared/docs'
import { extractDocxTemplate, writeDocModel } from './docs/docx-io'
import {
  breakdownDesignImage,
  generateDesign,
  generateDesignPageInPlace,
  generateDocument,
  improveDocBlock,
  reviseDesign,
} from './studio/generate'
import {
  fetchDesignImage,
  generateDesignImage,
  searchDesignImages,
  upscaleDesignImage,
} from './studio/images'
import { collabHub } from './collab/hub'

// Never expose Electron or the app product token to websites. Every tab,
// popup, extractor and auxiliary window inherits this base UA.
try {
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback)
} catch {
  // Applied per-session/per-contents below as well.
}
import { personalityVault } from './personality/vault'
import { writeDocx, writeShareHtml, type DocumentExportInput } from './research/docx'
import {
  buildBibliography,
  CitationStyle,
  parseInternalRoute,
  renderCitations,
  ResearchPaper,
  ResearchSession,
} from '../shared/research'
import {
  initSafeBrowsing,
  applyHttpsOnly,
  applyInsecureWarnings,
  initAdBlocker,
  applyCosmeticFiltering,
  reapplyCosmeticFilters,
  applySecurityHeaders,
  shutdownSecurity,
  checkUrlSafe,
  checkPasswordBreach,
  getSecurityStatus,
  refreshThreatFeeds,
  type SecurityConfig,
getAdBlockAllowlist,
  addAdBlockAllowlistSite,
  removeAdBlockAllowlistSite,
  downloadAndParseLists,
} from './security'

// Use a custom disk cache directory to avoid Windows permission issues
// ("Access is denied" when Chromium tries to move the default cache directory)
if (process.env.ARIADNE_CACHE_DIR) {
  try {
    app.setPath('cache', process.env.ARIADNE_CACHE_DIR)
  } catch (error) {
    log.error('[Ariadne] Could not set cache path:', error)
  }
}

// Disable GPU cache to avoid "Gpu Cache Creation failed" on some Windows setups
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
app.commandLine.appendSwitch('disable-gpu-program-cache')

interface AppSettings {
  theme: 'dark' | 'light' | 'system'
  accentColor: string
  density: 'compact' | 'normal' | 'comfortable'
  showBookmarksBar: boolean
  homePage: string
  defaultSearchEngine: string
  searchSuggestions: boolean
  doNotTrack: boolean
  clearOnExit: boolean
  dnsOverHttps: boolean
  dnsProvider: 'google' | 'cloudflare' | 'quad9' | 'nextdns' | 'mullvad' | 'control-d' | 'adguard' | 'adguard-family' | 'quad9-unfiltered' | 'system'
  // Security
  safeBrowsing: 'enhanced' | 'standard' | 'none'
  httpsOnly: boolean
  warnInsecure: boolean
  passwordBreachCheck: boolean
  blockAds: boolean
  blockTrackers: boolean
  downloadScanning: boolean
  downloadPath: string
  safeBrowsingApiKey: string
  customSearchEngines: SearchEngine[]
  translateTargetLanguage: string
  ragMode: 'off' | 'active' | 'all'
  aiSidebarOpen: boolean
  tabStripPosition: 'left' | 'right' | 'top' | 'bottom'
  agentPermissions: AgentPermissions
}

interface WindowState {
  id: number
  window: BrowserWindow
  isPrivate: boolean
  partition: string
}

interface PendingAgentApproval {
  runId?: string
  resolve: (approved: boolean) => void
}
/** Pending agent tool approvals, keyed by tool call id. */
const pendingAgentApprovals = new Map<string, PendingAgentApproval>()

interface ActiveAgentRun {
  runId: string
  windowId: number
  sender: Electron.WebContents
  tabId: string
  controller: AbortController
}
/** Agent runs currently executing, keyed by renderer-generated run id. */
const activeAgentRuns = new Map<string, ActiveAgentRun>()

function releaseAgentApprovals(runId?: string): void {
  for (const [toolCallId, entry] of Array.from(pendingAgentApprovals.entries())) {
    if (runId !== undefined && entry.runId !== runId) continue
    pendingAgentApprovals.delete(toolCallId)
    entry.resolve(false)
  }
}

function abortAgentRun(run: ActiveAgentRun): void {
  try {
    if (!run.controller.signal.aborted) run.controller.abort()
  } catch {
    // Abort is best-effort.
  }
  releaseAgentApprovals(run.runId)
}

/** Scope used to isolate RAG chunks per chat / research workspace. */
type RagScope = RetrievalScope

/** Last time each tab was ingested for retrieval-augmented chat, per scope. */
const ragIngestedAt = new Map<string, number>()
/** Tabs currently being re-ingested in the background, per scope. */
const ragIngesting = new Set<string>()

const RAG_FRESH_MS = 60 * 1000

/**
 * Resolve the current chat (and its research workspace) for RAG. Without a
 * chat we fall back to the active research workspace; with neither there is
 * no scope, so retrieval returns nothing and ingestion is skipped.
 */
function resolveRagScope(chatSessionId?: string): RagScope | null {
  const chatId = resolveRunChatSessionId(chatSessionId)
  if (chatId) {
    const linked = ensureResearchForChat(chatId)
    return {
      chatSessionId: chatId,
      ...(linked?.researchSessionId ? { researchSessionId: linked.researchSessionId } : {}),
    }
  }
  const researchId = researchStore.getState().activeSessionId || undefined
  return researchId ? { researchSessionId: researchId } : null
}

/**
 * Extract a tab into the RAG store with a hard deadline. The agent calls
 * `retrieve` after reading tabs, and chat can request RAG while a page is still
 * loading; neither path should hang on a broken page.
 */
async function ingestTabForRag(
  tabId: string,
  timeoutMs = 8000,
  force = false,
  scope?: RagScope
): Promise<void> {
  const activeScope = scope ?? resolveRagScope()
  if (!activeScope) return
  const key = ragScopeCacheKey(activeScope, tabId)
  if (ragIngesting.has(key)) return
  if (!force && Date.now() - (ragIngestedAt.get(key) || 0) < RAG_FRESH_MS) return
  ragIngesting.add(key)
  try {
    await Promise.race([
      aiSystem.ingestTab(tabId, activeScope),
      sleep(timeoutMs).then(() => {
        throw new Error(`RAG ingest timed out after ${timeoutMs}ms`)
      }),
    ])
    ragIngestedAt.set(key, Date.now())
  } catch (error) {
    log.warn(`[RAG] Could not ingest tab ${tabId}:`, error)
  } finally {
    ragIngesting.delete(key)
  }
}

/** Ingest several tabs in parallel, but never block the caller indefinitely. */
async function ingestTabsForRag(
  tabIds: string[],
  timeoutMs = 8000,
  force = false,
  scope?: RagScope
): Promise<void> {
  if (tabIds.length === 0) return
  const activeScope = scope ?? resolveRagScope()
  if (!activeScope) return
  await Promise.race([
    Promise.allSettled(tabIds.map((tabId) => ingestTabForRag(tabId, timeoutMs, force, activeScope))),
    sleep(timeoutMs + 250),
  ])
}

const settingsStore = new Store({ name: 'settings' }) as unknown as {
  get(key: string): unknown
  set(key: string, value: unknown): void
}

// Enable DNS-over-HTTPS via command line switches (must be set BEFORE app is ready)
try {
  const stored = settingsStore.get('settings') as { dnsOverHttps?: boolean; dnsProvider?: string } | undefined
  const dnsOverHttps = stored?.dnsOverHttps ?? true
  const dnsProvider = stored?.dnsProvider ?? 'cloudflare'
  // The actual resolver is selected at runtime through
  // app.configureHostResolver(); this switch only makes sure Chromium exposes
  // secure DNS support in this build.
  if (dnsOverHttps) {
    app.commandLine.appendSwitch('enable-features', 'DnsOverHttps')
    log.log(`[DNS] DoH capability enabled; provider ${dnsProvider} will be applied after startup`)
  } else {
    log.log('[DNS] DoH disabled, using system DNS')
  }
} catch (e) {
  log.warn('[DNS] Could not read settings, using system DNS:', e)
}
const bookmarksStore = new Store({ name: 'bookmarks' }) as unknown as {
  get(key: string): unknown
  set(key: string, value: unknown): void
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  accentColor: '#7aa2f7',
  density: 'normal',
  showBookmarksBar: true,
  homePage: 'about:blank',
  defaultSearchEngine: 'google',
  searchSuggestions: true,
  doNotTrack: true,
  clearOnExit: false,
  dnsOverHttps: true,
  dnsProvider: 'cloudflare',
  safeBrowsing: 'standard',
  httpsOnly: false,
  warnInsecure: true,
  passwordBreachCheck: true,
  blockAds: true,
  blockTrackers: true,
  downloadScanning: true,
  downloadPath: '',
  safeBrowsingApiKey: '',
  customSearchEngines: [],
  translateTargetLanguage: 'en',
  ragMode: 'off',
  aiSidebarOpen: false,
  tabStripPosition: 'left',
  agentPermissions: normalizeAgentPermissions(undefined),
}

/**
 * Only these settings travel with a Google-account profile. Window state,
 * downloads and AI keys stay tied to the device (and keychain) instead.
 */
const ACCOUNT_SETTING_KEYS: Array<keyof AppSettings> = [
  'theme',
  'accentColor',
  'density',
  'showBookmarksBar',
  'homePage',
  'defaultSearchEngine',
  'dnsOverHttps',
  'dnsProvider',
  'safeBrowsing',
  'httpsOnly',
  'warnInsecure',
  'passwordBreachCheck',
  'blockAds',
  'blockTrackers',
  'ragMode',
  'tabStripPosition',
]

function accountSettingsSnapshot(settings: AppSettings): Record<string, unknown> {
  const snapshot: Record<string, unknown> = {}
  for (const key of ACCOUNT_SETTING_KEYS) snapshot[key] = settings[key]
  return snapshot
}

const windows = new Map<number, WindowState>()

interface DetachedAiWindowState {
  window: BrowserWindow
  ownerWindowId: number
}

const detachedAiWindows = new Map<number, DetachedAiWindowState>()
const configuredSessions = new Set<string>()
const tabContents = new Map<number, string>()
const tabViews = new Map<string, WebContentsView>()
const windowViewBounds = new Map<number, Electron.Rectangle>()
const windowViewHidden = new Set<number>()
interface ViewLayoutEntry {
  tabId: string
  bounds: Electron.Rectangle
}
const windowViewLayouts = new Map<number, ViewLayoutEntry[]>()
const agentTabs = new Set<string>()
const htmlFullscreenBounds = new Map<string, Electron.Rectangle>()
const privatePartitions = new Set<string>()
let quitting = false

// Memory budget & tab discarding
interface MemoryBudgetConfig {
  enabled: boolean
  maxMemoryMB: number
  checkIntervalMs: number
  discardThreshold: number // 0-1, fraction of budget before discarding
  minActiveTabs: number // never discard if active tabs <= this
}

const DEFAULT_MEMORY_BUDGET: MemoryBudgetConfig = {
  enabled: true,
  maxMemoryMB: 1500, // 1.5GB budget
  checkIntervalMs: 30_000,
  discardThreshold: 0.8,
  minActiveTabs: 2,
}

let memoryBudgetConfig: MemoryBudgetConfig = { ...DEFAULT_MEMORY_BUDGET }
let memoryCheckTimer: NodeJS.Timeout | null = null
const discardedTabs = new Map<string, { url: string; title: string; windowId: number; order: number }>()

function getMemoryBudgetConfig(): MemoryBudgetConfig {
  return memoryBudgetConfig
}

function setMemoryBudgetConfig(patch: Partial<MemoryBudgetConfig>): MemoryBudgetConfig {
  memoryBudgetConfig = { ...memoryBudgetConfig, ...patch }
  restartMemoryMonitor()
  return memoryBudgetConfig
}

function restartMemoryMonitor(): void {
  if (memoryCheckTimer) {
    clearInterval(memoryCheckTimer)
    memoryCheckTimer = null
  }
  if (!memoryBudgetConfig.enabled) return
  memoryCheckTimer = setInterval(checkMemoryAndDiscard, memoryBudgetConfig.checkIntervalMs)
  memoryCheckTimer.unref()
}

async function checkMemoryAndDiscard(): Promise<void> {
  if (!memoryBudgetConfig.enabled) return

  const usage = process.memoryUsage()
  const heapUsedMB = Math.round(usage.heapUsed / 1024 / 1024)
  const heapTotalMB = Math.round(usage.heapTotal / 1024 / 1024)
  const externalMB = Math.round(usage.external / 1024 / 1024)
  const totalMB = heapUsedMB + externalMB

  if (totalMB >= memoryBudgetConfig.maxMemoryMB * memoryBudgetConfig.discardThreshold) {
    await discardInactiveTabs()
  }

  // Broadcast memory stats to renderer for dev tools / debugging
  broadcast('memory-stats', {
    heapUsedMB,
    heapTotalMB,
    externalMB,
    totalMB,
    budgetMB: memoryBudgetConfig.maxMemoryMB,
    threshold: memoryBudgetConfig.discardThreshold,
  })
}

async function discardInactiveTabs(): Promise<void> {
  // Get all tabs across all windows, sort by last active time (approximate via order)
  const allTabs: Array<{ tab: TabState; windowState: WindowState }> = []
  for (const windowState of windows.values()) {
    const tabsList = getTabs(windowState.id)
    for (const tab of tabsList) {
      if (!tab.pinned && !tab.isPrivate && tab.url !== 'about:blank') {
        allTabs.push({ tab, windowState })
      }
    }
  }

  // Sort by order (higher = older/less recently used)
  allTabs.sort((a, b) => b.tab.order - a.tab.order)

  let discarded = 0
  const activeTabCount = allTabs.filter(t => t.tab.active).length

  for (const { tab, windowState } of allTabs) {
    if (activeTabCount - discarded <= memoryBudgetConfig.minActiveTabs) break
    if (tab.active) continue // Never discard active tab
    if (!tab.webContentsId || !tab.windowId) continue

    const contents = webContents.fromId(tab.webContentsId)
    if (!contents || contents.isDestroyed()) continue

    try {
      // Store discarded tab info for restoration
      discardedTabs.set(tab.id, {
        url: tab.url,
        title: tab.title,
        windowId: tab.windowId,
        order: tab.order,
      })

      // Navigate to about:blank to free memory
      await contents.loadURL('about:blank')
      tab.url = 'about:blank'
      tab.title = 'Discarded tab'
      discarded++

      // Notify renderer
      sendTab(tab)

      // Check if we've freed enough
      const usage = process.memoryUsage()
      const currentMB = Math.round((usage.heapUsed + usage.external) / 1024 / 1024)
      if (currentMB < memoryBudgetConfig.maxMemoryMB * memoryBudgetConfig.discardThreshold) break
    } catch {
      // Ignore errors, try next tab
    }
  }

  if (discarded > 0) {
    broadcast('toast', { text: `Discarded ${discarded} inactive tabs to free memory`, kind: 'info' })
  }
}

async function restoreDiscardedTab(tabId: string): Promise<boolean> {
  const info = discardedTabs.get(tabId)
  if (!info) return false

  const tab = getTabById(tabId)
  if (!tab || !tab.webContentsId) return false

  const contents = webContents.fromId(tab.webContentsId)
  if (!contents || contents.isDestroyed()) return false

  try {
    await contents.loadURL(info.url)
    tab.url = info.url
    tab.title = info.title
    discardedTabs.delete(tabId)
    sendTab(tab)
    return true
  } catch {
    return false
  }
}

function isTabDiscarded(tabId: string): boolean {
  return discardedTabs.has(tabId)
}

function sanitizeSearchEngines(value: unknown): SearchEngine[] {
  if (!Array.isArray(value)) return []
  const seen = new Set(SEARCH_ENGINES.map((engine) => engine.id))
  const cleaned: SearchEngine[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const candidate = raw as Partial<SearchEngine>
    const name = typeof candidate.name === 'string' ? candidate.name.trim() : ''
    const url = typeof candidate.url === 'string' ? candidate.url.trim() : ''
    const keyword = typeof candidate.keyword === 'string' ? candidate.keyword.trim().toLowerCase().slice(0, 12) : ''
    if (!name || !url.includes('%s') || !/^https?:\/\//i.test(url)) continue
    let id = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : ''
    if (!/^custom-[a-z0-9-]+$/i.test(id)) {
      id = `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Date.now().toString(36)}`
    }
    while (seen.has(id)) id = `${id}-2`
    seen.add(id)
    cleaned.push({ id, name, url, keyword: keyword || name.slice(0, 2).toLowerCase() })
  }
  return cleaned
}

function allSearchEngines(settings: AppSettings = getSettings()): SearchEngine[] {
  return [...SEARCH_ENGINES, ...sanitizeSearchEngines(settings.customSearchEngines)]
}

const DOH_SERVERS: Record<string, string> = {
  google: 'https://dns.google/dns-query',
  cloudflare: 'https://cloudflare-dns.com/dns-query',
  quad9: 'https://dns.quad9.net/dns-query',
  nextdns: 'https://dns.nextdns.io',
  mullvad: 'https://doh.mullvad.net/dns-query',
  'control-d': 'https://freedns.controld.com/dns-query',
  adguard: 'https://dns.adguard.com/dns-query',
  'adguard-family': 'https://dns-family.adguard.com/dns-query',
  'quad9-unfiltered': 'https://dns11.quad9.net/dns-query',
}

/**
 * Chromium can change its secure-DNS configuration while the app is running,
 * so toggling DoH or switching provider does not require a restart.
 */
function applyDnsSettings(settings: AppSettings): void {
  const enabled = settings.dnsOverHttps && settings.dnsProvider !== 'system'
  const server = DOH_SERVERS[settings.dnsProvider]
  try {
    app.configureHostResolver({
      // "secure" enforces the selected DoH resolver and fails closed if it
      // cannot be reached. "automatic" falls back to system DNS, which is
      // blocked by some ISPs (e.g. Indonesian trustpositif redirect). Using
      // 'secure' ensures DuckDuckGo and other blocked sites resolve correctly
      // when a working DoH provider (e.g. Cloudflare) is selected.
      secureDnsMode: enabled ? 'secure' : 'off',
      secureDnsServers: enabled && server ? [server] : [],
    })
    log.log(
      enabled
        ? `[DNS] DoH active: ${settings.dnsProvider} (${server})`
        : '[DNS] System resolver active'
    )
  } catch (error) {
    log.warn('[DNS] Could not apply host resolver settings:', error)
  }
}

// Preferences are persisted in a single JSON file. Anything credential-like
// (API keys, tokens, secrets, passwords) is encrypted with the OS keystore via
// Electron safeStorage before it touches disk; older plaintext values are
// migrated transparently on read.
const SENSITIVE_SETTING_KEY = /(api[-_]?key|secret|token|password|passphrase|credential|private[-_]?key|access[-_]?key)/i
const ENC_PREFIX = 'enc:v1:'

function canEncryptSettings(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function encryptSettingValue(value: string): string {
  if (!value || value.startsWith(ENC_PREFIX) || !canEncryptSettings()) return value
  try {
    return ENC_PREFIX + safeStorage.encryptString(value).toString('base64')
  } catch (error) {
    log.warn('[Settings] Could not encrypt a sensitive preference:', error)
    return value
  }
}

function decryptSettingValue(value: string): string {
  if (!value.startsWith(ENC_PREFIX)) return value
  try {
    return safeStorage.decryptString(Buffer.from(value.slice(ENC_PREFIX.length), 'base64'))
  } catch (error) {
    log.warn('[Settings] Could not decrypt a sensitive preference:', error)
    return ''
  }
}

function transformSensitiveSettings(
  value: unknown,
  transform: (secret: string, key: string) => string,
  key = ''
): unknown {
  if (typeof value === 'string') {
    return key && SENSITIVE_SETTING_KEY.test(key) ? transform(value, key) : value
  }
  if (Array.isArray(value)) return value.map((entry) => transformSensitiveSettings(entry, transform, key))
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
      result[entryKey] = transformSensitiveSettings(entryValue, transform, entryKey)
    }
    return result
  }
  return value
}

export function getSettings(): AppSettings {
  const stored = settingsStore.get('settings')
  const decrypted = transformSensitiveSettings(stored, (secret) => decryptSettingValue(secret))
  // Migrate legacy plaintext secrets to encrypted storage once.
  if (
    stored &&
    typeof stored === 'object' &&
    canEncryptSettings() &&
    JSON.stringify(decrypted) !== JSON.stringify(stored)
  ) {
    try {
      settingsStore.set(
        'settings',
        transformSensitiveSettings(decrypted, (secret) => encryptSettingValue(secret))
      )
    } catch (error) {
      log.warn('[Settings] Could not migrate sensitive preferences:', error)
    }
  }
  const merged = {
    ...DEFAULT_SETTINGS,
    ...(decrypted && typeof decrypted === 'object' ? decrypted : {}),
  } as AppSettings
  merged.customSearchEngines = sanitizeSearchEngines(merged.customSearchEngines)
  merged.agentPermissions = normalizeAgentPermissions(merged.agentPermissions)
  if (!merged.downloadPath) {
    try {
      merged.downloadPath = app.getPath('downloads')
    } catch {
      merged.downloadPath = ''
    }
  }
  return merged
}

function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = getSettings()
  const next: AppSettings = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue
    if (key === 'customSearchEngines') {
      next.customSearchEngines = sanitizeSearchEngines(value)
      continue
    }
    if (key === 'ragMode' && (value !== 'off' && value !== 'active' && value !== 'all')) continue
    if (key === 'agentPermissions') {
      next.agentPermissions = normalizeAgentPermissions(value)
      continue
    }
    if (
      key === 'translateTargetLanguage' &&
      !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(String(value))
    ) {
      continue
    }
    const expected = typeof DEFAULT_SETTINGS[key as keyof AppSettings]
    if (typeof value !== expected) continue
    ;(next as unknown as Record<string, unknown>)[key] = value
  }
  const dnsChanged =
    next.dnsOverHttps !== current.dnsOverHttps || next.dnsProvider !== current.dnsProvider
  const safeBrowsingChanged =
    next.safeBrowsing !== current.safeBrowsing || next.safeBrowsingApiKey !== current.safeBrowsingApiKey
  const persisted = transformSensitiveSettings(next, (secret) => encryptSettingValue(secret)) as AppSettings
  settingsStore.set('settings', persisted)
  applySettings(next)
  if (dnsChanged) applyDnsSettings(next)
  if (safeBrowsingChanged) initSafeBrowsing()
  const withEngines = { ...next, searchEngines: allSearchEngines(next) }
  broadcast('settings-updated', withEngines)

  // Keep the signed-in Google account's preset in sync with live edits, so
  // switching accounts restores the configuration that belonged to each one.
  try {
    const accounts = getAccountsState()
    if (accounts.autoApply && accounts.activeEmail) {
      updateProfileSettings(accounts.activeEmail, accountSettingsSnapshot(next))
    }
  } catch (error) {
    log.warn('[Accounts] Could not update the active profile:', error)
  }

  return next
}

function applySettings(settings: AppSettings): void {
  if (settings.downloadPath) downloadManager.setDirectory(settings.downloadPath)
  downloadManager.setScanEnabled(settings.downloadScanning)
  for (const state of windows.values()) {
    try {
      const ses = session.fromPartition(state.partition)
      // DNT, HTTPS-only, insecure warnings and ad/tracker rules read the
      // latest settings on every request; this call also installs the session
      // handlers if the window existed before the setting was first changed.
      applyHttpsOnly(ses, settings.httpsOnly)
      applyInsecureWarnings(ses, settings.warnInsecure, false)
      initAdBlocker(ses).catch(log.error)
    } catch {
      // Session may already be destroyed during shutdown.
    }
  }
  // Cosmetic filtering (element hiding) also follows the ad/tracker toggles
  // and allowlist, so refresh already-open tabs when settings change.
  void reapplyCosmeticFilters().catch(() => undefined)
}

function configureSession(ses: Session, isPrivate: boolean, partition: string): void {
  const key = `${partition}|${isPrivate}`
  if (configuredSessions.has(key)) return
  configuredSessions.add(key)
  try {
    ses.setUserAgent(getBrowserUserAgent())
  } catch (error) {
    log.warn('[Session] Could not set user agent:', error)
  }
  configureSessionPermissions(ses, (windowId) => windows.get(windowId)?.isPrivate === true)
  downloadManager.attach(ses, isPrivate)

  // Security features
  const cfg = getSettings()
  downloadManager.setScanEnabled(cfg.downloadScanning)
  applyHttpsOnly(ses, cfg.httpsOnly)
  applyInsecureWarnings(ses, cfg.warnInsecure, false)
  initAdBlocker(ses).catch(log.error)

  // Security headers. Only conservative headers that sites rarely set are
  // filled in; site-provided CSP, framing and permissions policies are left
  // untouched so embedded sign-in, payment and media widgets keep working.
  applySecurityHeaders(ses)
}

function serializeTab(tab: TabState): Record<string, unknown> {
  return {
    id: tab.id,
    url: tab.url,
    title: tab.title,
    active: tab.active,
    isPrivate: tab.isPrivate === true,
    pinned: tab.pinned === true,
    muted: tab.muted === true,
    loading: tab.loading === true,
    favicon: tab.favicon,
    zoomFactor: tab.zoomFactor ?? 1,
    canGoBack: tab.canGoBack === true,
    canGoForward: tab.canGoForward === true,
    crashed: tab.crashed === true,
    audioPlaying: tab.audioPlaying === true,
  }
}

function sendToWindow(windowId: number | undefined, channel: string, payload?: unknown): void {
  if (windowId === undefined) return
  const state = windows.get(windowId)
  if (!state || state.window.isDestroyed()) return
  state.window.webContents.send(channel, payload)
}

function broadcast(channel: string, payload?: unknown): void {
  for (const state of windows.values()) {
    if (!state.window.isDestroyed()) state.window.webContents.send(channel, payload)
  }
  for (const detached of detachedAiWindows.values()) {
    if (!detached.window.isDestroyed()) detached.window.webContents.send(channel, payload)
  }
}

function sendTabs(windowId: number): void {
  sendToWindow(windowId, 'tabs-updated', getTabs(windowId).map(serializeTab))
  sendDetachedContext(windowId)
}

function sendTab(tab: TabState): void {
  sendToWindow(tab.windowId, 'tab-updated', serializeTab(tab))
  if (tab.active && tab.windowId !== undefined) sendDetachedContext(tab.windowId)
}

function ownerWindow(event: IpcMainInvokeEvent): WindowState {
  const window = BrowserWindow.fromWebContents(event.sender)
  const state = window ? windows.get(window.id) : undefined
  if (state) return state
  // Detached AI windows act on behalf of the browser window that opened them.
  const detached = window ? detachedAiWindows.get(window.id) : undefined
  const owner = detached ? windows.get(detached.ownerWindowId) : undefined
  if (!owner) throw new Error('IPC sender is not an Ariadne window')
  return owner
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) return false
  if (!windows.has(window.id) && !detachedAiWindows.has(window.id)) return false
  const url = event.senderFrame?.url || event.sender.getURL()
  return url.startsWith('file://') && url.includes('index.html')
}

function activeTabFor(windowId: number): TabState | null {
  return getTabs(windowId).find((tab) => tab.active) ?? null
}

function detachedContextFor(ownerWindowId: number): { tab: Record<string, unknown> | null; isPrivate: boolean } {
  const owner = windows.get(ownerWindowId)
  if (!owner) return { tab: null, isPrivate: false }
  const active = activeTabFor(ownerWindowId)
  return { tab: active ? serializeTab(active) : null, isPrivate: owner.isPrivate }
}

function sendDetachedContext(ownerWindowId: number): void {
  for (const detached of detachedAiWindows.values()) {
    if (detached.ownerWindowId !== ownerWindowId || detached.window.isDestroyed()) continue
    try {
      detached.window.webContents.send('ai:detached-context', detachedContextFor(ownerWindowId))
    } catch {
      // The detached window can be closing while the owner updates.
    }
  }
}

function appIconPath(): string {
  if (process.env.NODE_ENV === 'development' || !app.isPackaged) {
    return path.join(__dirname, '../../build/icon.ico')
  }
  return path.join(process.resourcesPath, 'icon.ico')
}

function createDetachedAiWindow(owner: WindowState): BrowserWindow {
  const existing = Array.from(detachedAiWindows.values()).find(
    (entry) => entry.ownerWindowId === owner.id && !entry.window.isDestroyed()
  )
  if (existing) {
    if (existing.window.isMinimized()) existing.window.restore()
    existing.window.show()
    existing.window.focus()
    sendDetachedContext(owner.id)
    return existing.window
  }

  const chatWindow = new BrowserWindow({
    width: 460,
    height: 760,
    minWidth: 340,
    minHeight: 420,
    show: false,
    title: 'Ask Ariadne',
    backgroundColor: '#111215',
    autoHideMenuBar: true,
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, '../preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  })

  detachedAiWindows.set(chatWindow.id, { window: chatWindow, ownerWindowId: owner.id })

  chatWindow.webContents.setWindowOpenHandler(({ url, disposition }) => {
    const popup = allowAuthPopup(chatWindow.webContents, url, disposition)
    if (popup) return popup
    return { action: 'deny' }
  })
  chatWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault()
  })
  chatWindow.once('ready-to-show', () => {
    if (!chatWindow.isDestroyed()) chatWindow.show()
  })
  chatWindow.on('closed', () => {
    const mapping = detachedAiWindows.get(chatWindow.id)
    if (!mapping) return
    detachedAiWindows.delete(chatWindow.id)
    const ownerState = windows.get(mapping.ownerWindowId)
    if (ownerState && !ownerState.window.isDestroyed()) {
      ownerState.window.webContents.send('ai:detached-closed')
      ownerState.window.show()
      ownerState.window.focus()
    }
  })

  void chatWindow.loadFile(path.join(__dirname, '../renderer/index.html'), {
    query: { aiWindow: '1', owner: String(owner.id) },
  })
  return chatWindow
}

function handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error(`Blocked IPC call on ${channel} from an untrusted frame`)
    return listener(event, ...args)
  })
}

function tabForEvent(event: IpcMainInvokeEvent, tabId: string): TabState {
  const state = ownerWindow(event)
  const tab = getTabById(tabId)
  if (!tab || tab.windowId !== state.id) throw new Error('Unknown tab for this window')
  return tab
}

function contentsForTab(tabId: string): Electron.WebContents | null {
  const tab = getTabById(tabId)
  if (!tab?.webContentsId) return null
  const contents = webContents.fromId(tab.webContentsId)
  if (!contents || contents.isDestroyed()) return null
  return contents
}

function isNewTabUrl(url: string | undefined): boolean {
  return !url || url === 'about:blank' || url === 'ariadne://newtab'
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

function getTabView(tabId: string): WebContentsView | null {
  const view = tabViews.get(tabId)
  if (!view || view.webContents.isDestroyed()) return null
  return view
}

function defaultViewBounds(windowId: number): Electron.Rectangle {
  const state = windows.get(windowId)
  if (!state) return { x: 0, y: 0, width: 1, height: 1 }
  const [width, height] = state.window.getContentSize()
  return { x: 0, y: 92, width: Math.max(1, width), height: Math.max(1, height - 116) }
}

function currentViewBounds(windowId: number): Electron.Rectangle {
  return windowViewBounds.get(windowId) ?? defaultViewBounds(windowId)
}

function updateAllViewVisibility(windowId: number): void {
  if (!windows.has(windowId)) return
  const tabs = getTabs(windowId)
  const active = tabs.find((tab) => tab.active)
  const hidden = windowViewHidden.has(windowId)
  const bounds = currentViewBounds(windowId)
  const layout = windowViewLayouts.get(windowId)
  for (const tab of tabs) {
    const view = getTabView(tab.id)
    if (!view) continue

    let visible = false
    let targetBounds: Electron.Rectangle | undefined
    if (!hidden && !isNewTabUrl(tab.url)) {
      if (layout && layout.length > 0) {
        const entry = layout.find((candidate) => candidate.tabId === tab.id)
        if (entry) {
          visible = true
          targetBounds = entry.bounds
        }
      } else if (tab.id === active?.id) {
        visible = true
        targetBounds = bounds
      }
    }

    try {
      if (visible && targetBounds) view.setBounds(targetBounds)
      view.setVisible(visible)
    } catch {
      // The window or view can disappear between the state read and this call.
    }
  }
}

function clampViewBounds(windowId: number, bounds: Electron.Rectangle): Electron.Rectangle | null {
  const state = windows.get(windowId)
  if (!state) return null
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height)
  ) {
    return null
  }
  const [maxWidth, maxHeight] = state.window.getContentSize()
  const x = Math.max(0, Math.min(Math.round(bounds.x), Math.max(0, maxWidth - 1)))
  const y = Math.max(0, Math.min(Math.round(bounds.y), Math.max(0, maxHeight - 1)))
  const width = Math.max(1, Math.min(Math.round(bounds.width), maxWidth - x))
  const height = Math.max(1, Math.min(Math.round(bounds.height), maxHeight - y))
  return { x, y, width, height }
}

function setViewLayoutForWindow(
  windowId: number,
  entries: Array<{ tabId?: unknown; bounds?: Electron.Rectangle }>
): void {
  const state = windows.get(windowId)
  if (!state) return
  if (!Array.isArray(entries) || entries.length === 0) {
    windowViewLayouts.delete(windowId)
    updateAllViewVisibility(windowId)
    return
  }

  const windowTabs = new Set(getTabs(windowId).map((tab) => tab.id))
  const seen = new Set<string>()
  const layout: ViewLayoutEntry[] = []
  for (const entry of entries) {
    if (!entry || typeof entry.tabId !== 'string' || !windowTabs.has(entry.tabId)) continue
    if (seen.has(entry.tabId)) continue
    const clamped = entry.bounds ? clampViewBounds(windowId, entry.bounds) : null
    if (!clamped) continue
    seen.add(entry.tabId)
    layout.push({ tabId: entry.tabId, bounds: clamped })
  }

  if (layout.length === 0) windowViewLayouts.delete(windowId)
  else windowViewLayouts.set(windowId, layout)
  updateAllViewVisibility(windowId)
}

function removeTabFromLayouts(tabId: string): void {
  for (const [windowId, layout] of windowViewLayouts) {
    const next = layout.filter((entry) => entry.tabId !== tabId)
    if (next.length === layout.length) continue
    if (next.length === 0) windowViewLayouts.delete(windowId)
    else windowViewLayouts.set(windowId, next)
  }
}

function setViewBoundsForWindow(windowId: number, bounds: Electron.Rectangle): void {
  const state = windows.get(windowId)
  if (!state) return
  const clamped = clampViewBounds(windowId, bounds)
  if (!clamped) return
  // A single global rectangle means split layout is off.
  windowViewLayouts.delete(windowId)
  windowViewBounds.set(windowId, clamped)
  updateAllViewVisibility(windowId)
}

function destroyTabView(tabId: string): void {
  const view = tabViews.get(tabId)
  if (!view) return
  tabViews.delete(tabId)
  htmlFullscreenBounds.delete(tabId)
  const tab = getTabById(tabId)
  const state = tab?.windowId !== undefined ? windows.get(tab.windowId) : undefined
  try {
    state?.window.contentView.removeChildView(view)
  } catch {
    // Window already destroyed.
  }
  try {
    if (!view.webContents.isDestroyed()) view.webContents.close()
  } catch {
    // Contents already destroyed.
  }
}

function tabWindowId(tabId: string): number | undefined {
  return getTabById(tabId)?.windowId
}

function wireTabContents(tabId: string, view: WebContentsView): void {
  const contents = view.webContents

  contents.setWindowOpenHandler(({ url, disposition }) => {
    const popup = allowAuthPopup(contents, url, disposition)
    if (popup) return popup
    const route = parseInternalRoute(url)
    if (route) {
      sendToWindow(tabWindowId(tabId), 'open-internal', route)
      return { action: 'deny' }
    }
    if (!isAllowedGuestUrl(url)) {
      if (/^(mailto|tel):/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    }
    // Multi-tab research is intentional. A regular link that wants a new
    // window opens a real browser tab, including while the agent is driving a
    // session. OAuth/GSI popups are handled above so window.opener survives.
    openUrlInNewTab(contents, url)
    return { action: 'deny' }
  })

  contents.on('will-navigate', (event, url) => {
    const route = parseInternalRoute(url)
    if (route) {
      event.preventDefault()
      sendToWindow(tabWindowId(tabId), 'open-internal', route)
      return
    }
    if (!isAllowedGuestUrl(url)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url) => {
    if (!isAllowedGuestUrl(url)) event.preventDefault()
  })

  contents.on('enter-html-full-screen', () => {
    const tab = getTabById(tabId)
    if (!tab?.windowId) return
    htmlFullscreenBounds.set(tabId, view.getBounds())
    const state = windows.get(tab.windowId)
    if (!state) return
    const [width, height] = state.window.getContentSize()
    view.setBounds({ x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) })
    view.setVisible(true)
  })

  contents.on('leave-html-full-screen', () => {
    const tab = getTabById(tabId)
    htmlFullscreenBounds.delete(tabId)
    if (tab?.windowId) updateAllViewVisibility(tab.windowId)
  })
}

function ensureTabView(tab: TabState): WebContentsView | null {
  const existing = getTabView(tab.id)
  if (existing) return existing
  if (tab.windowId === undefined) return null
  const state = windows.get(tab.windowId)
  if (!state || state.window.isDestroyed()) return null

  const view = new WebContentsView({
    webPreferences: {
      partition: state.partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
  })

  try {
    view.webContents.setUserAgent(getBrowserUserAgent())
  } catch {
    // Session-level UA remains in effect.
  }
  tabViews.set(tab.id, view)
  state.window.contentView.addChildView(view)
  view.setBounds(currentViewBounds(state.id))
  view.setVisible(false)

  const contents = view.webContents
  setTabWebContents(tab.id, contents.id)
  aiSystem.registerTab(tab.id, contents.id, tab.url, tab.title, tab.isPrivate === true)
  attachTabEvents(tab.id, contents)
  wireTabContents(tab.id, view)

  // Certificate errors are always shown to the user instead of silently
  // bypassing validation. Auto-accepting common-name mismatches broke
  // sign-in redirects on sites with valid certificates and weakened every
  // tab's transport security.
  contents.on('certificate-error', (event, url, error, _certificate, callback) => {
    log.warn(`[certificate-error] ${url}: ${error}`)
    event.preventDefault()
    callback(false)
  })

  if (!isNewTabUrl(tab.url)) {
    contents.loadURL(tab.url).catch((error) => {
      log.error(`[tabs] Failed to load ${tab.url}:`, error)
    })
  }

  updateAllViewVisibility(state.id)
  return view
}

async function createTabWithView(url: string | undefined, options: CreateTabOptions): Promise<string> {
  const id = await createTab(url, options)
  const tab = getTabById(id)
  if (tab) ensureTabView(tab)
  return id
}

async function closeTabAndView(id: string, windowId: number): Promise<string | null> {
  const tab = getTabById(id)
  if (!tab || tab.windowId !== windowId) return null
  aiSystem.unregisterTab(id)
  contextService.removeTab(id)
  removeTabFromLayouts(id)
  destroyTabView(id)
  const next = await closeTab(id, windowId)
  sendTabs(windowId)
  updateAllViewVisibility(windowId)
  return next
}

async function duplicateTabWithView(id: string): Promise<string | null> {
  const newId = await duplicateTab(id)
  const tab = newId ? getTabById(newId) : undefined
  if (tab) ensureTabView(tab)
  return newId
}

async function reopenClosedTabWithView(windowId: number): Promise<string | null> {
  const newId = await reopenClosedTab(windowId)
  const tab = newId ? getTabById(newId) : undefined
  if (tab) ensureTabView(tab)
  return newId
}

function isAllowedGuestUrl(raw: string): boolean {
  if (raw === 'about:blank') return true
  try {
    const url = new URL(raw)
    if (url.protocol === 'http:' || url.protocol === 'https:') return true
    // The view-source command creates a data:text/plain tab.
    return url.protocol === 'data:' && raw.startsWith('data:text/plain')
  } catch {
    return false
  }
}

function updateNavigationState(tabId: string, contents: Electron.WebContents): void {
  const history = (contents as unknown as {
    navigationHistory?: { canGoBack(): boolean; canGoForward(): boolean }
  }).navigationHistory
  const canGoBack = history?.canGoBack ? history.canGoBack() : contents.canGoBack()
  const canGoForward = history?.canGoForward ? history.canGoForward() : contents.canGoForward()
  setTabNavState(tabId, canGoBack, canGoForward)
}

function recordNavigation(tab: TabState): void {
  if (!tab.isPrivate) {
    void addHistory(tab.url, tab.title).catch((error) => log.error('Failed to write history:', error))
  }
}

function isGoogleAccountSurface(url: string): boolean {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    if (host === 'accounts.google.com' || host === 'myaccount.google.com') return true
    // Other Google services carry `authuser=N` when the user explicitly
    // switched to a secondary account.
    return (
      (host === 'google.com' || host.endsWith('.google.com')) &&
      parsed.searchParams.has('authuser')
    )
  } catch {
    return false
  }
}

/** Google puts the zero-based account slot in `authuser` on multi-account links. */
function googleAuthUserIndex(url: string): number | null {
  try {
    const value = new URL(url).searchParams.get('authuser')
    if (value === null || value === '') return null
    const index = Number.parseInt(value, 10)
    return Number.isFinite(index) && index >= 0 ? index : null
  } catch {
    return null
  }
}

function scheduleGoogleAccountCheck(delayMs = 1500, authUserIndex: number | null = null): void {
  if (googleCheckTimer) clearTimeout(googleCheckTimer)
  googleCheckTimer = setTimeout(() => {
    googleCheckTimer = null
    void checkGoogleAccounts({ authUserIndex })
  }, delayMs)
  googleCheckTimer.unref()
}

let googleCheckTimer: NodeJS.Timeout | null = null
let googleCheckInFlight: Promise<{ state: AccountsState; appliedEmail: string | null }> | null = null

function broadcastAccounts(): void {
  broadcast('accounts-updated', getAccountsState())
}

/**
 * Read the signed-in Google identity from the normal browser partition and
 * switch to that account's saved configuration. Called after Google pages
 * load, on startup and from Settings → Account.
 */
async function checkGoogleAccounts(
  options: { manual?: boolean; quiet?: boolean; authUserIndex?: number | null; partition?: string } = {}
): Promise<{ state: AccountsState; appliedEmail: string | null }> {
  if (googleCheckInFlight) return googleCheckInFlight
  googleCheckInFlight = (async () => {
    const previous = getAccountsState()
    const identities = await detectGoogleAccounts(options.partition)
    if (didLastCheckFail()) {
      // Never discard the active profile because of a transient network error.
      if (options.manual) {
        broadcast('toast', {
          text: 'Could not reach Google to check the signed-in account. Check your connection and try again.',
          kind: 'warning',
        })
      }
      broadcastAccounts()
      return { state: getAccountsState(), appliedEmail: null }
    }
    setDetectedAccounts(identities)
    // `authuser` follows Google's account-list order, so prefer that slot when
    // the user switched accounts through a Google service URL.
    const preferred =
      options.authUserIndex !== null && options.authUserIndex !== undefined
        ? identities[options.authUserIndex]
        : undefined
    const primary = preferred ?? identities[0] ?? null
    let appliedEmail: string | null = null

    if (!primary) {
      if (previous.activeEmail) setActiveAccount(null)
      if (options.manual) {
        broadcast('toast', {
          text: 'No signed-in Google account was found. Sign in at google.com in a normal tab, then check again.',
          kind: 'warning',
        })
      }
      const state = getAccountsState()
      broadcastAccounts()
      return { state, appliedEmail }
    }

    setActiveAccount(primary.email)
    let profile = getProfile(primary.email)
    if (!profile) {
      profile =
        upsertProfile(primary.email, accountSettingsSnapshot(getSettings()), primary.name) ?? undefined
      if (profile && !options.quiet) {
        broadcast('toast', {
          text: `Created a profile for ${primary.email}. Changes you make now are saved to it automatically.`,
          kind: 'success',
        })
      }
    }

    if (profile && getAccountsState().autoApply) {
      const shouldApply = options.manual || previous.activeEmail !== primary.email
      if (shouldApply) {
        saveSettings(profile.settings as Partial<AppSettings>)
        appliedEmail = primary.email
        if (!options.quiet) {
          broadcast('toast', {
            text: `Applied ${primary.email}'s Ariadne configuration`,
            kind: 'success',
          })
        }
      }
    }

    const state = getAccountsState()
    broadcastAccounts()
    return { state, appliedEmail }
  })().finally(() => {
    googleCheckInFlight = null
  })
  return googleCheckInFlight
}

function attachTabEvents(tabId: string, contents: Electron.WebContents): void {
  if (tabContents.get(contents.id) === tabId) return
  // Note: contents.id can be reused after destruction; always delete the
  // mapping on 'destroyed' so a new tab's events are not dropped.
  tabContents.set(contents.id, tabId)

  const refresh = (options: { history?: boolean; title?: boolean } = {}): void => {
    const tab = getTabById(tabId)
    if (!tab) return
    if (options.title) tab.title = contents.getTitle() || tab.title
    updateNavigationState(tabId, contents)
    if (options.history) recordNavigation(tab)
    aiSystem.updateTab(tabId, tab.url, tab.title)
    sendTab(tab)
  }

  contents.on('did-start-loading', () => {
    setTabLoading(tabId, true)
    const tab = getTabById(tabId)
    if (tab) sendTab(tab)
  })

  contents.on('did-stop-loading', () => {
    setTabLoading(tabId, false)
    refresh({ title: true })
    const tab = getTabById(tabId)
    if (tab && !tab.isPrivate && isGoogleAccountSurface(tab.url)) {
      scheduleGoogleAccountCheck(1500, googleAuthUserIndex(tab.url))
    }
  })

  contents.on('did-start-navigation', (_event, url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return
    // Clear any previous error state as soon as a fresh navigation starts.
    sendToWindow(getTabById(tabId)?.windowId, 'tab-load-error', {
      tabId,
      url,
      errorDescription: '',
      cleared: true,
    })
  })

  contents.on('dom-ready', () => {
    void applyCosmeticFiltering(contents)
  })

  contents.on('did-navigate', (_event, url) => {
    const tab = getTabById(tabId)
    if (!tab) return
    setUrl(tabId, url)
    refresh({ title: true, history: true })
    if (!tab.isPrivate && isGoogleAccountSurface(url)) {
      scheduleGoogleAccountCheck(1500, googleAuthUserIndex(url))
    }
  })

  contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!isMainFrame) return
    const tab = getTabById(tabId)
    if (!tab) return
    setUrl(tabId, url)
    refresh({ history: true })
    if (!tab.isPrivate && isGoogleAccountSurface(url)) {
      scheduleGoogleAccountCheck(1500, googleAuthUserIndex(url))
    }
  })

  contents.on('page-title-updated', (_event, title) => {
    setTabTitle(tabId, title)
    const tab = getTabById(tabId)
    if (tab) {
      aiSystem.updateTab(tabId, tab.url, tab.title)
      sendTab(tab)
    }
  })

  contents.on('page-favicon-updated', (_event, favicons) => {
    setTabFavicon(tabId, favicons[0])
    const tab = getTabById(tabId)
    if (tab) sendTab(tab)
  })

  contents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return
    setTabLoading(tabId, false)
    const failedTab = getTabById(tabId)
    if (failedTab) sendTab(failedTab)
    sendToWindow(failedTab?.windowId, 'tab-load-error', {
      tabId,
      errorCode,
      errorDescription,
      url: validatedURL,
    })
  })

  contents.on('render-process-gone', (_event, details) => {
    log.warn(`[crash] Tab ${tabId} renderer gone:`, details?.reason)
    updateTab(tabId, { crashed: true, loading: false })
    const tab = getTabById(tabId)
    if (tab) sendTab(tab)
    // Auto-recover: reload the tab after a short delay
    setTimeout(() => {
      const t = getTabById(tabId)
      if (t && t.crashed) {
        const view = getTabView(tabId)
        if (view && !view.webContents.isDestroyed()) {
          log.log(`[crash] Auto-recovering tab ${tabId}`)
          view.webContents.reload()
          updateTab(tabId, { crashed: false, loading: true })
          const updated = getTabById(tabId)
          if (updated) sendTab(updated)
        }
      }
    }, 2000)
  })

  contents.on('audio-state-changed', () => {
    const tab = getTabById(tabId)
    if (tab) {
      tab.audioPlaying = contents.isCurrentlyAudible()
      sendTab(tab)
    }
  })

  // Clicking a page inside a split pane should make that pane (and its
  // address bar) the active one, exactly like Chrome's tab groups.
  contents.on('focus', () => {
    const tab = getTabById(tabId)
    if (!tab || tab.active || tab.windowId === undefined) return
    const layout = windowViewLayouts.get(tab.windowId)
    if (!layout || !layout.some((entry) => entry.tabId === tabId)) return
    void setActiveTab(tabId, tab.windowId).then(() => {
      if (tab.windowId !== undefined) {
        sendTabs(tab.windowId)
        sendToWindow(tab.windowId, 'tab-action', { action: 'focus', tabId })
      }
    })
  })

  contents.on('destroyed', () => {
    tabContents.delete(contents.id)
  })
}

/**
 * Hosts that commonly open OAuth / single-sign-on popups. Those popups must be
 * real windows with a live `window.opener`: opening them in a separate tab
 * breaks Google Identity Services (it waits forever on a postMessage to the
 * opener, freezing on accounts.google.com/gsi/transform) and every other
 * OAuth provider that relies on a popup handshake.
 */
const AUTH_POPUP_HOSTS = [
  'accounts.google.com',
  'accounts.youtube.com',
  'myaccount.google.com',
  'gsi.google.com',
  'apis.google.com',
  'content.googleapis.com',
  'oauth2.googleapis.com',
  'docs.google.com',
  'drive.google.com',
  'play.google.com',
  'accounts.microsoft.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'discord.com',
  'slack.com',
  'notion.site',
  'notion.so',
  'figma.com',
  'vercel.com',
  'netlify.com',
  'cloudflare.com',
  'auth.firebase.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'auth0.com',
  'okta.com',
  'facebook.com',
  'instagram.com',
  'x.com',
  'twitter.com',
  'linkedin.com',
  'reddit.com',
  'tiktok.com',
  'pinterest.com',
  'twitch.tv',
  'spotify.com',
  'dropbox.com',
  'openai.com',
  'chatgpt.com',
  'claude.ai',
  'anthropic.com',
  'canva.com',
  'paypal.com',
  'stripe.com',
  'amazon.com',
  'aws.amazon.com',
]

function isBlankPopupUrl(raw: string): boolean {
  const value = String(raw || '').trim()
  return !value || value === 'about:blank' || value === 'about:srcdoc'
}

function isAuthPopupUrl(raw: string): boolean {
  // GSI and most OAuth SDKs open an empty popup first and then navigate it
  // to the identity provider. Blank popups are always treated as auth.
  if (isBlankPopupUrl(raw)) return true
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
    const host = url.hostname.toLowerCase()
    if (AUTH_POPUP_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed))) return true
    // Google Identity Services uses regional and gstatic helper hosts.
    const isGoogleCom = /(^|\.)google\.com$/.test(host)
    const hasGsiPath = /\/(gsi|oauth|signin|servicelogin|accountchooser)/i.test(url.pathname)
    return isGoogleCom && hasGsiPath
  } catch {
    return false
  }
}

interface PopupDecision {
  action: 'allow'
  overrideBrowserWindowOptions: Electron.BrowserWindowConstructorOptions
}

const popupOpenersWired = new WeakSet<Electron.WebContents>()

function authPopupOptions(sourceContents: Electron.WebContents): Electron.BrowserWindowConstructorOptions {
  let partition: string | undefined
  try {
    const tabId = tabContents.get(sourceContents.id)
    const tab = tabId ? getTabById(tabId) : undefined
    const state = tab?.windowId !== undefined ? windows.get(tab.windowId) : undefined
    partition = state?.partition
  } catch {
    partition = undefined
  }
  return {
    width: 540,
    height: 700,
    minWidth: 380,
    minHeight: 440,
    show: true,
    autoHideMenuBar: true,
    backgroundColor: '#111215',
    title: 'Sign in',
    webPreferences: {
      ...(partition ? { partition } : { session: sourceContents.session }),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: true,
    },
  }
}

function allowAuthPopup(
  sourceContents: Electron.WebContents,
  url: string,
  disposition?: string
): PopupDecision | null {
  // Auth providers and GSI's blank bootstrap popup are allowed regardless of
  // how the window was requested. Every other popup must look like a real
  // window.open(..., 'width=...') flow and use an allowed guest URL;
  // target="_blank" links arrive as foreground-tab and open as tabs instead.
  const auth = isAuthPopupUrl(url)
  if (!auth && (disposition !== 'new-window' || !isAllowedGuestUrl(url))) return null
  wirePopupOpener(sourceContents)
  return { action: 'allow', overrideBrowserWindowOptions: authPopupOptions(sourceContents) }
}

function wirePopupOpener(sourceContents: Electron.WebContents): void {
  if (popupOpenersWired.has(sourceContents)) return
  popupOpenersWired.add(sourceContents)
  sourceContents.on('did-create-window', (child, details) => {
    try {
      const userAgent = sourceContents.getUserAgent()
      if (userAgent) child.webContents.setUserAgent(userAgent)
      child.setMenuBarVisibility(false)
      if (!child.getTitle() || child.getTitle() === 'Electron') {
        child.setTitle(details.url && isAuthPopupUrl(details.url) ? 'Sign in' : 'Ariadne')
      }
      child.webContents.setWindowOpenHandler(({ url, disposition }) => {
        const nested = allowAuthPopup(child.webContents, url, disposition)
        if (nested) return nested
        if (/^(mailto|tel):/i.test(url)) {
          void shell.openExternal(url)
        }
        // OAuth flows sometimes open consent/help pages in another popup.
        // Keep them in the same popup window family rather than silently
        // dropping them.
        return { action: 'deny' }
      })
      child.webContents.on('will-navigate', (event, url) => {
        if (!isAllowedGuestUrl(url)) event.preventDefault()
      })
    } catch (error) {
      log.warn('[popup] Could not configure auth popup:', error)
    }
  })
}

function openUrlInNewTab(contents: Electron.WebContents, url: string): void {
  if (!isAllowedGuestUrl(url)) {
    if (/^(mailto|tel):/i.test(url)) void shell.openExternal(url)
    return
  }
  const sourceTabId = tabContents.get(contents.id)
  const sourceTab = sourceTabId ? getTabById(sourceTabId) : undefined
  let state = sourceTab?.windowId !== undefined ? windows.get(sourceTab.windowId) : undefined
  if (!state) {
    const host = contents.hostWebContents
    const window = host ? BrowserWindow.fromWebContents(host) : null
    state = window ? windows.get(window.id) : undefined
  }
  if (!state) return
  void createTabWithView(url, { windowId: state.id, isPrivate: state.isPrivate }).then(() => {
    sendTabs(state!.id)
    state!.window.focus()
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function agentTabInfo(tab: TabState): AgentTabInfo {
  return {
    id: tab.id,
    title: tab.title || tab.url || 'New Tab',
    url: tab.url,
    active: tab.active === true,
    isPrivate: tab.isPrivate === true,
  }
}

async function waitForAgentTab(tabId: string, timeoutMs = 15000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const tab = getTabById(tabId)
    const wc = tab?.webContentsId ? webContents.fromId(tab.webContentsId) : null
    if (wc && !wc.isDestroyed()) {
      if (!wc.isLoading() && wc.getURL()) return true
      if (wc.isLoading()) {
        await sleep(200)
        continue
      }
      return true
    }
    await sleep(150)
  }
  return false
}

const SECTION_MARKER = '\n\n@@ARIADNE_SECTION_BREAK@@\n\n'

function renderParts(
  parts: string[],
  sources: ResearchSession['sources'],
  style: CitationStyle
): { rendered: string[]; citedIds: string[] } {
  const combined = parts.join(SECTION_MARKER)
  const result = renderCitations(combined, sources, style)
  const rendered = result.text.split(SECTION_MARKER)
  return { rendered, citedIds: result.citedIds }
}

function exportInputForPaper(session: ResearchSession, paper: ResearchPaper): DocumentExportInput {
  const style = paper.citationStyle || 'apa'
  const parts = [paper.abstract || '', ...paper.sections.map((section) => section.body || '')]
  const { rendered, citedIds } = renderParts(parts, session.sources, style)
  const sections = paper.sections.map((section, index) => ({
    heading: section.heading,
    body: rendered[index + 1] || '',
  }))
  return {
    title: paper.title,
    subtitle: paper.subtitle,
    abstract: rendered[0] || '',
    sections,
    references: buildBibliography(session.sources, style, citedIds).map((reference) => ({
      text: reference.text,
      number: reference.number,
    })),
    author: 'Ariadne Research',
    date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    footerNote: `Generated locally by Ariadne Browser · ${session.title} · ${style.toUpperCase()} citation style`,
  }
}

function exportInputForSummary(session: ResearchSession): DocumentExportInput {
  const style: CitationStyle = 'apa'
  const findingParts = session.findings.map((finding) => finding.body || '')
  const parts = [session.summary || '', ...findingParts]
  const { rendered, citedIds } = renderParts(parts, session.sources, style)
  const sections = [
    { heading: 'Research summary', body: rendered[0] || '' },
    ...session.findings.map((finding, index) => ({
      heading: finding.title,
      body: rendered[index + 1] || '',
    })),
  ]
  return {
    title: session.title || 'Research session',
    subtitle: session.topic || 'Findings and source notes',
    abstract: `This document records the findings of a research session in Ariadne${
      session.findings.length ? `, with ${session.findings.length} finding${session.findings.length === 1 ? '' : 's'}` : ''
    } and ${session.sources.length} saved source${session.sources.length === 1 ? '' : 's'}.`,
    sections,
    references: buildBibliography(session.sources, style, citedIds).map((reference) => ({
      text: reference.text,
      number: reference.number,
    })),
    author: 'Ariadne Research',
    date: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }),
    footerNote: `Generated locally by Ariadne Browser · ${session.title}`,
  }
}

function safeFileStem(value: string, fallback: string): string {
  const stem = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .slice(0, 90)
    .replace(/[. ]+$/g, '')
    .trim()
  if (!stem) return fallback
  // Windows reserves these device names even when an extension is present.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) return `${stem} document`
  return stem
}

/**
 * Render the shareable document HTML to PDF in a short-lived hidden window.
 * This keeps PDF output dependency-free and visually consistent with the
 * shareable HTML, including its print styles.
 */
async function writePdfDocument(
  filePath: string,
  input: DocumentExportInput,
  sessionTitle: string
): Promise<void> {
  const tempPath = path.join(
    app.getPath('temp'),
    `ariadne-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`
  )
  writeShareHtml(tempPath, input, sessionTitle)
  const win = new BrowserWindow({
    show: false,
    width: 900,
    height: 1200,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  try {
    await win.loadFile(tempPath)
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      generateTaggedPDF: true,
    })
    fs.writeFileSync(filePath, pdf)
  } finally {
    if (!win.isDestroyed()) win.destroy()
    try {
      fs.unlinkSync(tempPath)
    } catch {
      // Temp cleanup is best-effort.
    }
  }
}

/** Convert a research export payload into editable Studio blocks. */
function exportBlocksForInput(input: DocumentExportInput, fallbackTitle = 'Untitled document'): Array<Partial<DocBlock>> {
  const title = input.title || fallbackTitle
  const blocks: Array<Partial<DocBlock>> = [{ type: 'title', html: escapeDocHtml(title) }]
  if (input.subtitle) blocks.push({ type: 'subtitle', html: escapeDocHtml(input.subtitle) })
  const meta = [input.author, input.date].filter(Boolean).join(' · ')
  if (meta) blocks.push({ type: 'paragraph', html: `<em>${escapeDocHtml(meta)}</em>` })
  if (input.abstract) {
    blocks.push({ type: 'heading2', html: 'Abstract' })
    blocks.push(...markdownToDocBlocks(input.abstract))
  }
  for (const section of input.sections) {
    if (section.heading) blocks.push({ type: 'heading1', html: escapeDocHtml(section.heading) })
    if (section.body) blocks.push(...markdownToDocBlocks(section.body))
  }
  if (input.references && input.references.length > 0) {
    blocks.push({ type: 'page-break', html: '' })
    blocks.push({ type: 'heading1', html: 'References' })
    for (const reference of input.references) {
      const text = `${reference.number ? `[${reference.number}] ` : ''}${reference.text || ''}`
      if (!text.trim()) continue
      blocks.push(...markdownToDocBlocks(text))
    }
  }
  if (input.footerNote) blocks.push({ type: 'caption', html: escapeDocHtml(input.footerNote) })
  return blocks
}

/** Convert a research export payload into editable Studio blocks for template export. */
function exportInputToDocDocument(
  input: DocumentExportInput,
  template: DocTemplate,
  fallbackTitle = 'Untitled document'
): ReturnType<typeof createDocDocument> {
  const title = input.title || fallbackTitle
  return createDocDocument(title, {
    blocks: exportBlocksForInput(input, fallbackTitle),
    template,
    page: {
      size: template.pageSize || 'letter',
      margins: template.marginPreset || 'normal',
    },
    source: 'template',
    originalPath: template.sourcePath,
  })
}

/**
 * Agent-facing export. Unlike the save dialog path this writes straight into
 * Downloads with a collision-safe name, so a headless agent run can finish the
 * paper and hand the user a real file without another modal.
 */
async function exportResearchDocument(
  sessionId: string | undefined,
  request: {
    target: 'paper' | 'summary'
    paperId?: string
    format: 'docx' | 'html' | 'pdf'
    templateDocumentId?: string
    templatePath?: string
  }
): Promise<{ path: string; format: 'docx' | 'html' | 'pdf'; title: string }> {
  const session = researchStore.getSession(sessionId)
  const target = request?.target === 'summary' ? 'summary' : 'paper'
  let input: DocumentExportInput
  let title: string

  if (target === 'paper') {
    const paper =
      session.papers.find((candidate) => candidate.id === request?.paperId) ||
      session.papers.find((candidate) => candidate.id === session.activePaperId) ||
      session.papers[0]
    if (!paper) throw new Error('No paper selected. Create a paper first.')
    input = exportInputForPaper(session, paper)
    title = paper.title
  } else {
    input = exportInputForSummary(session)
    title = session.title || 'Research session'
  }

  const format: 'docx' | 'html' | 'pdf' =
    request?.format === 'html' ? 'html' : request?.format === 'pdf' ? 'pdf' : 'docx'
  const extension = format === 'html' ? '.html' : format === 'pdf' ? '.pdf' : '.docx'
  const dir = app.getPath('downloads')
  fs.mkdirSync(dir, { recursive: true })
  const stem = safeFileStem(title, 'Ariadne document')
  let filePath = path.join(dir, `${stem}${extension}`)
  for (let suffix = 1; fs.existsSync(filePath); suffix += 1) {
    filePath = path.join(dir, `${stem} (${suffix})${extension}`)
  }
  if (format === 'html') {
    writeShareHtml(filePath, input, session.title)
  } else if (format === 'pdf') {
    await writePdfDocument(filePath, input, session.title)
  } else {
    let template: DocTemplate | undefined
    if (request?.templateDocumentId) {
      const source = docsStore.getDocument(String(request.templateDocumentId))
      if (!source) throw new Error(`Template document not found: ${String(request.templateDocumentId)}`)
      if (!source.template) throw new Error(`Document ${source.id} has no uploaded Word template to reuse.`)
      template = source.template
    } else if (request?.templatePath) {
      const templatePath = path.resolve(String(request.templatePath))
      const ext = path.extname(templatePath).toLowerCase()
      if (ext !== '.docx' && ext !== '.dotx') throw new Error('Word template must be a .docx or .dotx file')
      if (!fs.existsSync(templatePath)) throw new Error(`Template file not found: ${templatePath}`)
      template = extractDocxTemplate(templatePath)
    }
    if (template) {
      writeDocModel(filePath, exportInputToDocDocument(input, template, title))
    } else {
      writeDocx(filePath, input)
    }
  }
  return { path: filePath, format, title }
}

/** Read session linkage options from an IPC payload, defaulting to the active chat. */
function sessionLinksFrom(
  payload: unknown,
  defaults: { activeChat?: boolean } = {}
): SessionLinkOptions {
  const record = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
  const hasChat = Object.prototype.hasOwnProperty.call(record, 'chatSessionId')
  const hasResearch = Object.prototype.hasOwnProperty.call(record, 'researchSessionId')
  const chatSessionId = hasChat
    ? cleanSessionId(record.chatSessionId)
    : hasResearch || defaults.activeChat === false
      ? undefined
      : getActiveChatSessionId()
  const researchSessionId = hasResearch ? cleanSessionId(record.researchSessionId) : undefined
  return { chatSessionId, researchSessionId }
}

/** Register a freshly-created artifact on its chat/research back-links. */
function registerNewArtifact(kind: 'design' | 'docs', artifactId: string, links: SessionLinkOptions | LinkContext): void {
  syncArtifactChatLink(kind, artifactId, undefined, links)
}

/**
 * Link an existing artifact to the current context only when it has no owner
 * yet; artifacts that already belong to a chat keep that ownership.
 */
function linkUnownedArtifact(
  kind: 'design' | 'docs',
  artifact: { id: string; chatSessionId?: string; researchSessionId?: string } | null | undefined,
  links?: SessionLinkOptions
): void {
  if (!artifact) return
  if (artifact.chatSessionId) {
    chatSessionStore.linkArtifact(artifact.chatSessionId, kind, artifact.id)
    return
  }
  const resolved = resolveLinkContext(links || sessionLinksFrom(undefined), { ensureResearch: true })
  if (!resolved.chatSessionId && !resolved.researchSessionId) return
  if (kind === 'design') designStore.linkSession(artifact.id, resolved)
  else docsStore.linkSession(artifact.id, resolved)
  syncArtifactChatLink(kind, artifact.id, undefined, resolved)
}

function resolveRunChatSessionId(explicit?: string): string | undefined {
  const requested = cleanSessionId(explicit)
  if (requested && chatSessionStore.get(requested)) return requested
  return getActiveChatSessionId()
}

/** Shared agent tool context for both full agent runs and direct tool batches. */
function createAgentToolContext(
  winState: WindowState,
  tab: TabState,
  sender: Electron.WebContents,
  autoApprove: boolean,
  runOptions?: { runId?: string; signal?: AbortSignal; chatSessionId?: string }
): AgentToolContext {
  const chatSessionId = resolveRunChatSessionId(runOptions?.chatSessionId)
  const linked = chatSessionId ? ensureResearchForChat(chatSessionId) : null
  const researchSessionId = linked?.researchSessionId || researchStore.getState().activeSessionId || undefined
  const ragScope: RagScope | null =
    chatSessionId || researchSessionId
      ? {
          ...(chatSessionId ? { chatSessionId } : {}),
          ...(researchSessionId ? { researchSessionId } : {}),
        }
      : null
  const context: AgentToolContext = {
    tabId: tab.id,
    webContentsId: tab.webContentsId || 0,
    activeTabId: tab.id,
    window: winState.window,
    signal: runOptions?.signal,
    permissions: getSettings().agentPermissions,
    chatSessionId,
    sessionId: researchSessionId,
    exportDocument: (input) =>
      exportResearchDocument(researchSessionId || researchStore.getState().activeSessionId || undefined, input),
    getTabContents: (tabId: string) => {
      const target = getTabById(tabId)
      if (!target?.webContentsId) return null
      return webContents.fromId(target.webContentsId) ?? null
    },
    listTabs: () =>
      getTabs(winState.id)
        .filter((candidate) => !candidate.isPrivate)
        .map(agentTabInfo),
    openTabs: (urls: string[], options: { background: boolean }) =>
      openAgentTabs(winState, urls, options),
    switchTab: (tabId: string) => switchAgentTab(winState, tabId),
    waitForTab: (tabId: string, timeoutMs: number) => waitForAgentTab(tabId, timeoutMs),
    ingestTab: async (tabId: string) => {
      const allowed = getTabs(winState.id).some((candidate) => candidate.id === tabId)
      if (!allowed || !ragScope) return
      await ingestTabForRag(tabId, 8000, true, ragScope)
    },
    ragContext: async (
      query: string,
      options?: { maxChunks?: number; tabIds?: string[]; minScore?: number; includePrivate?: boolean; ensurePerTab?: boolean }
    ) => {
      if (!ragScope) return { context: '', sources: [], totalChunks: 0 }
      const allowedTabs = getTabs(winState.id).filter((candidate) => !candidate.isPrivate)
      const allowed = allowedTabs.map((candidate) => candidate.id)
      const scoped = options?.tabIds?.filter((id) => allowed.includes(id)) || allowed
      if (scoped.length === 0) return { context: '', sources: [], totalChunks: 0 }
      const scopedOptions = { ...(options || {}), ...ragScope }

      // Cold cache: read the scoped pages now so the very first retrieve in
      // an agent run works. Warm cache: answer immediately and refresh stale
      // tabs in the background.
      const cached = await aiSystem.getRagContext(query, scoped, scopedOptions)
      if (cached.totalChunks > 0) {
        for (const tabId of scoped) {
          if (Date.now() - (ragIngestedAt.get(ragScopeCacheKey(ragScope, tabId)) || 0) >= RAG_FRESH_MS) {
            void ingestTabForRag(tabId, 8000, false, ragScope)
          }
        }
        return cached
      }
      await ingestTabsForRag(scoped, 7000, false, ragScope)
      return aiSystem.getRagContext(query, scoped, scopedOptions)
    },
    onHandoff: async (info) => {
      // Bring the exact tab that needs human attention to the front.
      try {
        if (info.tabId && info.tabId !== context.activeTabId) {
          const blockedTab = getTabById(info.tabId)
          if (blockedTab && blockedTab.windowId === winState.id) {
            const switched = await switchAgentTab(winState, blockedTab.id)
            if (switched) context.activeTabId = blockedTab.id
          }
        }
      } catch (error) {
        log.warn('[Agent] Could not focus the blocked tab:', error)
      }
      const win = winState.window
      const payload = {
        kind: info.kind,
        label: info.label || 'Human verification needed',
        reason: info.reason,
        selector: info.selector,
        rect: info.rect,
        tabId: info.tabId || context.activeTabId,
        url: info.url,
        runId: runOptions?.runId,
      }
      const wasFocused = !win.isDestroyed() && win.isFocused()
      if (!win.isDestroyed()) {
        try {
          if (win.isMinimized()) win.restore()
          if (!win.isVisible()) win.show()
          win.focus()
          win.flashFrame(true)
          const stopFlash = () => {
            try {
              win.flashFrame(false)
            } catch {
              // Window may have been destroyed.
            }
            win.off('focus', stopFlash)
          }
          win.on('focus', stopFlash)
        } catch (error) {
          log.warn('[Agent] Could not focus the browser window:', error)
        }
      }
      if (!sender.isDestroyed()) sender.send('ai:agent:handoff', payload)
      // OS notification when the user was in another app; the in-page
      // highlight + sidebar card cover the case when Ariadne is already focused.
      if (!wasFocused && Notification.isSupported()) {
        try {
          const notification = new Notification({
            title: 'Ariadne needs your help',
            body: `${payload.label}: ${info.reason}`.replace(/\s+/g, ' ').slice(0, 240),
            silent: false,
          })
          notification.on('click', () => {
            if (win.isDestroyed()) return
            if (win.isMinimized()) win.restore()
            win.show()
            win.focus()
          })
          notification.show()
        } catch (error) {
          log.warn('[Agent] Could not show the handoff notification:', error)
        }
      }
    },
    onSwarm: (event) => {
      if (!sender.isDestroyed()) sender.send('ai:agent:swarm', { ...(event as Record<string, unknown>), runId: runOptions?.runId })
    },
    requestApproval: async (
      toolCall: { id: string; type: 'function'; function: { name: string; arguments: string } },
      preview: string
    ) => {
      if (autoApprove) return true
      // Approvals are remembered per origin. Read the tab the agent is
      // currently targeting (it may have switched since the run started),
      // not the tab that happened to be active at launch.
      const approvalTab = getTabById(context.activeTabId || tab.id)
      const wc = approvalTab?.webContentsId ? webContents.fromId(approvalTab.webContentsId) : null
      const currentUrl = wc?.getURL() || approvalTab?.url || tab.url
      const origin = currentUrl ? originOf(currentUrl) : null
      if (origin) {
        const cached = isToolAllowed(toolCall.function.name, origin)
        if (cached !== undefined) return cached
      }
      const signal = runOptions?.signal
      const runId = runOptions?.runId
      return new Promise<boolean>((resolve) => {
        if (sender.isDestroyed() || signal?.aborted) {
          resolve(false)
          return
        }
        let settled = false
        let timeout: NodeJS.Timeout | undefined
        const finish = (approved: boolean) => {
          if (settled) return
          settled = true
          if (timeout) clearTimeout(timeout)
          signal?.removeEventListener('abort', onAbort)
          if (pendingAgentApprovals.get(toolCall.id)?.resolve === finish) {
            pendingAgentApprovals.delete(toolCall.id)
          }
          resolve(approved)
        }
        const onAbort = () => finish(false)
        pendingAgentApprovals.set(toolCall.id, { runId, resolve: finish })
        signal?.addEventListener('abort', onAbort, { once: true })
        timeout = setTimeout(() => finish(false), 120000)
        sender.send('ai:agent:tool-call', {
          toolCall,
          preview,
          requiresApproval: true,
          origin,
          runId,
        })
      })
    },
  }
  return context
}

async function openAgentTabs(
  state: WindowState,
  urls: string[],
  options: { background: boolean; waitTimeoutMs?: number }
): Promise<AgentTabInfo[]> {
  const clean = Array.from(
    new Set(
      urls
        .filter((url) => /^https?:/i.test(url))
        .map((url) => url.replace(/#.*$/, ''))
        .filter(Boolean)
    )
  ).slice(0, 12)
  if (clean.length === 0) return []

  // Reuse tabs the window already has open. Research runs often rediscover the
  // same article; opening a second copy wastes a whole renderer process.
  const existing = getTabs(state.id)
  const byUrl = new Map<string, TabState>()
  for (const tab of existing) {
    if (!tab.url) continue
    byUrl.set(tab.url.replace(/#.*$/, ''), tab)
  }

  const created: string[] = []
  for (const url of clean) {
    const reused = byUrl.get(url)
    if (reused) {
      created.push(reused.id)
      continue
    }
    const id = await createTabWithView(url, {
      windowId: state.id,
      isPrivate: state.isPrivate,
      active: options.background === false,
    })
    created.push(id)
    const opened = getTabById(id)
    if (opened?.url) byUrl.set(opened.url.replace(/#.*$/, ''), opened)
  }
  if (options.background !== false) {
    // Background research should not steal focus from the page the user is on.
    const active = activeTabFor(state.id)
    if (active) await setActiveTab(active.id, state.id)
  } else if (created.length > 0) {
    // Foreground calls end on the last requested tab, including reused ones.
    await setActiveTab(created[created.length - 1], state.id)
  }
  const waitTimeout = Math.max(1000, Math.min(30000, Number(options.waitTimeoutMs) || 15000))
  await Promise.all(created.map((id) => waitForAgentTab(id, waitTimeout)))
  const tabs = created
    .map((id) => getTabById(id))
    .filter((tab): tab is TabState => Boolean(tab))
    .map(agentTabInfo)
  sendTabs(state.id)
  updateAllViewVisibility(state.id)
  return tabs
}

async function switchAgentTab(state: WindowState, tabId: string): Promise<boolean> {
  const tab = getTabById(tabId)
  if (!tab || tab.windowId !== state.id) return false
  ensureTabView(tab)
  await setActiveTab(tabId, state.id)
  updateAllViewVisibility(state.id)
  sendTabs(state.id)
  return true
}

function registerSecurityHandlers(): void {
  app.on('web-contents-created', (_event, contents) => {
    try {
      contents.setUserAgent(getBrowserUserAgent())
    } catch {
      // Some internal contents are created before a session is ready.
    }
    if (contents.getType() === 'webview') {
      contents.setWindowOpenHandler(({ url }) => {
        openUrlInNewTab(contents, url)
        return { action: 'deny' }
      })
      contents.on('will-navigate', (event, url) => {
        if (!isAllowedGuestUrl(url)) event.preventDefault()
      })
      contents.on('will-redirect', (event, url) => {
        if (!isAllowedGuestUrl(url)) event.preventDefault()
      })
      return
    }

    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
  })
}

function createBrowserWindow(
  options: { isPrivate?: boolean; url?: string; initialTab?: boolean; partition?: string; profileEmail?: string } = {}
): BrowserWindow {
  const isPrivate = options.isPrivate === true
  const partition = options.partition || (isPrivate ? `ariadne-private-${randomUUID()}` : 'persist:ariadne')
  if (isPrivate) privatePartitions.add(partition)
  const ses = session.fromPartition(partition)
  try {
    configureSession(ses, isPrivate, partition)
  } catch (e) {
    log.error('[createBrowserWindow] configureSession failed:', e)
  }

  let window: BrowserWindow
  try {
    // Resolve app icon path (works in dev and packaged)
    const iconPath = appIconPath();

    window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#101215',
    autoHideMenuBar: true,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, '../preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      partition,
      spellcheck: true,
    },
  })

  const state: WindowState = { id: window.id, window, isPrivate, partition }
  windows.set(window.id, state)

  // Renderer diagnostics: never fail silently to a black window.
  window.webContents.on('console-message' as any, (...args: any[]) => {
    const details = args[1] && typeof args[1] === 'object' ? args[1] : null
    const level = details ? details.level : args[1]
    const message = details ? details.message : args[2]
    if (level === 'error' || level === 'warning' || level === 3 || level === 2) {
      log.error(`[renderer:${level}] ${message}`)
    }
  })
  window.webContents.on('preload-error' as any, (_event: any, preloadPath: string, error: Error) => {
    log.error('[renderer] preload failed:', preloadPath, error)
  })
  window.webContents.on('render-process-gone' as any, (_event: any, details: unknown) => {
    log.error('[renderer] process gone:', details)
  })
  window.webContents.on('did-fail-load' as any, (_event: any, code: number, description: string, url: string) => {
    log.error('[renderer] load failed:', code, description, url)
  })

  window.webContents.setWindowOpenHandler(({ url, disposition }) => {
    const popup = allowAuthPopup(window.webContents, url, disposition)
    if (popup) return popup
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedGuestUrl(url)) event.preventDefault()
  })

  window.once('ready-to-show', () => {
    if (!window.isDestroyed()) {
      window.show()
      sendTabs(window.id)
      updateAllViewVisibility(window.id)
    }
  })

  window.webContents.on('did-finish-load', () => {
    if (window.isDestroyed()) return
    sendTabs(window.id)
    updateAllViewVisibility(window.id)
  })

  window.on('resize', () => {
    if (!window.isDestroyed()) updateAllViewVisibility(window.id)
  })

  if (options.initialTab !== false) {
    void createTabWithView(options.url || 'about:blank', { windowId: window.id, isPrivate })
  }
  } catch (e) {
    log.error('[createBrowserWindow] BrowserWindow creation failed:', e)
    throw e
  }

  window.on('closed', () => {
    for (const detached of Array.from(detachedAiWindows.values())) {
      if (detached.ownerWindowId === window.id && !detached.window.isDestroyed()) detached.window.close()
    }
    denyPendingForWindow(window.id)
    const tabIds = closeTabsForWindow(window.id)
    for (const tabId of tabIds) {
      aiSystem.unregisterTab(tabId)
      contextService.removeTab(tabId)
      destroyTabView(tabId)
      tabContents.forEach((mappedTabId, contentsId) => {
        if (mappedTabId === tabId) tabContents.delete(contentsId)
      })
    }
    windowViewBounds.delete(window.id)
    windowViewHidden.delete(window.id)
    windowViewLayouts.delete(window.id)
    windows.delete(window.id)
    if (isPrivate) {
      void ses.clearStorageData().catch(() => undefined)
      void ses.clearCache().catch(() => undefined)
      privatePartitions.delete(partition)
    }
  })

  void window.loadFile(path.join(__dirname, '../renderer/index.html'))
  return window
}

function broadcastDownload(record: DownloadRecord): void {
  for (const state of windows.values()) {
    if (state.window.isDestroyed()) continue
    if (state.isPrivate !== (record.isPrivate === true)) continue
    state.window.webContents.send('download-updated', record)
  }
}

interface WindowSummary {
  id: number
  isPrivate: boolean
  tabCount: number
  title: string
  url: string
}

function summarizeWindow(state: WindowState): WindowSummary {
  const tabs = getTabs(state.id)
  const active = tabs.find((tab) => tab.active) ?? tabs[0]
  return {
    id: state.id,
    isPrivate: state.isPrivate,
    tabCount: tabs.length,
    title: active?.title || active?.url || 'New tab',
    url: active?.url || '',
  }
}

function mergeableWindows(owner: WindowState): WindowSummary[] {
  return Array.from(windows.values())
    .filter(
      (candidate) =>
        candidate.id !== owner.id &&
        !candidate.window.isDestroyed() &&
        candidate.partition === owner.partition &&
        candidate.isPrivate === owner.isPrivate
    )
    .map(summarizeWindow)
}

/**
 * Re-parent a live WebContentsView. Chrome/Electron keeps the whole page
 * (history, scroll position, media, devtools) alive across the move.
 */
function transferTabView(tabId: string, source: WindowState, target: WindowState): boolean {
  const view = getTabView(tabId)
  if (!view) return true
  try {
    source.window.contentView.removeChildView(view)
    target.window.contentView.addChildView(view)
    view.setVisible(false)
    return true
  } catch (error) {
    log.warn('[Tabs] Could not re-parent tab view:', error)
    return false
  }
}

async function moveTabBetweenWindows(
  tabId: string,
  sourceWindowId: number,
  targetWindowId: number,
  options: { activate?: boolean } = {}
): Promise<boolean> {
  const source = windows.get(sourceWindowId)
  const target = windows.get(targetWindowId)
  const tab = getTabById(tabId)
  if (!source || !target || !tab || tab.windowId !== sourceWindowId) return false
  if (source.partition !== target.partition) return false

  const view = getTabView(tabId)
  if (view && !transferTabView(tabId, source, target)) return false

  removeTabFromLayouts(tabId)
  const moved = moveTabToWindow(tabId, targetWindowId, { activate: options.activate !== false })
  if (!moved) return false

  ensureActiveTab(sourceWindowId)
  sendTabs(sourceWindowId)
  sendTabs(targetWindowId)
  updateAllViewVisibility(sourceWindowId)
  updateAllViewVisibility(targetWindowId)
  if (target.window.isMinimized()) target.window.restore()
  target.window.show()
  target.window.focus()
  return true
}

async function detachTabToNewWindow(tabId: string, sourceWindowId: number): Promise<number | null> {
  const source = windows.get(sourceWindowId)
  const tab = getTabById(tabId)
  if (!source || !tab || tab.windowId !== sourceWindowId) return null

  const targetWindow = createBrowserWindow({
    isPrivate: tab.isPrivate === true,
    initialTab: false,
  })
  const target = windows.get(targetWindow.id)
  if (!target) {
    targetWindow.close()
    return null
  }

  if (source.partition === target.partition) {
    const moved = await moveTabBetweenWindows(tabId, sourceWindowId, targetWindow.id, { activate: true })
    if (moved) {
      // Keep the old window usable instead of leaving it with an empty workspace.
      if (getTabs(sourceWindowId).length === 0) {
        await createTabWithView('about:blank', { windowId: sourceWindowId, isPrivate: source.isPrivate })
        sendTabs(sourceWindowId)
        updateAllViewVisibility(sourceWindowId)
      }
      return targetWindow.id
    }
    targetWindow.close()
    return null
  }

  // Private windows each use an isolated, in-memory partition, so a live
  // renderer cannot cross. Re-open the tab inside the new private window.
  const url = tab.url
  await createTabWithView(isNewTabUrl(url) ? 'about:blank' : url, {
    windowId: targetWindow.id,
    isPrivate: true,
  })
  await closeTabAndView(tabId, sourceWindowId)
  if (getTabs(sourceWindowId).length === 0) {
    await createTabWithView('about:blank', { windowId: sourceWindowId, isPrivate: true })
  }
  ensureActiveTab(sourceWindowId)
  sendTabs(sourceWindowId)
  sendTabs(targetWindow.id)
  updateAllViewVisibility(sourceWindowId)
  updateAllViewVisibility(targetWindow.id)
  targetWindow.show()
  targetWindow.focus()
  return targetWindow.id
}

async function mergeWindowInto(sourceWindowId: number, targetWindowId: number): Promise<boolean> {
  const source = windows.get(sourceWindowId)
  const target = windows.get(targetWindowId)
  if (!source || !target || sourceWindowId === targetWindowId) return false
  if (source.partition !== target.partition) return false

  const sourceTabs = getTabs(sourceWindowId)
  const targetHasActive = getTabs(targetWindowId).some((tab) => tab.active)
  let index = 0
  for (const tab of sourceTabs) {
    const view = getTabView(tab.id)
    if (view) transferTabView(tab.id, source, target)
    removeTabFromLayouts(tab.id)
    moveTabToWindow(tab.id, targetWindowId, {
      activate: !targetHasActive && index === 0,
    })
    index += 1
  }

  windowViewLayouts.delete(sourceWindowId)
  ensureActiveTab(targetWindowId)
  sendTabs(targetWindowId)
  updateAllViewVisibility(targetWindowId)
  if (target.window.isMinimized()) target.window.restore()
  target.window.show()
  target.window.focus()
  source.window.close()
  return true
}

function registerIpc(): void {
  // App/window ------------------------------------------------------------
  handle('app:info', async () => ({
    appName: app.getName(),
    appVersion: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    v8: process.versions.v8,
    platform: process.platform,
    arch: process.arch,
  }))

  handle('app:open-external', async (_event, url: string) => {
    if (/^(https?:|mailto:|tel:)/i.test(url)) await shell.openExternal(url)
  })

  handle('app:choose-folder', async (event) => {
    const owner = ownerWindow(event)
    const result = await dialog.showOpenDialog(owner.window, {
      title: 'Choose download folder',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? null : result.filePaths[0] || null
  })

  handle('window:info', async (event) => {
    const state = ownerWindow(event)
    return { id: state.id, isPrivate: state.isPrivate, partition: state.partition }
  })

  handle('window:create', async (_event, options?: { private?: boolean; url?: string; partition?: string; profileEmail?: string }) => {
    const window = createBrowserWindow({ isPrivate: options?.private === true, url: options?.url, partition: options?.partition, profileEmail: options?.profileEmail })
    return window.id
  })

  handle('window:create-profile', async (_event, email: string) => {
    const profile = getProfile(email)
    if (!profile) return { success: false, error: 'Profile not found' }
    const window = createBrowserWindow({ partition: profile.partition, profileEmail: profile.email })
    return { success: true, windowId: window.id }
  })

  handle('window:list', async (event) => mergeableWindows(ownerWindow(event)))

  handle('window:merge-into', async (event, targetWindowId: number) => {
    const source = ownerWindow(event)
    if (!Number.isFinite(targetWindowId)) return { success: false, error: 'Invalid target window' }
    const merged = await mergeWindowInto(source.id, Number(targetWindowId))
    return merged ? { success: true } : { success: false, error: 'Windows cannot be merged' }
  })

  handle('window:close', async (event) => {
    ownerWindow(event).window.close()
  })
  handle('window:minimize', async (event) => {
    ownerWindow(event).window.minimize()
  })
  handle('window:maximize', async (event) => {
    const window = ownerWindow(event).window
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  handle('window:is-maximized', async (event) => ownerWindow(event).window.isMaximized())

  // Settings --------------------------------------------------------------
  handle('settings:get', async () => ({ ...getSettings(), searchEngines: allSearchEngines() }))
  handle('settings:set', async (_event, patch: Partial<AppSettings>) => saveSettings(patch))
  handle('dns:test', async (event) => {
    const settings = getSettings()
    const state = ownerWindow(event)
    const started = Date.now()
    try {
      const resolver = session.fromPartition(state.partition)
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS lookup timed out after 8 seconds')), 8000)
      })
      const resolved = await Promise.race([resolver.resolveHost('example.com'), timeout]).finally(() => {
        if (timer) clearTimeout(timer)
      })
      const addresses = (resolved.endpoints || []).map((endpoint) => endpoint.address)
      return {
        ok: addresses.length > 0,
        millis: Date.now() - started,
        addresses,
        provider: settings.dnsOverHttps ? settings.dnsProvider : 'system',
      }
    } catch (error) {
      return {
        ok: false,
        millis: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
        provider: settings.dnsOverHttps ? settings.dnsProvider : 'system',
      }
    }
  })

  // Google account profiles ------------------------------------------------
  handle('accounts:get-state', async () => getAccountsState())
  handle('accounts:check', async (event) => {
    const state = ownerWindow(event)
    return checkGoogleAccounts({ manual: true, partition: state.partition })
  })
  handle('accounts:set-auto-apply', async (_event, enabled: boolean) => {
    const state = setAutoApply(enabled === true)
    broadcastAccounts()
    return state
  })
  handle('accounts:save-current', async (event, email: string, name?: string) => {
    if (typeof email !== 'string' || !isGoogleAccountEmail(email)) {
      return { success: false, error: 'That does not look like an email address.' }
    }
    const key = email.trim().toLowerCase()
    const active = getAccountsState().activeEmail
    if (name) upsertProfile(key, accountSettingsSnapshot(getSettings()), name)
    else upsertProfile(key, accountSettingsSnapshot(getSettings()), getProfile(key)?.name)
    if (!active) setActiveAccount(key)
    broadcastAccounts()
    return { success: true, state: getAccountsState() }
  })
  handle('accounts:apply', async (_event, email: string) => {
    const profile = getProfile(String(email))
    if (!profile) return { success: false, error: 'No saved profile for that account.' }
    setActiveAccount(profile.email)
    saveSettings(profile.settings as Partial<AppSettings>)
    broadcastAccounts()
    return { success: true, state: getAccountsState() }
  })
  handle('accounts:forget', async (_event, email: string) => {
    removeProfile(String(email))
    broadcastAccounts()
    return getAccountsState()
  })
  handle('accounts:add-manual', async (_event, email: string, name?: string) => {
    const key = String(email || '').trim().toLowerCase()
    if (!isGoogleAccountEmail(key)) {
      return { success: false, error: 'Enter a valid email address.' }
    }
    upsertProfile(key, accountSettingsSnapshot(getSettings()), name)
    setActiveAccount(key)
    broadcastAccounts()
    return { success: true, state: getAccountsState() }
  })

  // Chrome extensions ---------------------------------------------------------
  handle('extension:load', async (_event, folderPath: string) => {
    const result = await installExtension(folderPath)
    broadcast('extensions-updated', listExtensions())
    return result
  })
  handle('extension:choose', async (event) => {
    const owner = ownerWindow(event)
    const pick = await dialog.showOpenDialog(owner.window, {
      title: 'Select an unpacked Chrome extension folder',
      buttonLabel: 'Install extension',
      properties: ['openDirectory'],
    })
    if (pick.canceled || !pick.filePaths[0]) return { success: false, canceled: true }
    const result = await installExtension(pick.filePaths[0])
    broadcast('extensions-updated', listExtensions())
    return result
  })
  handle('extension:choose-package', async (event) => {
    const owner = ownerWindow(event)
    const pick = await dialog.showOpenDialog(owner.window, {
      title: 'Install a Chrome extension package',
      buttonLabel: 'Install',
      properties: ['openFile'],
      filters: [
        { name: 'Chrome extension packages', extensions: ['crx', 'zip'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (pick.canceled || !pick.filePaths[0]) return { success: false, canceled: true }
    const result = await installExtensionPackage(pick.filePaths[0])
    broadcast('extensions-updated', listExtensions())
    return result
  })
  handle('extension:install-package', async (_event, filePath: string) => {
    const result = await installExtensionPackage(String(filePath))
    broadcast('extensions-updated', listExtensions())
    return result
  })

  // Chrome Web Store search/install
  handle('extension:cws:search', async (_event, query: string) => {
    return searchCws(query)
  })
  handle('extension:cws:detail', async (_event, extensionId: string) => {
    return getCwsDetail(extensionId)
  })
  handle('extension:cws:install', async (_event, extensionId: string) => {
    const result = await installFromCws(extensionId)
    if (result.success) {
      broadcast('extensions-updated', listExtensions())
    }
    return result
  })

  handle('extension:open-popup', async (event, id: string) => {
    const page = extensionPage(id, 'popup')
    if (!page) throw new Error('This extension has no popup page.')
    const owner = ownerWindow(event)
    const popup = new BrowserWindow({
      width: 400,
      height: 600,
      parent: owner.window,
      autoHideMenuBar: true,
      show: false,
      title: page.name,
      backgroundColor: '#111215',
      webPreferences: {
        session: session.fromPartition(EXTENSION_PARTITION),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    popup.setMenuBarVisibility(false)
    popup.once('ready-to-show', () => popup.show())
    popup.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url)
      return { action: 'deny' }
    })
    try {
      await popup.loadURL(page.url)
    } catch (error) {
      popup.destroy()
      throw error
    }
    return { success: true, windowId: popup.id }
  })
  handle('extension:open-options', async (event, id: string) => {
    const page = extensionPage(id, 'options')
    if (!page) throw new Error('This extension has no options page.')
    const owner = ownerWindow(event)
    const window = new BrowserWindow({
      width: 960,
      height: 720,
      parent: owner.window,
      autoHideMenuBar: true,
      show: false,
      title: `${page.name} options`,
      backgroundColor: '#111215',
      webPreferences: {
        session: session.fromPartition(EXTENSION_PARTITION),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    window.setMenuBarVisibility(false)
    window.once('ready-to-show', () => window.show())
    window.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url)
      return { action: 'deny' }
    })
    try {
      await window.loadURL(page.url)
    } catch (error) {
      window.destroy()
      throw error
    }
    return { success: true, windowId: window.id }
  })
  handle('extension:reload', async (_event, id: string) => {
    const result = await reloadExtension(id)
    broadcast('extensions-updated', listExtensions())
    return result
  })
  handle('extension:unload', async (_event, id: string) => {
    const result = await uninstallExtension(id)
    broadcast('extensions-updated', listExtensions())
    return result
  })
  handle('extension:list', async (): Promise<InstalledExtension[]> => listExtensions())

  handle('privacy:clear-data', async (event, options?: { history?: boolean; cookies?: boolean; cache?: boolean; permissions?: boolean }) => {
    const state = ownerWindow(event)
    if (options?.history !== false) {
      await clearHistory()
      sendToWindow(state.id, 'history-cleared')
    }
    if (options?.permissions) clearPermissionDecisions()
    if (options?.cookies || options?.cache) {
      const ses = session.fromPartition(state.partition)
      if (options.cookies) await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb', 'shadercache', 'serviceworkers', 'cachestorage'] })
      if (options.cache) await ses.clearCache()
    }
    return true
  })

  // Tabs ------------------------------------------------------------------
  const activeContents = (event: IpcMainInvokeEvent): Electron.WebContents | null => {
    const state = ownerWindow(event)
    const active = getTabs(state.id).find((tab) => tab.active)
    return active ? contentsForTab(active.id) : null
  }

  handle('tab:create', async (event, url?: string) => {
    const state = ownerWindow(event)
    const id = await createTabWithView(url, { windowId: state.id, isPrivate: state.isPrivate })
    sendTabs(state.id)
    updateAllViewVisibility(state.id)
    return id
  })

  handle('tab:close', async (event, id: string) => {
    const state = ownerWindow(event)
    return closeTabAndView(id, state.id)
  })

  handle('tab:set-active', async (event, id: string) => {
    const state = ownerWindow(event)
    if (isTabDiscarded(id)) await restoreDiscardedTab(id)
    const tab = getTabById(id)
    if (!tab || tab.windowId !== state.id) return
    ensureTabView(tab)
    await setActiveTab(id, state.id)
    updateAllViewVisibility(state.id)
    const view = getTabView(id)
    if (view && !isNewTabUrl(tab.url) && !windowViewHidden.has(state.id)) {
      view.webContents.focus()
    }
    sendTabs(state.id)
  })

  handle('tab:get-all', async (event) => getTabs(ownerWindow(event).id).map(serializeTab))

  handle('tab:navigate', async (event, id: string, url: string) => {
    const route = parseInternalRoute(url)
    if (route) {
      sendToWindow(ownerWindow(event).id, 'open-internal', route)
      return
    }
    const tab = tabForEvent(event, id)
    if (!isAllowedGuestUrl(url)) throw new Error('Only http(s), about:blank and view-source data URLs are allowed')
    setUrl(id, url)
    updateTab(id, { crashed: false })
    const view = ensureTabView(tab)
    if (!view) {
      sendTab(tab)
      return
    }
    if (tab.windowId !== undefined) updateAllViewVisibility(tab.windowId)
    if (url === 'about:blank') {
      await view.webContents.loadURL('about:blank').catch(() => undefined)
    } else {
      await view.webContents.loadURL(url)
      view.webContents.focus()
    }
  })

  handle('tab:set-bounds', async (event, bounds: Electron.Rectangle) => {
    const state = ownerWindow(event)
    if (!bounds || typeof bounds !== 'object') return
    setViewBoundsForWindow(state.id, bounds)
  })

  handle(
    'tab:set-view-layout',
    async (event, layout: Array<{ tabId: string; bounds: Electron.Rectangle }>) => {
      const state = ownerWindow(event)
      setViewLayoutForWindow(state.id, Array.isArray(layout) ? layout : [])
    }
  )

  handle('tab:detach', async (event, id: string) => {
    const state = ownerWindow(event)
    tabForEvent(event, id)
    return detachTabToNewWindow(id, state.id)
  })

  handle('tab:move-to-window', async (event, id: string, targetWindowId: number) => {
    const state = ownerWindow(event)
    tabForEvent(event, id)
    const target = windows.get(Number(targetWindowId))
    if (!target || target.partition !== state.partition) {
      return { success: false, error: 'That window cannot receive this tab.' }
    }
    const moved = await moveTabBetweenWindows(id, state.id, target.id, { activate: true })
    return moved ? { success: true } : { success: false, error: 'Could not move the tab.' }
  })

  handle('tab:set-overlay', async (event, hidden: boolean) => {
    const state = ownerWindow(event)
    if (hidden) windowViewHidden.add(state.id)
    else windowViewHidden.delete(state.id)
    updateAllViewVisibility(state.id)
  })

  handle('tab:focus', async (event) => {
    activeContents(event)?.focus()
  })

  handle('tab:get-selection', async (event) => {
    const contents = activeContents(event)
    if (!contents) return ''
    try {
      const text = await contents.executeJavaScript(
        'window.getSelection() ? window.getSelection().toString() : ""',
        true
      )
      return typeof text === 'string' ? text : ''
    } catch {
      return ''
    }
  })

  // Translation ----------------------------------------------------------
  handle('translate:languages', async () => TRANSLATE_LANGUAGES)
  handle('translate:text', async (_event, text: string, target?: string) =>
    translateText(String(text ?? ''), String(target || getSettings().translateTargetLanguage || 'en'))
  )
  handle('translate:page', async (event, id: string, target?: string) => {
    const state = ownerWindow(event)
    const tab = tabForEvent(event, id)
    const contents = contentsForTab(id)
    if (!contents) throw new Error('This tab cannot be translated.')
    const targetCode = String(target || getSettings().translateTargetLanguage || 'en')
    const result = await translatePage(contents, targetCode, (done, total) => {
      sendToWindow(state.id, 'translate-progress', { tabId: tab.id, done, total, phase: 'translate' })
    })
    sendToWindow(state.id, 'translate-progress', {
      tabId: tab.id,
      done: result.translated,
      total: result.translated,
      phase: 'done',
    })
    return result
  })
  handle('translate:restore', async (_event, id: string) => {
    const contents = contentsForTab(id)
    if (!contents) return 0
    return restorePage(contents)
  })

  handle('tab:context-menu', async (event, id: string, x: number, y: number) => {
    const state = ownerWindow(event)
    const tab = getTabById(id)
    if (!tab || tab.windowId !== state.id) return
    const contents = contentsForTab(id)
    const menu = Menu.buildFromTemplate([
      { label: tab.title || tab.url || 'Tab', enabled: false },
      { type: 'separator' },
      { label: 'Reload', click: () => contents?.reload() },
      {
        label: 'Duplicate tab',
        click: () => {
          void duplicateTabWithView(id).then(() => {
            sendTabs(state.id)
            updateAllViewVisibility(state.id)
          })
        },
      },
      {
        label: 'Open in split view',
        click: () => {
          sendToWindow(state.id, 'tab-action', { action: 'split', tabId: id })
        },
      },
      {
        label: 'Move tab to new window',
        click: () => {
          void detachTabToNewWindow(id, state.id)
        },
      },
      {
        label: 'Move tab to window',
        enabled: mergeableWindows(state).length > 0,
        submenu: mergeableWindows(state).map((target) => ({
          label: `${target.title} — ${target.tabCount} tab${target.tabCount === 1 ? '' : 's'}`,
          click: () => {
            void moveTabBetweenWindows(id, state.id, target.id, { activate: true })
          },
        })),
      },
      { type: 'separator' },
      {
        label: tab.pinned ? 'Unpin tab' : 'Pin tab',
        click: () => {
          pinTab(id)
          const updated = getTabById(id)
          if (updated) sendTab(updated)
        },
      },
      {
        label: tab.muted ? 'Unmute tab' : 'Mute tab',
        click: () => {
          const muted = muteTab(id)
          contents?.setAudioMuted(muted)
          const updated = getTabById(id)
          if (updated) sendTab(updated)
        },
      },
      { label: 'Copy link', click: () => clipboard.writeText(tab.url) },
      {
        label: 'Translate',
        submenu: [
          {
            label: 'Translate this page',
            click: () => {
              sendToWindow(state.id, 'tab-action', { action: 'translate-page', tabId: id })
            },
          },
          {
            label: 'Translate selected text',
            click: () => {
              sendToWindow(state.id, 'tab-action', { action: 'translate-selection', tabId: id })
            },
          },
        ],
      },
      { type: 'separator' },
      {
        label: 'Inspect element',
        click: () => {
          if (!contents) return
          if (contents.isDevToolsOpened()) contents.closeDevTools()
          else contents.openDevTools({ mode: 'detach' })
        },
      },
      {
        label: 'Close tab',
        click: () => {
          void closeTabAndView(id, state.id)
        },
      },
      {
        label: 'Close other tabs',
        click: () => {
          void (async () => {
            for (const candidate of getTabs(state.id)) {
              if (candidate.id !== id) await closeTabAndView(candidate.id, state.id)
            }
          })()
        },
      },
      { type: 'separator' },
      {
        label: 'Merge this window into…',
        enabled: mergeableWindows(state).length > 0,
        submenu: mergeableWindows(state).map((target) => ({
          label: `${target.title} — ${target.tabCount} tab${target.tabCount === 1 ? '' : 's'}`,
          click: () => {
            void mergeWindowInto(state.id, target.id)
          },
        })),
      },
      {
        label: 'New window',
        click: () => {
          createBrowserWindow()
        },
      },
    ])
    menu.popup({ window: state.window, x: Math.round(x), y: Math.round(y) })
  })

  handle('tab:back', async (event) => {
    const contents = activeContents(event)
    if (!contents) return
    const history = (contents as unknown as {
      navigationHistory?: { canGoBack(): boolean; goBack(): void }
    }).navigationHistory
    if (history?.canGoBack ? history.canGoBack() : contents.canGoBack()) {
      if (history?.goBack) history.goBack()
      else contents.goBack()
    }
  })
  handle('tab:forward', async (event) => {
    const contents = activeContents(event)
    if (!contents) return
    const history = (contents as unknown as {
      navigationHistory?: { canGoForward(): boolean; goForward(): void }
    }).navigationHistory
    if (history?.canGoForward ? history.canGoForward() : contents.canGoForward()) {
      if (history?.goForward) history.goForward()
      else contents.goForward()
    }
  })
  handle('tab:reload', async (event) => {
    activeContents(event)?.reload()
  })
  handle('tab:stop', async (event) => {
    activeContents(event)?.stop()
  })
  handle('tab:force-reload', async (event) => {
    activeContents(event)?.reloadIgnoringCache()
  })
  handle('tab:devtools', async (event) => {
    const contents = activeContents(event)
    if (contents) {
      if (contents.isDevToolsOpened()) contents.closeDevTools()
      else contents.openDevTools({ mode: 'detach' })
    }
  })

  handle('tab:duplicate', async (event, id: string) => {
    tabForEvent(event, id)
    const newId = await duplicateTabWithView(id)
    const state = ownerWindow(event)
    sendTabs(state.id)
    updateAllViewVisibility(state.id)
    return newId
  })

  handle('tab:pin', async (event, id: string) => {
    tabForEvent(event, id)
    const pinned = pinTab(id)
    const tab = getTabById(id)
    if (tab) sendTab(tab)
    return pinned
  })

  handle('tab:mute', async (event, id: string) => {
    tabForEvent(event, id)
    const muted = muteTab(id)
    const contents = contentsForTab(id)
    if (contents) contents.setAudioMuted(muted)
    const tab = getTabById(id)
    if (tab) sendTab(tab)
    return muted
  })

  handle('tab:reorder', async (event, fromIndex: number, toIndex: number) => {
    const state = ownerWindow(event)
    reorderTab(fromIndex, toIndex, state.id)
    sendTabs(state.id)
  })

  handle('tab:reopen-closed', async (event) => {
    const state = ownerWindow(event)
    const id = await reopenClosedTabWithView(state.id)
    sendTabs(state.id)
    updateAllViewVisibility(state.id)
    return id
  })

  handle('tab:get-closed', async () => getClosedTabs())

  handle('tab:set-zoom', async (event, id: string, factor: number) => {
    tabForEvent(event, id)
    const contents = contentsForTab(id)
    if (contents) contents.setZoomFactor(factor)
    setTabZoom(id, factor)
    const tab = getTabById(id)
    if (tab) sendTab(tab)
  })

  handle('tab:get-zoom', async (event, id: string) => {
    tabForEvent(event, id)
    return contentsForTab(id)?.getZoomFactor() ?? 1
  })

  handle('tab:find-in-page', async (event, id: string, text: string, options?: { forward?: boolean; findNext?: boolean }) => {
    tabForEvent(event, id)
    return (await findInPage(id, text, options)) ?? { requestId: 0, activeMatchOrdinal: 0, matches: 0 }
  })

  handle('tab:stop-finding', async (event, id: string, action: 'clear' | 'keep' | 'activate') => {
    tabForEvent(event, id)
    const mapped = action === 'clear' ? 'clearSelection' : action === 'keep' ? 'keepSelection' : 'activateSelection'
    stopFinding(id, mapped)
  })

  handle('tab:print', async (event, id: string) => {
    tabForEvent(event, id)
    printTab(id)
  })

  handle('tab:fullscreen', async (event) => {
    const window = ownerWindow(event).window
    window.setFullScreen(!window.isFullScreen())
  })

  handle('tab:view-source', async (event, id: string) => {
    tabForEvent(event, id)
    const contents = contentsForTab(id)
    if (!contents) return
    const source = await contents.executeJavaScript('document.documentElement.outerHTML', true)
    const dataUrl = `data:text/plain;charset=utf-8,${encodeURIComponent(String(source))}`
    const state = ownerWindow(event)
    const newId = await createTabWithView(dataUrl, { windowId: state.id, isPrivate: state.isPrivate })
    sendTabs(state.id)
    updateAllViewVisibility(state.id)
    return newId
  })

  // History ---------------------------------------------------------------
  handle('history:get', async () => getHistory())
  handle('history:add', async (_event, url: string, title: string) => addHistory(url, title))
  handle('history:delete', async (_event, id: number) => deleteHistoryEntry(id))
  handle('history:clear', async (event, options?: { since?: number }) => {
    await clearHistory(options?.since)
    sendToWindow(ownerWindow(event).id, 'history-cleared')
  })

  // Bookmarks -------------------------------------------------------------
  const getBookmarks = (): any[] => {
    const value = bookmarksStore.get('bookmarks')
    return Array.isArray(value) ? (value as any[]) : []
  }
  const saveBookmarks = (bookmarks: any[]): void => bookmarksStore.set('bookmarks', bookmarks)

  handle('bookmarks:get', async () => getBookmarks())
  handle('bookmarks:add', async (_event, bookmark: { title: string; url: string; folderId?: string }) => {
    const bookmarks = getBookmarks()
    const entry = {
      id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      title: String(bookmark.title || bookmark.url || 'Bookmark'),
      url: String(bookmark.url || ''),
      folderId: bookmark.folderId,
      parentId: bookmark.folderId,
      isFolder: false,
      dateAdded: Date.now(),
      dateModified: Date.now(),
    }
    bookmarks.push(entry)
    saveBookmarks(bookmarks)
    return entry
  })
  handle('bookmarks:add-folder', async (_event, title: string, parentId?: string) => {
    const bookmarks = getBookmarks()
    const entry = {
      id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      title: String(title || 'Folder'),
      url: '',
      folderId: parentId,
      parentId,
      isFolder: true,
      dateAdded: Date.now(),
      dateModified: Date.now(),
    }
    bookmarks.push(entry)
    saveBookmarks(bookmarks)
    return entry
  })
  handle(
    'bookmarks:update',
    async (_event, id: string, updates: { title?: string; url?: string; folderId?: string | null }) => {
      const bookmarks = getBookmarks()
      const index = bookmarks.findIndex((bookmark) => bookmark.id === id)
      if (index < 0) return null
      const current = bookmarks[index]
      const next = { ...current }

      if (typeof updates.title === 'string' && updates.title.trim()) next.title = updates.title.trim()
      if (typeof updates.url === 'string' && !current.isFolder) next.url = updates.url.trim()
      if (updates.folderId !== undefined) {
        const parentId = updates.folderId ? String(updates.folderId) : undefined
        if (parentId === id) return null
        if (current.isFolder && parentId) {
          // Refuse to move a folder inside one of its own descendants.
          let cursor: string | undefined = parentId
          while (cursor) {
            if (cursor === id) return null
            cursor = bookmarks.find((bookmark) => bookmark.id === cursor)?.parentId
          }
        }
        if (parentId && !bookmarks.some((bookmark) => bookmark.id === parentId && bookmark.isFolder)) {
          return null
        }
        next.parentId = parentId
        next.folderId = parentId
      }

      bookmarks[index] = { ...next, dateModified: Date.now() }
      saveBookmarks(bookmarks)
      return bookmarks[index]
    }
  )
  handle('bookmarks:delete', async (_event, id: string) => {
    let bookmarks = getBookmarks()
    const remove = (target: string): void => {
      bookmarks = bookmarks.filter((bookmark) => bookmark.id !== target)
      for (const child of bookmarks.filter((bookmark) => bookmark.parentId === target)) remove(child.id)
    }
    remove(id)
    saveBookmarks(bookmarks)
  })
  handle('bookmarks:move', async (_event, id: string, parentId: string, index?: number) => {
    const bookmarks = getBookmarks()
    const bookmark = bookmarks.find((candidate) => candidate.id === id)
    if (!bookmark) return null
    const targetParent = parentId || undefined
    if (targetParent === id) return null
    if (bookmark.isFolder && targetParent) {
      let cursor: string | undefined = targetParent
      while (cursor) {
        if (cursor === id) return null
        cursor = bookmarks.find((candidate) => candidate.id === cursor)?.parentId
      }
    }
    if (targetParent && !bookmarks.some((candidate) => candidate.id === targetParent && candidate.isFolder)) {
      return null
    }
    bookmark.parentId = targetParent
    bookmark.folderId = targetParent
    bookmark.dateModified = Date.now()
    if (typeof index === 'number') {
      bookmarks.splice(bookmarks.indexOf(bookmark), 1)
      bookmarks.splice(Math.max(0, index), 0, bookmark)
    }
    saveBookmarks(bookmarks)
    return bookmark
  })
  handle('bookmarks:export', async () => {
    const bookmarks = getBookmarks()
    const lines = ['<!DOCTYPE NETSCAPE-Bookmark-file-1>', '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">', '<TITLE>Bookmarks</TITLE>', '<H1>Bookmarks</H1>', '<DL><p>']
    for (const bookmark of bookmarks) {
      if (bookmark.isFolder) continue
      lines.push(`  <DT><A HREF="${String(bookmark.url).replace(/"/g, '&quot;')}">${String(bookmark.title).replace(/</g, '&lt;')}</A>`)
    }
    lines.push('</DL><p>')
    return lines.join('\n')
  })
  handle('bookmarks:import', async (_event, html: string) => {
    const bookmarks = getBookmarks()
    const matches = String(html).matchAll(/<A\s+[^>]*HREF="([^"]+)"[^>]*>([\s\S]*?)<\/A>/gi)
    let imported = 0
    for (const match of matches) {
      const url = match[1]
      const title = match[2].replace(/<[^>]+>/g, '').trim() || url
      if (!/^https?:/i.test(url)) continue
      bookmarks.push({
        id: `bm_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        title,
        url,
        isFolder: false,
        dateAdded: Date.now(),
        dateModified: Date.now(),
      })
      imported += 1
    }
    saveBookmarks(bookmarks)
    return { imported }
  })

  // Downloads -------------------------------------------------------------
  const ownsDownload = (event: IpcMainInvokeEvent, id: string): boolean =>
    downloadManager.getDownloads(ownerWindow(event).isPrivate).some((record) => record.id === id)

  handle('downloads:get', async (event) => downloadManager.getDownloads(ownerWindow(event).isPrivate))
  handle('downloads:pause', async (event, id: string) => ownsDownload(event, id) && downloadManager.pause(id))
  handle('downloads:resume', async (event, id: string) => ownsDownload(event, id) && downloadManager.resume(id))
  handle('downloads:cancel', async (event, id: string) => ownsDownload(event, id) && downloadManager.cancel(id))
  handle('downloads:remove', async (event, id: string) => {
    if (ownsDownload(event, id)) downloadManager.remove(id)
  })
  handle('downloads:open', async (event, id: string) => {
    if (ownsDownload(event, id)) downloadManager.open(id)
  })
  handle('downloads:show-in-folder', async (event, id: string) => {
    if (ownsDownload(event, id)) downloadManager.showInFolder(id)
  })
  handle('downloads:retry', async (event, id: string) => ownsDownload(event, id) && downloadManager.retry(id))
  handle('downloads:clear', async (event) => downloadManager.clear(ownerWindow(event).isPrivate))
  handle('downloads:get-path', async () => downloadManager.getDirectory())
  handle('downloads:set-path', async (_event, directory: string) => {
    saveSettings({ downloadPath: directory })
    downloadManager.setDirectory(directory)
  })

  // Permissions -----------------------------------------------------------
  handle('permission:respond', async (_event, id: string, decision: 'grant' | 'deny', remember: boolean) => {
    return respondToPermission(id, decision === 'grant', remember)
  })
  handle('permission:get-decisions', async () => getPermissionDecisions())
  handle('permission:clear', async (_event, origin?: string) => clearPermissionDecisions(origin))

  // AI --------------------------------------------------------------------
  handle('ai:config:get', async () => aiSystem.getConfig())
  handle('ai:config:update', async (_event, updates) => aiSystem.updateConfig(updates))
  handle('ai:provider:add', async (_event, config, apiKeys?: string[]) => {
    await aiSystem.addProvider(config, apiKeys)
    // Prod behaviour: a freshly added provider is immediately usable even if
    // the user never touches the model-slot dropdowns.
    const firstModel = config?.models?.[0]?.id || config?.defaultModel
    if (firstModel) {
      const slots = aiSystem.getRegistry().getAllModelSlots()
      if (!slots.fastBrowsing) aiSystem.setModelSlot('fastBrowsing', firstModel)
      if (!slots.research) aiSystem.setModelSlot('research', firstModel)
    }
  })
  handle('ai:provider:remove', async (_event, id) => aiSystem.removeProvider(id))
  handle('ai:provider:test', async (_event, id, apiKeys?: string[]) => aiSystem.testProvider(id, apiKeys))
  handle('ai:provider:set-keys', async (_event, providerId, apiKeys: string[]) => aiSystem.setApiKeys(providerId, apiKeys))
  handle('ai:provider:add-key', async (_event, providerId, apiKey: string) => aiSystem.addApiKey(providerId, apiKey))
  handle('ai:provider:remove-key', async (_event, providerId, keyIndex: number) => aiSystem.removeApiKey(providerId, keyIndex))
  handle('ai:provider:get-masked-keys', async (_event, providerId) => aiSystem.getMaskedApiKeys(providerId))
  handle('ai:provider:key-count', async (_event, providerId) => aiSystem.getApiKeyCount(providerId))
  handle('ai:providers:list', async () => aiSystem.getRegistry().getAllConfigs())
  handle('ai:models:list', async () => aiSystem.getAllModels())
  handle('ai:models:for-provider', async (_event, providerId) => aiSystem.getRegistry().getModelsForProvider(providerId))
  handle('ai:model-slot:set', async (_event, slot, modelId) => aiSystem.setModelSlot(slot, modelId))
  handle('ai:model-slot:get', async (_event, slot) => aiSystem.getModelSlot(slot))
  handle('ai:model-slot:get-all', async () => aiSystem.getRegistry().getAllModelSlots())
  handle('ai:model-slot:get-model', async (_event, slot) => aiSystem.getModelForSlot(slot))
  handle('ai:provider-types', async () => aiSystem.getProviderTypes())
  handle('ai:models:discover', async (_event, type: string, baseUrl: string, apiKey?: string) => aiSystem.discoverModels(type as any, baseUrl, apiKey))
  handle('ai:models:detect-capabilities', async () => {
    const registry = aiSystem.getRegistry();
    await registry.detectModelCapabilities(true);
    aiSystem.syncSlotsFromRegistry();
    return { success: true, modelSlots: registry.getAllModelSlots() };
  })
  handle('ai:provider:add-auto', async (_event, { type, name, baseUrl, apiKey }: { type: string; name: string; baseUrl: string; apiKey?: string }) => {
    const id = `${type}-${Date.now()}`
    const providerType = type as any
    const models = await aiSystem.discoverModels(providerType, baseUrl, apiKey)
    const config: any = {
      id,
      name,
      type: providerType,
      baseUrl,
      enabled: true,
      models: models.map(m => ({ ...m, provider: id })),
      defaultModel: models[0]?.id,
    }
    if (apiKey) {
      const keyRef = `${id}-key`
      await storeCredential(id, keyRef, apiKey)
      config.apiKeyRefs = [keyRef]
    }
    await aiSystem.addProvider(config)
    // Auto-assign first model to fastBrowsing if no model assigned
    const slots = aiSystem.getRegistry().getAllModelSlots()
    const firstModel = models[0]?.id
    if (firstModel && !slots.fastBrowsing) {
      aiSystem.setModelSlot('fastBrowsing', firstModel)
      if (!slots.research) aiSystem.setModelSlot('research', firstModel)
    }
    return { success: true, provider: config }
  })
  handle('ai:system-prompt:get', async () => aiSystem.getSystemPrompt())
  handle('ai:system-prompt:set', async (_event, prompt) => aiSystem.setSystemPrompt(prompt))
  handle('ai:chat:complete', async (_event, request) => aiSystem.getRegistry().chatCompletion(request))
  handle('ai:chat:cancel', async (_event, runId?: string) => {
    // Stop also releases any tool approval the agent is waiting on; otherwise
    // the run stays alive until the two-minute approval timeout.
    if (typeof runId === 'string' && runId) {
      // Targeted Stop: never cancel a newer run if the old Stop IPC was late.
      const run = activeAgentRuns.get(runId)
      if (run) abortAgentRun(run)
      releaseAgentApprovals(runId)
      return
    }
    for (const run of Array.from(activeAgentRuns.values())) abortAgentRun(run)
    releaseAgentApprovals()
    aiSystem.cancelChat()
  })
  handle('ai:usage', async (_event, providerId?: string, since?: number) => aiSystem.getRegistry().getUsageHistory(providerId, since))
  handle('ai:usage-total', async (_event, since?: number) => aiSystem.getRegistry().getTotalUsage(since))

  handle('ai:chat:stream', async (event, request, requestId: string) => {
    const registry = aiSystem.getRegistry()
    const sender = event.sender
    return new Promise((resolve, reject) => {
      let finishReason = 'stop'
      let usage: unknown
      registry
        .chatCompletionStream(request, (chunk: any) => {
          if (chunk.usage) usage = chunk.usage
          if (chunk.choices?.[0]?.finishReason) finishReason = chunk.choices[0].finishReason
          if (!sender.isDestroyed()) sender.send('ai:stream-chunk', { requestId, chunk })
        })
        .then(() => resolve({ requestId, finishReason, usage }))
        .catch(reject)
    })
  })

  // Agent IPC ---------------------------------------------------------------
  handle('ai:agent:tools', async () => aiSystem.getRegistry().getAgentTools())

  // Detached AI window -------------------------------------------------------
  handle('ai:detach-sidebar', async (event) => {
    const owner = ownerWindow(event)
    createDetachedAiWindow(owner)
    return { success: true }
  })
  handle('ai:reattach-sidebar', async (event) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    if (senderWindow && detachedAiWindows.has(senderWindow.id)) senderWindow.close()
    return { success: true }
  })
  handle('ai:detached:context', async (event) => detachedContextFor(ownerWindow(event).id))
  handle('ai:detached:open-tab', async (event, tabId: string) => {
    const owner = ownerWindow(event)
    const tab = getTabById(tabId)
    if (!tab || tab.windowId !== owner.id) return
    await setActiveTab(tab.id, owner.id)
    updateAllViewVisibility(owner.id)
    sendTabs(owner.id)
    owner.window.show()
    owner.window.focus()
  })
  handle('ai:detached:open-settings', async (event) => {
    const owner = ownerWindow(event)
    if (owner.window.isDestroyed()) return
    owner.window.webContents.send('open-settings', 'ai')
    owner.window.show()
    owner.window.focus()
  })

  handle('ai:agent:run', async (event, request, context) => {
    const winState = ownerWindow(event)
    if (!winState) throw new Error('No window')
    const tab = getTabById(context.tabId)
    if (!tab || tab.windowId !== winState.id) throw new Error('Tab not found')
    ensureTabView(tab)
    if (!tab.webContentsId) throw new Error('Tab has no web contents')

    // The agent should drive the tab the user is looking at.
    if (!tab.active) {
      await setActiveTab(tab.id, winState.id)
      updateAllViewVisibility(winState.id)
      sendTabs(winState.id)
    }

    const modelId = request?.model
    if (!modelId) throw new Error('No model specified in request')
    const modelInfo = await aiSystem.getRegistry().getModelById(modelId)
    if (!modelInfo) throw new Error(`Model ${modelId} not found`)
    // Missing tool metadata is only a hint. The agent loop tries native tools
    // and automatically falls back to the text tool protocol, so never block a
    // run just because a proxy advertises supportsTools=false.
    if (modelInfo.model.capabilities?.supportsTools === false) {
      log.log(`[Agent] ${modelInfo.model.name} does not advertise native tool support; text tool fallback is enabled`)
    }

    const autoApprove =
      process.env.ARIADNE_AUTO_APPROVE === '1' || context?.autoApprove === true
    agentTabs.add(tab.id)
    const agentSender = event.sender
    const runId =
      typeof context?.runId === 'string' && context.runId.trim()
        ? context.runId.trim()
        : `run-${randomUUID()}`

    // A new run from the same renderer supersedes any stale run that is still
    // unwinding (for example right after Stop). Abort it before starting.
    for (const existing of Array.from(activeAgentRuns.values())) {
      if (existing.sender === agentSender && existing.runId !== runId) abortAgentRun(existing)
    }
    const duplicateRun = activeAgentRuns.get(runId)
    if (duplicateRun) abortAgentRun(duplicateRun)

    const controller = new AbortController()
    const runRecord: ActiveAgentRun = {
      runId,
      windowId: winState.id,
      sender: agentSender,
      tabId: tab.id,
      controller,
    }
    activeAgentRuns.set(runId, runRecord)
    const onSenderDestroyed = () => abortAgentRun(runRecord)
    agentSender.once('destroyed', onSenderDestroyed)

    const toolContext = createAgentToolContext(winState, tab, agentSender, autoApprove, {
      runId,
      signal: controller.signal,
      chatSessionId: typeof context?.chatSessionId === 'string' ? context.chatSessionId : undefined,
    })

    let hardTimer: NodeJS.Timeout | undefined
    try {
      log.log('[Agent] Starting agent loop for model:', modelId)
      const loopPromise = aiSystem.getRegistry().runAgentLoop(
        request,
        toolContext,
        (toolCall, result) => {
          if (!agentSender.isDestroyed()) {
            agentSender.send('ai:agent:tool-result', { toolCall, result, runId })
          }
        },
        (step) => {
          if (!agentSender.isDestroyed()) {
            agentSender.send('ai:agent:step', { ...step, runId })
          }
        }
      )
      // The registry has its own wall-clock deadline; this outer guard makes
      // sure a stuck IPC run can never leave the renderer spinning even if a
      // tool ignores cancellation.
      const hardTimeoutMs = getAgentRunTimeoutMs() + 15_000
      const hardTimeoutPromise = new Promise<any>((resolve) => {
        hardTimer = setTimeout(() => {
          log.warn('[Agent] Hard timeout reached; aborting run', runId)
          abortAgentRun(runRecord)
          resolve({
            id: `agent-timeout-${Date.now()}`,
            model: modelId,
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content:
                    'The agent reached its time limit and stopped. Your work so far is saved. Try a narrower request or switch to a faster model in Settings → AI.',
                },
                finishReason: 'stop',
              },
            ],
          })
        }, hardTimeoutMs)
        ;(hardTimer as { unref?: () => void } | undefined)?.unref?.()
      })
      const result = await Promise.race([loopPromise, hardTimeoutPromise])
      log.log('[Agent] Agent loop completed')
      return result
    } catch (error) {
      log.error('[Agent] Agent loop failed:', error)
      throw error
    } finally {
      if (hardTimer) clearTimeout(hardTimer)
      agentSender.removeListener('destroyed', onSenderDestroyed)
      if (activeAgentRuns.get(runId) === runRecord) activeAgentRuns.delete(runId)
      releaseAgentApprovals(runId)
      if (!Array.from(activeAgentRuns.values()).some((run) => run.tabId === tab.id)) {
        agentTabs.delete(tab.id)
      }
    }
  })

  handle('ai:agent:execute-tools', async (event, toolCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>, context: { tabId: string; windowId: number; chatSessionId?: string }) => {
    const winState = ownerWindow(event)
    if (!winState) throw new Error('No window')
    const tab = getTabById(context.tabId)
    if (!tab || tab.windowId !== winState.id) throw new Error('Tab not found')
    ensureTabView(tab)
    if (!tab.webContentsId) throw new Error('Tab has no web contents')

    const toolContext = createAgentToolContext(winState, tab, event.sender, false, {
      chatSessionId: typeof context?.chatSessionId === 'string' ? context.chatSessionId : undefined,
    })

    if (!Array.isArray(toolCalls) || toolCalls.length > 20) throw new Error('Invalid tool call batch')
    const results = []
    for (const toolCall of toolCalls) {
      if (!toolCall || toolCall.type !== 'function' || typeof toolCall.function?.name !== 'string' || typeof toolCall.function?.arguments !== 'string') {
        results.push({ toolCallId: toolCall?.id, success: false, error: 'Invalid tool call' })
        continue
      }
      const result = await aiSystem.getRegistry().executeToolCall(toolCall, toolContext)
      results.push({ toolCallId: toolCall.id, success: result.success, result: result.result, error: result.error, denied: result.denied })
      if (!event.sender.isDestroyed()) {
        event.sender.send('ai:agent:tool-result', { toolCall, result })
      }
    }
    return { results }
  })

  handle('ai:agent:approve', async (_event, toolCallId: string, approved: boolean, remember?: boolean, origin?: string, tool?: string) => {
    const entry = pendingAgentApprovals.get(toolCallId)
    if (entry) {
      pendingAgentApprovals.delete(toolCallId)
      entry.resolve(approved === true)
    }
    if (remember && origin && tool) {
      setToolAllowed(tool, origin, approved === true)
    }
    return { success: true, toolCallId, approved, remembered: Boolean(remember && origin && tool) }
  })

  handle('ai:agent:tool-approval:decisions', async () => getToolApprovalDecisions())

  handle('ai:agent:tool-approval:clear', async (_event, origin?: string, tool?: string) => {
    clearToolApprovals(origin, tool)
    return { success: true }
  })

  // Agent state persistence ---------------------------------------------------
  handle('ai:agent:session:create', async (_event, modelId: string, request: string, messages: any[], maxSteps: number, tabId: string, windowId: number) => {
    return aiSystem.createAgentSession(modelId, request, messages, maxSteps, tabId, windowId);
  })
  handle('ai:agent:session:update', async (_event, sessionId: string, updates: any) => {
    return aiSystem.updateAgentSession(sessionId, updates);
  })
  handle('ai:agent:session:get', async (_event, sessionId: string) => {
    return aiSystem.getAgentSession(sessionId);
  })
  handle('ai:agent:session:last', async () => {
    return aiSystem.getLastAgentSession();
  })
  handle('ai:agent:session:for-tab', async (_event, tabId: string) => {
    return aiSystem.getAgentSessionsForTab(tabId);
  })
  handle('ai:agent:session:complete', async (_event, sessionId: string, status: 'completed' | 'failed') => {
    aiSystem.completeAgentSession(sessionId, status);
    return { success: true };
  })
  handle('ai:agent:session:pause', async (_event, sessionId: string) => {
    aiSystem.pauseAgentSession(sessionId);
    return { success: true };
  })
  handle('ai:agent:session:resume', async (_event, sessionId: string) => {
    return aiSystem.resumeAgentSession(sessionId);
  })
  handle('ai:agent:session:delete', async (_event, sessionId: string) => {
    aiSystem.deleteAgentSession(sessionId);
    return { success: true };
  })

  // Chat history persistence ------------------------------------------------
  handle('ai:chat:session:list', async () => chatSessionStore.list().map((entry) => withChatSessionLinks(entry)))
  handle('ai:chat:session:state', async () => chatSessionStore.getState())
  handle('ai:chat:session:get', async (_event, sessionId: string) => chatSessionStore.get(sessionId))
  handle('ai:chat:session:create', async (_event, input: any) => chatSessionStore.create(input || {}))
  handle('ai:chat:session:save', async (_event, session: any) => chatSessionStore.save(session || {}))
  handle('ai:chat:session:delete', async (_event, sessionId: string) => {
    const chatId = String(sessionId || '')
    const removed = chatSessionStore.delete(chatId)
    if (removed) cleanupChatSession(chatId)
    return removed
  })
  handle('ai:chat:session:set-active', async (_event, sessionId: string | null) => chatSessionStore.setActive(sessionId))
  handle('ai:chat:session:rename', async (_event, sessionId: string, title: string) => chatSessionStore.rename(sessionId, title))
  handle('ai:chat:session:link', async (
    _event,
    payload: { chatSessionId?: string; kind?: 'research' | 'design' | 'docs'; artifactId?: string }
  ) => {
    const chatId = cleanSessionId(payload?.chatSessionId)
    const artifactId = cleanSessionId(payload?.artifactId)
    const kind = payload?.kind === 'research' || payload?.kind === 'design' || payload?.kind === 'docs' ? payload.kind : null
    if (!chatId || !artifactId || !kind) return null
    const linked = linkArtifactToSession(kind, artifactId, { chatSessionId: chatId })
    return linked ? { id: linked.id } : null
  })
  handle('ai:chat:attachment:save', async (_event, payload: { name?: string; type?: string; dataBase64: string }) =>
    chatSessionStore.saveTempAttachment(payload || { dataBase64: '' })
  )

  // Research workspace -------------------------------------------------------
  handle('research:state', async () => researchStore.getState())
  handle('research:get', async (_event, sessionId?: string) => researchStore.getSession(sessionId))
  handle('research:create-session', async (_event, title: string, topic?: string, chatSessionId?: string | null) => {
    let chatId: string | undefined
    if (chatSessionId === null) chatId = undefined
    else if (typeof chatSessionId === 'string') {
      const requested = cleanSessionId(chatSessionId)
      chatId = requested && chatSessionStore.get(requested) ? requested : undefined
    } else {
      chatId = getActiveChatSessionId()
    }
    const created = researchStore.createSession(String(title || 'Untitled research'), String(topic || ''), chatId)
    if (chatId) chatSessionStore.linkArtifact(chatId, 'research', created.id)
    return created
  })
  handle('research:set-active-session', async (_event, sessionId: string) =>
    researchStore.setActiveSession(String(sessionId))
  )
  handle('research:set-chat-session', async (_event, sessionId: string, chatSessionId: string | null) => {
    const researchId = String(sessionId || '')
    const current = researchStore.findSession(researchId)
    if (!current) return null
    if (chatSessionId) {
      const linked = linkResearchToChat(researchId, String(chatSessionId))
      return linked ? researchStore.findSession(researchId) : null
    }
    const oldChat = cleanSessionId(current.chatSessionId)
    researchStore.setChatSession(researchId, undefined)
    if (oldChat) chatSessionStore.unlinkArtifact(oldChat, 'research', researchId)
    return researchStore.findSession(researchId)
  })
  handle('research:delete-session', async (_event, sessionId: string) => {
    const researchId = String(sessionId || '')
    const state = researchStore.deleteSession(researchId)
    cleanupArtifact('research', researchId)
    return state
  })
  handle('research:update-session', async (_event, sessionId: string | undefined, patch: any) => {
    const safePatch = patch && typeof patch === 'object' ? patch : {}
    return researchStore.updateSession(sessionId, {
      title: safePatch.title !== undefined ? String(safePatch.title) : undefined,
      topic: safePatch.topic !== undefined ? String(safePatch.topic) : undefined,
      summary: safePatch.summary !== undefined ? String(safePatch.summary) : undefined,
      appendSummary: safePatch.appendSummary !== undefined ? String(safePatch.appendSummary) : undefined,
    })
  })
  handle('research:add-finding', async (_event, sessionId: string | undefined, finding: any) =>
    researchStore.addFinding(
      {
        title: String(finding?.title || 'Finding'),
        body: String(finding?.body || ''),
        sourceIds: Array.isArray(finding?.sourceIds) ? finding.sourceIds.map((id: unknown) => String(id)) : [],
      },
      sessionId
    )
  )
  handle('research:update-finding', async (_event, sessionId: string | undefined, findingId: string, patch: any) =>
    researchStore.updateFinding(String(findingId), patch || {}, sessionId)
  )
  handle('research:delete-finding', async (_event, sessionId: string | undefined, findingId: string) =>
    researchStore.deleteFinding(String(findingId), sessionId)
  )
  handle('research:add-source', async (_event, sessionId: string | undefined, source: any) =>
    researchStore.addOrUpdateSource(source || {}, sessionId)
  )
  handle('research:update-source', async (_event, sessionId: string | undefined, sourceId: string, patch: any) =>
    researchStore.updateSource(String(sourceId), patch || {}, sessionId)
  )
  handle('research:delete-source', async (_event, sessionId: string | undefined, sourceId: string) =>
    researchStore.deleteSource(String(sourceId), sessionId)
  )
  handle('research:create-paper', async (_event, sessionId: string | undefined, paper: any) =>
    researchStore.createPaper(paper || {}, sessionId)
  )
  handle('research:update-paper', async (_event, sessionId: string | undefined, paperId: string, patch: any) =>
    researchStore.updatePaper(String(paperId), patch || {}, sessionId)
  )
  handle('research:delete-paper', async (_event, sessionId: string | undefined, paperId: string) =>
    researchStore.deletePaper(String(paperId), sessionId)
  )
  handle('research:set-active-paper', async (_event, sessionId: string | undefined, paperId: string | null) =>
    researchStore.setActivePaper(paperId, sessionId)
  )
  handle('research:context', async (_event, sessionId?: string) => researchStore.getContext(sessionId))
  handle('research:export:docx', async (event, payload: { sessionId?: string; target?: 'summary' | 'paper'; paperId?: string }) => {
    const owner = ownerWindow(event)
    const session = researchStore.getSession(payload?.sessionId)
    const target = payload?.target === 'paper' ? 'paper' : 'summary'
    let input: DocumentExportInput
    let defaultName: string
    if (target === 'paper') {
      const paper =
        session.papers.find((candidate) => candidate.id === payload?.paperId) ||
        session.papers.find((candidate) => candidate.id === session.activePaperId) ||
        session.papers[0]
      if (!paper) throw new Error('No paper selected. Create a paper first.')
      input = exportInputForPaper(session, paper)
      defaultName = `${paper.title.replace(/[<>:"/\\|?*]+/g, '-').slice(0, 90) || 'Ariadne paper'}.docx`
    } else {
      input = exportInputForSummary(session)
      defaultName = `${session.title.replace(/[<>:"/\\|?*]+/g, '-').slice(0, 90) || 'Ariadne findings'}.docx`
    }
    const result = await dialog.showSaveDialog(owner.window, {
      title: 'Export to Word',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [{ name: 'Word document', extensions: ['docx'] }],
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    const filePath = result.filePath.toLowerCase().endsWith('.docx') ? result.filePath : `${result.filePath}.docx`
    writeDocx(filePath, input)
    clipboard.writeText(filePath)
    return { canceled: false, path: filePath }
  })
  handle('research:export:html', async (event, payload: { sessionId?: string; target?: 'summary' | 'paper'; paperId?: string }) => {
    const owner = ownerWindow(event)
    const session = researchStore.getSession(payload?.sessionId)
    const target = payload?.target === 'paper' ? 'paper' : 'summary'
    let input: DocumentExportInput
    let defaultName: string
    if (target === 'paper') {
      const paper =
        session.papers.find((candidate) => candidate.id === payload?.paperId) ||
        session.papers.find((candidate) => candidate.id === session.activePaperId) ||
        session.papers[0]
      if (!paper) throw new Error('No paper selected. Create a paper first.')
      input = exportInputForPaper(session, paper)
      defaultName = `${paper.title.replace(/[<>:"/\\|?*]+/g, '-').slice(0, 90) || 'Ariadne paper'}.html`
    } else {
      input = exportInputForSummary(session)
      defaultName = `${session.title.replace(/[<>:"/\\|?*]+/g, '-').slice(0, 90) || 'Ariadne findings'}.html`
    }
    const result = await dialog.showSaveDialog(owner.window, {
      title: 'Export shareable HTML',
      defaultPath: path.join(app.getPath('documents'), defaultName),
      filters: [{ name: 'Web page', extensions: ['html'] }],
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    const filePath = result.filePath.toLowerCase().endsWith('.html') ? result.filePath : `${result.filePath}.html`
    writeShareHtml(filePath, input, session.title)
    clipboard.writeText(filePath)
    return { canceled: false, path: filePath }
  })
  handle('research:export:pdf', async (event, payload: { sessionId?: string; target?: 'summary' | 'paper'; paperId?: string }) => {
    const owner = ownerWindow(event)
    const session = researchStore.getSession(payload?.sessionId)
    const target = payload?.target === 'paper' ? 'paper' : 'summary'
    let input: DocumentExportInput
    let title: string
    if (target === 'paper') {
      const paper =
        session.papers.find((candidate) => candidate.id === payload?.paperId) ||
        session.papers.find((candidate) => candidate.id === session.activePaperId) ||
        session.papers[0]
      if (!paper) throw new Error('No paper selected. Create a paper first.')
      input = exportInputForPaper(session, paper)
      title = paper.title
    } else {
      input = exportInputForSummary(session)
      title = session.title || 'Research session'
    }
    const result = await dialog.showSaveDialog(owner.window, {
      title: 'Export to PDF',
      defaultPath: path.join(app.getPath('documents'), `${safeFileStem(title, 'Ariadne document')}.pdf`),
      filters: [{ name: 'PDF document', extensions: ['pdf'] }],
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    const filePath = result.filePath.toLowerCase().endsWith('.pdf') ? result.filePath : `${result.filePath}.pdf`
    await writePdfDocument(filePath, input, session.title)
    clipboard.writeText(filePath)
    return { canceled: false, path: filePath }
  })
  handle('research:copy-link', async (_event, sessionId?: string) => {
    const session = researchStore.getSession(sessionId)
    const link = `//ariadne/session/summary?session=${encodeURIComponent(session.id)}`
    clipboard.writeText(link)
    return { link, copied: true }
  })
  handle('research:create-doc', async (
    _event,
    payload: { sessionId?: string; target?: 'summary' | 'paper'; paperId?: string; title?: string } = {}
  ) => {
    const session =
      researchStore.findSession(cleanSessionId(payload?.sessionId)) ||
      researchStore.getSession(payload?.sessionId)
    if (!session) throw new Error('Research session not found')
    const target = payload?.target === 'paper' ? 'paper' : 'summary'
    let input: DocumentExportInput
    if (target === 'paper') {
      const paper =
        session.papers.find((candidate) => candidate.id === payload?.paperId) ||
        session.papers.find((candidate) => candidate.id === session.activePaperId) ||
        session.papers[0]
      if (!paper) throw new Error('Create a paper in this research session first.')
      input = exportInputForPaper(session, paper)
    } else {
      input = exportInputForSummary(session)
    }
    const links = resolveLinkContext({
      chatSessionId: session.chatSessionId,
      researchSessionId: session.id,
    })
    const title = String(payload?.title || input.title || session.title || 'Untitled document').slice(0, 200)
    const document = docsStore.createDocument({
      title,
      blocks: exportBlocksForInput(input, title),
      source: 'template',
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    })
    registerNewArtifact('docs', document.id, links)
    return document
  })

  // Ariadne Studio: design canvas --------------------------------------------
  handle('design:state', async () => designStore.getState())
  handle('design:get', async (_event, documentId?: string) => designStore.getDocument(documentId))
  handle('design:create', async (_event, input?: Record<string, unknown>) => {
    const links = resolveLinkContext(sessionLinksFrom(input), { ensureResearch: true })
    const document = designStore.createDocument({
      title: input?.title ? String(input.title) : undefined,
      width: input?.width ? Number(input.width) : undefined,
      height: input?.height ? Number(input.height) : undefined,
      template: input?.template ? String(input.template) : undefined,
      source: input?.source === 'ai' ? 'ai' : 'blank',
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    })
    registerNewArtifact('design', document.id, links)
    return document
  })
  handle('design:create-template', async (_event, prompt: string, title?: string, linkInput?: Record<string, unknown>) => {
    const links = resolveLinkContext(sessionLinksFrom(linkInput), { ensureResearch: true })
    const document = designStore.createFromTemplate(
      String(prompt || 'A modern product page'),
      title ? String(title) : undefined,
      links
    )
    registerNewArtifact('design', document.id, links)
    return document
  })
  handle('design:from-html', async (_event, payload: { html?: string; title?: string; width?: number; height?: number; replaceId?: string; chatSessionId?: string | null; researchSessionId?: string | null }) => {
    const html = String(payload?.html || '').trim()
    if (!html) throw new Error('HTML is required')
    const replaceId = payload?.replaceId ? String(payload.replaceId) : undefined
    const existing = replaceId ? designStore.getDocument(replaceId) : null
    const explicit =
      Boolean(payload) &&
      (Object.prototype.hasOwnProperty.call(payload, 'chatSessionId') ||
        Object.prototype.hasOwnProperty.call(payload, 'researchSessionId'))
    const links =
      existing?.chatSessionId && !explicit
        ? { chatSessionId: existing.chatSessionId, researchSessionId: existing.researchSessionId }
        : resolveLinkContext(sessionLinksFrom(payload), { ensureResearch: true })
    const document = designStore.createFromHtml(html, payload?.title ? String(payload.title) : undefined, {
      width: Number(payload?.width) || undefined,
      height: Number(payload?.height) || undefined,
      replaceId,
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    })
    syncArtifactChatLink('design', document.id, existing?.chatSessionId, {
      chatSessionId: document.chatSessionId,
      researchSessionId: document.researchSessionId,
    })
    return document
  })
  handle('design:apply', async (_event, documentId: string, operations: unknown[]) =>
    designStore.applyOperations(String(documentId), Array.isArray(operations) ? (operations as any) : [])
  )
  handle('design:replace', async (_event, document: unknown) => designStore.replaceDocument(document))
  handle('design:set-active', async (_event, documentId: string) => designStore.setActiveDocument(String(documentId)))
  handle('design:rename', async (_event, documentId: string, title: string) =>
    designStore.renameDocument(String(documentId), String(title || ''))
  )
  handle('design:delete', async (_event, documentId: string) => {
    const targetId = String(documentId || '')
    const state = designStore.deleteDocument(targetId)
    cleanupArtifact('design', targetId)
    return state
  })
  handle('design:duplicate', async (_event, documentId: string) => {
    const copy = designStore.duplicateDocument(String(documentId))
    if (copy) {
      registerNewArtifact('design', copy.id, {
        chatSessionId: copy.chatSessionId,
        researchSessionId: copy.researchSessionId,
      })
    }
    return copy
  })
  handle('design:generate', async (
    _event,
    prompt: string,
    options?: { title?: string; width?: number; height?: number; referenceImages?: string[]; chatSessionId?: string | null; researchSessionId?: string | null }
  ) => {
    const links = resolveLinkContext(sessionLinksFrom(options), { ensureResearch: true })
    const result = await generateDesign(String(prompt || ''), {
      ...(options || {}),
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    })
    registerNewArtifact('design', result.document.id, links)
    return result
  })
  handle('design:generate-page', async (
    _event,
    payload: { documentId?: string; prompt?: string; width?: number; height?: number; pageName?: string; referenceImages?: string[] }
  ) => {
    if (!payload?.documentId) throw new Error('Open a design first, then generate a page into it.')
    const result = await generateDesignPageInPlace(String(payload.documentId), String(payload.prompt || ''), {
      width: payload.width ? Number(payload.width) : undefined,
      height: payload.height ? Number(payload.height) : undefined,
      pageName: payload.pageName ? String(payload.pageName) : undefined,
      referenceImages: Array.isArray(payload.referenceImages) ? payload.referenceImages.map(String) : undefined,
    })
    linkUnownedArtifact('design', result.document)
    return result
  })
  handle('design:revise', async (
    _event,
    payload: { documentId?: string; instruction?: string; targetNodeIds?: string[]; pageId?: string; referenceImages?: string[] }
  ) => {
    if (!payload?.documentId) throw new Error('Open a design first.')
    const result = await reviseDesign(
      String(payload.documentId),
      String(payload.instruction || ''),
      Array.isArray(payload.targetNodeIds) ? payload.targetNodeIds.map(String) : [],
      payload.pageId ? String(payload.pageId) : undefined,
      Array.isArray(payload.referenceImages) ? payload.referenceImages.map(String) : []
    )
    linkUnownedArtifact('design', result.document)
    return result
  })
  handle('design:image:generate', async (
    _event,
    payload: { prompt?: string; width?: number; height?: number; style?: string; referenceImages?: string[]; title?: string } = {}
  ) =>
    generateDesignImage(String(payload?.prompt || ''), {
      width: payload?.width ? Number(payload.width) : undefined,
      height: payload?.height ? Number(payload.height) : undefined,
      style: payload?.style ? String(payload.style) : undefined,
      referenceImages: Array.isArray(payload?.referenceImages) ? payload.referenceImages.map(String) : undefined,
      title: payload?.title ? String(payload.title) : undefined,
    })
  )
  handle('design:image:search', async (_event, payload: { query?: string; count?: number } = {}) =>
    searchDesignImages(String(payload?.query || ''), { count: payload?.count ? Number(payload.count) : undefined })
  )
  handle('design:image:fetch', async (_event, payload: { url?: string; name?: string } = {}) => {
    if (!payload?.url) throw new Error('An image URL is required.')
    return fetchDesignImage(String(payload.url), payload?.name ? String(payload.name) : undefined)
  })
  handle('design:export-pptx', async (_event, documentId: string) => {
    const result = await designStore.exportPptx(String(documentId))
    return result
  })
  handle('design:image:upscale', async (
    _event,
    payload: { dataUrl?: string; src?: string; scale?: number; sharpen?: boolean; denoise?: boolean } = {}
  ) =>
    upscaleDesignImage({
      dataUrl: payload?.dataUrl ? String(payload.dataUrl) : undefined,
      src: payload?.src ? String(payload.src) : undefined,
      scale: payload?.scale ? Number(payload.scale) : undefined,
      sharpen: payload?.sharpen,
      denoise: payload?.denoise,
    })
  )
  handle('design:breakdown', async (_event, payload: { documentId?: string; nodeId?: string }) => {
    if (!payload?.documentId || !payload?.nodeId) throw new Error('Select an image layer first, then press Break down.')
    const result = await breakdownDesignImage(String(payload.documentId), String(payload.nodeId))
    linkUnownedArtifact('design', result.document)
    return result
  })
  handle('design:save-image', async (event, payload: { dataUrl?: string; title?: string }) => {
    const owner = ownerWindow(event)
    const dataUrl = String(payload?.dataUrl || '')
    const match = dataUrl.match(/^data:image\/png;base64,([\s\S]+)$/)
    if (!match) throw new Error('PNG image data is required')
    const result = await dialog.showSaveDialog(owner.window, {
      title: 'Export design as PNG',
      defaultPath: path.join(app.getPath('pictures'), `${String(payload?.title || 'design').replace(/[<>:"/\\|?*]/g, '').slice(0, 80) || 'design'}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    const filePath = result.filePath.toLowerCase().endsWith('.png') ? result.filePath : `${result.filePath}.png`
    fs.writeFileSync(filePath, Buffer.from(match[1], 'base64'))
    clipboard.writeText(filePath)
    return { canceled: false, path: filePath }
  })

  // Ariadne Studio: documents -----------------------------------------------
  handle('docs:state', async () => docsStore.getState())
  handle('docs:get', async (_event, documentId?: string) => docsStore.getDocument(documentId))
  handle('docs:create', async (_event, input?: Record<string, unknown>) => {
    const links = resolveLinkContext(sessionLinksFrom(input), { ensureResearch: true })
    const document = docsStore.createDocument({
      title: input?.title ? String(input.title) : undefined,
      markdown: input?.markdown ? String(input.markdown) : undefined,
      blocks: Array.isArray(input?.blocks) ? (input.blocks as never) : undefined,
      citations: Array.isArray(input?.citations) ? (input.citations as never) : undefined,
      page: input?.page && typeof input.page === 'object' ? (input.page as never) : undefined,
      template: input?.template && typeof input.template === 'object' ? (input.template as never) : undefined,
      source:
        input?.source === 'ai' || input?.source === 'docx' || input?.source === 'template' || input?.source === 'blank'
          ? input.source
          : 'blank',
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    })
    registerNewArtifact('docs', document.id, links)
    return document
  })
  handle('docs:apply', async (_event, documentId: string, operations: unknown[]) =>
    docsStore.applyOperations(String(documentId), Array.isArray(operations) ? (operations as any) : [])
  )
  handle('docs:replace', async (_event, document: unknown) => docsStore.replaceDocument(document))
  handle('docs:set-active', async (_event, documentId: string) => docsStore.setActiveDocument(String(documentId)))
  handle('docs:delete', async (_event, documentId: string) => {
    const targetId = String(documentId || '')
    const state = docsStore.deleteDocument(targetId)
    cleanupArtifact('docs', targetId)
    return state
  })
  handle('docs:duplicate', async (_event, documentId: string) => {
    const copy = docsStore.duplicateDocument(String(documentId))
    if (copy) {
      registerNewArtifact('docs', copy.id, {
        chatSessionId: copy.chatSessionId,
        researchSessionId: copy.researchSessionId,
      })
    }
    return copy
  })
  handle('docs:import', async (event) => {
    const owner = ownerWindow(event)
    const result = await dialog.showOpenDialog(owner.window, {
      title: 'Open a document',
      properties: ['openFile'],
      filters: [
        { name: 'Documents', extensions: ['docx', 'txt', 'md', 'markdown'] },
        { name: 'Word document', extensions: ['docx'] },
        { name: 'Markdown or text', extensions: ['txt', 'md', 'markdown'] },
      ],
    })
    if (result.canceled || result.filePaths.length === 0) return { canceled: true }
    const document = docsStore.importFile(result.filePaths[0])
    linkUnownedArtifact('docs', document)
    return { canceled: false, document }
  })
  handle('docs:import-buffer', async (_event, payload: { name?: string; dataBase64?: string }) => {
    const raw = String(payload?.dataBase64 || '')
    if (!raw) throw new Error('No file data received.')
    const data = Buffer.from(raw.replace(/^data:[^,]*,/, ''), 'base64')
    if (data.length > 60 * 1024 * 1024) throw new Error('File is too large (max 60 MB).')
    const document = docsStore.importFileBuffer(String(payload?.name || 'Upload'), data)
    linkUnownedArtifact('docs', document)
    return { canceled: false, document }
  })
  handle('docs:import-template', async (event, documentId?: string) => {
    const owner = ownerWindow(event)
    const result = await dialog.showOpenDialog(owner.window, {
      title: 'Apply a Word template',
      properties: ['openFile'],
      filters: [{ name: 'Word template or document', extensions: ['docx', 'dotx'] }],
    })
    if (result.canceled || result.filePaths.length === 0) return { canceled: true }
    const applied = docsStore.importTemplate(result.filePaths[0], documentId ? String(documentId) : undefined)
    linkUnownedArtifact('docs', applied.document)
    return { canceled: false, ...applied }
  })
  handle('docs:export', async (event, payload: { documentId?: string; title?: string }) => {
    const owner = ownerWindow(event)
    const document = docsStore.getDocument(payload?.documentId)
    if (!document) throw new Error('Document not found')
    const filename = `${String(payload?.title || document.title || 'document').replace(/[<>:"/\\|?*]/g, '').slice(0, 100) || 'document'}.docx`
    const result = await dialog.showSaveDialog(owner.window, {
      title: 'Export Word document',
      defaultPath: path.join(app.getPath('documents'), filename),
      filters: [{ name: 'Word document', extensions: ['docx'] }],
    })
    if (result.canceled || !result.filePath) return { canceled: true }
    const filePath = docsStore.exportTo(document.id, result.filePath)
    clipboard.writeText(filePath)
    return { canceled: false, path: filePath }
  })
  handle('docs:mirror-path', async (_event, documentId: string) => docsStore.getMirrorPath(String(documentId)))
  handle('docs:open-folder', async () => docsStore.openFolder())
  handle('docs:generate', async (
    _event,
    prompt: string,
    options?: { title?: string; documentId?: string; mode?: 'new' | 'edit'; chatSessionId?: string | null; researchSessionId?: string | null }
  ) => {
    if (options?.mode === 'edit' && options.documentId) {
      const result = await generateDocument(String(prompt || ''), {
        title: options.title,
        documentId: options.documentId,
        mode: 'edit',
      })
      linkUnownedArtifact('docs', result.document, sessionLinksFrom(options))
      return result
    }
    const links = resolveLinkContext(sessionLinksFrom(options), { ensureResearch: true })
    const result = await generateDocument(String(prompt || ''), {
      ...(options || {}),
      chatSessionId: links.chatSessionId,
      researchSessionId: links.researchSessionId,
    })
    registerNewArtifact('docs', result.document.id, links)
    return result
  })
  handle('docs:improve-block', async (
    _event,
    payload: { documentId?: string; blockId?: string; instruction?: string }
  ) => {
    if (!payload?.documentId || !payload?.blockId) throw new Error('Select a block first, then ask AI to improve it.')
    const result = await improveDocBlock(String(payload.documentId), String(payload.blockId), String(payload.instruction || ''))
    linkUnownedArtifact('docs', result.document)
    return result
  })
  handle('docs:save-original', async (_event, documentId: string) => {
    const savedPath = docsStore.saveToOriginal(String(documentId))
    if (!savedPath) throw new Error('This document was not opened from a file, so there is no original to overwrite. Use Export instead.')
    return { canceled: false, path: savedPath }
  })
  handle('docs:export-pptx', async (_event, documentId: string) => {
    const result = await docsStore.exportPptx(String(documentId))
    return result
  })

  // Live collaboration -------------------------------------------------------
  handle('collab:host', async (_event, payload: { kind?: string; documentId?: string }) => {
    const kind = payload?.kind === 'docs' ? 'docs' : 'design'
    const document =
      kind === 'design' ? designStore.getDocument(payload?.documentId) : docsStore.getDocument(payload?.documentId)
    if (!document) throw new Error('Open a document before starting a live session')
    return collabHub.host({
      kind,
      documentId: document.id,
      title: document.title,
      payload: document,
      revision: document.revision,
    })
  })
  handle('collab:invite', async (_event, payload?: { roomId?: string }) => collabHub.getInvite(payload?.roomId))
  handle('collab:stop', async (
    _event,
    payload?: { roomId?: string; kind?: 'design' | 'docs'; documentId?: string }
  ) => {
    await collabHub.stop(payload || undefined)
    return { success: true }
  })
  handle('collab:cursor', async (
    _event,
    payload: { kind?: 'design' | 'docs'; documentId?: string; x?: number; y?: number }
  ) => {
    const kind = payload?.kind === 'docs' ? 'docs' : 'design'
    if (payload?.documentId) {
      collabHub.broadcastHostCursor(kind, payload.documentId, Number(payload?.x) || 0, Number(payload?.y) || 0)
    }
    return { success: true }
  })

  // Personality vault --------------------------------------------------------
  handle('personality:list', async () => personalityVault.list())
  handle('personality:read', async (_event, name: string) => personalityVault.read(String(name)))
  handle('personality:save', async (_event, name: string, content: string) =>
    personalityVault.save(String(name), String(content ?? ''))
  )
  handle('personality:create', async (_event, name: string, content?: string) =>
    personalityVault.create(String(name), content !== undefined ? String(content) : undefined)
  )
  handle('personality:delete', async (_event, name: string) => personalityVault.delete(String(name)))
  handle('personality:context', async () => personalityVault.getContext(12000))
  handle('personality:open-folder', async () => {
    await shell.openPath(personalityVault.getPath())
    return { path: personalityVault.getPath() }
  })

  // Documents ---------------------------------------------------------------
  handle('document:open', async (_event, filePath: string) => {
    return openDocument(filePath);
  });

  handle('document:detect-type', async (_event, filePath: string) => {
    return detectDocumentType(filePath);
  });

  // Ariadne Search Engine -----------------------------------------------
  handle('search:suggest', async (_event, query: string, engineId?: string) =>
    fetchSearchSuggestions(String(query || ''), String(engineId || 'google'))
  )
  handle('search:ariadne', async (_event, query: string) => {
    return ariadneSearch(query);
  });

  // Memory budget & tab discarding ------------------------------------------
  handle('memory:config:get', async () => getMemoryBudgetConfig())
  handle('memory:config:set', async (_event, patch: Partial<MemoryBudgetConfig>) => setMemoryBudgetConfig(patch))
  handle('memory:check', async () => checkMemoryAndDiscard())
  handle('memory:discarded-tabs', async () => Array.from(discardedTabs.entries()).map(([id, info]) => ({ id, ...info })))
  handle('tab:is-discarded', async (_event, tabId: string) => isTabDiscarded(tabId))

  // Security ----------------------------------------------------------------
  handle('security:check-url', async (_event, url: string) =>
    checkUrlSafe(String(url), { online: true })
  )
  handle('security:check-password', async (_event, password: string) => checkPasswordBreach(password))
  handle('security:status', async () => getSecurityStatus())
  handle('security:update-threats', async () => {
    try {
      const status = await refreshThreatFeeds()
      return { success: true, ...status }
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  handle('security:refresh-adblock', async () => {
    const { refreshAdBlockLists } = await import('./security')
    await refreshAdBlockLists()
    return { success: true }
  })
  handle('security:adblock:allowlist:get', async () => getAdBlockAllowlist())
  handle('security:adblock:allowlist:add', async (_event, domain: string) => {
    await addAdBlockAllowlistSite(domain)
    return { success: true }
  })
  handle('security:adblock:allowlist:remove', async (_event, domain: string) => {
    await removeAdBlockAllowlistSite(domain)
    return { success: true }
  })
  handle('security:adblock:download-lists', async () => {
    await downloadAndParseLists()
    return { success: true }
  })

  handle('ai:extract-page', async (event, tabId: string) => {
    tabForEvent(event, tabId)
    const result = await aiSystem.extractPage(tabId)
    log.log(`[Main] extractPage for ${tabId} returned:`, result ? { title: result.title, len: result.readableText?.length } : 'null')
    return result
  })
  handle('ai:get-tabs-context', async (event, tabIds: string[]) => {
    const allowed = new Set(getTabs(ownerWindow(event).id).map((tab) => tab.id))
    return aiSystem.getTabsContext(tabIds.filter((id) => allowed.has(id)))
  })
  handle('ai:context:retrieve', async (event, query: string, tabIds?: string[], chatSessionId?: string) => {
    const allowed = getTabs(ownerWindow(event).id).map((tab) => tab.id)
    const scope = resolveRagScope(chatSessionId)
    if (!scope) return { chunks: [], query, totalChunks: 0 }
    return aiSystem.getContextForQuery(query, tabIds ? tabIds.filter((id) => allowed.includes(id)) : allowed, scope)
  })
  handle('ai:context:format', async (event, query: string, tabIds?: string[], chatSessionId?: string) => {
    const allowed = getTabs(ownerWindow(event).id).map((tab) => tab.id)
    const scope = resolveRagScope(chatSessionId)
    if (!scope) return ''
    return aiSystem.formatContextForLLM(query, tabIds ? tabIds.filter((id) => allowed.includes(id)) : allowed, scope)
  })
  handle('ai:context:ingest', async (event, tabId: string, chatSessionId?: string) => {
    tabForEvent(event, tabId)
    const scope = resolveRagScope(chatSessionId)
    if (!scope) return
    await aiSystem.ingestTab(tabId, scope)
    ragIngestedAt.set(ragScopeCacheKey(scope, tabId), Date.now())
  })
  handle('ai:rag:context', async (event, query: string, tabIds?: string[], chatSessionId?: string) => {
    const tabs = getTabs(ownerWindow(event).id)
    const allowed = new Set(tabs.filter((tab) => !tab.isPrivate).map((tab) => tab.id))
    const requested =
      tabIds && tabIds.length > 0
        ? tabIds
        : tabs.filter((tab) => !tab.isPrivate).map((tab) => tab.id)
    const scoped = requested.filter((id): id is string => typeof id === 'string' && allowed.has(id))
    if (scoped.length === 0) return { context: '', sources: [], totalChunks: 0 }
    const scope = resolveRagScope(chatSessionId)
    if (!scope) return { context: '', sources: [], totalChunks: 0 }
    const scopedOptions = { ...scope }

    // Never block the chat on page extraction. If the store already has
    // passages, return them immediately and refresh stale tabs in the
    // background. On a cold cache, ingest in parallel with a hard deadline so
    // one slow page cannot leave the UI on "Retrieving…".
    const cached = await aiSystem.getRagContext(String(query || ''), scoped, scopedOptions)
    if (cached.totalChunks > 0) {
      for (const tabId of scoped) {
        if (Date.now() - (ragIngestedAt.get(ragScopeCacheKey(scope, tabId)) || 0) >= RAG_FRESH_MS) {
          void ingestTabForRag(tabId, 8000, false, scope)
        }
      }
      return cached
    }

    await ingestTabsForRag(scoped, 7000, false, scope)
    return aiSystem.getRagContext(String(query || ''), scoped, scopedOptions)
  })

  // Cross-tab context -----------------------------------------------------
  handle('context:get-state', async (event) => contextService.getState(ownerWindow(event).id))
  handle('context:extract', async (event, selection, options) =>
    contextService.extract(selection, options, ownerWindow(event).id)
  )
  handle('context:preview', async (event, question: string, tabIds?: string[], maxChunks?: number) => {
    const allowed = getTabs(ownerWindow(event).id).map((tab) => tab.id)
    const scoped = tabIds && tabIds.length > 0 ? tabIds.filter((id) => allowed.includes(id)) : allowed
    return contextService.preview(question, scoped, maxChunks)
  })
  handle('context:ask', async (_event, payloadHash: string) => contextService.ask(payloadHash))
  handle('context:set-exclusions', async (_event, hosts: string[]) => contextService.applyExclusions(hosts))
  handle('context:set-private-session', async (_event, enabled: boolean) => contextService.setPrivateSession(enabled))
  handle('context:clear-private', async () => {
    contextService.clearPrivate()
    return contextService.getState()
  })
  handle('context:clear', async () => contextService.clearAll())
  handle('context:remove-item', async (_event, itemId: string) => contextService.removeItem(itemId))
  handle('context:remove-tab', async (_event, tabId: string) => contextService.removeTab(tabId))
  handle('context:get-item-text', async (event, itemId: string) => {
    const item = contextService.getItemText(itemId)
    if (!item) return null
    const allowed = new Set(getTabs(ownerWindow(event).id).map((tab) => tab.id))
    const state = contextService.getState(ownerWindow(event).id)
    const summary = state.items.find((candidate) => candidate.id === itemId)
    if (!summary || !allowed.has(summary.tabId)) return null
    return item
  })
  handle('context:screenshot', async (event, tabId: string) => {
    tabForEvent(event, tabId)
    return contextService.screenshot(tabId)
  })
  handle('context:mark-tab-private', async (_event, tabId: string, isPrivate: boolean) =>
    contextService.markTabPrivate(tabId, isPrivate)
  )
}

downloadManager.on('updated', (record: DownloadRecord) => broadcastDownload(record))
downloadManager.on('removed', (id: string) => broadcast('download-removed', id))
downloadManager.on('cleared', () => broadcast('downloads-cleared'))

// The research workspace is live: edits from the user, the summary page or the
// agent are pushed to every browser window immediately.
researchStore.onChange = () => {
  try {
    broadcast('research:updated', researchStore.getState())
  } catch (error) {
    log.warn('[Research] Could not broadcast update:', error)
  }
}

// Studio documents are live: a guest, an agent tool and the UI all edit the
// same store. Broadcasts keep every local window in sync; publishLocal pushes
// host edits over the LAN session.
designStore.onChange = () => {
  try {
    broadcast('design:updated', designStore.getState())
    const document = designStore.getActiveDocument()
    if (document && collabHub.isHosting('design', document.id)) {
      collabHub.publishLocal('design', document.id, document, document.revision)
    }
  } catch (error) {
    log.warn('[Design] Could not broadcast update:', error)
  }
}

docsStore.onChange = () => {
  try {
    broadcast('docs:updated', docsStore.getState())
    const document = docsStore.getActiveDocument()
    if (document && collabHub.isHosting('docs', document.id)) {
      collabHub.publishLocal('docs', document.id, document, document.revision)
    }
  } catch (error) {
    log.warn('[Docs] Could not broadcast update:', error)
  }
}

collabHub.onRemoteDocument = (kind, _documentId, payload) => {
  if (kind === 'design') designStore.replaceDocument(payload, { remote: true })
  else docsStore.replaceDocument(payload, { remote: true })
}
collabHub.onPresence = (room, participants) => {
  try {
    broadcast('collab:presence', { ...room, participants })
  } catch {
    // A window may be closing while a guest disconnects.
  }
}
collabHub.onStopped = (room) => {
  try {
    broadcast('collab:stopped', room)
  } catch {
    // Ignore closed windows.
  }
}

app.on('before-quit', () => {
  void collabHub.stop()
})

registerSecurityHandlers()

const hasLock = app.requestSingleInstanceLock()
if (!hasLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const existing = Array.from(windows.values())[0]
    if (existing) {
      if (existing.window.isMinimized()) existing.window.restore()
      existing.window.focus()
    } else {
      createBrowserWindow()
    }
  })

  app.whenReady().then(async () => {
    applyDnsSettings(getSettings())
    initPermissions()
    initToolApprovals()
    await initTabs()
    await initExtensions()
    installApplicationMenu()
    registerIpc()
    initSafeBrowsing()
    createBrowserWindow()
    // AI providers (and their health checks) must not delay the window.
    void aiSystem.getRegistry().initialize().catch((error) => log.error('[AI] Provider init failed:', error))
    // Restore the Google-account preset in the background. This is a single
    // same-session request; it silently no-ops when nobody is signed in.
    void checkGoogleAccounts({ quiet: true })
    // Auto-updater (checks for updates on startup)
    // Disabled until GitHub releases are configured
    // if (app.isPackaged) {
    //   autoUpdater.autoDownload = true
    //   autoUpdater.autoInstallOnAppQuit = true
    //   autoUpdater.checkForUpdatesAndNotify().catch((err) => {
    //     if (err?.code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' || err?.message?.includes('No published versions')) {
    //       log.log('[AutoUpdater] No published releases yet, skipping update check')
    //     } else {
    //       log.error('[AutoUpdater] Check failed:', err)
    //     }
    //   })
    //   autoUpdater.on('update-available', () => {
    //     log.log('[AutoUpdater] Update available, downloading...')
    //   })
    //   autoUpdater.on('update-downloaded', () => {
    //     log.log('[AutoUpdater] Update downloaded, will install on quit')
    //   })
    // }

    const captureDir = process.env.ARIADNE_CAPTURE_DIR
    const demoDir = process.env.ARIADNE_DEMO_DIR
    const e2eDir = process.env.ARIADNE_E2E_DIR
    const windowForCapture = () => {
      const first = Array.from(windows.values())[0]
      return first && !first.window.isDestroyed() ? first.window : undefined
    }
    if (e2eDir) {
      const { runAgentE2E } = await import('./e2e-agent')
      void runAgentE2E(e2eDir, windowForCapture)
    } else if (demoDir) {
      const { runDemo } = await import('./capture')
      void runDemo(demoDir, windowForCapture)
    } else if (captureDir) {
      const { runCapture } = await import('./capture')
      void runCapture(captureDir, windowForCapture)
    }
  })

  app.on('activate', () => {
    if (windows.size === 0) createBrowserWindow()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    void (async () => {
      try {
        if (getSettings().clearOnExit) {
          await clearHistory()
          for (const state of windows.values()) {
            const ses = session.fromPartition(state.partition)
            await ses.clearStorageData().catch(() => undefined)
            await ses.clearCache().catch(() => undefined)
          }
        }
        docsStore.flushPending()
        await aiSystem.shutdown()
        contextService.dispose()
        shutdownSecurity()
        await closeDatabase()
      } catch (error) {
        log.error('Shutdown cleanup failed:', error)
      } finally {
        app.quit()
      }
    })()
  })
}
