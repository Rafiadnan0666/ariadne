import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactDOM from 'react-dom/client'
import { ChatSidebar, type SidebarPosition } from './components/ai/ChatSidebar'
import { TabStrip } from './components/TabStrip'
import { SplitWorkspace, type SplitOrientation } from './components/SplitWorkspace'
import { AddressBar } from './components/AddressBar'
import { BookmarksBar } from './components/BookmarksBar'
import { DownloadsPanel } from './components/DownloadsPanel'
import { HistoryPage } from './components/HistoryPage'
import { SettingsPage, type SettingsSection } from './components/SettingsPage'
import { NewTabPage } from './components/NewTabPage'
import { TranslatePanel } from './components/TranslatePanel'
import { ExtensionsMenu } from './components/ExtensionsMenu'
import { ContextPicker } from '../ui/sidebar/context-picker/ContextPicker'
import { StudioWorkspace } from './components/studio/StudioWorkspace'
import { Icon } from './components/Icon'
import { Logo } from './components/Logo'
import { getSearchEngine, resolveNavigationInput, SEARCH_ENGINES } from '../shared/search-engines'
import { parseInternalRoute, type InternalPage } from '../shared/research'
import { DEFAULT_AGENT_PERMISSIONS } from '../shared/agent'
import type {
  AccountsStateDTO,
  AddressSuggestion,
  AppInfoDTO,
  AppSettingsDTO,
  BookmarkDTO,
  DownloadDTO,
  HistoryEntryDTO,
  InstalledExtensionDTO,
  SearchEngineDTO,
  TabDTO,
  TabStripPosition,
  ViewLayoutEntryDTO,
} from './types'
import './styles.css'

const NEW_TAB = 'about:blank'
const AI_POSITIONS: SidebarPosition[] = ['left', 'right', 'top', 'bottom']
const AI_DEFAULT_WIDTH = 390
const AI_DEFAULT_HEIGHT = 300
const DEFAULT_SETTINGS: AppSettingsDTO = {
  theme: 'dark',
  accentColor: '#7aa2f7',
  density: 'normal',
  showBookmarksBar: true,
  homePage: NEW_TAB,
  defaultSearchEngine: 'google',
  searchSuggestions: true,
  doNotTrack: true,
  clearOnExit: false,
  dnsOverHttps: true,
  dnsProvider: 'google',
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
  agentPermissions: { ...DEFAULT_AGENT_PERMISSIONS },
}

function isNewTab(url: string | undefined): boolean {
  return !url || url === NEW_TAB || url === 'ariadne://newtab'
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url || 'New tab'
  }
}

function describeLoadError(description: string, code?: number): string {
  const known: Record<number, string> = {
    [-105]: 'Server address could not be found',
    [-106]: 'No internet connection',
    [-102]: 'Connection was refused',
    [-7]: 'The server took too long to respond',
    [-118]: 'The connection timed out',
    [-324]: 'The server sent an empty response',
    [-21]: 'The network changed while loading',
    [-200]: 'The site’s security certificate is not trusted',
    [-201]: 'The site’s security certificate has expired',
    [-202]: 'The site’s security certificate is invalid',
    [-501]: 'The connection is not secure enough to continue',
  }
  if (code !== undefined && known[code]) return known[code]
  if (!description) return 'The page failed to load'
  if (/ERR_NAME_NOT_RESOLVED/i.test(description)) return 'Server address could not be found'
  if (/ERR_INTERNET_DISCONNECTED/i.test(description)) return 'No internet connection'
  if (/ERR_CONNECTION_REFUSED/i.test(description)) return 'Connection was refused'
  if (/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT/i.test(description)) return 'The connection timed out'
  if (/ERR_CERT/i.test(description)) return 'The site’s security certificate is not trusted'
  // Chromium sends codes like "ERR_ABORTED"; show them in a friendlier form.
  return description.replace(/^ERR_/i, '').replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function useAppearance(settings: AppSettingsDTO): void {
  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const applyTheme = () => {
      const useLight = settings.theme === 'light' || (settings.theme === 'system' && media.matches)
      root.dataset.theme = useLight ? 'light' : 'dark'
    }
    applyTheme()
    root.dataset.density = settings.density
    root.style.setProperty('--accent', settings.accentColor)
    if (settings.theme === 'system') media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [settings.theme, settings.density, settings.accentColor])
}

