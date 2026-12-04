import React from 'react'
import type { TabDTO } from '../types'
import { Icon } from './Icon'

export type SplitOrientation = 'row' | 'column'

interface SplitWorkspaceProps {
  tabs: TabDTO[]
  activeTabId: string | null
  orientation: SplitOrientation
  isNewTab: (url: string) => boolean
  renderNewTab: (tab: TabDTO) => React.ReactNode
  onFocus: (id: string) => void
  onExpand: (id: string) => void
  onClosePane: (id: string) => void
  setPaneRef: (id: string, element: HTMLDivElement | null) => void
}

function hostOf(url: string): string {
  if (!url || url === 'about:blank') return 'New tab'
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

const PaneFavicon: React.FC<{ tab: TabDTO }> = ({ tab }) => {
  const [failed, setFailed] = React.useState(false)
  if (tab.favicon && !failed) {
    return <img src={tab.favicon} alt="" onError={() => setFailed(true)} />
  }
  const letter = (tab.title || hostOf(tab.url) || '?').trim().charAt(0).toUpperCase()
  return <span className="pane-letter">{letter}</span>
}

/**
 * A grid of live native page views. The main process positions each
 * WebContentsView to the matching `.pane-viewport` rectangle, so every pane is
 * a full renderer process rather than an iframe.
 */
export const SplitWorkspace: React.FC<SplitWorkspaceProps> = ({
  tabs,
  activeTabId,
  orientation,
  isNewTab,
  renderNewTab,
  onFocus,
  onExpand,
  onClosePane,
  setPaneRef,
}) => {
  const count = Math.min(4, Math.max(2, tabs.length))

  return (
    <div className={`split-workspace split-${orientation}`} data-count={count}>
      {tabs.map((tab) => {
        const active = tab.id === activeTabId
        return (
          <section
            className={`split-pane ${active ? 'active' : ''}`}
            key={tab.id}
            onMouseDown={() => onFocus(tab.id)}
            aria-label={`${tab.title || hostOf(tab.url)} pane`}
          >
            <header
              className="pane-head"
              onMouseDown={(event) => {
                if (event.button !== 0) return
                event.preventDefault()
                onFocus(tab.id)
              }}
            >
              <span className="pane-favicon">
                <PaneFavicon tab={tab} />
              </span>
              <span className="pane-title">{tab.title || hostOf(tab.url)}</span>
              <span className="pane-host">{hostOf(tab.url)}</span>
              {tab.loading && <span className="tab-spinner" aria-label="Loading" />}
              <span className="pane-actions">
                <button
                  className="pane-action"
                  title="Open this pane full size"
                  aria-label="Open pane full size"
                  onClick={(event) => {
                    event.stopPropagation()
                    onExpand(tab.id)
                  }}
                >
                  <Icon name="expand" size={13} />
                </button>
                <button
                  className="pane-action"
                  title="Close this pane (keeps the tab open)"
                  aria-label="Close pane"
                  onClick={(event) => {
                    event.stopPropagation()
                    onClosePane(tab.id)
                  }}
                >
                  <Icon name="close" size={13} />
                </button>
              </span>
            </header>
            <div
              className="pane-viewport"
              ref={(element) => {
                setPaneRef(tab.id, element)
              }}
            >
              {isNewTab(tab.url) && <div className="pane-ntp">{renderNewTab(tab)}</div>}
            </div>
          </section>
        )
      })}
    </div>
  )
}
