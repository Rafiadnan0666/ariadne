export type { AgentPermissions } from '../shared/agent'
export type {
  CitationStyle,
  InternalPage,
  ReferenceType,
  ResearchFinding,
  ResearchPaper,
  ResearchPaperSection,
  ResearchSession,
  ResearchSource,
  ResearchState,
} from '../shared/research'

export interface PersonalityNoteDTO {
  name: string
  content: string
  updatedAt: number
  size: number
}

export interface TabDTO {
  id: string
  url: string
  title: string
  active: boolean
  isPrivate?: boolean
  pinned?: boolean
  muted?: boolean
  loading?: boolean
  favicon?: string
  zoomFactor?: number
  canGoBack?: boolean
  canGoForward?: boolean
  crashed?: boolean
  audioPlaying?: boolean
}

export interface DownloadDTO {
  id: string
  url: string
  filename: string
  totalBytes: number
  receivedBytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  startTime: number
  endTime?: number
  mimeType?: string
  filePath?: string
  canResume: boolean
  paused?: boolean
  isDangerous?: boolean
  isPrivate?: boolean
  scanResult?: 'clean' | 'malicious' | 'suspicious' | 'error'
}

export interface BookmarkDTO {
  id: string
  title: string
  url: string
  folderId?: string
  parentId?: string
  isFolder: boolean
  dateAdded: number
  dateModified?: number
}

export interface HistoryEntryDTO {
  id: number
  url: string
  title: string
  visitedAt: number
}

export interface AppSettingsDTO {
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
  dnsProvider:
    | 'google'
    | 'cloudflare'
    | 'quad9'
    | 'nextdns'
    | 'mullvad'
    | 'control-d'
    | 'adguard'
    | 'adguard-family'
    | 'quad9-unfiltered'
    | 'system'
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
  customSearchEngines: SearchEngineDTO[]
  translateTargetLanguage: string
  ragMode: 'off' | 'active' | 'all'
  aiSidebarOpen: boolean
  tabStripPosition: TabStripPosition
  agentPermissions: import('../shared/agent').AgentPermissions
}

export type TabStripPosition = 'left' | 'right' | 'top' | 'bottom'

export interface ViewLayoutEntryDTO {
  tabId: string
  bounds: { x: number; y: number; width: number; height: number }
}

export interface WindowSummaryDTO {
  id: number
  isPrivate: boolean
  tabCount: number
  title: string
  url: string
}

export interface InstalledExtensionDTO {
  id: string
  name: string
  version: string
  path: string
  enabled: boolean
  icon?: string
  error?: string
  description?: string
  popup?: string
  optionsPage?: string
}

export interface GoogleIdentityDTO {
  email: string
  name: string
}

export interface AccountProfileDTO {
  email: string
  name: string
  settings: Partial<AppSettingsDTO>
  updatedAt: number
}

export interface AccountsStateDTO {
  autoApply: boolean
  activeEmail: string | null
  profiles: AccountProfileDTO[]
  detected: GoogleIdentityDTO[]
  lastCheckedAt: number | null
}

export interface SearchEngineDTO {
  id: string
  name: string
  url: string
  keyword: string
}

export interface ModelInfoDTO {
  id: string
  name: string
  provider: string
  capabilities: {
    contextWindow: number
    supportsVision: boolean
    supportsTools: boolean
    supportsStreaming: boolean
    maxOutputTokens?: number
  }
}

export interface ProviderConfigDTO {
  id: string
  name: string
  type: string
  baseUrl?: string
  enabled: boolean
  models: ModelInfoDTO[]
  defaultModel?: string
}

export interface AppInfoDTO {
  appName: string
  appVersion: string
  electron: string
  chrome: string
  node: string
  v8: string
  platform: string
  arch: string
}

export interface StreamChunkDTO {
  choices?: Array<{ delta?: { content?: string }; finishReason?: string }>
  usage?: unknown
}

export interface RagSourceDTO {
  tabId: string
  url: string
  title: string
}

export interface RagContextDTO {
  text: string
  sources: RagSourceDTO[]
  chunks: number
}

export interface AddressSuggestion {
  kind: 'search' | 'url' | 'history' | 'bookmark' | 'tab'
  label: string
  detail?: string
  value: string
  tabId?: string
}
