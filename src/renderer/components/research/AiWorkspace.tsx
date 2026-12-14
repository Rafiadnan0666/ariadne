import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { InternalPage, ResearchSession, ResearchState, TabDTO } from '../../types'
import { renderCitations } from '../../../shared/research'
import { ChatSidebar } from '../ai/ChatSidebar'
import { Icon } from '../Icon'
import { Logo } from '../Logo'
import { MarkdownPreview, ResearchPage } from './ResearchPage'

type NoticeKind = 'info' | 'success' | 'error' | 'warning'

interface AiWorkspaceProps {
  open: boolean
  page: InternalPage
  sessionId?: string
  activeTab: TabDTO | null
  tabs: TabDTO[]
  isPrivate: boolean
  onClose: () => void
  onPageChange: (page: InternalPage, sessionId?: string) => void
  onOpenTab: (tabId: string) => void
  onOpenContext: () => void
  onOpenSettings: () => void
  notify: (text: string, kind?: NoticeKind) => void
}

const WORKSPACE_PAGES: Array<{ id: InternalPage; label: string; icon: Parameters<typeof Icon>[0]['name'] }> = [
  { id: 'ai', label: 'Chat', icon: 'sparkle' },
  { id: 'summary', label: 'Summary', icon: 'panel' },
  { id: 'findings', label: 'Findings', icon: 'layers' },
  { id: 'papers', label: 'Papers', icon: 'book' },
  { id: 'references', label: 'References', icon: 'copy' },
  { id: 'personality', label: 'Personality', icon: 'user' },
  { id: 'design', label: 'Design', icon: 'layers' },
  { id: 'docs', label: 'Documents', icon: 'layout' },
]

