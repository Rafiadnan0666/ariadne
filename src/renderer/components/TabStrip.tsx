import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { TabDTO, TabStripPosition, WindowSummaryDTO } from '../types'
import { Icon } from './Icon'
import { Logo } from './Logo'

interface TabStripProps {
  tabs: TabDTO[]
  activeTabId: string | null
  isPrivate: boolean
  aiOpen: boolean
  splitActive: boolean
  splitTabIds: string[]
  position: TabStripPosition
  downloadCount: number
  extensionCount: number
  onSelectTab: (id: string) => void
  onCloseTab: (id: string) => void
  onMuteTab: (id: string) => void
  onCreateTab: () => void
  onContextMenu: (id: string, event: React.MouseEvent) => void
  onReorder: (fromIndex: number, toIndex: number) => void
  onToggleAi: () => void
  onToggleSplit: () => void
  onSplitTab: (id: string) => void
  onDetachTab: (id: string) => void
  onPositionChange: (position: TabStripPosition) => void
  onOpenDownloads: () => void
  onOpenHistory: () => void
  onOpenSettings: () => void
  onOpenExtensions: () => void
  notify: (text: string, kind?: 'info' | 'error' | 'success' | 'warning') => void
}

const DOCK_OPTIONS: Array<{ id: TabStripPosition; label: string; hint: string }> = [
  { id: 'left', label: 'Left', hint: 'Dock tabs to the left edge' },
  { id: 'right', label: 'Right', hint: 'Dock tabs to the right edge' },
  { id: 'top', label: 'Top', hint: 'Dock tabs above the toolbar' },
  { id: 'bottom', label: 'Bottom', hint: 'Dock tabs below the page' },
]

function hostOf(url: string): string {
  if (!url || url === 'about:blank') return 'New tab'
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

const TabRow: React.FC<{
  tab: TabDTO
  index: number
  active: boolean
  inSplit: boolean
  onSelect: (id: string) => void
  onClose: (id: string) => void
  onMute: (id: string) => void
  onSplit: (id: string) => void
  onDetach: (id: string) => void
  onContextMenu: (id: string, event: React.MouseEvent) => void
  onDragStart: (index: number) => void
  onDropAt: (index: number) => void
  dragging: boolean
  setDragging: (value: boolean) => void
}> = ({
  tab,
  index,
  active,
  inSplit,
  onSelect,
  onClose,
  onMute,
  onSplit,
  onDetach,
  onContextMenu,
  onDragStart,
  onDropAt,
  dragging,
  setDragging,
}) => {
  const [faviconFailed, setFaviconFailed] = useState(false)
  const letter = (tab.title || hostOf(tab.url) || '?').trim().charAt(0).toUpperCase()

  return (
    <div
      role="tab"
      aria-selected={active}
      tabIndex={0}
      className={`tab-row ${active ? 'active' : ''} ${dragging ? 'dragging' : ''} ${tab.pinned ? 'pinned' : ''} ${inSplit ? 'in-split' : ''}`}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', tab.id)
        onDragStart(index)
        setDragging(true)
      }}
      onDragEnd={() => setDragging(false)}
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
      }}
      onDrop={(event) => {
        event.preventDefault()
        onDropAt(index)
        setDragging(false)
      }}
      onClick={() => onSelect(tab.id)}
      onAuxClick={(event) => {
        if (event.button === 1) onClose(tab.id)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect(tab.id)
        }
      }}
      onContextMenu={(event) => onContextMenu(tab.id, event)}
      title={`${tab.title || hostOf(tab.url)}\n${tab.url}`}
    >
      <span className="tab-favicon">
        {tab.favicon && !faviconFailed ? (
          <img src={tab.favicon} alt="" onError={() => setFaviconFailed(true)} />
        ) : (
          <span className="tab-letter">{letter}</span>
        )}
      </span>
      <span className="tab-copy">
        <span className="tab-title">{tab.title || hostOf(tab.url)}</span>
        <span className="tab-host">{hostOf(tab.url)}</span>
      </span>
      <span className="tab-badges">
        {inSplit && <span className="tab-split-dot" title="Visible in split view" />}
        {tab.loading && <span className="tab-spinner" aria-label="Loading" />}
        {tab.audioPlaying && !tab.muted && (
          <button
            className="tab-mini-btn"
            title="Mute tab"
            onClick={(event) => {
              event.stopPropagation()
              onMute(tab.id)
            }}
          >
            <Icon name="volume" size={13} />
          </button>
        )}
        {tab.muted && <Icon name="mute" size={13} className="tab-muted" />}
        {tab.pinned && <Icon name="pin" size={12} className="tab-pinned" />}
      </span>
      <span className="tab-row-actions">
        <button
          className="tab-dock-btn"
          title="Open in split view"
          aria-label={`Open ${tab.title || 'tab'} in split view`}
          onClick={(event) => {
            event.stopPropagation()
            onSplit(tab.id)
          }}
        >
          <Icon name="split" size={13} />
        </button>
        <button
          className="tab-detach-btn"
          title="Move tab to a new window"
          aria-label={`Move ${tab.title || 'tab'} to a new window`}
          onClick={(event) => {
            event.stopPropagation()
            onDetach(tab.id)
          }}
        >
          <Icon name="external" size={12} />
        </button>
      </span>
      <button
        className="tab-close"
        title="Close tab"
        aria-label={`Close ${tab.title || 'tab'}`}
        onClick={(event) => {
          event.stopPropagation()
          onClose(tab.id)
        }}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  )
}

