import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AccountsStateDTO,
  AppInfoDTO,
  AppSettingsDTO,
  InstalledExtensionDTO,
  InternalPage,
  SearchEngineDTO,
} from '../types'
import { DEFAULT_AGENT_PERMISSIONS, type AgentPermissionFlag } from '../../shared/agent'
import { Icon, type IconName } from './Icon'
import { Logo } from './Logo'

export type SettingsSection =
  | 'general'
  | 'appearance'
  | 'search'
  | 'privacy'
  | 'security'
  | 'extensions'
  | 'account'
  | 'shortcuts'
  | 'ai'
  | 'agent'
  | 'about'

interface SettingsPageProps {
  isOpen: boolean
  onClose: () => void
  initialSection: SettingsSection
  settings: AppSettingsDTO
  searchEngines: SearchEngineDTO[]
  appInfo: AppInfoDTO | null
  onSave: (patch: Partial<AppSettingsDTO>) => Promise<boolean>
  onClearData: (options: { history?: boolean; cookies?: boolean; cache?: boolean; permissions?: boolean }) => Promise<boolean>
  onOpenAI: () => void
  onOpenWorkspace: (page: InternalPage) => void
}

const SECTIONS: Array<{ id: SettingsSection; label: string; icon: IconName }> = [
  { id: 'general', label: 'General', icon: 'settings' },
  { id: 'appearance', label: 'Appearance', icon: 'panel' },
  { id: 'search', label: 'Search', icon: 'search' },
  { id: 'privacy', label: 'Privacy', icon: 'shield' },
  { id: 'security', label: 'Security', icon: 'lock' },
  { id: 'extensions', label: 'Extensions', icon: 'puzzle' },
  { id: 'account', label: 'Account', icon: 'user' },
  { id: 'shortcuts', label: 'Shortcuts', icon: 'copy' },
  { id: 'ai', label: 'AI', icon: 'sparkle' },
  { id: 'agent', label: 'Agent', icon: 'bot' },
  { id: 'about', label: 'About', icon: 'globe' },
]

const SHORTCUTS: Array<[string, string]> = [
  ['New tab', 'Ctrl+T'],
  ['New window', 'Ctrl+N'],
  ['New private window', 'Ctrl+Shift+N'],
  ['Close tab', 'Ctrl+W'],
  ['Reopen closed tab', 'Ctrl+Shift+T'],
  ['Next tab', 'Ctrl+Tab'],
  ['Previous tab', 'Ctrl+Shift+Tab'],
  ['Split view', 'Ctrl+Shift+S'],
  ['Flip split layout', 'Ctrl+Shift+L'],
  ['Detach tab to new window', 'Ctrl+Shift+M'],
  ['Focus address bar', 'Ctrl+L'],
  ['Find in page', 'Ctrl+F'],
  ['Find next / previous', 'F3 / Shift+F3'],
  ['Reload', 'Ctrl+R'],
  ['Force reload', 'Ctrl+Shift+R'],
  ['Stop loading', 'Esc'],
  ['Back / forward', 'Alt+Left / Alt+Right'],
  ['Home', 'Alt+Home'],
  ['History', 'Ctrl+H'],
  ['Downloads', 'Ctrl+J'],
  ['Bookmarks bar', 'Ctrl+Shift+B'],
  ['AI sidebar', 'Ctrl+Shift+A'],
  ['Zoom in / out / reset', 'Ctrl+= / Ctrl+- / Ctrl+0'],
  ['Full screen', 'F11'],
  ['Print', 'Ctrl+P'],
  ['View source', 'Ctrl+U'],
  ['Developer tools', 'F12'],
]

const ACCENTS = ['#7aa2f7', '#8fbf8f', '#d7a86e', '#c98bb9', '#7ec8c8', '#b8b8c8']

const AGENT_CAPABILITIES: Array<{ key: AgentPermissionFlag; label: string; hint: string }> = [
  { key: 'allowNavigate', label: 'Navigate tabs', hint: 'Go to URLs and follow links.' },
  { key: 'allowOpenTabs', label: 'Open research tabs', hint: 'Open several real browser tabs in parallel.' },
  { key: 'allowSearch', label: 'Search the web', hint: 'Run search queries in a tab.' },
  { key: 'allowClick', label: 'Click elements', hint: 'Press buttons and page controls.' },
  { key: 'allowType', label: 'Type into fields', hint: 'Fill text inputs and textareas. Login fields stay blocked.' },
  { key: 'allowSelect', label: 'Use dropdowns', hint: 'Choose options in select menus.' },
  { key: 'allowCheck', label: 'Check boxes', hint: 'Set checkboxes, radio buttons and multi-selects.' },
  { key: 'allowSubmit', label: 'Submit forms', hint: 'Press submit controls. Off by default.' },
  { key: 'allowUpload', label: 'Upload files', hint: 'Attach files to file inputs. Off by default.' },
  { key: 'allowWorkspace', label: 'Edit research workspace', hint: 'Write summaries, findings, sources and papers.' },
]