export default function App() {
  const [tabs, setTabs] = useState<TabDTO[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [closedTabs, setClosedTabs] = useState<Array<{ id: string; url: string; title: string }>>([])
  const [settings, setSettings] = useState<AppSettingsDTO>(DEFAULT_SETTINGS)
  const [bookmarks, setBookmarks] = useState<BookmarkDTO[]>([])
  const [downloads, setDownloads] = useState<DownloadDTO[]>([])
  const [history, setHistory] = useState<HistoryEntryDTO[]>([])
  const [appInfo, setAppInfo] = useState<AppInfoDTO | null>(null)
  const [windowInfo, setWindowInfo] = useState<{ id: number; isPrivate: boolean; partition: string } | null>(null)
  const [ready, setReady] = useState(false)

  const [aiOpen, setAiOpen] = useState(false)
  const [aiWidth, setAiWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem('ariadne.aiWidth'))
    return Number.isFinite(saved) && saved >= 320 && saved <= 620 ? saved : AI_DEFAULT_WIDTH
  })
  const [aiHeight, setAiHeight] = useState(() => {
    const saved = Number(window.localStorage.getItem('ariadne.aiHeight'))
    return Number.isFinite(saved) && saved >= 240 && saved <= 500 ? saved : AI_DEFAULT_HEIGHT
  })
  const [aiPosition, setAiPosition] = useState<SidebarPosition>(() => {
    const saved = window.localStorage.getItem('ariadne.aiPosition') as SidebarPosition | null
    return saved && AI_POSITIONS.includes(saved) ? saved : 'right'
  })
  const [preDetachPosition, setPreDetachPosition] = useState<SidebarPosition | null>(null)
  const [contextOpen, setContextOpen] = useState(false)
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const [translateOpen, setTranslateOpen] = useState(false)
  const [translateAction, setTranslateAction] = useState<'page' | 'selection' | null>(null)
  const [extensionsOpen, setExtensionsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general')
  const [internalRoute, setInternalRoute] = useState<{ page: InternalPage; sessionId?: string; live?: string } | null>(null)
  const [workspaceMounted, setWorkspaceMounted] = useState(false)

  const [addressQuery, setAddressQuery] = useState('')
  const [remoteSuggestions, setRemoteSuggestions] = useState<string[]>([])
  const [addressFocusToken, setAddressFocusToken] = useState(0)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findResult, setFindResult] = useState({ matches: 0, activeMatchOrdinal: 0 })
  const [loadError, setLoadError] = useState<{
    tabId: string
    url: string
    errorDescription: string
    errorCode?: number
  } | null>(null)
  const retryLoadError = useCallback((error: { tabId: string; url: string }) => {
    setLoadError(null)
    void window.electronAPI.tab
      .navigate(error.tabId, error.url)
      .catch((reason) => console.error('Retry failed', reason))
  }, [])
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [permission, setPermission] = useState<{ id: string; origin: string; permission: string } | null>(null)
  const [toast, setToast] = useState<{ text: string; kind: 'info' | 'error' | 'success' | 'warning' } | null>(null)
  const [memoryStats, setMemoryStats] = useState<{ totalMB: number; budgetMB: number; heapUsedMB: number } | null>(null)
  const [splitTabIds, setSplitTabIds] = useState<string[]>([])
  const [splitOrientation, setSplitOrientation] = useState<SplitOrientation>(() => {
    const saved = window.localStorage.getItem('ariadne.splitOrientation')
    return saved === 'column' ? 'column' : 'row'
  })
  const [extensions, setExtensions] = useState<InstalledExtensionDTO[]>([])
  const [accountsState, setAccountsState] = useState<AccountsStateDTO | null>(null)

  const viewStackRef = useRef<HTMLDivElement | null>(null)
  const activeIdRef = useRef<string | null>(null)
  const aiWidthRef = useRef(aiWidth)
  const aiHeightRef = useRef(aiHeight)
  const shortcutRef = useRef<(action: string) => void>(() => undefined)
  const paneRefs = useRef(new Map<string, HTMLDivElement>())
  const splitToggleRef = useRef<() => void>(() => undefined)
  const splitTabRef = useRef<(id: string) => void>(() => undefined)
  const focusTabRef = useRef<(id: string) => void>(() => undefined)

  activeIdRef.current = activeId
  aiWidthRef.current = aiWidth
  aiHeightRef.current = aiHeight

  const activeTab = tabs.find((tab) => tab.id === activeId) || null
  const searchEngines = useMemo<SearchEngineDTO[]>(
    () => [...SEARCH_ENGINES, ...(settings.customSearchEngines || [])],
    [settings.customSearchEngines]
  )
  const activeEngine = getSearchEngine(settings.defaultSearchEngine, searchEngines)
  const splitActive = splitTabIds.length > 1
  const splitTabs = useMemo(
    () =>
      splitActive
        ? splitTabIds
            .map((id) => tabs.find((tab) => tab.id === id))
            .filter((tab): tab is TabDTO => Boolean(tab))
            .slice(0, 4)
        : [],
    [splitActive, splitTabIds, tabs]
  )
  const extensionCount = extensions.filter((extension) => extension.enabled).length
  const activeAccount = accountsState?.activeEmail
    ? accountsState.profiles.find((profile) => profile.email === accountsState.activeEmail) ||
      accountsState.detected.find((identity) => identity.email === accountsState.activeEmail)
    : null

  const notify = useCallback((text: string, kind: 'info' | 'error' | 'success' | 'warning' = 'info') => {
    setToast({ text, kind })
  }, [])

  const openInternal = useCallback((page: InternalPage, sessionId?: string, live?: string) => {
    setInternalRoute({ page, sessionId, live })
    setWorkspaceMounted(true)
    setSettingsOpen(false)
    setHistoryOpen(false)
    setDownloadsOpen(false)
    setContextOpen(false)
    setTranslateOpen(false)
    setExtensionsOpen(false)
    setFindOpen(false)
  }, [])

  const closeInternal = useCallback(() => {
    setInternalRoute(null)
  }, [])

  const changeInternalPage = useCallback((page: InternalPage, sessionId?: string) => {
    setInternalRoute((current) => ({
      page,
      sessionId: sessionId ?? current?.sessionId,
      // A live invite is consumed by its workspace. Navigating inside the
      // Studio must not re-trigger auto-join on every render.
      live: current?.live,
    }))
    setWorkspaceMounted(true)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const refreshBookmarks = useCallback(async () => {
    try {
      setBookmarks(await window.electronAPI.bookmarks.get())
    } catch (error) {
      console.error('Failed to load bookmarks', error)
    }
  }, [])

  const refreshHistory = useCallback(async () => {
    try {
      setHistory(await window.electronAPI.history.get())
    } catch (error) {
      console.error('Failed to load history', error)
    }
  }, [])

  const refreshClosedTabs = useCallback(async () => {
    try {
      setClosedTabs(await window.electronAPI.tab.getClosed())
    } catch (error) {
      console.error('Failed to load closed tabs', error)
    }
  }, [])

  // Initial load ---------------------------------------------------------
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const [tabList, downloadList, bookmarkList, config, closed, info, version, extensionList, accountSnapshot] =
          await Promise.all([
            window.electronAPI.tab.getAll(),
            window.electronAPI.downloads.get(),
            window.electronAPI.bookmarks.get(),
            window.electronAPI.settings.get(),
            window.electronAPI.tab.getClosed(),
            window.electronAPI.window.getInfo(),
            window.electronAPI.app.getInfo(),
            window.electronAPI.extensions.list().catch(() => []),
            window.electronAPI.accounts.getState().catch(() => null),
          ])
        if (cancelled) return
        setTabs(tabList)
        setActiveId(tabList.find((tab) => tab.active)?.id ?? tabList[0]?.id ?? null)
        setDownloads(downloadList)
        setBookmarks(bookmarkList)
        setClosedTabs(closed)
        setWindowInfo(info)
        setAppInfo(version)
        setExtensions(extensionList)
        setAccountsState(accountSnapshot)
        const { searchEngines: _engines, ...rest } = config
        setSettings({ ...DEFAULT_SETTINGS, ...rest })
        setAiOpen(config.aiSidebarOpen === true)
        setHistory(await window.electronAPI.history.get())
      } catch (error) {
        console.error('Failed to initialise renderer', error)
        notify(`Could not load browser state: ${errorMessage(error)}`, 'error')
      } finally {
        if (!cancelled) setReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [notify])

  // Main-process events --------------------------------------------------
  useEffect(() => {
    const unsubscribers = [
      window.electronAPI.on('tabs-updated', (next: TabDTO[]) => {
        setTabs(next)
        setActiveId((current) => {
          if (current && next.some((tab) => tab.id === current)) return current
          return next.find((tab) => tab.active)?.id ?? next[0]?.id ?? null
        })
      }),
      window.electronAPI.on('tab-updated', (updated: TabDTO) => {
        setTabs((current) => current.map((tab) => (tab.id === updated.id ? { ...tab, ...updated } : tab)))
      }),
      window.electronAPI.on(
        'tab-load-error',
        (payload: { tabId: string; url: string; errorDescription: string; errorCode?: number; cleared?: boolean }) => {
          if (payload?.cleared) {
            setLoadError((current) => (current && current.tabId === payload.tabId ? null : current))
            return
          }
          setLoadError(payload)
        }
      ),
      window.electronAPI.on('settings-updated', (next: AppSettingsDTO & { searchEngines?: unknown }) => {
        const { searchEngines: _engines, ...rest } = next
        setSettings({ ...DEFAULT_SETTINGS, ...rest })
      }),
      window.electronAPI.on('safe-browsing-warning', (payload: { url: string; threatType: string }) => {
        notify(`Safe Browsing blocked ${payload.threatType}: ${payload.url}`, 'error')
      }),
      window.electronAPI.on('toast', (payload: { text: string; kind?: 'info' | 'success' | 'error' | 'warning' }) => {
        if (payload?.text) notify(payload.text, payload.kind ?? 'info')
      }),
      window.electronAPI.on('download-updated', (download: DownloadDTO) => {
        setDownloads((current) => {
          const index = current.findIndex((entry) => entry.id === download.id)
          if (index < 0) return [download, ...current]
          const copy = [...current]
          copy[index] = download
          return copy
        })
      }),
      window.electronAPI.on('download-removed', (id: string) => {
        setDownloads((current) => current.filter((entry) => entry.id !== id))
      }),
      window.electronAPI.on('downloads-cleared', () => setDownloads([])),
      window.electronAPI.on('history-cleared', () => setHistory([])),
      window.electronAPI.on('permission-request', (request: { id: string; origin: string; permission: string }) => {
        setPermission(request)
      }),
      window.electronAPI.on('shortcut', (action: string) => shortcutRef.current(action)),
      window.electronAPI.on('tab-action', (payload: { action?: string; tabId?: string }) => {
        if (!payload?.tabId) return
        if (payload.action === 'split') splitTabRef.current(payload.tabId)
        else if (payload.action === 'focus') focusTabRef.current(payload.tabId)
        else if (payload.action === 'translate-page' || payload.action === 'translate-selection') {
          if (payload.tabId !== activeIdRef.current) void switchTab(payload.tabId)
          setTranslateAction(payload.action === 'translate-page' ? 'page' : 'selection')
          setTranslateOpen(true)
        }
      }),
      window.electronAPI.on('extensions-updated', (list: InstalledExtensionDTO[]) => setExtensions(list)),
      window.electronAPI.on('accounts-updated', (state: AccountsStateDTO) => setAccountsState(state)),
      window.electronAPI.on('open-internal', (route: { page: InternalPage; sessionId?: string; live?: string }) => {
        if (route?.page) openInternal(route.page, route.sessionId, route.live)
      }),
      window.electronAPI.on('ai:detached-closed', () => {
        if (preDetachPosition) setAiPosition(preDetachPosition)
        setPreDetachPosition(null)
        setAiOpen(true)
        void window.electronAPI.settings.set({ aiSidebarOpen: true }).catch(() => undefined)
        notify('AI sidebar reattached', 'info')
      }),
      window.electronAPI.on('open-settings', (section: SettingsSection) => {
        const known: SettingsSection[] = [
          'general',
          'appearance',
          'search',
          'privacy',
          'security',
          'extensions',
          'account',
          'shortcuts',
          'ai',
          'agent',
          'about',
        ]
        setSettingsSection(known.includes(section) ? section : 'general')
        setSettingsOpen(true)
      }),
      window.electronAPI.memory?.onStats?.((stats: any) => setMemoryStats(stats)),
    ].filter((unsubscribe): unsubscribe is () => void => typeof unsubscribe === 'function')
    return () => unsubscribers.forEach((unsubscribe) => unsubscribe())
  }, [])

  // Apply appearance settings -------------------------------------------
  useAppearance(settings)

  // Keep window title in sync -------------------------------------------
  useEffect(() => {
    document.title = activeTab ? `${activeTab.title || hostOf(activeTab.url)} — Ariadne` : 'Ariadne'
  }, [activeTab])

  // Focus the active page when the tab changes --------------------------
  useEffect(() => {
    if (!activeId) return
    const tab = tabs.find((entry) => entry.id === activeId)
    if (tab && !isNewTab(tab.url)) {
      window.setTimeout(() => {
        void window.electronAPI.tab.focus().catch(() => undefined)
      }, 40)
    }
  }, [activeId, tabs])

  // Native page views are positioned by the main process. In split view we
  // report one rectangle per pane; otherwise the active tab fills the view
  // stack. A single IPC call keeps all panes in sync during resizes.
  useEffect(() => {
    if (!ready) return
    const sendLayout = () => {
      const layout: ViewLayoutEntryDTO[] = []
      if (splitActive) {
        for (const id of splitTabIds) {
          const element = paneRefs.current.get(id)
          if (!element) continue
          const rect = element.getBoundingClientRect()
          if (rect.width < 1 || rect.height < 1) continue
          layout.push({
            tabId: id,
            bounds: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
          })
        }
      } else {
        const element = viewStackRef.current
        const id = activeIdRef.current
        if (element && id) {
          const rect = element.getBoundingClientRect()
          if (rect.width >= 1 && rect.height >= 1) {
            layout.push({
              tabId: id,
              bounds: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
            })
          }
        }
      }
      void window.electronAPI.tab.setViewLayout(layout).catch(() => undefined)
    }

    sendLayout()
    const raf = window.requestAnimationFrame(sendLayout)
    const retry = window.setTimeout(sendLayout, 90)
    const observer = new ResizeObserver(sendLayout)
    if (viewStackRef.current) observer.observe(viewStackRef.current)
    for (const element of paneRefs.current.values()) observer.observe(element)
    window.addEventListener('resize', sendLayout)
    return () => {
      window.cancelAnimationFrame(raf)
      window.clearTimeout(retry)
      observer.disconnect()
      window.removeEventListener('resize', sendLayout)
    }
  }, [
    ready,
    splitActive,
    splitTabIds,
    activeId,
    aiOpen,
    aiPosition,
    settings.showBookmarksBar,
    settings.tabStripPosition,
    findOpen,
    loadError,
  ])

  // Ariadne pages are real routes: any in-app link using //ariadne/... opens
  // the matching workspace surface instead of navigating a native tab.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null
      if (!anchor) return
      const route = parseInternalRoute(anchor.getAttribute('href') || '')
      if (!route) return
      event.preventDefault()
      openInternal(route.page, route.sessionId, route.live)
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [openInternal])

  // HTML overlays cannot paint above a WebContentsView, so hide the native
  // view while a modal, menu, suggestion dropdown or full-page load error
  // needs the content area.
  const activeLoadError = loadError && activeTab && loadError.tabId === activeTab.id ? loadError : null
  const overlayOpen =
    internalRoute !== null ||
    settingsOpen ||
    historyOpen ||
    downloadsOpen ||
    contextOpen ||
    translateOpen ||
    extensionsOpen ||
    suggestionsOpen ||
    permission !== null ||
    (!splitActive && activeLoadError !== null)
  useEffect(() => {
    if (!ready) return
    void window.electronAPI.tab.setOverlay(overlayOpen).catch(() => undefined)
  }, [overlayOpen, ready])

  // Ensure there is always a tab ----------------------------------------
  useEffect(() => {
    if (!ready || !windowInfo) return
    if (tabs.length === 0) {
      void window.electronAPI.tab.create(NEW_TAB).catch((error) => notify(errorMessage(error), 'error'))
    }
  }, [ready, windowInfo, tabs.length, notify])

  // Live engine suggestions, debounced so typing stays responsive ----------
  useEffect(() => {
    const query = addressQuery.trim()
    if (!query || !settings.searchSuggestions) {
      setRemoteSuggestions([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.electronAPI.searchEngine
        .suggest(query, settings.defaultSearchEngine)
        .then((values) => {
          if (!cancelled) setRemoteSuggestions(Array.isArray(values) ? values : [])
        })
        .catch(() => {
          if (!cancelled) setRemoteSuggestions([])
        })
    }, 160)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [addressQuery, settings.searchSuggestions, settings.defaultSearchEngine])

  // Address suggestions --------------------------------------------------
  const suggestions = useMemo<AddressSuggestion[]>(() => {
    const query = addressQuery.trim()
    if (!query || !settings.searchSuggestions) return []
    const lower = query.toLowerCase()
    const resolved = resolveNavigationInput(query, settings.defaultSearchEngine, searchEngines)
    const output: AddressSuggestion[] = []
    const seen = new Set<string>()

    if (resolved.isSearch) {
      output.push({
        kind: 'search',
        label: `Search ${activeEngine.name} for “${query}”`,
        value: query,
      })
      for (const suggestion of remoteSuggestions) {
        if (output.length >= 8) break
        if (suggestion.trim().toLowerCase() === lower) continue
        output.push({
          kind: 'search',
          label: suggestion,
          detail: activeEngine.name,
          value: suggestion,
        })
      }
    } else {
      output.push({ kind: 'url', label: resolved.url, detail: 'Open address', value: resolved.url })
      seen.add(resolved.url)
    }

    for (const tab of tabs) {
      if (output.length >= 8) break
      if (tab.url === resolved.url) continue
      if (!`${tab.title} ${tab.url}`.toLowerCase().includes(lower)) continue
      output.push({
        kind: 'tab',
        label: tab.title || hostOf(tab.url),
        detail: hostOf(tab.url),
        value: tab.url,
        tabId: tab.id,
      })
    }

    for (const bookmark of bookmarks) {
      if (output.length >= 8) break
      if (bookmark.isFolder || seen.has(bookmark.url)) continue
      if (!`${bookmark.title} ${bookmark.url}`.toLowerCase().includes(lower)) continue
      seen.add(bookmark.url)
      output.push({
        kind: 'bookmark',
        label: bookmark.title || bookmark.url,
        detail: hostOf(bookmark.url),
        value: bookmark.url,
      })
    }

    for (const entry of history) {
      if (output.length >= 8) break
      if (seen.has(entry.url)) continue
      if (!`${entry.title} ${entry.url}`.toLowerCase().includes(lower)) continue
      seen.add(entry.url)
      output.push({
        kind: 'history',
        label: entry.title || entry.url,
        detail: hostOf(entry.url),
        value: entry.url,
      })
    }

    return output
  }, [
    addressQuery,
    settings.searchSuggestions,
    settings.defaultSearchEngine,
    activeEngine.name,
    searchEngines,
    remoteSuggestions,
    tabs,
    bookmarks,
    history,
  ])

  const topSites = useMemo(() => {
    const counts = new Map<string, { url: string; title: string; count: number }>()
    for (const entry of history) {
      try {
        const url = new URL(entry.url)
        if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
        const key = url.origin
        const existing = counts.get(key)
        if (existing) existing.count += 1
        else counts.set(key, { url: entry.url, title: entry.title || url.hostname, count: 1 })
      } catch {
        /* ignore malformed history rows */
      }
    }
    return Array.from(counts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
      .map((site) => ({ url: site.url, title: site.title, visitCount: site.count }))
  }, [history])

  const switchTab = useCallback(async (id: string) => {
    setSplitTabIds((current) => {
      if (current.length < 2 || current.includes(id)) return current
      const previous = activeIdRef.current
      const index = current.findIndex((paneId) => paneId === previous)
      if (index < 0) return [...current.slice(0, -1), id]
      const next = [...current]
      next[index] = id
      return next
    })
    setActiveId(id)
    try {
      await window.electronAPI.tab.setActive(id)
    } catch {
      /* main will resync through tabs-updated */
    }
  }, [])

  // Navigation -----------------------------------------------------------
  const navigateTab = useCallback(
    (tabId: string, raw: string) => {
      const internal = parseInternalRoute(raw)
      if (internal) {
        openInternal(internal.page, internal.sessionId, internal.live)
        return
      }
      const target = resolveNavigationInput(raw, settings.defaultSearchEngine, searchEngines)
      setAddressQuery('')
      setLoadError(null)
      if (tabId !== activeIdRef.current) void switchTab(tabId)
      void window.electronAPI.tab
        .navigate(tabId, target.url)
        .catch((error) => notify(errorMessage(error), 'error'))
    },
    [settings.defaultSearchEngine, searchEngines, switchTab, notify, openInternal]
  )

  const navigate = useCallback(
    (raw: string) => {
      const internal = parseInternalRoute(raw)
      if (internal) {
        openInternal(internal.page, internal.sessionId, internal.live)
        return
      }
      const target = resolveNavigationInput(raw, settings.defaultSearchEngine, searchEngines)
      setAddressQuery('')
      setLoadError(null)
      const current = tabs.find((tab) => tab.id === activeIdRef.current)
      if (!current) {
        void window.electronAPI.tab.create(target.url).catch((error) => notify(errorMessage(error), 'error'))
        return
      }
      void window.electronAPI.tab.navigate(current.id, target.url).catch((error) => notify(errorMessage(error), 'error'))
    },
    [settings.defaultSearchEngine, searchEngines, notify, openInternal, tabs]
  )

  const createTab = useCallback(
    async (url: string = NEW_TAB) => {
      try {
        const id = await window.electronAPI.tab.create(url)
        setSplitTabIds((current) => {
          if (current.length < 2) return current
          const previous = activeIdRef.current
          const index = current.findIndex((paneId) => paneId === previous)
          if (index < 0) return current
          const next = [...current]
          next[index] = id
          return next
        })
        setActiveId(id)
        setAddressQuery('')
      } catch (error) {
        notify(`Could not open tab: ${errorMessage(error)}`, 'error')
      }
    },
    [notify]
  )

  const closeTab = useCallback(
    async (id: string) => {
      try {
        setSplitTabIds((current) => {
          const next = current.filter((paneId) => paneId !== id)
          return next.length > 1 ? next : []
        })
        await window.electronAPI.tab.close(id)
        await refreshClosedTabs()
      } catch (error) {
        notify(`Could not close tab: ${errorMessage(error)}`, 'error')
      }
    },
    [notify, refreshClosedTabs]
  )

  const closeOtherTabs = useCallback(
    async (id: string) => {
      for (const tab of tabs) {
        if (tab.id !== id) await window.electronAPI.tab.close(tab.id).catch(() => undefined)
      }
      setSplitTabIds([])
      await refreshClosedTabs()
    },
    [tabs, refreshClosedTabs]
  )

  const detachTab = useCallback(
    async (id: string) => {
      try {
        const windowId = await window.electronAPI.tab.detach(id)
        if (windowId) {
          setSplitTabIds((current) => {
            const next = current.filter((paneId) => paneId !== id)
            return next.length > 1 ? next : []
          })
          notify('Tab moved to a new window', 'success')
        }
      } catch (error) {
        notify(`Could not detach tab: ${errorMessage(error)}`, 'error')
      }
    },
    [notify]
  )

  const switchRelative = useCallback(
    (delta: number) => {
      if (tabs.length === 0) return
      const index = tabs.findIndex((tab) => tab.id === activeId)
      const next = tabs[(index + delta + tabs.length) % tabs.length]
      if (next) void switchTab(next.id)
    },
    [tabs, activeId, switchTab]
  )

  const splitWithTab = useCallback(
    async (candidateId?: string) => {
      const currentActive = activeIdRef.current
      const target = candidateId || currentActive
      let paneIds = [...splitTabIds]
      if (paneIds.length === 0 && currentActive) paneIds = [currentActive]
      if (target && !paneIds.includes(target)) paneIds.push(target)

      if (paneIds.length < 2) {
        const other = tabs.find((tab) => tab.id !== currentActive)
        if (other) {
          paneIds.push(other.id)
        } else {
          try {
            const newId = await window.electronAPI.tab.create(NEW_TAB)
            paneIds.push(newId)
          } catch (error) {
            notify(`Could not open a split pane: ${errorMessage(error)}`, 'error')
            return
          }
        }
      }

      const nextPanes = Array.from(new Set(paneIds)).slice(0, 4)
      setSplitTabIds(nextPanes)
      if (target && target !== currentActive) await switchTab(target)
    },
    [splitTabIds, tabs, switchTab, notify]
  )

  const toggleSplit = useCallback(() => {
    if (splitActive) {
      setSplitTabIds([])
      return
    }
    void splitWithTab(activeIdRef.current ?? undefined)
  }, [splitActive, splitWithTab])

  const closeSplitPane = useCallback(
    (id: string) => {
      setSplitTabIds((current) => {
        const next = current.filter((paneId) => paneId !== id)
        return next.length > 1 ? next : []
      })
      if (id === activeIdRef.current) {
        const remaining = splitTabIds.filter((paneId) => paneId !== id)
        if (remaining[0]) void switchTab(remaining[0])
      }
    },
    [splitTabIds, switchTab]
  )

  const expandPane = useCallback(
    (id: string) => {
      setSplitTabIds([])
      if (id !== activeIdRef.current) void switchTab(id)
    },
    [switchTab]
  )

  splitToggleRef.current = toggleSplit
  splitTabRef.current = (id: string) => {
    void splitWithTab(id)
  }
  focusTabRef.current = (id: string) => {
    if (id !== activeIdRef.current) void switchTab(id)
  }

  // Keep local split state consistent with the main-process tab list.
  useEffect(() => {
    if (!splitActive) return
    const available = new Set(tabs.map((tab) => tab.id))
    const next = splitTabIds.filter((id) => available.has(id))
    if (next.length !== splitTabIds.length) setSplitTabIds(next.length > 1 ? next : [])
  }, [tabs, splitActive, splitTabIds])

  useEffect(() => {
    if (!splitActive || !activeId) return
    if (splitTabIds.includes(activeId)) return
    setSplitTabIds((current) => {
      if (current.length < 2) return current
      const next = [...current]
      next[next.length - 1] = activeId
      return Array.from(new Set(next)).slice(0, 4)
    })
  }, [activeId, splitActive, splitTabIds])

  useEffect(() => {
    window.localStorage.setItem('ariadne.splitOrientation', splitOrientation)
  }, [splitOrientation])

  const reopenClosedTab = useCallback(async () => {
    try {
      await window.electronAPI.tab.reopenClosed()
      await refreshClosedTabs()
    } catch (error) {
      notify(`Could not reopen tab: ${errorMessage(error)}`, 'error')
    }
  }, [notify, refreshClosedTabs])

  const updateSettings = useCallback(
    async (patch: Partial<AppSettingsDTO>): Promise<boolean> => {
      setSettings((current) => ({ ...current, ...patch }))
      try {
        const next = await window.electronAPI.settings.set(patch)
        setSettings((current) => ({ ...current, ...next }))
        return true
      } catch (error) {
        notify(`Could not save settings: ${errorMessage(error)}`, 'error')
        try {
          const current = await window.electronAPI.settings.get()
          const { searchEngines: _engines, ...rest } = current
          setSettings({ ...DEFAULT_SETTINGS, ...rest })
        } catch {
          /* ignore */
        }
        return false
      }
    },
    [notify]
  )

  const toggleAi = useCallback(() => {
    setAiOpen((open) => {
      const next = !open
      void window.electronAPI.settings.set({ aiSidebarOpen: next }).catch(() => undefined)
      return next
    })
  }, [])

  const openSettings = useCallback((section: SettingsSection = 'general') => {
    setSettingsSection(section)
    setSettingsOpen(true)
  }, [])

  // Find in page ---------------------------------------------------------
  useEffect(() => {
    if (!findOpen || !activeId) return
    const timer = window.setTimeout(() => {
      if (!findQuery.trim()) {
        void window.electronAPI.tab.stopFinding(activeId, 'clear').catch(() => undefined)
        setFindResult({ matches: 0, activeMatchOrdinal: 0 })
        return
      }
      void window.electronAPI.tab
        .findInPage(activeId, findQuery)
        .then((result) => setFindResult(result))
        .catch(() => setFindResult({ matches: 0, activeMatchOrdinal: 0 }))
    }, 140)
    return () => window.clearTimeout(timer)
  }, [findQuery, findOpen, activeId])

  const findAgain = useCallback(
    (forward: boolean) => {
      if (!activeId || !findQuery.trim()) return
      void window.electronAPI.tab
        .findInPage(activeId, findQuery, { forward, findNext: true })
        .then((result) => setFindResult(result))
        .catch(() => undefined)
    },
    [activeId, findQuery]
  )

  const closeFind = useCallback(() => {
    if (activeId) void window.electronAPI.tab.stopFinding(activeId, 'clear').catch(() => undefined)
    setFindOpen(false)
    setFindQuery('')
    setFindResult({ matches: 0, activeMatchOrdinal: 0 })
  }, [activeId])

  // Shortcuts ------------------------------------------------------------
  useEffect(() => {
    shortcutRef.current = (action: string) => {
      switch (action) {
        case 'new-tab':
          void createTab()
          break
        case 'new-window':
          void window.electronAPI.window.create().catch((error) => notify(errorMessage(error), 'error'))
          break
        case 'new-private-window':
          void window.electronAPI.window.create({ private: true }).catch((error) => notify(errorMessage(error), 'error'))
          break
        case 'close-tab':
          if (activeId) void closeTab(activeId)
          break
        case 'reopen-closed-tab':
          void reopenClosedTab()
          break
        case 'next-tab':
          switchRelative(1)
          break
        case 'prev-tab':
          switchRelative(-1)
          break
        case 'focus-address':
          setAddressFocusToken((token) => token + 1)
          break
        case 'find-in-page':
          setFindOpen(true)
          break
        case 'find-next':
          findAgain(true)
          break
        case 'find-prev':
          findAgain(false)
          break
        case 'reload':
          void window.electronAPI.tab.reload().catch(() => undefined)
          break
        case 'force-reload':
          void window.electronAPI.tab.forceReload().catch(() => undefined)
          break
        case 'stop':
          void window.electronAPI.tab.stop().catch(() => undefined)
          break
        case 'back':
          void window.electronAPI.tab.back().catch(() => undefined)
          break
        case 'forward':
          void window.electronAPI.tab.forward().catch(() => undefined)
          break
        case 'home':
          navigate(settings.homePage || NEW_TAB)
          break
        case 'open-downloads':
          setDownloadsOpen(true)
          break
        case 'open-history':
          setHistoryOpen(true)
          break
        case 'toggle-bookmarks':
          void updateSettings({ showBookmarksBar: !settings.showBookmarksBar })
          break
        case 'toggle-ai':
          toggleAi()
          break
        case 'split-view':
          splitToggleRef.current()
          break
        case 'split-orientation':
          setSplitOrientation((orientation) => (orientation === 'row' ? 'column' : 'row'))
          break
        case 'detach-tab':
          if (activeIdRef.current) {
            void window.electronAPI.tab
              .detach(activeIdRef.current)
              .then((windowId) => {
                if (windowId) notify('Tab moved to a new window', 'success')
              })
              .catch((error) => notify(errorMessage(error), 'error'))
          }
          break
        case 'devtools':
          void window.electronAPI.tab.devtools().catch(() => undefined)
          break
        case 'zoom-in':
        case 'zoom-out':
        case 'zoom-reset': {
          if (!activeTab) break
          const base = activeTab.zoomFactor || 1
          const next = action === 'zoom-reset' ? 1 : action === 'zoom-in' ? Math.min(3, base + 0.1) : Math.max(0.3, base - 0.1)
          void window.electronAPI.tab.setZoom(activeTab.id, next).catch(() => undefined)
          break
        }
        case 'fullscreen':
          void window.electronAPI.tab.fullscreen().catch(() => undefined)
          break
        case 'print':
          if (activeTab) void window.electronAPI.tab.print(activeTab.id).catch(() => undefined)
          break
        case 'view-source':
          if (activeTab) void window.electronAPI.tab.viewSource(activeTab.id).catch((error) => notify(errorMessage(error), 'error'))
          break
        case 'about':
          openSettings('about')
          break
        default:
          break
      }
    }
  })

  // Escape closes transient UI ------------------------------------------
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (permission) setPermission(null)
        else if (findOpen) closeFind()
        else if (contextOpen) setContextOpen(false)
        else if (downloadsOpen) setDownloadsOpen(false)
        else if (historyOpen) setHistoryOpen(false)
        else if (settingsOpen) setSettingsOpen(false)
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault()
        setAddressFocusToken((token) => token + 1)
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        openInternal('ai')
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [permission, findOpen, closeFind, contextOpen, downloadsOpen, historyOpen, settingsOpen, openInternal])

  // AI sidebar resize ----------------------------------------------------
  const clampAiWidth = useCallback((value: number) => Math.min(620, Math.max(320, value)), [])
  const clampAiHeight = useCallback((value: number) => Math.min(500, Math.max(240, value)), [])

  const persistAiSize = useCallback(() => {
    window.localStorage.setItem('ariadne.aiWidth', String(Math.round(aiWidthRef.current)))
    window.localStorage.setItem('ariadne.aiHeight', String(Math.round(aiHeightRef.current)))
  }, [])

  const resetAiSize = useCallback(() => {
    setAiWidth(AI_DEFAULT_WIDTH)
    setAiHeight(AI_DEFAULT_HEIGHT)
    aiWidthRef.current = AI_DEFAULT_WIDTH
    aiHeightRef.current = AI_DEFAULT_HEIGHT
    window.localStorage.setItem('ariadne.aiWidth', String(AI_DEFAULT_WIDTH))
    window.localStorage.setItem('ariadne.aiHeight', String(AI_DEFAULT_HEIGHT))
  }, [])

  const nudgeAiSize = useCallback(
    (delta: number) => {
      if (aiPosition === 'left' || aiPosition === 'right') {
        const next = clampAiWidth(aiWidthRef.current + delta)
        setAiWidth(next)
        aiWidthRef.current = next
      } else {
        const next = clampAiHeight(aiHeightRef.current + delta)
        setAiHeight(next)
        aiHeightRef.current = next
      }
      persistAiSize()
    },
    [aiPosition, clampAiWidth, clampAiHeight, persistAiSize]
  )

  const beginResize = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault()
      const startX = event.clientX
      const startY = event.clientY
      const startWidth = aiWidthRef.current
      const startHeight = aiHeightRef.current
      const isVertical = aiPosition === 'left' || aiPosition === 'right'
      const onMove = (moveEvent: PointerEvent) => {
        if (isVertical) {
          // Dragging the divider away from its dock grows the sidebar.
          const deltaX = aiPosition === 'left' ? moveEvent.clientX - startX : startX - moveEvent.clientX
          const next = clampAiWidth(startWidth + deltaX)
          setAiWidth(next)
          aiWidthRef.current = next
        } else {
          const deltaY = aiPosition === 'top' ? moveEvent.clientY - startY : startY - moveEvent.clientY
          const next = clampAiHeight(startHeight + deltaY)
          setAiHeight(next)
          aiHeightRef.current = next
        }
      }
      const onUp = () => {
        document.removeEventListener('pointermove', onMove)
        document.removeEventListener('pointerup', onUp)
        document.removeEventListener('pointercancel', onUp)
        persistAiSize()
        document.body.classList.remove('resizing', 'resizing-horizontal', 'resizing-vertical')
      }
      document.body.classList.add('resizing', isVertical ? 'resizing-vertical' : 'resizing-horizontal')
      document.addEventListener('pointermove', onMove)
      document.addEventListener('pointerup', onUp)
      document.addEventListener('pointercancel', onUp)
    },
    [aiPosition, clampAiWidth, clampAiHeight, persistAiSize]
  )

  // Persist dock position and size across launches.
  useEffect(() => {
    window.localStorage.setItem('ariadne.aiPosition', aiPosition)
  }, [aiPosition])
  useEffect(() => {
    window.localStorage.setItem('ariadne.aiWidth', String(Math.round(aiWidth)))
  }, [aiWidth])
  useEffect(() => {
    window.localStorage.setItem('ariadne.aiHeight', String(Math.round(aiHeight)))
  }, [aiHeight])

  const getActiveSelection = useCallback(async (): Promise<string | undefined> => {
    try {
      const text = await window.electronAPI.tab.getSelection()
      return typeof text === 'string' && text.trim() ? text.trim() : undefined
    } catch {
      return undefined
    }
  }, [])

  // Bookmarks ------------------------------------------------------------
  const bookmarked = Boolean(
    activeTab && !isNewTab(activeTab.url) && bookmarks.some((bookmark) => bookmark.url === activeTab.url && !bookmark.isFolder)
  )

  const toggleBookmark = useCallback(async () => {
    if (!activeTab || isNewTab(activeTab.url)) return
    const existing = bookmarks.find((bookmark) => bookmark.url === activeTab.url && !bookmark.isFolder)
    try {
      if (existing) {
        await window.electronAPI.bookmarks.remove(existing.id)
        notify('Bookmark removed', 'info')
      } else {
        await window.electronAPI.bookmarks.add({ title: activeTab.title || activeTab.url, url: activeTab.url })
        notify('Bookmark added', 'success')
      }
      await refreshBookmarks()
    } catch (error) {
      notify(`Bookmark failed: ${errorMessage(error)}`, 'error')
    }
  }, [activeTab, bookmarks, notify, refreshBookmarks])

  const handleBookmarkAdd = useCallback(
    async (bookmark: { title: string; url: string; folderId?: string }) => {
      try {
        await window.electronAPI.bookmarks.add(bookmark)
        await refreshBookmarks()
        notify('Bookmark saved', 'success')
      } catch (error) {
        notify(`Could not save bookmark: ${errorMessage(error)}`, 'error')
      }
    },
    [notify, refreshBookmarks]
  )

  const handleBookmarkAddFolder = useCallback(
    async (title: string, parentId?: string) => {
      try {
        await window.electronAPI.bookmarks.addFolder(title, parentId)
        await refreshBookmarks()
      } catch (error) {
        notify(`Could not create folder: ${errorMessage(error)}`, 'error')
      }
    },
    [notify, refreshBookmarks]
  )

  const handleBookmarkUpdate = useCallback(
    async (id: string, updates: { title?: string; url?: string; folderId?: string | null }) => {
      try {
        await window.electronAPI.bookmarks.update(id, updates)
        await refreshBookmarks()
      } catch (error) {
        notify(`Could not update bookmark: ${errorMessage(error)}`, 'error')
      }
    },
    [notify, refreshBookmarks]
  )

  const handleBookmarkDelete = useCallback(
    async (id: string) => {
      try {
        await window.electronAPI.bookmarks.remove(id)
        await refreshBookmarks()
      } catch (error) {
        notify(`Could not delete bookmark: ${errorMessage(error)}`, 'error')
      }
    },
    [notify, refreshBookmarks]
  )

  const handleDownloadAction = useCallback(
    (action: 'pause' | 'resume' | 'cancel' | 'remove' | 'open' | 'show-in-folder' | 'retry', id: string) => {
      const run = async () => {
        switch (action) {
          case 'pause':
            await window.electronAPI.downloads.pause(id)
            break
          case 'resume':
            await window.electronAPI.downloads.resume(id)
            break
          case 'cancel':
            await window.electronAPI.downloads.cancel(id)
            break
          case 'remove':
            await window.electronAPI.downloads.remove(id)
            setDownloads((current) => current.filter((entry) => entry.id !== id))
            break
          case 'open':
            await window.electronAPI.downloads.open(id)
            break
          case 'show-in-folder':
            await window.electronAPI.downloads.showInFolder(id)
            break
          case 'retry':
            await window.electronAPI.downloads.retry(id)
            break
        }
      }
      void run().catch((error) => notify(`Download action failed: ${errorMessage(error)}`, 'error'))
    },
    [notify]
  )

  const clearDownloads = useCallback(() => {
    setDownloads([])
    void window.electronAPI.downloads.clear().catch((error) => notify(errorMessage(error), 'error'))
  }, [notify])

  const clearBrowsingData = useCallback(
    async (options: { history?: boolean; cookies?: boolean; cache?: boolean; permissions?: boolean }): Promise<boolean> => {
      try {
        await window.electronAPI.app.clearBrowsingData(options)
        if (options.history !== false) await refreshHistory()
        notify('Browsing data cleared', 'success')
        return true
      } catch (error) {
        notify(`Could not clear data: ${errorMessage(error)}`, 'error')
        return false
      }
    },
    [notify, refreshHistory]
  )

  const respondPermission = useCallback(
    async (decision: 'grant' | 'deny', remember: boolean) => {
      if (!permission) return
      const current = permission
      setPermission(null)
      try {
        await window.electronAPI.permissions.respond(current.id, decision, remember)
      } catch (error) {
        notify(`Permission response failed: ${errorMessage(error)}`, 'error')
      }
    },
    [permission, notify]
  )

  // Tab context menu -----------------------------------------------------
  const openTabMenu = useCallback((id: string, event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    void window.electronAPI.tab
      .showContextMenu(id, event.clientX, event.clientY)
      .catch((error) => notify(errorMessage(error), 'error'))
  }, [notify])

  const isPrivate = windowInfo?.isPrivate === true
  const activeDownloadCount = downloads.filter((entry) => entry.state === 'progressing').length

  const setPaneRef = useCallback((id: string, element: HTMLDivElement | null) => {
    if (element) paneRefs.current.set(id, element)
    else paneRefs.current.delete(id)
  }, [])

  const renderNewTabFor = (tab: TabDTO) => (
    <NewTabPage
      onSubmit={(value) => navigateTab(tab.id, value)}
      onNavigate={(value) => navigateTab(tab.id, value)}
      topSites={topSites}
      recentlyClosed={closedTabs}
      searchEngineName={activeEngine.name}
      isPrivate={isPrivate}
    />
  )

  if (!ready) {
    return (
      <div className="boot-screen">
        <span className="boot-mark">
          <Logo size={38} withBackground />
        </span>
        <span>Starting Ariadne…</span>
      </div>
    )
  }

  return (
    <div
      className="app"
      data-private={isPrivate ? 'true' : undefined}
      data-tab-position={settings.tabStripPosition}
      data-split={splitActive ? 'true' : undefined}
    >
      <TabStrip
        tabs={tabs}
        activeTabId={activeId}
        isPrivate={isPrivate}
        aiOpen={aiOpen}
        splitActive={splitActive}
        splitTabIds={splitTabIds}
        position={settings.tabStripPosition}
        downloadCount={activeDownloadCount}
        extensionCount={extensionCount}
        onSelectTab={(id) => void switchTab(id)}
        onCloseTab={(id) => void closeTab(id)}
        onMuteTab={(id) => void window.electronAPI.tab.mute(id).catch(() => undefined)}
        onCreateTab={() => void createTab()}
        onContextMenu={openTabMenu}
        onReorder={(from, to) => {
          setTabs((current) => {
            const next = [...current]
            const [moved] = next.splice(from, 1)
            if (moved) next.splice(to, 0, moved)
            return next
          })
          void window.electronAPI.tab.reorder(from, to).catch(() => undefined)
        }}
        onToggleAi={toggleAi}
        onToggleSplit={toggleSplit}
        onSplitTab={(id) => void splitWithTab(id)}
        onDetachTab={(id) => void detachTab(id)}
        onPositionChange={(position: TabStripPosition) => {
          void updateSettings({ tabStripPosition: position })
        }}
        onOpenDownloads={() => setDownloadsOpen(true)}
        onOpenHistory={() => setHistoryOpen(true)}
        onOpenSettings={() => openSettings('general')}
        onOpenExtensions={() => openSettings('extensions')}
        notify={notify}
      />

      <div className="browser-shell">
        <header className="toolbar">
          <AddressBar
            value={activeTab?.url ?? ''}
            isLoading={activeTab?.loading === true}
            canGoBack={activeTab?.canGoBack === true}
            canGoForward={activeTab?.canGoForward === true}
            focusToken={addressFocusToken}
            suggestions={suggestions}
            onChange={setAddressQuery}
            onNavigate={navigate}
            onSelectSuggestion={(suggestion) => {
              if (suggestion.tabId) void switchTab(suggestion.tabId)
              else navigate(suggestion.value)
            }}
            onFocus={() => void refreshHistory()}
            onBlur={() => setAddressQuery('')}
            onSuggestionsOpenChange={setSuggestionsOpen}
            onBack={() => void window.electronAPI.tab.back().catch(() => undefined)}
            onForward={() => void window.electronAPI.tab.forward().catch(() => undefined)}
            onReload={() => void window.electronAPI.tab.reload().catch(() => undefined)}
            onStop={() => void window.electronAPI.tab.stop().catch(() => undefined)}
            onHome={() => navigate(settings.homePage || NEW_TAB)}
          />

          <div className="toolbar-actions">
            <button
              className={`icon-btn ${splitActive ? 'active' : ''}`}
              onClick={toggleSplit}
              title={splitActive ? 'Exit split view (Ctrl+Shift+S)' : 'Split view (Ctrl+Shift+S)'}
              aria-label={splitActive ? 'Exit split view' : 'Open split view'}
              aria-pressed={splitActive}
            >
              <Icon name="split" />
            </button>
            {splitActive && (
              <button
                className="icon-btn"
                onClick={() => setSplitOrientation((orientation) => (orientation === 'row' ? 'column' : 'row'))}
                title="Flip split layout"
                aria-label="Flip split layout"
              >
                <Icon name="layout" />
              </button>
            )}
            <button
              className={`icon-btn ${bookmarked ? 'active' : ''}`}
              onClick={() => void toggleBookmark()}
              title={bookmarked ? 'Remove bookmark' : 'Bookmark this page (Ctrl+D)'}
              aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
              disabled={!activeTab || isNewTab(activeTab.url)}
            >
              <Icon name="star" filled={bookmarked} />
            </button>
            <button
              className={`icon-btn ${downloadsOpen ? 'active' : ''}`}
              onClick={() => setDownloadsOpen((open) => !open)}
              title="Downloads (Ctrl+J)"
              aria-label="Downloads"
            >
              <Icon name="download" />
              {activeDownloadCount > 0 && <span className="icon-badge">{activeDownloadCount}</span>}
            </button>
            <button
              className={`icon-btn ${historyOpen ? 'active' : ''}`}
              onClick={() => setHistoryOpen((open) => !open)}
              title="History (Ctrl+H)"
              aria-label="History"
            >
              <Icon name="history" />
            </button>
            <button
              className={`icon-btn ${translateOpen ? 'active' : ''}`}
              onClick={() => setTranslateOpen((open) => !open)}
              title="Translate selection or page"
              aria-label="Translate"
              aria-pressed={translateOpen}
              disabled={!activeTab || isNewTab(activeTab.url)}
            >
              <Icon name="languages" />
            </button>
            <button
              className={`icon-btn ${settingsOpen ? 'active' : ''}`}
              onClick={() => openSettings('general')}
              title="Settings"
              aria-label="Settings"
            >
              <Icon name="settings" />
            </button>
            <button
              className={`icon-btn ${extensionsOpen ? 'active' : ''}`}
              onClick={() => setExtensionsOpen((open) => !open)}
              title="Extensions"
              aria-label="Extensions"
              aria-pressed={extensionsOpen}
            >
              <Icon name="puzzle" />
              {extensionCount > 0 && <span className="icon-badge">{extensionCount}</span>}
            </button>
            <button
              className="icon-btn"
              onClick={() => openInternal('findings')}
              title="Research findings"
              aria-label="Open research findings"
            >
              <Icon name="book" />
            </button>
            <button
              className="icon-btn"
              onClick={() => openInternal('design')}
              title="Open Ariadne Studio — design canvas & documents"
              aria-label="Open Ariadne Studio"
            >
              <Icon name="layers" />
            </button>
            <button
              className="icon-btn"
              onClick={() => openInternal('ai')}
              title="Open full AI workspace (Ctrl+Shift+E)"
              aria-label="Open full AI workspace"
            >
              <Icon name="expand" />
            </button>
            <button
              className={`icon-btn ai-toggle ${aiOpen ? 'active' : ''}`}
              onClick={toggleAi}
              title="Ask Ariadne (Ctrl+Shift+A)"
              aria-label="Toggle AI sidebar"
              aria-pressed={aiOpen}
            >
              <Icon name="sparkle" />
            </button>
          </div>
        </header>

        {settings.showBookmarksBar && (
          <BookmarksBar
            bookmarks={bookmarks}
            onNavigate={navigate}
            onAdd={(bookmark) => void handleBookmarkAdd(bookmark)}
            onAddFolder={(title, parentId) => void handleBookmarkAddFolder(title, parentId)}
            onUpdate={(id, updates) => void handleBookmarkUpdate(id, updates)}
            onDelete={(id) => void handleBookmarkDelete(id)}
            onToggle={() => void updateSettings({ showBookmarksBar: false })}
          />
        )}

        {findOpen && (
          <div className="find-bar">
            <Icon name="search" size={14} />
            <input
              value={findQuery}
              onChange={(event) => setFindQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  findAgain(!event.shiftKey)
                }
                if (event.key === 'Escape') closeFind()
              }}
              placeholder="Find in page"
              autoFocus
              aria-label="Find in page"
            />
            <span className="find-count">
              {findResult.matches > 0 ? `${findResult.activeMatchOrdinal} / ${findResult.matches}` : findQuery ? 'No matches' : ''}
            </span>
            <button className="icon-btn" onClick={() => findAgain(false)} title="Previous match (Shift+Enter)" aria-label="Previous match">
              <Icon name="back" size={14} />
            </button>
            <button className="icon-btn" onClick={() => findAgain(true)} title="Next match (Enter)" aria-label="Next match">
              <Icon name="forward" size={14} />
            </button>
            <button className="icon-btn" onClick={closeFind} title="Close find bar (Esc)">
              <Icon name="close" />
            </button>
          </div>
        )}

        {activeLoadError && splitActive && (
          <div className="error-banner" role="alert">
            <Icon name="alert" size={15} />
            <span>
              <strong>{describeLoadError(activeLoadError.errorDescription, activeLoadError.errorCode)}</strong>
              <span className="error-url">{hostOf(activeLoadError.url)}</span>
            </span>
            <button className="text-btn" onClick={() => retryLoadError(activeLoadError)}>
              Retry
            </button>
            <button className="icon-btn" onClick={() => setLoadError(null)} title="Dismiss">
              <Icon name="close" size={14} />
            </button>
          </div>
        )}

        <div className={`workspace ${aiOpen ? `workspace-ai-${aiPosition}` : ''}`}>
          <div className={`view-stack ${splitActive ? 'view-stack-split' : ''}`} ref={viewStackRef}>
            {splitActive && splitTabs.length > 0 ? (
              <SplitWorkspace
                tabs={splitTabs}
                activeTabId={activeId}
                orientation={splitOrientation}
                isNewTab={isNewTab}
                renderNewTab={renderNewTabFor}
                onFocus={(id) => {
                  if (id !== activeIdRef.current) void switchTab(id)
                }}
                onExpand={expandPane}
                onClosePane={closeSplitPane}
                setPaneRef={setPaneRef}
              />
            ) : activeLoadError ? (
              <div className="load-error-layer" role="alert">
                <div className="load-error-card">
                  <div className="load-error-icon" aria-hidden="true">
                    <Icon name="alert" size={26} />
                  </div>
                  <p className="load-error-eyebrow">This page couldn’t load</p>
                  <h2>{describeLoadError(activeLoadError.errorDescription, activeLoadError.errorCode)}</h2>
                  <p className="load-error-url">{activeLoadError.url || 'Unknown address'}</p>
                  <p className="load-error-detail">
                    Check your connection, the address, or your security settings and try again.
                  </p>
                  <div className="load-error-actions">
                    <button className="primary-btn" onClick={() => retryLoadError(activeLoadError)}>
                      <Icon name="reload" size={14} /> Try again
                    </button>
                    <button
                      className="secondary-btn"
                      onClick={() => {
                        setLoadError(null)
                        void window.electronAPI.tab.close(activeLoadError.tabId).catch(() => undefined)
                      }}
                    >
                      Close tab
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <>
                {activeTab && isNewTab(activeTab.url) && (
                  <div className="ntp-layer">
                    <NewTabPage
                      onSubmit={navigate}
                      onNavigate={navigate}
                      topSites={topSites}
                      recentlyClosed={closedTabs}
                      searchEngineName={activeEngine.name}
                      isPrivate={isPrivate}
                    />
                  </div>
                )}
                {!activeTab && (
                  <div className="empty-workspace">
                    <p>No tabs are open.</p>
                    <button className="primary-btn" onClick={() => void createTab()}>
                      <Icon name="plus" size={15} /> New tab
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          {aiOpen && (
            <div
              className={`ai-resizer ai-resizer-${aiPosition}`}
              onPointerDown={beginResize}
              onDoubleClick={resetAiSize}
              onKeyDown={(event) => {
                const isVertical = aiPosition === 'left' || aiPosition === 'right'
                if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
                  event.preventDefault()
                  nudgeAiSize(-16)
                } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                  event.preventDefault()
                  nudgeAiSize(16)
                } else if (event.key === 'Home') {
                  event.preventDefault()
                  resetAiSize()
                } else if (!isVertical && (event.key === 'Enter' || event.key === ' ')) {
                  event.preventDefault()
                  resetAiSize()
                }
              }}
              role="separator"
              tabIndex={0}
              title="Drag to resize · double-click to reset"
              aria-label="Resize AI sidebar"
              aria-orientation={aiPosition === 'left' || aiPosition === 'right' ? 'vertical' : 'horizontal'}
            />
          )}

          <ChatSidebar
            isOpen={aiOpen}
            onClose={toggleAi}
            activeTab={activeTab}
            isPrivate={isPrivate}
            width={aiWidth}
            height={aiHeight}
            position={aiPosition}
            onPositionChange={setAiPosition}
            onDetach={() => {
              setPreDetachPosition(aiPosition)
              void window.electronAPI.ai
                .detachSidebar()
                .then(() => {
                  setAiOpen(false)
                  void window.electronAPI.settings.set({ aiSidebarOpen: false }).catch(() => undefined)
                  notify('Ariadne opened in a separate window', 'success')
                })
                .catch((error) => notify(`Could not detach the sidebar: ${errorMessage(error)}`, 'error'))
            }}
            onOpenTab={(id) => {
              setContextOpen(false)
              void switchTab(id)
            }}
            onOpenContext={() => setContextOpen(true)}
            onOpenSettings={() => openSettings('ai')}
            notify={notify}
          />

          <ContextPicker
            isOpen={contextOpen}
            onClose={() => setContextOpen(false)}
            activeTabId={activeTab?.id}
            getActiveSelection={getActiveSelection}
            onOpenTab={(tabId) => {
              setContextOpen(false)
              void switchTab(tabId)
            }}
          />
        </div>

        <footer className="status-bar">
          <span className={`status-indicator ${activeTab?.loading ? 'loading' : ''}`} />
          <span className="status-url">{activeTab ? (isNewTab(activeTab.url) ? 'New tab' : activeTab.url) : 'Ready'}</span>
          <span className="status-spacer" />
          {splitActive && (
            <span className="status-meta split-status">
              <Icon name="split" size={11} /> {splitTabs.length} panes
            </span>
          )}
          {activeAccount && (
            <span className="status-meta account-status" title={`Google profile: ${activeAccount.email}`}>
              <Icon name="user" size={11} /> {activeAccount.email.split('@')[0]}
            </span>
          )}
          {activeTab?.crashed && <span className="status-warning">Page crashed — reload to recover</span>}
          {activeTab && (activeTab.zoomFactor || 1) !== 1 && (
            <span className="status-meta">{Math.round((activeTab.zoomFactor || 1) * 100)}%</span>
          )}
          {isPrivate && (
            <span className="status-meta private">
              <Icon name="lock" size={11} /> Private
            </span>
          )}
          {activeDownloadCount > 0 && (
            <button className="status-meta status-button" onClick={() => setDownloadsOpen(true)}>
              <Icon name="download" size={11} /> {activeDownloadCount} downloading
            </button>
          )}
          {memoryStats && (
            <span className={`status-meta memory ${memoryStats.totalMB > memoryStats.budgetMB * 0.9 ? 'warn' : ''}`}>
              <Icon name="shield" size={11} /> {memoryStats.totalMB} MB
            </span>
          )}
          <span className="status-meta">{activeEngine.name}</span>
        </footer>
      </div>

      {downloadsOpen && (
        <DownloadsPanel
          isOpen={downloadsOpen}
          onClose={() => setDownloadsOpen(false)}
          downloads={downloads}
          onPause={(id) => handleDownloadAction('pause', id)}
          onResume={(id) => handleDownloadAction('resume', id)}
          onCancel={(id) => handleDownloadAction('cancel', id)}
          onRemove={(id) => handleDownloadAction('remove', id)}
          onOpenFile={(id) => handleDownloadAction('open', id)}
          onShowInFolder={(id) => handleDownloadAction('show-in-folder', id)}
          onClearAll={clearDownloads}
          onRetry={(id) => handleDownloadAction('retry', id)}
        />
      )}

      {translateOpen && (
        <TranslatePanel
          isOpen={translateOpen}
          onClose={() => setTranslateOpen(false)}
          tab={activeTab}
          targetLanguage={settings.translateTargetLanguage}
          onTargetLanguageChange={(language) => void updateSettings({ translateTargetLanguage: language })}
          autoAction={translateAction}
          onAutoActionHandled={() => setTranslateAction(null)}
          notify={notify}
        />
      )}

      {extensionsOpen && (
        <ExtensionsMenu
          isOpen={extensionsOpen}
          extensions={extensions}
          onClose={() => setExtensionsOpen(false)}
          onManage={() => openSettings('extensions')}
          notify={notify}
        />
      )}

      {historyOpen && (
        <HistoryPage
          isOpen={historyOpen}
          onClose={() => {
            setHistoryOpen(false)
            void refreshHistory()
          }}
          onNavigate={(url) => {
            setHistoryOpen(false)
            navigate(url)
          }}
          onDeleteEntry={(id) => {
            void window.electronAPI.history.remove(id).then(() => refreshHistory())
          }}
          onClearHistory={(options) => {
            void window.electronAPI.history.clear(options).then(() => refreshHistory())
          }}
        />
      )}

      {settingsOpen && (
        <SettingsPage
          isOpen={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          initialSection={settingsSection}
          settings={settings}
          searchEngines={searchEngines}
          appInfo={appInfo}
          onSave={updateSettings}
          onClearData={clearBrowsingData}
          onOpenAI={() => {
            setSettingsOpen(false)
            setAiOpen(true)
          }}
          onOpenWorkspace={(page) => {
            setSettingsOpen(false)
            openInternal(page)
          }}
        />
      )}

      {workspaceMounted && (
        <StudioWorkspace
          open={internalRoute !== null}
          page={internalRoute?.page ?? 'ai'}
          sessionId={internalRoute?.sessionId}
          live={internalRoute?.live}
          activeTab={activeTab}
          tabs={tabs}
          isPrivate={isPrivate}
          onClose={closeInternal}
          onPageChange={changeInternalPage}
          onOpenTab={(id) => {
            closeInternal()
            void switchTab(id)
          }}
          onOpenContext={() => setContextOpen(true)}
          onOpenSettings={() => {
            closeInternal()
            openSettings('ai')
          }}
          notify={notify}
        />
      )}

      {permission && (
        <div className="permission-popover" role="dialog" aria-modal="false" aria-label="Permission request">
          <div className="permission-head">
            <Icon name="shield" size={16} />
            <strong>Permission request</strong>
          </div>
          <p>
            <span className="permission-origin">{permission.origin}</span> wants to use{' '}
            <strong>{permission.permission.replace(/-/g, ' ')}</strong>.
          </p>
          <label className="permission-remember">
            <input type="checkbox" id="remember-permission" /> Remember this decision for this site
          </label>
          <div className="permission-actions">
            <button
              className="text-btn"
              onClick={() => void respondPermission('deny', Boolean((document.getElementById('remember-permission') as HTMLInputElement | null)?.checked))}
            >
              Block
            </button>
            <button
              className="primary-btn small"
              onClick={() => void respondPermission('grant', Boolean((document.getElementById('remember-permission') as HTMLInputElement | null)?.checked))}
            >
              Allow
            </button>
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast toast-${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  )
}

/**
 * Standalone window created by the AI sidebar's detach button. It shares the
 * preload API with the browser window and resolves tab/context operations
 * against the window that opened it, so page context and cross-tab search keep
 * working while the panel lives in its own OS window.
 */
function DetachedAiWindow() {
  const [settings, setSettings] = useState<AppSettingsDTO>(DEFAULT_SETTINGS)
  const [activeTab, setActiveTab] = useState<TabDTO | null>(null)
  const [isPrivate, setIsPrivate] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [toast, setToast] = useState<{ text: string; kind: 'info' | 'error' | 'success' | 'warning' } | null>(null)

  const notify = useCallback((text: string, kind: 'info' | 'error' | 'success' | 'warning' = 'info') => {
    setToast({ text, kind })
  }, [])

  useAppearance(settings)

  useEffect(() => {
    document.title = 'Ask Ariadne — Ariadne'
    void (async () => {
      try {
        const [config, detachedContext] = await Promise.all([
          window.electronAPI.settings.get(),
          window.electronAPI.ai.getDetachedContext(),
        ])
        const { searchEngines: _engines, ...rest } = config
        setSettings({ ...DEFAULT_SETTINGS, ...rest })
        setActiveTab(detachedContext.tab)
        setIsPrivate(detachedContext.isPrivate)
      } catch (error) {
        notify(`Could not load the AI window: ${errorMessage(error)}`, 'error')
      }
    })()

    const unsubscribeContext = window.electronAPI.on('ai:detached-context', (next: { tab: TabDTO | null; isPrivate: boolean }) => {
      setActiveTab(next.tab)
      setIsPrivate(next.isPrivate)
    })
    const unsubscribeSettings = window.electronAPI.on('settings-updated', (next: AppSettingsDTO) => {
      const { searchEngines: _engines, ...rest } = next as AppSettingsDTO & { searchEngines?: unknown }
      setSettings({ ...DEFAULT_SETTINGS, ...rest })
    })
    return () => {
      unsubscribeContext()
      unsubscribeSettings()
    }
  }, [notify])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const getActiveSelection = useCallback(async (): Promise<string | undefined> => {
    try {
      const text = await window.electronAPI.tab.getSelection()
      return typeof text === 'string' && text.trim() ? text.trim() : undefined
    } catch {
      return undefined
    }
  }, [])

  const openTab = useCallback((tabId: string) => {
    setContextOpen(false)
    void window.electronAPI.ai.openDetachedTab(tabId).catch(() => undefined)
  }, [])

  return (
    <div className="app detached-ai-app">
      <ChatSidebar
        isOpen
        onClose={() => {
          // Closing the detached window docks the assistant back into the
          // browser window instead of leaving it hidden and unreachable.
          void window.electronAPI.ai.reattachSidebar().catch(() => window.close())
        }}
        activeTab={activeTab}
        isPrivate={isPrivate}
        width={AI_DEFAULT_WIDTH}
        height={AI_DEFAULT_HEIGHT}
        position="right"
        onPositionChange={() => undefined}
        onDetach={() => {
          void window.electronAPI.ai.reattachSidebar().catch(() => window.close())
        }}
        windowed
        onOpenTab={openTab}
        onOpenContext={() => setContextOpen(true)}
        onOpenSettings={() => {
          void window.electronAPI.ai.openDetachedSettings().catch(() => undefined)
        }}
        notify={notify}
      />

      <ContextPicker
        isOpen={contextOpen}
        onClose={() => setContextOpen(false)}
        activeTabId={activeTab?.id}
        getActiveSelection={getActiveSelection}
        onOpenTab={openTab}
      />

      {toast && (
        <div className={`toast toast-${toast.kind}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  )
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('Ariadne UI crashed', error, info)
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div className="boot-screen">
          <div className="boot-card" role="alert">
            <h1>Ariadne hit an error</h1>
            <p>The interface could not start. This is a bug, not something you did.</p>
            <pre className="boot-error">{this.state.error.message}</pre>
            <button className="primary-btn" onClick={() => window.location.reload()}>
              Reload interface
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

const isDetachedAiWindow = new URLSearchParams(window.location.search).get('aiWindow') === '1'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootErrorBoundary>{isDetachedAiWindow ? <DetachedAiWindow /> : <App />}</RootErrorBoundary>
  </React.StrictMode>
)