export const AiWorkspace: React.FC<AiWorkspaceProps> = ({
  open,
  page,
  sessionId,
  activeTab,
  tabs,
  isPrivate,
  onClose,
  onPageChange,
  onOpenTab,
  onOpenContext,
  onOpenSettings,
  notify,
}) => {
  const [state, setState] = useState<ResearchState | null>(null)
  const [loading, setLoading] = useState(true)
  const [newSession, setNewSession] = useState('')
  const [creating, setCreating] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const next = await window.electronAPI.research.state()
      setState(next)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setLoading(false)
    }
  }, [notify])

  useEffect(() => {
    void refresh()
    const unsubscribe = window.electronAPI.research.onUpdated((next) => setState(next))
    return unsubscribe
  }, [refresh])

  // A share link can carry a session id. Route selection should win without
  // fighting the store's own active-session broadcasts.
  useEffect(() => {
    if (!state || !sessionId) return
    if (state.activeSessionId === sessionId) return
    if (!state.sessions.some((entry) => entry.id === sessionId)) return
    void window.electronAPI.research.setActiveSession(sessionId).catch(() => undefined)
  }, [state, sessionId])

  const session: ResearchSession | null = useMemo(() => {
    if (!state) return null
    return (
      state.sessions.find((entry) => entry.id === state.activeSessionId) ||
      state.sessions.find((entry) => entry.id === sessionId) ||
      state.sessions[0] ||
      null
    )
  }, [state, sessionId])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) {
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const switchSession = async (id: string) => {
    if (!id || session?.id === id) return
    try {
      await window.electronAPI.research.setActiveSession(id)
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  const createSession = async () => {
    const title = newSession.trim()
    if (!title) return
    setCreating(true)
    try {
      await window.electronAPI.research.createSession(title)
      setNewSession('')
      onPageChange('summary')
    } catch (error) {
      notify(String(error), 'error')
    } finally {
      setCreating(false)
    }
  }

  const summaryPreview = useMemo(() => {
    if (!session) return ''
    return renderCitations(session.summary || '', session.sources, 'apa').text
  }, [session])

  const closeTab = () => {
    setNewSession('')
    onClose()
  }

  return (
    <div className={`ai-workspace ${open ? 'is-open' : ''}`} aria-hidden={!open}>
      <header className="ai-workspace-header">
        <div className="ai-workspace-brand">
          <span className="ai-workspace-mark">
            <Logo size={22} withBackground />
          </span>
          <div>
            <strong>Ariadne</strong>
            <span>AI research workspace</span>
          </div>
        </div>

        <nav className="ai-workspace-nav" aria-label="Workspace pages">
          {WORKSPACE_PAGES.map((entry) => (
            <button
              key={entry.id}
              className={page === entry.id ? 'active' : ''}
              onClick={() => onPageChange(entry.id)}
            >
              <Icon name={entry.icon} size={14} />
              <span>{entry.label}</span>
            </button>
          ))}
        </nav>

        <div className="ai-workspace-header-actions">
          {session && (
            <span className="ai-workspace-session-pill" title={session.topic || session.title}>
              <Icon name="book" size={12} /> {session.title}
            </span>
          )}
          <button className="icon-btn" onClick={onOpenSettings} title="AI and agent settings" aria-label="AI settings">
            <Icon name="settings" size={15} />
          </button>
          <button className="icon-btn" onClick={closeTab} title="Close workspace (Esc)" aria-label="Close workspace">
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      {loading || !session || !state ? (
        <div className="ai-workspace-loading">
          <span className="boot-mark">
            <Logo size={30} withBackground />
          </span>
          <p>Opening your research workspace…</p>
        </div>
      ) : (
        <>
          {/* Kept mounted while other pages are visible so the conversation
              and any running agent survive navigation. */}
          <div className={`ai-workspace-chat ${page === 'ai' ? '' : 'is-hidden'}`}>
            <aside className="ai-workspace-left">
              <div className="ai-workspace-left-head">
                <span>Research sessions</span>
                <button
                  className="icon-btn"
                  onClick={() => onPageChange('summary')}
                  title="Open session summary"
                  aria-label="Open session summary"
                >
                  <Icon name="external" size={14} />
                </button>
              </div>

              <div className="ai-session-create">
                <input
                  value={newSession}
                  onChange={(event) => setNewSession(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void createSession()
                  }}
                  placeholder="Start new research…"
                  aria-label="New research session title"
                />
                <button
                  className="icon-btn"
                  onClick={() => void createSession()}
                  disabled={!newSession.trim() || creating}
                  title="Create research session"
                >
                  <Icon name="plus" size={14} />
                </button>
              </div>

              <div className="ai-session-list">
                {state.sessions.map((entry) => (
                  <button
                    key={entry.id}
                    className={entry.id === session.id ? 'active' : ''}
                    onClick={() => void switchSession(entry.id)}
                    title={entry.topic || entry.title}
                  >
                    <span className="ai-session-dot" />
                    <span className="ai-session-name">{entry.title}</span>
                    <small>{entry.findings.length}</small>
                  </button>
                ))}
              </div>

              <div className="ai-workspace-divider" />

              <div className="ai-workspace-left-head">
                <span>Open research tabs</span>
                <small>{tabs.filter((tab) => !tab.isPrivate).length}</small>
              </div>
              <div className="ai-tab-list">
                {tabs.filter((tab) => !tab.isPrivate && tab.url && tab.url !== 'about:blank').length === 0 && (
                  <p className="research-muted">The agent will open tabs here as it researches.</p>
                )}
                {tabs
                  .filter((tab) => !tab.isPrivate && tab.url && tab.url !== 'about:blank')
                  .map((tab) => (
                    <button key={tab.id} className={tab.active ? 'active' : ''} onClick={() => onOpenTab(tab.id)} title={tab.url}>
                      <Icon name="globe" size={12} />
                      <span>{tab.title || tab.url}</span>
                    </button>
                  ))}
              </div>

              <div className="ai-workspace-divider" />
              <div className="ai-workspace-left-actions">
                <button className="secondary-btn small" onClick={() => onPageChange('summary')}>
                  <Icon name="panel" size={13} /> Session summary
                </button>
                <button className="secondary-btn small" onClick={() => onPageChange('papers')}>
                  <Icon name="book" size={13} /> Papers & export
                </button>
                <button className="text-btn" onClick={onOpenContext}>
                  <Icon name="layers" size={12} /> Cross-tab context
                </button>
              </div>
            </aside>

            <div className="ai-workspace-chat-surface">
              <ChatSidebar
                isOpen
                onClose={closeTab}
                activeTab={activeTab}
                isPrivate={isPrivate}
                width={0}
                height={0}
                position="right"
                onPositionChange={() => undefined}
                onDetach={closeTab}
                windowed
                hideDetach
                onOpenTab={onOpenTab}
                onOpenContext={onOpenContext}
                onOpenSettings={onOpenSettings}
                notify={notify}
              />
            </div>

            <aside className="ai-workspace-brief">
              <div className="ai-brief-head">
                <span>Live research brief</span>
                <span className="ai-brief-counts">
                  {session.findings.length} findings · {session.sources.length} sources
                </span>
              </div>
              <div className="ai-brief-summary">
                <MarkdownPreview content={summaryPreview} />
              </div>
              <div className="ai-brief-findings">
                <div className="ai-brief-head compact">
                  <span>Recent findings</span>
                  <button className="text-btn" onClick={() => onPageChange('findings')}>
                    Open
                  </button>
                </div>
                {session.findings.slice(0, 4).map((finding) => (
                  <button
                    key={finding.id}
                    className="ai-brief-finding"
                    onClick={() => onPageChange('findings')}
                  >
                    <strong>{finding.title}</strong>
                    <span>{finding.body.replace(/[#*_`>[\]]/g, '').slice(0, 140) || 'No notes yet'}</span>
                  </button>
                ))}
                {session.findings.length === 0 && (
                  <p className="research-muted">
                    Findings appear here while the agent reads. You can also write them yourself.
                  </p>
                )}
              </div>
              <div className="ai-brief-actions">
                <button className="primary-btn small" onClick={() => onPageChange('summary')}>
                  <Icon name="panel" size={13} /> Edit summary
                </button>
                <button className="secondary-btn small" onClick={() => onPageChange('papers')}>
                  <Icon name="book" size={13} /> Open papers
                </button>
              </div>
            </aside>
          </div>

          {page !== 'ai' && page !== 'design' && page !== 'docs' && (
            <div className="ai-workspace-research">
              <ResearchPage
                page={page}
                state={state}
                session={session}
                onPageChange={onPageChange}
                onRefresh={() => void refresh()}
                notify={notify}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}