export const SettingsPage: React.FC<SettingsPageProps> = ({
  isOpen,
  onClose,
  initialSection,
  settings,
  searchEngines,
  appInfo,
  onSave,
  onClearData,
  onOpenAI,
  onOpenWorkspace,
}) => {
  const [section, setSection] = useState<SettingsSection>(initialSection)
  const [draft, setDraft] = useState<AppSettingsDTO>(settings)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<{ kind: 'info' | 'error' | 'success' | 'warning'; text: string } | null>(null)
  const [clearOptions, setClearOptions] = useState({ history: true, cookies: false, cache: true, permissions: false })
  const previousSettings = useRef(settings)
  const [extensions, setExtensions] = useState<InstalledExtensionDTO[]>([])
  const [accounts, setAccounts] = useState<AccountsStateDTO | null>(null)
  const [extensionBusy, setExtensionBusy] = useState<string | null>(null)
  const [cwsQuery, setCwsQuery] = useState('')
  const [cwsResults, setCwsResults] = useState<Array<{ id: string; name: string; description: string; icon: string; rating: number; userCount: number; category: string }>>([])
  const [cwsSearching, setCwsSearching] = useState(false)
  const [cwsInstalling, setCwsInstalling] = useState<string | null>(null)
  const [cwsError, setCwsError] = useState<string | null>(null)

  const doCwsSearch = useCallback(async () => {
    if (!cwsQuery.trim() || cwsSearching) return
    setCwsSearching(true)
    setCwsError(null)
    setCwsResults([])
    try {
      const results = await window.electronAPI.extensions.cwsSearch(cwsQuery.trim())
      setCwsResults(results)
    } catch (error) {
      setCwsError(error instanceof Error ? error.message : String(error))
    } finally {
      setCwsSearching(false)
    }
  }, [cwsQuery, cwsSearching])

  const doCwsInstall = useCallback(async (extensionId: string, extensionName: string) => {
    setCwsInstalling(extensionId)
    setStatus(null)
    try {
      const result = await window.electronAPI.extensions.cwsInstall(extensionId)
      if (result.success) {
        setStatus({ kind: 'success', text: `${extensionName} installed from Chrome Web Store.` })
        await refreshExtensions()
      } else {
        setStatus({ kind: 'error', text: result.error || 'Installation failed.' })
      }
    } catch (error) {
      setStatus({ kind: 'error', text: String(error) })
    } finally {
      setCwsInstalling(null)
    }
  }, [])
  const [manualEmail, setManualEmail] = useState('')
  const [manualName, setManualName] = useState('')
  const [languages, setLanguages] = useState<Array<{ code: string; name: string }>>([])
  const [engineName, setEngineName] = useState('')
  const [engineUrl, setEngineUrl] = useState('https://example.com/search?q=%s')
  const [engineKeyword, setEngineKeyword] = useState('')
  const [dnsTest, setDnsTest] = useState<{
    ok: boolean
    millis: number
    addresses?: string[]
    provider: string
    error?: string
  } | null>(null)
  const [dnsTesting, setDnsTesting] = useState(false)
  const [threatStatus, setThreatStatus] = useState<{
    feeds: number
    urls: number
    hosts: number
    updatedAt: number | null
    lastError?: string
  } | null>(null)
  const [threatBusy, setThreatBusy] = useState(false)

  const refreshThreatStatus = useCallback(async () => {
    try {
      setThreatStatus(await window.electronAPI.security.getStatus())
    } catch {
      setThreatStatus(null)
    }
  }, [])

  const testDns = useCallback(async () => {
    setDnsTesting(true)
    try {
      setDnsTest(await window.electronAPI.security.testDns())
    } catch (error) {
      setDnsTest({
        ok: false,
        millis: 0,
        provider: draft.dnsProvider,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setDnsTesting(false)
    }
  }, [draft.dnsProvider])

  const refreshThreats = useCallback(async () => {
    setThreatBusy(true)
    try {
      const result = await window.electronAPI.security.updateThreats()
      if (result.success) {
        setThreatStatus({
          feeds: result.feeds || 0,
          urls: result.urls || 0,
          hosts: result.hosts || 0,
          updatedAt: Date.now(),
        })
        setStatus({ kind: 'success', text: 'Threat feeds updated.' })
      } else {
        setStatus({ kind: 'error', text: result.error || 'Threat feeds could not be updated.' })
      }
    } catch (error) {
      setStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setThreatBusy(false)
    }
  }, [])

  const refreshExtensions = useCallback(async () => {
    try {
      setExtensions(await window.electronAPI.extensions.list())
    } catch (error) {
      setStatus({ kind: 'error', text: `Could not list extensions: ${String(error)}` })
    }
  }, [])

  const refreshAccounts = useCallback(async () => {
    try {
      setAccounts(await window.electronAPI.accounts.getState())
    } catch (error) {
      setStatus({ kind: 'error', text: `Could not read account profiles: ${String(error)}` })
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return
    if (section === 'extensions') void refreshExtensions()
    if (section === 'account') void refreshAccounts()
    if (section === 'security') void refreshThreatStatus()
    if ((section === 'general' || section === 'security') && languages.length === 0) {
      void window.electronAPI.translate
        .languages()
        .then(setLanguages)
        .catch(() => undefined)
    }
  }, [isOpen, section, refreshExtensions, refreshAccounts, refreshThreatStatus, languages.length])

  useEffect(() => {
    if (!isOpen) return
    const offExtensions = window.electronAPI.on('extensions-updated', (list: InstalledExtensionDTO[]) =>
      setExtensions(list)
    )
    const offAccounts = window.electronAPI.on('accounts-updated', (state: AccountsStateDTO) =>
      setAccounts(state)
    )
    return () => {
      offExtensions()
      offAccounts()
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    setSection(initialSection)
    setDraft(settings)
    setStatus(null)
    // `settings` is intentionally omitted: reopening or jumping to a section
    // should reset the form, but background settings updates must not discard
    // unsaved edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, initialSection])

  // Keep a clean form in sync when settings change elsewhere (for example the
  // AI sidebar toggle) without overwriting edits the user is still making.
  useEffect(() => {
    const previous = previousSettings.current
    previousSettings.current = settings
    if (!isOpen) return
    setDraft((current) => (JSON.stringify(current) === JSON.stringify(previous) ? settings : current))
  }, [settings, isOpen])

  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(settings), [draft, settings])
  const permissions = draft.agentPermissions || DEFAULT_AGENT_PERMISSIONS
  const patchPermissions = (updates: Partial<typeof DEFAULT_AGENT_PERMISSIONS>) =>
    setDraft((current) => ({
      ...current,
      agentPermissions: { ...(current.agentPermissions || DEFAULT_AGENT_PERMISSIONS), ...updates },
    }))
  const availableEngines = useMemo<SearchEngineDTO[]>(() => {
    const customIds = new Set(draft.customSearchEngines.map((engine) => engine.id))
    const current = searchEngines.filter(
      (engine) => !engine.id.startsWith('custom-') || customIds.has(engine.id)
    )
    const known = new Set(current.map((engine) => engine.id))
    return [...current, ...draft.customSearchEngines.filter((engine) => !known.has(engine.id))]
  }, [searchEngines, draft.customSearchEngines])

  if (!isOpen) return null

  const patch = (updates: Partial<AppSettingsDTO>) => setDraft((current) => ({ ...current, ...updates }))

  const save = async () => {
    setSaving(true)
    setStatus(null)
    try {
      const ok = await onSave(draft)
      setStatus(
        ok
          ? { kind: 'success', text: 'Settings saved. Changes that can apply immediately are already active.' }
          : { kind: 'error', text: 'Settings could not be saved. Check the notification for details.' }
      )
    } catch (error) {
      setStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(false)
    }
  }

  const clearData = async () => {
    if (!window.confirm('Clear the selected browsing data for this window?')) return
    setSaving(true)
    setStatus(null)
    try {
      const ok = await onClearData(clearOptions)
      setStatus(
        ok
          ? { kind: 'success', text: 'Selected data cleared.' }
          : { kind: 'error', text: 'Could not clear the selected data. Check the notification for details.' }
      )
    } catch (error) {
      setStatus({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setSaving(false)
    }
  }

  const addCustomEngine = () => {
    const name = engineName.trim()
    const url = engineUrl.trim()
    if (!name) {
      setStatus({ kind: 'error', text: 'Give the search engine a name.' })
      return
    }
    if (!/^https?:\/\//i.test(url) || !url.includes('%s')) {
      setStatus({ kind: 'error', text: 'The search URL must start with http:// or https:// and contain %s for the query.' })
      return
    }
    let id = `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || Date.now().toString(36)}`
    const existing = new Set(draft.customSearchEngines.map((engine) => engine.id))
    while (existing.has(id)) id = `${id}-2`
    const keyword =
      engineKeyword.trim().toLowerCase().replace(/\s+/g, '').slice(0, 12) || name.slice(0, 2).toLowerCase()
    patch({
      customSearchEngines: [...draft.customSearchEngines, { id, name: name.slice(0, 40), url, keyword }],
    })
    setEngineName('')
    setEngineUrl('https://example.com/search?q=%s')
    setEngineKeyword('')
    setStatus({ kind: 'info', text: `“${name}” added. Press Save changes to activate it.` })
  }

  const removeCustomEngine = (id: string) => {
    patch({
      customSearchEngines: draft.customSearchEngines.filter((engine) => engine.id !== id),
      defaultSearchEngine: draft.defaultSearchEngine === id ? 'google' : draft.defaultSearchEngine,
    })
  }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="settings-dialog" onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label="Settings">
        <header className="dialog-header">
          <div>
            <h2>Settings</h2>
            <p>Changes are stored in your local profile.</p>
          </div>
          <div className="dialog-header-actions">
            {dirty && <span className="dirty-dot" title="Unsaved changes" />}
            <button className="primary-btn small" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save changes'}
            </button>
            <button className="icon-btn" onClick={onClose} title="Close settings">
              <Icon name="close" />
            </button>
          </div>
        </header>

        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            {SECTIONS.map((item) => (
              <button
                key={item.id}
                className={`settings-nav-item ${section === item.id ? 'active' : ''}`}
                onClick={() => setSection(item.id)}
              >
                <Icon name={item.icon} size={15} />
                {item.label}
              </button>
            ))}
          </nav>

          <div className="settings-content">
            {status && <div className={`settings-status ${status.kind}`}>{status.text}</div>}

            {section === 'general' && (
              <section className="settings-section">
                <h3>Startup and navigation</h3>
                <label className="field">
                  <span>Homepage</span>
                  <input
                    value={draft.homePage}
                    onChange={(event) => patch({ homePage: event.target.value })}
                    placeholder="about:blank"
                  />
                  <small>Use about:blank for a new-tab page, or an https:// address.</small>
                </label>
                <label className="field">
                  <span>Default search engine</span>
                  <select
                    value={draft.defaultSearchEngine}
                    onChange={(event) => patch({ defaultSearchEngine: event.target.value })}
                  >
                    {availableEngines.map((engine) => (
                      <option key={engine.id} value={engine.id}>
                        {engine.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="toggle-row">
                  <span>
                    <strong>Show bookmarks bar</strong>
                    <small>Keep saved pages one click away under the toolbar.</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.showBookmarksBar}
                    onChange={(event) => patch({ showBookmarksBar: event.target.checked })}
                  />
                </label>
                <label className="toggle-row">
                  <span>
                    <strong>Show address suggestions</strong>
                    <small>Match history, bookmarks and open tabs while typing.</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.searchSuggestions}
                    onChange={(event) => patch({ searchSuggestions: event.target.checked })}
                  />
                </label>
                <label className="field">
                  <span>Translation target language</span>
                  <select
                    value={draft.translateTargetLanguage}
                    onChange={(event) => patch({ translateTargetLanguage: event.target.value })}
                  >
                    {languages.map((language) => (
                      <option key={language.code} value={language.code}>
                        {language.name}
                      </option>
                    ))}
                  </select>
                  <small>Whole-page and selected-text translation use this language by default.</small>
                </label>
              </section>
            )}

            {section === 'appearance' && (
              <section className="settings-section">
                <h3>Appearance</h3>
                <div className="field">
                  <span>Theme</span>
                  <div className="theme-options">
                    {(['dark', 'light', 'system'] as const).map((theme) => (
                      <button
                        key={theme}
                        className={`theme-card ${draft.theme === theme ? 'active' : ''}`}
                        onClick={() => patch({ theme })}
                      >
                        <span className={`theme-swatch ${theme}`} />
                        <span>{theme === 'system' ? 'Follow system' : theme[0].toUpperCase() + theme.slice(1)}</span>
                        {draft.theme === theme && <Icon name="check" size={14} />}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <span>Accent color</span>
                  <div className="accent-options">
                    {ACCENTS.map((color) => (
                      <button
                        key={color}
                        className={`accent-swatch ${draft.accentColor.toLowerCase() === color ? 'active' : ''}`}
                        style={{ background: color }}
                        title={color}
                        onClick={() => patch({ accentColor: color })}
                      />
                    ))}
                    <input
                      type="color"
                      value={draft.accentColor}
                      onChange={(event) => patch({ accentColor: event.target.value })}
                      title="Custom accent color"
                    />
                  </div>
                </div>
                <label className="field">
                  <span>Interface density</span>
                  <select
                    value={draft.density}
                    onChange={(event) => patch({ density: event.target.value as AppSettingsDTO['density'] })}
                  >
                    <option value="compact">Compact</option>
                    <option value="normal">Normal</option>
                    <option value="comfortable">Comfortable</option>
                  </select>
                </label>
                <div className="field">
                  <span>Tab sidebar position</span>
                  <div className="dock-options">
                    {(['left', 'right', 'top', 'bottom'] as const).map((position) => (
                      <button
                        key={position}
                        className={`dock-option ${draft.tabStripPosition === position ? 'active' : ''}`}
                        onClick={() => patch({ tabStripPosition: position })}
                      >
                        <span className={`dock-preview dock-preview-${position}`} aria-hidden="true" />
                        {position[0].toUpperCase() + position.slice(1)}
                      </button>
                    ))}
                  </div>
                  <small>You can also change this from the tab sidebar itself.</small>
                </div>
                <p className="settings-note">
                  Ariadne is designed dark-first. The accent color is used for focus rings, active tabs and AI affordances only.
                </p>
              </section>
            )}

            {section === 'search' && (
              <section className="settings-section">
                <h3>Default search engine</h3>
                <p className="settings-note">
                  The address bar treats input without a host as a search. Choose which engine receives it.
                </p>
                <div className="engine-list">
                  {availableEngines.map((engine) => {
                    const isCustom = draft.customSearchEngines.some((custom) => custom.id === engine.id)
                    return (
                      <label key={engine.id} className={`engine-row ${draft.defaultSearchEngine === engine.id ? 'active' : ''}`}>
                        <input
                          type="radio"
                          name="default-engine"
                          checked={draft.defaultSearchEngine === engine.id}
                          onChange={() => patch({ defaultSearchEngine: engine.id })}
                        />
                        <span className="engine-copy">
                          <strong>{engine.name}</strong>
                          <span>{engine.url.replace('%s', '…')}</span>
                        </span>
                        <span className="engine-keyword">{engine.keyword}</span>
                        {isCustom && (
                          <button
                            className="icon-btn"
                            title={`Remove ${engine.name}`}
                            onClick={(event) => {
                              event.preventDefault()
                              removeCustomEngine(engine.id)
                            }}
                          >
                            <Icon name="trash" size={13} />
                          </button>
                        )}
                      </label>
                    )
                  })}
                </div>

                <div className="settings-subsection">
                  <h4>Add a custom search engine</h4>
                  <p className="settings-note">
                    Use <code>%s</code> where the encoded query should go. Custom engines are saved locally and become
                    available in the address bar immediately after saving.
                  </p>
                  <div className="engine-editor">
                    <label className="field">
                      <span>Name</span>
                      <input
                        value={engineName}
                        onChange={(event) => setEngineName(event.target.value)}
                        placeholder="Startpage"
                      />
                    </label>
                    <label className="field">
                      <span>Search URL</span>
                      <input
                        value={engineUrl}
                        onChange={(event) => setEngineUrl(event.target.value)}
                        placeholder="https://www.startpage.com/sp/search?query=%s"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span>Keyword (optional)</span>
                      <input
                        value={engineKeyword}
                        onChange={(event) => setEngineKeyword(event.target.value)}
                        placeholder="sp"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                  <button className="secondary-btn small" onClick={addCustomEngine}>
                    <Icon name="plus" size={13} /> Add search engine
                  </button>
                </div>
              </section>
            )}

            {section === 'privacy' && (
              <section className="settings-section">
                <h3>Privacy and security</h3>
                <label className="toggle-row">
                  <span>
                    <strong>Send “Do Not Track”</strong>
                    <small>Ask sites not to track this browser. Sites may ignore it.</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.doNotTrack}
                    onChange={(event) => patch({ doNotTrack: event.target.checked })}
                  />
                </label>
                <label className="toggle-row">
                  <span>
                    <strong>DNS over HTTPS (DoH)</strong>
                    <small>Encrypt DNS queries via your chosen provider. Provider changes apply as soon as you save.</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.dnsOverHttps}
                    onChange={(event) => patch({ dnsOverHttps: event.target.checked })}
                  />
                </label>
                {draft.dnsOverHttps && (
                  <label className="toggle-row">
                    <span>
                      <strong>DNS Provider</strong>
                      <small>Select the encrypted resolver used for new connections. Privacy-focused providers don't log your queries.</small>
                    </span>
                    <select
                      value={draft.dnsProvider || 'google'}
                      onChange={(event) => patch({ dnsProvider: event.target.value as 'google' | 'cloudflare' | 'quad9' | 'nextdns' | 'mullvad' | 'control-d' | 'adguard' | 'adguard-family' | 'quad9-unfiltered' | 'system' })}
                    >
                      <option value="mullvad">Mullvad (no logs, Sweden)</option>
                      <option value="nextdns">NextDNS (configurable blocking)</option>
                      <option value="control-d">Control D (privacy + blocking)</option>
                      <option value="adguard">AdGuard DNS (blocks ads/trackers)</option>
                      <option value="adguard-family">AdGuard Family (blocks adult + ads)</option>
                      <option value="cloudflare">Cloudflare (1.1.1.1)</option>
                      <option value="quad9">Quad9 (9.9.9.9, blocks malware)</option>
                      <option value="quad9-unfiltered">Quad9 Unfiltered (9.9.9.11, no blocking)</option>
                      <option value="google">Google (8.8.8.8)</option>
                      <option value="system">System DNS (no DoH)</option>
                    </select>
                  </label>
                )}
                <div className="settings-inline-action">
                  <button className="secondary-btn small" disabled={dnsTesting} onClick={() => void testDns()}>
                    {dnsTesting ? (
                      <>
                        <span className="button-spinner" /> Testing…
                      </>
                    ) : (
                      <>
                        <Icon name="reload" size={13} /> Test DNS resolver
                      </>
                    )}
                  </button>
                  {dnsTest && (
                    <span className={`inline-result ${dnsTest.ok ? 'ok' : 'error'}`}>
                      {dnsTest.ok
                        ? `${dnsTest.provider} resolved example.com in ${dnsTest.millis} ms${
                            dnsTest.addresses?.length ? ` (${dnsTest.addresses.slice(0, 2).join(', ')})` : ''
                          }`
                        : `${dnsTest.provider} failed: ${dnsTest.error || 'unknown error'}`}
                    </span>
                  )}
                </div>
                <label className="toggle-row">
                  <span>
                    <strong>Clear browsing data on exit</strong>
                    <small>History and site storage for normal windows are removed when Ariadne quits.</small>
                  </span>
                  <input
                    type="checkbox"
                    checked={draft.clearOnExit}
                    onChange={(event) => patch({ clearOnExit: event.target.checked })}
                  />
                </label>

                <div className="settings-subsection">
                  <h4>Clear browsing data now</h4>
                  <div className="check-grid">
                    {(
                      [
                        ['history', 'History'],
                        ['cookies', 'Cookies and site data'],
                        ['cache', 'Cache'],
                        ['permissions', 'Site permissions'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={clearOptions[key]}
                          onChange={(event) => setClearOptions((current) => ({ ...current, [key]: event.target.checked }))}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                  <button className="danger-btn small" disabled={saving} onClick={() => void clearData()}>
                    <Icon name="trash" size={13} /> Clear selected data
                  </button>
                  <p className="settings-note">
                    Private windows already use an isolated, in-memory profile that is discarded when the window closes.
                  </p>
                </div>
              </section>
            )}

            {section === 'security' && (
              <section className="settings-section">
                <h3>Security</h3>

                <div className="settings-subsection">
                  <h4>Safe Browsing</h4>
                  <p className="settings-note">
                    Ariadne checks every navigation against local malware and phishing feeds. Enhanced mode blocks
                    matches; standard mode warns and lets you continue.
                  </p>
                  <div className="radio-group">
                    {(['enhanced', 'standard', 'none'] as const).map((mode) => (
                      <label key={mode} className="radio-row">
                        <input
                          type="radio"
                          name="safeBrowsing"
                          checked={draft.safeBrowsing === mode}
                          onChange={() => patch({ safeBrowsing: mode })}
                        />
                        <div>
                          <strong>
                            {mode === 'enhanced' ? 'Enhanced protection' : mode === 'standard' ? 'Standard protection' : 'No protection (not recommended)'}
                          </strong>
                          <small>
                            {mode === 'enhanced'
                              ? 'Blocks known dangerous sites and downloads using local feeds and optional Google Safe Browsing.'
                              : mode === 'standard'
                              ? 'Warns about known dangerous sites using local feeds and optional Google Safe Browsing.'
                              : 'Does not protect against dangerous websites.'}
                          </small>
                        </div>
                      </label>
                    ))}
                  </div>
                  <div className="engine-editor">
                    <label className="field">
                      <span>Google Safe Browsing API key (optional)</span>
                      <input
                        type="password"
                        value={draft.safeBrowsingApiKey}
                        onChange={(event) => patch({ safeBrowsingApiKey: event.target.value })}
                        placeholder="Leave empty to use keyless public feeds"
                        spellCheck={false}
                        autoComplete="off"
                      />
                      <small>
                        A key enables Google's real-time URL lookup for top-level navigations. Keyless URLhaus and
                        OpenPhish feeds work without it.
                      </small>
                    </label>
                  </div>
                  <div className="settings-inline-action">
                    <button className="secondary-btn small" disabled={threatBusy} onClick={() => void refreshThreats()}>
                      {threatBusy ? (
                        <>
                          <span className="button-spinner" /> Updating threat feeds…
                        </>
                      ) : (
                        <>
                          <Icon name="reload" size={13} /> Update threat feeds now
                        </>
                      )}
                    </button>
                    {threatStatus && (
                      <span className={`inline-result ${threatStatus.lastError ? 'error' : 'ok'}`}>
                        {threatStatus.feeds > 0
                          ? `${threatStatus.feeds} feeds · ${threatStatus.urls.toLocaleString()} URLs · ${threatStatus.hosts.toLocaleString()} hosts${
                              threatStatus.updatedAt
                                ? ` · ${new Date(threatStatus.updatedAt).toLocaleTimeString()}`
                                : ''
                            }`
                          : threatStatus.lastError || 'No threat feeds loaded yet'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="settings-subsection">
                  <h4>Secure Connections</h4>
                  <label className="toggle-row">
                    <span>
                      <strong>Always use secure connections (HTTPS-Only)</strong>
                      <small>Upgrade all HTTP requests to HTTPS. Blocks connections that cannot be upgraded.</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.httpsOnly}
                      onChange={(event) => patch({ httpsOnly: event.target.checked })}
                    />
                  </label>
                  <label className="toggle-row">
                    <span>
                      <strong>Warn for insecure sites</strong>
                      <small>Show a warning before visiting HTTP sites (including private networks like intranet).</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.warnInsecure}
                      onChange={(event) => patch({ warnInsecure: event.target.checked })}
                    />
                  </label>
                </div>

                <div className="settings-subsection">
                  <h4>Passwords</h4>
                  <label className="toggle-row">
                    <span>
                      <strong>Warn if password was compromised in a data breach</strong>
                      <small>Checks passwords against HaveIBeenPwned using k-anonymity (only first 5 chars of SHA-1 hash sent).</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.passwordBreachCheck}
                      onChange={(event) => patch({ passwordBreachCheck: event.target.checked })}
                    />
                  </label>
                  <button
                    className="secondary-btn small"
                    onClick={async () => {
                      if (!settings.passwordBreachCheck) {
                        setStatus({ kind: 'warning', text: 'Enable password breach checking first' })
                        return
                      }
                      const password = window.prompt('Enter password to check for breaches:')
                      if (!password) return
                      try {
                        setStatus({ kind: 'info', text: 'Checking...' })
                        const result = await window.electronAPI.security.checkPassword(password)
                        if (result.breached) {
                          setStatus({ kind: 'error', text: `Password found in ${(result.count).toLocaleString()} breaches!` })
                        } else {
                          setStatus({ kind: 'success', text: 'Password not found in any breach database.' })
                        }
                      } catch (error) {
                        setStatus({ kind: 'error', text: String(error) })
                      }
                    }}
                  >
                    <Icon name="shield" size={13} /> Check password now
                  </button>
                </div>

                <div className="settings-subsection">
                  <h4>Content Blocking</h4>
                  <label className="toggle-row">
                    <span>
                      <strong>Block ads</strong>
                      <small>Blocks ad networks using EasyList (updated automatically).</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.blockAds}
                      onChange={(event) => patch({ blockAds: event.target.checked })}
                    />
                  </label>
                  <label className="toggle-row">
                    <span>
                      <strong>Block trackers</strong>
                      <small>Blocks tracking scripts using EasyPrivacy (updated automatically).</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.blockTrackers}
                      onChange={(event) => patch({ blockTrackers: event.target.checked })}
                    />
                  </label>
                  <button className="secondary-btn small" onClick={() => void window.electronAPI.security.refreshAdBlock()}>
                    <Icon name="reload" size={13} /> Update block lists now
                  </button>
                  <button className="secondary-btn small" onClick={() => void window.electronAPI.security.adblock.downloadLists()}>
                    <Icon name="download" size={13} /> Download full EasyList/EasyPrivacy
                  </button>
                </div>

                <div className="settings-subsection">
                  <h4>Ad Blocker Allowlist (per-site disable)</h4>
                  <p className="settings-note">
                    Sites added here will not have ads/trackers blocked. Useful for sites that break or to support creators.
                  </p>
                  <AdBlockAllowlist />
                </div>

                <div className="settings-subsection">
                  <h4>Downloads</h4>
                  <label className="field">
                    <span>Download folder</span>
                    <div className="inline-field">
                      <input
                        value={draft.downloadPath}
                        onChange={(event) => patch({ downloadPath: event.target.value })}
                        placeholder="System Downloads folder"
                      />
                      <button
                        className="secondary-btn small"
                        onClick={() => {
                          void window.electronAPI.app
                            .chooseFolder()
                            .then((folder) => {
                              if (folder) patch({ downloadPath: folder })
                            })
                            .catch((error) => {
                              setStatus({ kind: 'error', text: `Could not choose a folder: ${String(error)}` })
                            })
                        }}
                      >
                        <Icon name="folder" size={13} /> Browse…
                      </button>
                    </div>
                    <small>Saved downloads go to this folder. Leave empty to use the system Downloads folder.</small>
                  </label>
                  <label className="toggle-row">
                    <span>
                      <strong>Scan downloads for malware</strong>
                      <small>Runs Microsoft Defender on completed downloads when available, with extension risk checks as a fallback.</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={draft.downloadScanning}
                      onChange={(event) => patch({ downloadScanning: event.target.checked })}
                    />
                  </label>
                </div>

                <div className="settings-subsection">
                  <h4>Certificates</h4>
                  <button className="secondary-btn small" onClick={() => window.electronAPI.app.openExternal('chrome://settings/certificates')}>
                    <Icon name="shield" size={13} /> Manage certificates
                  </button>
                  <p className="settings-note">
                    Opens the Chromium certificate manager for HTTPS/SSL certificates.
                  </p>
                </div>
              </section>
            )}

            {section === 'extensions' && (
              <section className="settings-section">
                <h3>Extensions</h3>
                <p className="settings-note">
                  Install unpacked Chrome extensions or local <code>.crx</code>/<code>.zip</code> packages. Ariadne
                  loads them into its persistent browser profile and opens their popup and options pages natively.
                  You can also search and install directly from the Chrome Web Store below.
                </p>

                <div className="settings-actions">
                  <button
                    className="primary-btn small"
                    disabled={extensionBusy === 'choose'}
                    onClick={async () => {
                      setExtensionBusy('choose')
                      setStatus(null)
                      try {
                        const result = await window.electronAPI.extensions.choose()
                        if (result.canceled) return
                        if (!result.success) {
                          setStatus({ kind: 'error', text: result.error || 'The extension could not be loaded.' })
                        } else {
                          setStatus({
                            kind: 'success',
                            text: `${result.extension?.name ?? 'Extension'} loaded. Open a new tab to see it in action.`,
                          })
                        }
                        await refreshExtensions()
                      } catch (error) {
                        setStatus({ kind: 'error', text: String(error) })
                      } finally {
                        setExtensionBusy(null)
                      }
                    }}
                  >
                    <Icon name="folder" size={13} /> Load unpacked extension…
                  </button>
                  <button
                    className="secondary-btn small"
                    disabled={extensionBusy === 'package'}
                    onClick={async () => {
                      setExtensionBusy('package')
                      setStatus(null)
                      try {
                        const result = await window.electronAPI.extensions.choosePackage()
                        if (result.canceled) return
                        if (!result.success) {
                          setStatus({ kind: 'error', text: result.error || 'The package could not be installed.' })
                        } else {
                          setStatus({
                            kind: 'success',
                            text: `${result.extension?.name ?? 'Extension'} installed from package.`,
                          })
                        }
                        await refreshExtensions()
                      } catch (error) {
                        setStatus({ kind: 'error', text: String(error) })
                      } finally {
                        setExtensionBusy(null)
                      }
                    }}
                  >
                    <Icon name="download" size={13} /> Install .crx / .zip…
                  </button>
                  <button
                    className="secondary-btn small"
                    disabled={extensionBusy === 'refresh'}
                    onClick={async () => {
                      setExtensionBusy('refresh')
                      try {
                        await refreshExtensions()
                      } finally {
                        setExtensionBusy(null)
                      }
                    }}
                  >
                    <Icon name="reload" size={13} /> Refresh list
                  </button>
                </div>

                {/* Chrome Web Store Search */}
                <div className="cws-search-section">
                  <div className="cws-search-input">
                    <Icon name="search" size={16} />
                    <input
                      type="text"
                      placeholder="Search Chrome Web Store…"
                      value={cwsQuery}
                      onChange={(e) => setCwsQuery(e.target.value)}
                      onKeyDown={async (e) => {
                        if (e.key === 'Enter' && cwsQuery.trim() && !cwsSearching) {
                          await doCwsSearch()
                        }
                      }}
                    />
                    <button
                      className="secondary-btn small"
                      disabled={cwsSearching || !cwsQuery.trim()}
                      onClick={doCwsSearch}
                    >
                      {cwsSearching ? <Icon name="retry" size={13} /> : <Icon name="search" size={13} />}
                      Search
                    </button>
                  </div>

                  {cwsError && (
                    <div className="cws-error">
                      <Icon name="alert-triangle" size={14} />
                      {cwsError}
                    </div>
                  )}

                  {cwsResults.length > 0 && (
                    <div className="cws-results">
                      <h4>Chrome Web Store Results</h4>
                      <div className="cws-results-list">
                        {cwsResults.map((result) => (
                          <div key={result.id} className="cws-result-card">
                            <img src={result.icon} alt="" className="cws-result-icon" />
                            <div className="cws-result-info">
                              <div className="cws-result-header">
                                <strong>{result.name}</strong>
                                <span className="cws-rating">
                                  <Icon name="star" size={12} filled />
                                  {result.rating.toFixed(1)} ({result.userCount.toLocaleString()} users)
                                </span>
                              </div>
                              <p className="cws-result-desc">{result.description || 'No description'}</p>
                              <span className="cws-result-category">{result.category}</span>
                            </div>
                            <button
                              className="primary-btn small"
                              disabled={cwsInstalling === result.id}
                              onClick={() => doCwsInstall(result.id, result.name)}
                            >
                              {cwsInstalling === result.id ? (
                                <>
                                  <Icon name="retry" size={13} /> Installing…
                                </>
                              ) : (
                                <>
                                  <Icon name="download" size={13} /> Install
                                </>
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="extension-list">
                  {extensions.length === 0 && (
                    <div className="settings-empty">
                      <Icon name="puzzle" size={22} />
                      <p>No extensions installed yet.</p>
                      <small>Unpacked extensions persist between launches.</small>
                    </div>
                  )}
                  {extensions.map((extension) => (
                    <div key={extension.id} className={`extension-card ${extension.error ? 'has-error' : ''}`}>
                      <span className="extension-icon">
                        {extension.icon ? (
                          <img src={extension.icon} alt="" />
                        ) : (
                          <Icon name="puzzle" size={18} />
                        )}
                      </span>
                      <div className="extension-copy">
                        <strong>{extension.name}</strong>
                        <span>
                          v{extension.version} · {extension.enabled ? 'Enabled' : 'Disabled'}
                        </span>
                        {extension.description && <small className="extension-description">{extension.description}</small>}
                        <small title={extension.path}>{extension.path}</small>
                        {extension.error && <span className="extension-error">{extension.error}</span>}
                      </div>
                      <div className="extension-actions">
                        {extension.popup && extension.enabled && (
                          <button
                            className="secondary-btn small"
                            onClick={() => {
                              void window.electronAPI.extensions
                                .openPopup(extension.id)
                                .catch((error) => setStatus({ kind: 'error', text: String(error) }))
                            }}
                          >
                            <Icon name="puzzle" size={13} /> Popup
                          </button>
                        )}
                        {extension.optionsPage && extension.enabled && (
                          <button
                            className="secondary-btn small"
                            onClick={() => {
                              void window.electronAPI.extensions
                                .openOptions(extension.id)
                                .catch((error) => setStatus({ kind: 'error', text: String(error) }))
                            }}
                          >
                            <Icon name="settings" size={13} /> Options
                          </button>
                        )}
                        <button
                          className="secondary-btn small"
                          disabled={extensionBusy === extension.id}
                          onClick={async () => {
                            setExtensionBusy(extension.id)
                            setStatus(null)
                            try {
                              const result = await window.electronAPI.extensions.reload(extension.id)
                              if (!result.success) {
                                setStatus({ kind: 'error', text: result.error || 'Could not reload the extension.' })
                              }
                              await refreshExtensions()
                            } catch (error) {
                              setStatus({ kind: 'error', text: String(error) })
                            } finally {
                              setExtensionBusy(null)
                            }
                          }}
                        >
                          Reload
                        </button>
                        <button
                          className="secondary-btn small danger"
                          disabled={extensionBusy === extension.id}
                          onClick={async () => {
                            if (!window.confirm(`Unload ${extension.name}? It will be removed from this profile.`)) return
                            setExtensionBusy(extension.id)
                            setStatus(null)
                            try {
                              const result = await window.electronAPI.extensions.unload(extension.id)
                              if (!result.success) {
                                setStatus({ kind: 'error', text: result.error || 'Could not unload the extension.' })
                              }
                              await refreshExtensions()
                            } catch (error) {
                              setStatus({ kind: 'error', text: String(error) })
                            } finally {
                              setExtensionBusy(null)
                            }
                          }}
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {section === 'account' && (
              <section className="settings-section">
                <h3>Google accounts</h3>
                <p className="settings-note">
                  Ariadne detects Google accounts from this browser’s saved cookies and stores browser settings by email. It does not sign in to Google or switch Google accounts; change the signed-in account on Google, then detect accounts here.
                </p>

                <label className="toggle-row">
                  <span>
                    <strong>Switch settings automatically</strong>
                    <small>
                      Watch Google pages and apply the saved profile for whichever account is active. Settings changed
                      while signed in are saved back to that profile.
                    </small>
                  </span>
                  <input
                    type="checkbox"
                    checked={accounts?.autoApply ?? true}
                    onChange={async (event) => {
                      const enabled = event.target.checked
                      try {
                        setAccounts(await window.electronAPI.accounts.setAutoApply(enabled))
                        setStatus({
                          kind: 'success',
                          text: enabled
                            ? 'Automatic profile switching is on.'
                            : 'Automatic profile switching is off.',
                        })
                      } catch (error) {
                        setStatus({ kind: 'error', text: String(error) })
                      }
                    }}
                  />
                </label>

                <div className="settings-actions">
                  <button
                    className="primary-btn small"
                    disabled={extensionBusy === 'check-accounts'}
                    onClick={async () => {
                      setExtensionBusy('check-accounts')
                      setStatus(null)
                      try {
                        const result = await window.electronAPI.accounts.check()
                        setAccounts(result.state)
                        setStatus({
                          kind: result.appliedEmail ? 'success' : 'info',
                          text: result.appliedEmail
                            ? `Applied the profile for ${result.appliedEmail}.`
                            : result.state.detected.length > 0
                            ? 'Google accounts detected.'
                            : 'No signed-in Google account was detected. Sign in on google.com and try again.',
                        })
                      } catch (error) {
                        setStatus({ kind: 'error', text: String(error) })
                      } finally {
                        setExtensionBusy(null)
                      }
                    }}
                  >
                    <Icon name="reload" size={13} /> Detect Google accounts now
                  </button>
                  {accounts?.activeEmail && (
                    <button
                      className="secondary-btn small"
                      disabled={extensionBusy === 'save-account'}
                      onClick={async () => {
                        setExtensionBusy('save-account')
                        setStatus(null)
                        try {
                          const result = await window.electronAPI.accounts.saveCurrent(accounts.activeEmail!)
                          if (result.success && result.state) {
                            setAccounts(result.state)
                            setStatus({ kind: 'success', text: `Saved current settings to ${accounts.activeEmail}.` })
                          } else {
                            setStatus({ kind: 'error', text: result.error || 'Could not save the profile.' })
                          }
                        } catch (error) {
                          setStatus({ kind: 'error', text: String(error) })
                        } finally {
                          setExtensionBusy(null)
                        }
                      }}
                    >
                      <Icon name="check" size={13} /> Save current settings to active account
                    </button>
                  )}
                </div>

                <div className="settings-subsection">
                  <h4>Active account</h4>
                  {accounts?.activeEmail ? (
                    <div className="account-active">
                      <span className="account-avatar">{accounts.activeEmail.slice(0, 1).toUpperCase()}</span>
                      <div>
                        <strong>{accounts.activeEmail}</strong>
                        <small>
                          {accounts.profiles.find((profile) => profile.email === accounts.activeEmail)?.name ||
                            'Google account'}
                          {' · '}
                          Profile saved{' '}
                          {new Date(
                            accounts.profiles.find((profile) => profile.email === accounts.activeEmail)?.updatedAt ?? 0
                          ).toLocaleString()}
                        </small>
                      </div>
                    </div>
                  ) : (
                    <p className="settings-note">
                      No account is active yet. Visit google.com while signed in, then use Detect now.
                    </p>
                  )}
                </div>

                <div className="settings-subsection">
                  <h4>Saved profiles</h4>
                  {accounts && accounts.profiles.length === 0 && (
                    <p className="settings-note">Profiles appear here after you save the current settings.</p>
                  )}
                  <div className="account-list">
                    {accounts?.profiles.map((profile) => (
                      <div
                        key={profile.email}
                        className={`account-card ${accounts.activeEmail === profile.email ? 'active' : ''}`}
                      >
                        <span className="account-avatar">{profile.email.slice(0, 1).toUpperCase()}</span>
                        <div className="account-copy">
                          <strong>{profile.email}</strong>
                          <span>
                            {profile.name || 'Google account'} · updated{' '}
                            {new Date(profile.updatedAt).toLocaleString()}
                          </span>
                          <small>
                            {Object.keys(profile.settings).length} settings saved ·{' '}
                            {profile.settings.defaultSearchEngine
                              ? `search: ${profile.settings.defaultSearchEngine}`
                              : 'browser defaults'}
                          </small>
                        </div>
                        <div className="account-actions">
                          <button
                            className="secondary-btn small"
                            onClick={async () => {
                              setStatus(null)
                              try {
                                const result = await window.electronAPI.accounts.apply(profile.email)
                                if (result.success && result.state) {
                                  setAccounts(result.state)
                                  setStatus({ kind: 'success', text: `Applied the profile for ${profile.email}.` })
                                } else {
                                  setStatus({ kind: 'error', text: result.error || 'Could not apply the profile.' })
                                }
                              } catch (error) {
                                setStatus({ kind: 'error', text: String(error) })
                              }
                            }}
                          >
                            Apply
                          </button>
                          <button
                            className="secondary-btn small"
                            onClick={async () => {
                              setStatus(null)
                              try {
                                const result = await window.electronAPI.accounts.createProfileWindow(profile.email)
                                if (result.success) {
                                  setStatus({ kind: 'success', text: `Opened new window for ${profile.email}.` })
                                } else {
                                  setStatus({ kind: 'error', text: result.error || 'Could not open profile window.' })
                                }
                              } catch (error) {
                                setStatus({ kind: 'error', text: String(error) })
                              }
                            }}
                          >
                            Open window
                          </button>
                          <button
                            className="secondary-btn small danger"
                            onClick={async () => {
                              if (!window.confirm(`Forget the saved profile for ${profile.email}?`)) return
                              try {
                                setAccounts(await window.electronAPI.accounts.forget(profile.email))
                                setStatus({ kind: 'info', text: `Removed the profile for ${profile.email}.` })
                              } catch (error) {
                                setStatus({ kind: 'error', text: String(error) })
                              }
                            }}
                          >
                            Forget
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {accounts && accounts.detected.length > 0 && (
                  <div className="settings-subsection">
                    <h4>Signed in on Google</h4>
                    <div className="account-list">
                      {accounts.detected.map((identity) => (
                        <div key={identity.email} className="account-card detected">
                          <span className="account-avatar">{identity.email.slice(0, 1).toUpperCase()}</span>
                          <div className="account-copy">
                            <strong>{identity.email}</strong>
                            <span>{identity.name || 'Google account'}</span>
                          </div>
                          <div className="account-actions">
                            <button
                              className="secondary-btn small"
                              onClick={async () => {
                                setStatus(null)
                                try {
                                  const result = await window.electronAPI.accounts.saveCurrent(identity.email, identity.name)
                                  if (result.success && result.state) {
                                    setAccounts(result.state)
                                    setStatus({
                                      kind: 'success',
                                      text: `Saved the current settings as the profile for ${identity.email}.`,
                                    })
                                  } else {
                                    setStatus({ kind: 'error', text: result.error || 'Could not save the profile.' })
                                  }
                                } catch (error) {
                                  setStatus({ kind: 'error', text: String(error) })
                                }
                              }}
                            >
                              Save current settings
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="settings-subsection">
                  <h4>Add a profile manually</h4>
                  <p className="settings-note">
                    Useful for accounts you use in another window. This stores the current settings under the address you
                    enter.
                  </p>
                  <div className="account-manual">
                    <input
                      type="email"
                      value={manualEmail}
                      placeholder="you@gmail.com"
                      onChange={(event) => setManualEmail(event.target.value)}
                    />
                    <input
                      value={manualName}
                      placeholder="Display name (optional)"
                      onChange={(event) => setManualName(event.target.value)}
                    />
                    <button
                      className="secondary-btn small"
                      disabled={!manualEmail.includes('@')}
                      onClick={async () => {
                        setStatus(null)
                        try {
                          const result = await window.electronAPI.accounts.addManual(manualEmail, manualName)
                          if (result.success && result.state) {
                            setAccounts(result.state)
                            setManualEmail('')
                            setManualName('')
                            setStatus({ kind: 'success', text: 'Profile saved.' })
                          } else {
                            setStatus({ kind: 'error', text: result.error || 'Could not save the profile.' })
                          }
                        } catch (error) {
                          setStatus({ kind: 'error', text: String(error) })
                        }
                      }}
                    >
                      Save profile
                    </button>
                  </div>
                </div>
              </section>
            )}

            {section === 'shortcuts' && (
              <section className="settings-section">
                <h3>Keyboard shortcuts</h3>
                <p className="settings-note">
                  These accelerators are registered by the application menu, so they work while Ariadne is focused and do not capture keys system-wide.
                </p>
                <div className="shortcut-table">
                  {SHORTCUTS.map(([action, keys]) => (
                    <div key={action} className="shortcut-row">
                      <span>{action}</span>
                      <span className="shortcut-keys">
                        {keys.split(' / ').map((combination) =>
                          combination.split('+').map((key) => <kbd key={`${action}-${combination}-${key}`}>{key}</kbd>)
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {section === 'ai' && (
              <section className="settings-section">
                <h3>AI</h3>
                <p className="settings-note">
                  Providers, API keys, model slots and the system prompt live in the AI sidebar so you can see the active routing while you chat.
                </p>
                <div className="settings-actions">
                  <button className="primary-btn small" onClick={onOpenAI}>
                    <Icon name="sparkle" size={14} /> Open AI sidebar
                  </button>
                  <button
                    className="secondary-btn small"
                    onClick={() => {
                      onOpenWorkspace('ai')
                    }}
                  >
                    <Icon name="expand" size={14} /> Open full workspace
                  </button>
                  <button
                    className="secondary-btn small"
                    onClick={() => {
                      onOpenWorkspace('personality')
                    }}
                  >
                    <Icon name="user" size={14} /> Personality vault
                  </button>
                </div>
                <div className="settings-subsection">
                  <h4>How context is handled</h4>
                  <ul className="settings-list">
                    <li>Only the page you explicitly include is extracted for chat.</li>
                    <li>Cross-tab context is extracted locally and previewed before anything is sent.</li>
                    <li>Private tabs are never extracted, and private windows are excluded from history and downloads.</li>
                    <li>Answers from cross-tab context carry citations with the source tab and URL.</li>
                  </ul>
                </div>
              </section>
            )}

            {section === 'agent' && (
              <section className="settings-section">
                <h3>AI Agent</h3>
                <p className="settings-note">
                  You decide what Ariadne may do on a page. Research is autonomous by default; anything that changes a
                  form asks first. Logins, passwords and payment fields are always user-only.
                </p>

                <div className="settings-subsection">
                  <h4>Autonomy</h4>
                  <label className="toggle-row">
                    <span>
                      <strong>Enable the browser agent</strong>
                      <small>Allow autonomous multi-tab research and form assistance.</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={permissions.enabled}
                      onChange={(event) => patchPermissions({ enabled: event.target.checked })}
                    />
                  </label>
                  <label className="toggle-row">
                    <span>
                      <strong>Research without prompts</strong>
                      <small>Navigation, searches and opening research tabs run without asking.</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={permissions.autoApproveResearch}
                      onChange={(event) => patchPermissions({ autoApproveResearch: event.target.checked })}
                    />
                  </label>
                  <label className="toggle-row">
                    <span>
                      <strong>Ask before every form action</strong>
                      <small>Click, type, select and check actions ask for approval before they run.</small>
                    </span>
                    <input
                      type="checkbox"
                      checked={!permissions.autoApproveForms}
                      onChange={(event) => patchPermissions({ autoApproveForms: !event.target.checked })}
                    />
                  </label>
                  <div className="settings-grid two">
                    <label className="field">
                      <span>Maximum research tabs</span>
                      <input
                        type="number"
                        min="1"
                        max="20"
                        value={permissions.maxTabs}
                        onChange={(event) => patchPermissions({ maxTabs: Number(event.target.value) })}
                      />
                      <small>Opened in parallel for one research task. Maximum 20.</small>
                    </label>
                    <label className="field">
                      <span>Maximum agent steps</span>
                      <input
                        type="number"
                        min="2"
                        max="200"
                        value={permissions.maxSteps}
                        onChange={(event) => patchPermissions({ maxSteps: Number(event.target.value) })}
                      />
                      <small>Tool calls allowed per run (set higher for complex tasks).</small>
                    </label>
                  </div>
                </div>

                <div className="settings-subsection">
                  <h4>Page permissions</h4>
                  <div className="permission-grid">
                    {AGENT_CAPABILITIES.map((capability) => (
                      <label className="toggle-row compact" key={capability.key}>
                        <span>
                          <strong>{capability.label}</strong>
                          <small>{capability.hint}</small>
                        </span>
                        <input
                          type="checkbox"
                          checked={permissions[capability.key]}
                          onChange={(event) =>
                            patchPermissions({ [capability.key]: event.target.checked } as Partial<typeof permissions>)
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <p className="settings-note">
                    Submit and upload are off by default. Turning them on still leaves the runtime login barrier in
                    place, and every form action can be approved once or remembered per site below.
                  </p>
                </div>

                <div className="settings-subsection">
                  <h4>Saved tool approvals</h4>
                  <p className="settings-note">
                    “Always allow” or “Always deny” decisions for a tool on a specific site.
                  </p>
                  <AgentToolApprovals />
                </div>

                <div className="settings-subsection">
                  <h4>Personality and writing</h4>
                  <p className="settings-note">
                    Ariadne keeps your profile, job preferences, reusable form answers and writing style in local
                    Markdown notes. Credentials and government identifiers are never stored there.
                  </p>
                  <div className="settings-actions">
                    <button className="secondary-btn small" onClick={() => onOpenWorkspace('personality')}>
                      <Icon name="user" size={13} /> Edit personality notes
                    </button>
                    <button
                      className="text-btn"
                      onClick={() => {
                        void window.electronAPI.personality.openFolder().catch(() => undefined)
                      }}
                    >
                      <Icon name="folder" size={12} /> Open vault folder
                    </button>
                  </div>
                </div>
              </section>
            )}

            {section === 'about' && (
              <section className="settings-section">
                <h3>About Ariadne</h3>
                <div className="about-block">
                  <span className="about-mark">
                    <Logo size={30} withBackground />
                  </span>
                  <div>
                    <strong>Ariadne Browser</strong>
                    <p>Version {appInfo?.appVersion || '0.1.0'} · Electron {appInfo?.electron || 'unknown'}</p>
                    <p>An AI-native desktop browser built with Electron, React and TypeScript.</p>
                  </div>
                </div>
                <div className="about-links">
                  <button
                    className="text-btn"
                    onClick={() => void window.electronAPI.app.openExternal('https://github.com/Rafiadnan0666/ariadne')}
                  >
                    Source repository <Icon name="external" size={12} />
                  </button>
                  <button
                    className="text-btn"
                    onClick={() => void window.electronAPI.app.openExternal('https://github.com/Rafiadnan0666/ariadne/issues')}
                  >
                    Report an issue <Icon name="external" size={12} />
                  </button>
                </div>
                <details className="technical-details">
                  <summary>Technical details</summary>
                  <pre>
                    {JSON.stringify(
                      {
                        electron: appInfo?.electron,
                        chrome: appInfo?.chrome,
                        node: appInfo?.node,
                        v8: appInfo?.v8,
                        platform: appInfo?.platform,
                        arch: appInfo?.arch,
                      },
                      null,
                      2
                    )}
                  </pre>
                </details>
              </section>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

const AgentToolApprovals: React.FC = () => {
  const [decisions, setDecisions] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    loadDecisions()
  }, [])

  const loadDecisions = async () => {
    try {
      setLoading(true)
      const result = await window.electronAPI.ai.getToolApprovalDecisions()
      setDecisions(result || {})
      setError('')
    } catch (e) {
      setError('Failed to load tool approvals: ' + String(e))
    } finally {
      setLoading(false)
    }
  }

  const handleClear = async (origin?: string, tool?: string) => {
    try {
      await window.electronAPI.ai.clearToolApprovals(origin, tool)
      await loadDecisions()
    } catch (e) {
      setError('Failed to clear: ' + String(e))
    }
  }

  const formatKey = (key: string) => {
    const match = key.match(/^tool\|(.+)\|(.+)$/)
    if (match) return `${match[1]} @ ${match[2]}`
    return key
  }

  if (loading) return <div className="ai-muted">Loading tool approvals...</div>

  const entries = Object.entries(decisions)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {error && <div className="ai-muted" style={{ color: 'var(--color-error, #f7768e)' }}>{error}</div>}
      
      <div className="settings-actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="ai-muted">{entries.length} saved decision{entries.length !== 1 ? 's' : ''}</span>
        {entries.length > 0 && (
          <button className="secondary-btn small" onClick={() => handleClear()}>
            <Icon name="trash" size={13} /> Clear all
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="settings-empty" style={{ padding: '16px', textAlign: 'center' }}>
          <Icon name="shield" size={22} />
          <p>No tool approvals saved yet.</p>
          <small>Decisions appear here when you check "Always allow" on agent prompts.</small>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '300px', overflow: 'auto' }}>
          {entries.map(([key, allowed]) => {
            const match = key.match(/^tool\|(.+)\|(.+)$/)
            const tool = match?.[1] || 'unknown'
            const origin = match?.[2] || 'unknown'
            return (
              <div key={key} className="extension-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span className={`provider-dot ${allowed ? 'on' : 'off'}`} style={{ width: '8px', height: '8px' }} />
                  <div>
                    <strong style={{ fontSize: '12px' }}>{tool}</strong>
                    <div style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>{origin}</div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span className={`ai-badge ${allowed ? 'success' : 'error'}`} style={{ fontSize: '11px', padding: '2px 8px', borderRadius: '999px', background: allowed ? 'rgba(34, 197, 94, 0.15)' : 'rgba(247, 118, 142, 0.15)', color: allowed ? '#22c55e' : '#f7768e' }}>
                    {allowed ? 'Always allow' : 'Always deny'}
                  </span>
                  <button className="icon-btn" title="Remove this decision" onClick={() => handleClear(origin, tool)}>
                    <Icon name="trash" size={12} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

const AdBlockAllowlist: React.FC = () => {
  const [allowlist, setAllowlist] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [newSite, setNewSite] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    loadAllowlist()
  }, [])

  const loadAllowlist = async () => {
    try {
      setLoading(true)
      const sites = await window.electronAPI.security.adblock.getAllowlist()
      setAllowlist(sites)
      setError('')
    } catch (e) {
      setError('Failed to load allowlist: ' + String(e))
    } finally {
      setLoading(false)
    }
  }

  const handleAdd = async () => {
    const domain = newSite.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '')
    if (!domain) return
    try {
      await window.electronAPI.security.adblock.addAllowlistSite(domain)
      setNewSite('')
      await loadAllowlist()
    } catch (e) {
      setError('Failed to add site: ' + String(e))
    }
  }

  const handleRemove = async (domain: string) => {
    try {
      await window.electronAPI.security.adblock.removeAllowlistSite(domain)
      await loadAllowlist()
    } catch (e) {
      setError('Failed to remove site: ' + String(e))
    }
  }

  if (loading) return <div className="ai-muted">Loading allowlist...</div>

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <input
          type="text"
          value={newSite}
          onChange={(e) => setNewSite(e.target.value)}
          placeholder="example.com"
          style={{ flex: 1, minWidth: '200px' }}
          onKeyDown={(e) => e.key === 'Enter' && handleAdd()}
        />
        <button className="primary-btn small" onClick={handleAdd} disabled={!newSite.trim()}>
          <Icon name="plus" size={13} /> Add site
        </button>
        <button className="secondary-btn small" onClick={async () => {
          await window.electronAPI.security.adblock.downloadLists()
          await loadAllowlist()
        }}>
          <Icon name="download" size={13} /> Download full lists
        </button>
      </div>
      {error && <div className="ai-muted" style={{ color: 'var(--color-error, #f7768e)' }}>{error}</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
        {allowlist.length === 0 ? (
          <span className="ai-muted">No sites in allowlist</span>
        ) : (
          allowlist.map((site) => (
            <span key={site} style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'var(--color-bg-elevated)', padding: '4px 8px', borderRadius: '4px' }}>
              <span>{site}</span>
              <button className="icon-btn tiny" onClick={() => handleRemove(site)} aria-label={`Remove ${site}`}>
                <Icon name="close" size={11} />
              </button>
            </span>
          ))
        )}
      </div>
    </div>
  )
}