export const TabStrip: React.FC<TabStripProps> = ({
  tabs,
  activeTabId,
  isPrivate,
  aiOpen,
  splitActive,
  splitTabIds,
  position,
  downloadCount,
  extensionCount,
  onSelectTab,
  onCloseTab,
  onMuteTab,
  onCreateTab,
  onContextMenu,
  onReorder,
  onToggleAi,
  onToggleSplit,
  onSplitTab,
  onDetachTab,
  onPositionChange,
  onOpenDownloads,
  onOpenHistory,
  onOpenSettings,
  onOpenExtensions,
  notify,
}) => {
  const dragIndex = useRef<number | null>(null)
  const railRef = useRef<HTMLElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [dockOpen, setDockOpen] = useState(false)
  const [windowsOpen, setWindowsOpen] = useState(false)
  const [otherWindows, setOtherWindows] = useState<WindowSummaryDTO[]>([])
  const [mergeBusy, setMergeBusy] = useState<number | null>(null)

  const handleDropAt = useCallback(
    (index: number) => {
      if (dragIndex.current === null) return
      onReorder(dragIndex.current, index)
      dragIndex.current = null
    },
    [onReorder]
  )

  useEffect(() => {
    if (!dockOpen && !windowsOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (railRef.current?.contains(event.target as Node)) return
      setDockOpen(false)
      setWindowsOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [dockOpen, windowsOpen])

  const openWindowsMenu = useCallback(async () => {
    const next = !windowsOpen
    setWindowsOpen(next)
    setDockOpen(false)
    if (!next) return
    try {
      setOtherWindows(await window.electronAPI.window.list())
    } catch (error) {
      notify(`Could not list windows: ${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }, [windowsOpen, notify])

  const mergeInto = useCallback(
    async (target: WindowSummaryDTO) => {
      setMergeBusy(target.id)
      try {
        const result = await window.electronAPI.window.mergeInto(target.id)
        if (!result.success) notify(result.error || 'Could not merge windows', 'error')
      } catch (error) {
        notify(`Could not merge windows: ${error instanceof Error ? error.message : String(error)}`, 'error')
      } finally {
        setMergeBusy(null)
      }
    },
    [notify]
  )

  const splitSet = new Set(splitTabIds)

  return (
    <aside className={`tab-rail dock-${position}`} ref={railRef}>
      <div className="rail-brand">
        <span className="brand-mark" aria-hidden="true">
          <Logo size={26} withBackground />
        </span>
        <span className="brand-text">
          <strong>Ariadne</strong>
          <span>{isPrivate ? 'Private window' : 'Browser'}</span>
        </span>
        {isPrivate && (
          <span className="private-badge" title="This window does not save history or cookies">
            <Icon name="lock" size={11} /> Private
          </span>
        )}
        <button
          className={`rail-icon-btn rail-dock-btn ${dockOpen ? 'active' : ''}`}
          title="Dock the tab bar"
          aria-label="Dock the tab bar"
          aria-expanded={dockOpen}
          onClick={() => {
            setDockOpen((open) => !open)
            setWindowsOpen(false)
          }}
        >
          <Icon name="dock" size={14} />
        </button>

        {dockOpen && (
          <div className="rail-popover dock-popover" role="menu" aria-label="Tab bar position">
            <div className="rail-popover-head">
              <strong>Dock tabs</strong>
              <span>Keep the tab list where it works best.</span>
            </div>
            {DOCK_OPTIONS.map((option) => (
              <button
                key={option.id}
                role="menuitemradio"
                aria-checked={position === option.id}
                className={`dock-option ${position === option.id ? 'active' : ''}`}
                onClick={() => {
                  onPositionChange(option.id)
                  setDockOpen(false)
                }}
              >
                <span className={`dock-preview dock-preview-${option.id}`} aria-hidden="true" />
                <span className="dock-option-copy">
                  <strong>{option.label}</strong>
                  <small>{option.hint}</small>
                </span>
                {position === option.id && <Icon name="check" size={13} />}
              </button>
            ))}
          </div>
        )}
      </div>

      <button className="rail-new-tab" onClick={onCreateTab} title="New tab (Ctrl+T)">
        <Icon name="plus" size={15} />
        <span>New tab</span>
        <kbd>Ctrl T</kbd>
      </button>

      <div className="rail-tabs" role="tablist" aria-label="Open tabs">
        {tabs.map((tab, index) => (
          <TabRow
            key={tab.id}
            tab={tab}
            index={index}
            active={tab.id === activeTabId}
            inSplit={splitSet.has(tab.id)}
            onSelect={onSelectTab}
            onClose={onCloseTab}
            onMute={onMuteTab}
            onSplit={onSplitTab}
            onDetach={onDetachTab}
            onContextMenu={onContextMenu}
            onDragStart={(from) => {
              dragIndex.current = from
            }}
            onDropAt={handleDropAt}
            dragging={dragging && dragIndex.current === index}
            setDragging={setDragging}
          />
        ))}
        {tabs.length === 0 && <div className="rail-empty">No open tabs</div>}
      </div>

      <div className="rail-footer">
        <button
          className={`rail-action rail-split ${splitActive ? 'active' : ''}`}
          onClick={onToggleSplit}
          title={splitActive ? 'Exit split view' : 'Compare tabs side by side (Ctrl+Shift+S)'}
          aria-pressed={splitActive}
        >
          <Icon name="split" size={15} />
          <span>{splitActive ? 'Exit split' : 'Split view'}</span>
          <kbd>Ctrl ⇧ S</kbd>
        </button>
        <button className="rail-action" onClick={onOpenExtensions} title="Chrome extensions">
          <Icon name="puzzle" size={15} />
          <span>Extensions</span>
          {extensionCount > 0 && <span className="rail-count">{extensionCount}</span>}
        </button>
        <button
          className={`rail-action ${windowsOpen ? 'active' : ''}`}
          onClick={() => void openWindowsMenu()}
          title="Move tabs between windows"
          aria-expanded={windowsOpen}
        >
          <Icon name="windows" size={15} />
          <span>Windows</span>
        </button>
        <button className="rail-action" onClick={onOpenHistory} title="History (Ctrl+H)">
          <Icon name="history" size={15} />
          <span>History</span>
        </button>
        <button className="rail-action" onClick={onOpenDownloads} title="Downloads (Ctrl+J)">
          <Icon name="download" size={15} />
          <span>Downloads</span>
          {downloadCount > 0 && <span className="rail-count">{downloadCount}</span>}
        </button>
        <button className="rail-action" onClick={onOpenSettings} title="Settings">
          <Icon name="settings" size={15} />
          <span>Settings</span>
        </button>
        <button
          className={`rail-action rail-ai ${aiOpen ? 'active' : ''}`}
          onClick={onToggleAi}
          title="Toggle AI sidebar (Ctrl+Shift+A)"
          aria-pressed={aiOpen}
        >
          <Icon name="sparkle" size={15} />
          <span>Ask Ariadne</span>
          <kbd>Ctrl ⇧ A</kbd>
        </button>

        {windowsOpen && (
          <div className="rail-popover windows-popover" role="dialog" aria-label="Merge windows">
            <div className="rail-popover-head">
              <strong>Merge windows</strong>
              <span>Bring every tab from another window into this one.</span>
            </div>
            {otherWindows.length === 0 && (
              <div className="rail-popover-empty">No other compatible windows are open.</div>
            )}
            {otherWindows.map((entry) => (
              <button
                key={entry.id}
                className="window-option"
                disabled={mergeBusy !== null}
                onClick={() => void mergeInto(entry)}
              >
                <span className="window-option-icon">
                  <Icon name={entry.isPrivate ? 'lock' : 'windows'} size={14} />
                </span>
                <span className="window-option-copy">
                  <strong>{entry.title || 'New tab'}</strong>
                  <small>
                    {entry.tabCount} tab{entry.tabCount === 1 ? '' : 's'}
                    {entry.url ? ` · ${hostOf(entry.url)}` : ''}
                  </small>
                </span>
                <span className="window-option-merge">{mergeBusy === entry.id ? 'Merging…' : 'Merge'}</span>
              </button>
            ))}
            <button
              className="rail-popover-action"
              onClick={() => {
                void window.electronAPI.window.create().catch((error) => notify(String(error), 'error'))
                setWindowsOpen(false)
              }}
            >
              <Icon name="plus" size={13} /> New window
            </button>
            <p className="rail-popover-note">
              Tip: right-click a tab and choose “Move tab to new window” to break one out.
            </p>
          </div>
        )}
      </div>
    </aside>
  )
}
