import React, { useCallback, useEffect, useMemo, useState } from 'react'
import type { InternalPage } from '../../../shared/research'
import type { TabDTO } from '../../types'
import { Icon, type IconName } from '../Icon'
import { Logo } from '../Logo'
import { AiWorkspace } from '../research/AiWorkspace'
import { DesignWorkspace } from './DesignWorkspace'
import { DocsWorkspace } from './DocsWorkspace'

type NoticeKind = 'info' | 'success' | 'error' | 'warning'

interface StudioWorkspaceProps {
  open: boolean
  page: InternalPage
  sessionId?: string
  /** Raw query string from an `ariadne://live?…` invite link. */
  live?: string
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

const RESEARCH_PAGES = new Set<InternalPage>([
  'ai',
  'summary',
  'findings',
  'papers',
  'references',
  'personality',
])

interface RailEntry {
  page: 'ai' | 'design' | 'docs'
  label: string
  icon: IconName
  hint: string
}

const RAIL: RailEntry[] = [
  { page: 'ai', label: 'Research', icon: 'sparkle', hint: 'AI research workspace' },
  { page: 'design', label: 'Design', icon: 'layers', hint: 'Figma-style design canvas' },
  { page: 'docs', label: 'Documents', icon: 'layout', hint: 'Word-compatible document editor' },
]

/**
 * The Studio is one persistent surface behind `ariadne://design`,
 * `ariadne://docs` and the research routes. Every workspace stays mounted while
 * the shell is open: switching pages hides the inactive surface with CSS so
 * editor history, live sessions and in-flight AI work survive navigation.
 */
export const StudioWorkspace: React.FC<StudioWorkspaceProps> = ({
  open,
  page,
  sessionId,
  live,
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
  const [researchPage, setResearchPage] = useState<InternalPage>(
    RESEARCH_PAGES.has(page) ? page : 'ai'
  )

  useEffect(() => {
    if (RESEARCH_PAGES.has(page)) setResearchPage(page)
  }, [page])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        const target = event.target as HTMLElement | null
        const typing =
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        if (!typing) onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const switchRail = useCallback(
    (next: RailEntry['page']) => {
      if (next === 'ai') onPageChange(researchPage, sessionId)
      else onPageChange(next, sessionId)
    },
    [onPageChange, researchPage, sessionId]
  )

  const researchOpen = open && RESEARCH_PAGES.has(page)
  const designOpen = open && page === 'design'
  const docsOpen = open && page === 'docs'

  const railEntries = useMemo(
    () =>
      RAIL.map((entry) => ({
        ...entry,
        active: entry.page === 'ai' ? RESEARCH_PAGES.has(page) : page === entry.page,
      })),
    [page]
  )

  return (
    <div className={`studio-workspace ${open ? 'is-open' : ''}`} aria-hidden={!open}>
      <nav className="studio-rail" aria-label="Ariadne Studio">
        <span className="studio-rail-logo" title="Ariadne Studio">
          <Logo size={22} withBackground />
        </span>

        <div className="studio-rail-group">
          {railEntries.map((entry) => (
            <button
              key={entry.page}
              className={`studio-rail-btn ${entry.active ? 'active' : ''}`}
              onClick={() => switchRail(entry.page)}
              title={entry.hint}
              aria-label={entry.label}
              aria-pressed={entry.active}
            >
              <Icon name={entry.icon} size={17} />
              <span className="studio-rail-label">{entry.label}</span>
            </button>
          ))}
        </div>

        <div className="studio-rail-group studio-rail-bottom">
          <button className="studio-rail-btn" onClick={onOpenSettings} title="Studio settings" aria-label="Studio settings">
            <Icon name="settings" size={17} />
            <span className="studio-rail-label">Settings</span>
          </button>
          <button className="studio-rail-btn" onClick={onClose} title="Close Studio (Esc)" aria-label="Close Studio">
            <Icon name="close" size={17} />
            <span className="studio-rail-label">Close</span>
          </button>
        </div>
      </nav>

      <div className="studio-main">
        <AiWorkspace
          open={researchOpen}
          page={researchPage}
          sessionId={sessionId}
          activeTab={activeTab}
          tabs={tabs}
          isPrivate={isPrivate}
          onClose={onClose}
          onPageChange={(next, nextSession) => {
            if (RESEARCH_PAGES.has(next)) setResearchPage(next)
            onPageChange(next, nextSession)
          }}
          onOpenTab={onOpenTab}
          onOpenContext={onOpenContext}
          onOpenSettings={onOpenSettings}
          notify={notify}
        />

        <DesignWorkspace
          active={designOpen}
          liveInvite={page === 'design' ? live : undefined}
          onPageChange={(next) => onPageChange(next, sessionId)}
          onClose={onClose}
          notify={notify}
        />

        <DocsWorkspace
          active={docsOpen}
          liveInvite={page === 'docs' ? live : undefined}
          onPageChange={(next) => onPageChange(next, sessionId)}
          onClose={onClose}
          notify={notify}
        />
      </div>
    </div>
  )
}
