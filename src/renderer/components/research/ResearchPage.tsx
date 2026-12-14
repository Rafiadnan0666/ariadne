import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CitationStyle,
  InternalPage,
  PersonalityNoteDTO,
  ReferenceType,
  ResearchFinding,
  ResearchPaper,
  ResearchSession,
  ResearchSource,
  ResearchState,
} from '../../types'
import {
  CITATION_STYLES,
  buildBibliography,
  formatBibliographyEntry,
  renderCitations,
} from '../../../shared/research'
import { Icon } from '../Icon'

type ResearchSubPage = 'summary' | 'findings' | 'papers' | 'references' | 'personality'
type NoticeKind = 'info' | 'success' | 'error' | 'warning'

interface ResearchPageProps {
  page: ResearchSubPage
  state: ResearchState
  session: ResearchSession
  onPageChange: (page: InternalPage) => void
  onRefresh: () => void
  notify: (text: string, kind?: NoticeKind) => void
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** Small, dependency-free Markdown renderer for research previews. */
export function MarkdownPreview({ content }: { content: string }) {
  const html = useMemo(() => {
    let text = escapeHtml(String(content || ''))
    text = text.replace(
      /```(\w+)?\n([\s\S]*?)```/g,
      (_match, language: string, code: string) =>
        `<pre class="research-code-block"><code${language ? ` class="language-${language}"` : ''}>${code}</code></pre>`
    )
    text = text.replace(/`([^`]+)`/g, '<code class="research-inline-code">$1</code>')
    text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    text = text.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2" rel="noreferrer">$1</a>')
    text = text.replace(/^### (.*$)/gm, '<h3>$1</h3>')
    text = text.replace(/^## (.*$)/gm, '<h2>$1</h2>')
    text = text.replace(/^# (.*$)/gm, '<h1>$1</h1>')
    text = text.replace(/^&gt; (.*$)/gm, '<blockquote>$1</blockquote>')
    text = text.replace(/^\- (.*$)/gm, '<li>$1</li>')
    text = text.replace(/(<li>[\s\S]*?<\/li>)(?!\s*<li>)/g, '<ul>$1</ul>')
    text = text.replace(/^\d+\. (.*$)/gm, '<li class="ordered">$1</li>')
    text = text.replace(/(<li class="ordered">[\s\S]*?<\/li>)(?!\s*<li class="ordered">)/g, '<ol>$1</ol>')
    const blocks = text.split(/\n{2,}/)
    text = blocks
      .map((block) => {
        const trimmed = block.trim()
        if (!trimmed) return ''
        if (/^<(h[1-6]|ul|ol|pre|blockquote|table|div)/.test(trimmed)) return trimmed
        return `<p>${trimmed.replace(/\n/g, ' ')}</p>`
      })
      .join('')
    return text
  }, [content])

  return <div className="research-markdown" dangerouslySetInnerHTML={{ __html: html }} />
}

function formatDate(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return ''
  }
}

/** Text field that saves after a pause, so editing does not spam IPC. */
export function AutoField({
  value,
  onSave,
  placeholder,
  className,
  ariaLabel,
  multiline = false,
  rows = 6,
}: {
  value: string
  onSave: (next: string) => void | Promise<unknown>
  placeholder?: string
  className?: string
  ariaLabel?: string
  multiline?: boolean
  rows?: number
}) {
  const [draft, setDraft] = useState(value)
  const [focused, setFocused] = useState(false)
  const latest = useRef(value)
  const commitRef = useRef(onSave)
  commitRef.current = onSave

  useEffect(() => {
    latest.current = value
    if (!focused) setDraft(value)
  }, [value, focused])

  useEffect(() => {
    if (draft === latest.current) return
    const timer = window.setTimeout(() => {
      latest.current = draft
      void commitRef.current(draft)
    }, 650)
    return () => window.clearTimeout(timer)
  }, [draft])

  const common = {
    value: draft,
    placeholder,
    'aria-label': ariaLabel,
    onFocus: () => setFocused(true),
    onBlur: () => {
      setFocused(false)
      if (draft !== latest.current) {
        latest.current = draft
        void commitRef.current(draft)
      }
    },
  }

  if (multiline) {
    return (
      <textarea
        {...common}
        className={className}
        rows={rows}
        onChange={(event) => setDraft(event.target.value)}
      />
    )
  }
  return (
    <input
      {...common}
      className={className}
      onChange={(event) => setDraft(event.target.value)}
    />
  )
}

const PAGE_META: Record<ResearchSubPage, { label: string; icon: Parameters<typeof Icon>[0]['name']; hint: string }> = {
  summary: { label: 'Summary', icon: 'sparkle', hint: 'The living research brief. Edit it yourself or ask the agent to update it.' },
  findings: { label: 'Findings', icon: 'layers', hint: 'Evidence captured from pages, with linked references.' },
  papers: { label: 'Papers', icon: 'book', hint: 'Draft, cite and export long-form work.' },
  references: { label: 'References', icon: 'copy', hint: 'Mendeley-style source records and bibliography formatting.' },
  personality: { label: 'Personality', icon: 'user', hint: 'Local Markdown notes the agent uses for applications and writing.' },
}

export const ResearchPage: React.FC<ResearchPageProps> = ({
  page,
  state,
  session,
  onPageChange,
  onRefresh,
  notify,
}) => {
  const [newSession, setNewSession] = useState('')
  const [busy, setBusy] = useState<string | null>(null)

  const activePaper =
    session.papers.find((paper) => paper.id === session.activePaperId) || session.papers[0] || null
  const exportTarget = page === 'papers' && activePaper ? 'paper' : 'summary'

  const run = useCallback(
    async (label: string, action: () => Promise<unknown>) => {
      setBusy(label)
      try {
        await action()
        onRefresh()
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setBusy(null)
      }
    },
    [notify, onRefresh]
  )

  const createSession = async () => {
    const title = newSession.trim()
    if (!title) return
    await run('session', async () => {
      await window.electronAPI.research.createSession(title)
      setNewSession('')
      onPageChange('summary')
    })
  }

  const switchSession = async (sessionId: string) => {
    if (!sessionId || sessionId === session.id) return
    await run('switch', () => window.electronAPI.research.setActiveSession(sessionId))
  }

  const deleteSession = async () => {
    if (state.sessions.length <= 1) {
      notify('A workspace must keep at least one session.', 'warning')
      return
    }
    if (!window.confirm(`Delete “${session.title}” and all of its findings, sources and papers?`)) return
    await run('delete', () => window.electronAPI.research.deleteSession(session.id))
  }

  const copyLink = async () => {
    await run('link', async () => {
      const result = await window.electronAPI.research.copyLink(session.id)
      notify('Shareable summary link copied to the clipboard.', 'success')
      return result
    })
  }

  const exportDocx = async () => {
    const result = await window.electronAPI.research.exportDocx({
      sessionId: session.id,
      target: exportTarget,
      paperId: exportTarget === 'paper' ? activePaper?.id : undefined,
    })
    if (!result?.canceled) notify(`Word document saved${result?.path ? `: ${result.path}` : ''}`, 'success')
  }

  const exportHtml = async () => {
    const result = await window.electronAPI.research.exportHtml({
      sessionId: session.id,
      target: exportTarget,
      paperId: exportTarget === 'paper' ? activePaper?.id : undefined,
    })
    if (!result?.canceled) notify(`Shareable page saved${result?.path ? `: ${result.path}` : ''}`, 'success')
  }

  const exportPdf = async () => {
    const result = await window.electronAPI.research.exportPdf({
      sessionId: session.id,
      target: exportTarget,
      paperId: exportTarget === 'paper' ? activePaper?.id : undefined,
    })
    if (!result?.canceled) notify(`PDF saved${result?.path ? `: ${result.path}` : ''}`, 'success')
  }

  return (
    <div className="research-page">
      <aside className="research-rail">
        <div className="research-rail-head">
          <span className="research-rail-mark">
            <Icon name="sparkle" size={16} />
          </span>
          <div>
            <strong>Research</strong>
            <small>Local workspace</small>
          </div>
          <button className="icon-btn" onClick={() => onPageChange('ai')} title="Back to Ariadne chat">
            <Icon name="bot" size={15} />
          </button>
        </div>

        <label className="research-select-label">
          <span>Session</span>
          <select value={session.id} onChange={(event) => void switchSession(event.target.value)}>
            {state.sessions.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.title}
              </option>
            ))}
          </select>
        </label>

        <div className="research-new-session">
          <input
            value={newSession}
            onChange={(event) => setNewSession(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void createSession()
            }}
            placeholder="New research session"
            aria-label="New research session title"
          />
          <button
            className="icon-btn"
            onClick={() => void createSession()}
            disabled={!newSession.trim() || busy === 'session'}
            title="Create session"
          >
            <Icon name="plus" size={15} />
          </button>
        </div>

        <nav className="research-nav" aria-label="Research pages">
          {(Object.keys(PAGE_META) as ResearchSubPage[]).map((id) => (
            <button
              key={id}
              className={page === id ? 'active' : ''}
              onClick={() => onPageChange(id)}
            >
              <Icon name={PAGE_META[id].icon} size={15} />
              <span>{PAGE_META[id].label}</span>
              <small>
                {id === 'findings'
                  ? session.findings.length
                  : id === 'references'
                    ? session.sources.length
                    : id === 'papers'
                      ? session.papers.length
                      : ''}
              </small>
            </button>
          ))}
        </nav>

        <div className="research-rail-stats">
          <span>{session.findings.length} findings</span>
          <span>{session.sources.length} sources</span>
          <span>{session.papers.length} papers</span>
        </div>

        <div className="research-rail-actions">
          <button className="secondary-btn small" onClick={() => void copyLink()} disabled={busy === 'link'}>
            <Icon name="copy" size={13} /> Copy share link
          </button>
          <button className="secondary-btn small" onClick={() => void exportDocx()} disabled={busy === 'docx'}>
            <Icon name="download" size={13} /> Export DOCX
          </button>
          <button className="secondary-btn small" onClick={() => void exportPdf()}>
            <Icon name="download" size={13} /> Export PDF
          </button>
          <button className="text-btn" onClick={() => void exportHtml()}>
            <Icon name="external" size={12} /> Save shareable HTML
          </button>
          <button
            className="text-btn research-delete-session"
            onClick={() => void deleteSession()}
            disabled={state.sessions.length <= 1}
          >
            <Icon name="trash" size={12} /> Delete session
          </button>
        </div>
      </aside>

      <main className="research-main">
        <header className="research-header">
          <div className="research-title-block">
            <AutoField
              className="research-title-input"
              value={session.title}
              ariaLabel="Session title"
              placeholder="Session title"
              onSave={(title) => window.electronAPI.research.updateSession(session.id, { title })}
            />
            <AutoField
              className="research-topic-input"
              value={session.topic}
              ariaLabel="Session topic"
              placeholder="Add a one-line topic the agent should keep in mind…"
              onSave={(topic) => window.electronAPI.research.updateSession(session.id, { topic })}
            />
          </div>
          <div className="research-header-meta">
            <span>{PAGE_META[page].hint}</span>
            <span className="research-saved">Saved locally · Updated {formatDate(session.updatedAt)}</span>
          </div>
        </header>

        {page === 'summary' && (
          <SummaryView session={session} onRefresh={onRefresh} notify={notify} />
        )}
        {page === 'findings' && (
          <FindingsView session={session} onRefresh={onRefresh} notify={notify} />
        )}
        {page === 'papers' && (
          <PapersView session={session} activePaper={activePaper} onRefresh={onRefresh} notify={notify} />
        )}
        {page === 'references' && (
          <ReferencesView session={session} onRefresh={onRefresh} notify={notify} />
        )}
        {page === 'personality' && <PersonalityView notify={notify} />}
      </main>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Summary                                                            */
/* ------------------------------------------------------------------ */

const SummaryView: React.FC<{
  session: ResearchSession
  onRefresh: () => void
  notify: (text: string, kind?: NoticeKind) => void
}> = ({ session, notify }) => {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const rendered = useMemo(
    () => renderCitations(session.summary || '', session.sources, 'apa'),
    [session.summary, session.sources]
  )
  return (
    <section className="research-section">
      <div className="research-section-bar">
        <div>
          <h2>Research summary</h2>
          <p>Everything below is editable. The agent reads this brief before its next run.</p>
        </div>
        <div className="research-view-toggle" role="group" aria-label="Summary view">
          <button className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')}>
            Write
          </button>
          <button className={mode === 'preview' ? 'active' : ''} onClick={() => setMode('preview')}>
            Preview
          </button>
        </div>
      </div>

      {mode === 'edit' ? (
        <div className="research-editor-card">
          <AutoField
            multiline
            rows={22}
            className="research-summary-editor"
            value={session.summary}
            ariaLabel="Research summary Markdown"
            placeholder="Write the research brief in Markdown. Cite saved sources with [[cite:source-id]]."
            onSave={(summary) =>
              window.electronAPI.research
                .updateSession(session.id, { summary })
                .catch((error) => notify(String(error), 'error'))
            }
          />
          <div className="research-editor-foot">
            <span>Markdown · autosaves as you type</span>
            <button
              className="text-btn"
              onClick={() => {
                void navigator.clipboard.writeText(session.summary || '').then(
                  () => notify('Summary copied', 'success'),
                  () => notify('Could not copy the summary', 'error')
                )
              }}
            >
              <Icon name="copy" size={12} /> Copy
            </button>
          </div>
        </div>
      ) : (
        <div className="research-preview-card">
          <MarkdownPreview content={rendered.text} />
          <SummaryBibliography session={session} citedIds={rendered.citedIds} />
        </div>
      )}
    </section>
  )
}

const SummaryBibliography: React.FC<{ session: ResearchSession; citedIds: string[] }> = ({ session, citedIds }) => {
  const references = buildBibliography(session.sources, 'apa', citedIds)
  if (references.length === 0) return null
  return (
    <div className="research-preview-bibliography">
      <h3>References</h3>
      <ol>
        {references.map((reference) => (
          <li key={reference.id}>{reference.text}</li>
        ))}
      </ol>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Findings                                                           */
/* ------------------------------------------------------------------ */

const FindingsView: React.FC<{
  session: ResearchSession
  onRefresh: () => void
  notify: (text: string, kind?: NoticeKind) => void
}> = ({ session, onRefresh, notify }) => {
  const addFinding = async () => {
    try {
      await window.electronAPI.research.addFinding(session.id, {
        title: 'New finding',
        body: '',
      })
      onRefresh()
      notify('Finding added', 'success')
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  const removeFinding = async (finding: ResearchFinding) => {
    if (!window.confirm(`Delete “${finding.title}”?`)) return
    try {
      await window.electronAPI.research.deleteFinding(session.id, finding.id)
      onRefresh()
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  const toggleSource = async (finding: ResearchFinding, source: ResearchSource) => {
    const ids = finding.sourceIds.includes(source.id)
      ? finding.sourceIds.filter((id) => id !== source.id)
      : [...finding.sourceIds, source.id]
    try {
      await window.electronAPI.research.updateFinding(session.id, finding.id, { sourceIds: ids })
      onRefresh()
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  return (
    <section className="research-section">
      <div className="research-section-bar">
        <div>
          <h2>Findings</h2>
          <p>Capture what the evidence actually says, then link the sources you used.</p>
        </div>
        <button className="primary-btn small" onClick={() => void addFinding()}>
          <Icon name="plus" size={14} /> Add finding
        </button>
      </div>

      {session.findings.length === 0 ? (
        <div className="research-empty">
          <Icon name="layers" size={26} />
          <h3>No findings yet</h3>
          <p>Ask Ariadne to research a topic, or add a finding manually. The agent records findings here as it reads.</p>
          <button className="primary-btn small" onClick={() => void addFinding()}>
            <Icon name="plus" size={14} /> Add the first finding
          </button>
        </div>
      ) : (
        <div className="finding-list">
          {session.findings.map((finding) => (
            <article className="finding-card" key={finding.id}>
              <div className="finding-head">
                <AutoField
                  className="finding-title"
                  value={finding.title}
                  ariaLabel="Finding title"
                  placeholder="Finding title"
                  onSave={(title) =>
                    window.electronAPI.research
                      .updateFinding(session.id, finding.id, { title })
                      .catch((error) => notify(String(error), 'error'))
                  }
                />
                <button className="icon-btn" title="Delete finding" onClick={() => void removeFinding(finding)}>
                  <Icon name="trash" size={14} />
                </button>
              </div>
              <AutoField
                multiline
                rows={6}
                className="finding-body"
                value={finding.body}
                ariaLabel="Finding body"
                placeholder="What did you learn? Include numbers and short quotes where they matter."
                onSave={(body) =>
                  window.electronAPI.research
                    .updateFinding(session.id, finding.id, { body })
                    .catch((error) => notify(String(error), 'error'))
                }
              />
              {session.sources.length > 0 && (
                <div className="finding-sources">
                  <span>Sources</span>
                  <div className="finding-source-chips">
                    {session.sources.map((source) => (
                      <button
                        key={source.id}
                        className={finding.sourceIds.includes(source.id) ? 'active' : ''}
                        onClick={() => void toggleSource(finding, source)}
                        title={source.title}
                      >
                        {source.authors ? source.authors.split(';')[0].split(',')[0] : source.title}
                        {source.year ? ` ${source.year}` : ''}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <footer className="finding-foot">Updated {formatDate(finding.updatedAt)}</footer>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ */
/* Papers                                                             */
/* ------------------------------------------------------------------ */

const PapersView: React.FC<{
  session: ResearchSession
  activePaper: ResearchPaper | null
  onRefresh: () => void
  notify: (text: string, kind?: NoticeKind) => void
}> = ({ session, activePaper, onRefresh, notify }) => {
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const [citeSection, setCiteSection] = useState('')
  const [citeSource, setCiteSource] = useState('')

  useEffect(() => {
    if (!activePaper) return
    if (!activePaper.sections.some((section) => section.id === citeSection)) {
      setCiteSection(activePaper.sections[0]?.id || '')
    }
  }, [activePaper, citeSection])

  if (!activePaper) {
    return (
      <section className="research-section">
        <div className="research-section-bar">
          <div>
            <h2>Papers</h2>
            <p>Long-form drafts with live citations and Word export.</p>
          </div>
        </div>
        <div className="research-empty">
          <Icon name="book" size={26} />
          <h3>No papers yet</h3>
          <p>Create a paper and ask Ariadne to write it from the findings and sources in this session.</p>
          <button
            className="primary-btn small"
            onClick={async () => {
              try {
                await window.electronAPI.research.createPaper(session.id, {
                  title: 'Untitled paper',
                  sections: [
                    { heading: 'Abstract', body: '' },
                    { heading: 'Introduction', body: '' },
                    { heading: 'Analysis', body: '' },
                    { heading: 'Conclusion', body: '' },
                  ],
                })
                onRefresh()
              } catch (error) {
                notify(String(error), 'error')
              }
            }}
          >
            <Icon name="plus" size={14} /> New paper
          </button>
        </div>
      </section>
    )
  }

  const patch = (updates: Partial<ResearchPaper>) =>
    window.electronAPI.research
      .updatePaper(session.id, activePaper.id, updates)
      .catch((error) => notify(String(error), 'error'))

  const style = activePaper.citationStyle || 'apa'
  const rendered = renderCitations(
    [activePaper.abstract || '', ...activePaper.sections.map((section) => section.body || '')].join('\n\n'),
    session.sources,
    style
  )
  const renderedBlocks = rendered.text.split(/\n\n+/)
  const abstractPreview = renderedBlocks[0] || ''
  const sectionPreviews = activePaper.sections.map((section, index) => ({
    section,
    text: renderedBlocks[index + 1] || '',
  }))
  const bibliography = buildBibliography(session.sources, style, rendered.citedIds)

  const createPaper = async () => {
    try {
      await window.electronAPI.research.createPaper(session.id, { title: 'Untitled paper' })
      onRefresh()
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  const insertCitation = () => {
    if (!citeSection || !citeSource) return
    const sections = activePaper.sections.map((section) =>
      section.id === citeSection
        ? { ...section, body: `${section.body || ''}${section.body?.trim() ? ' ' : ''}[[cite:${citeSource}]]` }
        : section
    )
    void patch({ sections })
    setCiteSource('')
  }

  const updateSections = (sections: ResearchPaper['sections']) => void patch({ sections })

  return (
    <section className="research-section research-paper-section">
      <div className="research-section-bar">
        <div>
          <h2>Papers</h2>
          <p>Cite sources with tokens such as <code>[[cite:source-id]]</code>. Ariadne formats them for the chosen style.</p>
        </div>
        <div className="research-paper-actions">
          <select
            value={activePaper.id}
            onChange={(event) => {
              void window.electronAPI.research
                .setActivePaper(session.id, event.target.value)
                .then(onRefresh)
                .catch((error) => notify(String(error), 'error'))
            }}
            aria-label="Active paper"
          >
            {session.papers.map((paper) => (
              <option key={paper.id} value={paper.id}>
                {paper.title}
              </option>
            ))}
          </select>
          <button className="secondary-btn small" onClick={() => void createPaper()}>
            <Icon name="plus" size={13} /> New
          </button>
          <button
            className="icon-btn"
            title="Delete paper"
            onClick={async () => {
              if (!window.confirm(`Delete “${activePaper.title}”?`)) return
              try {
                await window.electronAPI.research.deletePaper(session.id, activePaper.id)
                onRefresh()
              } catch (error) {
                notify(String(error), 'error')
              }
            }}
          >
            <Icon name="trash" size={14} />
          </button>
        </div>
      </div>

      <div className="research-paper-toolbar">
        <div className="research-view-toggle" role="group" aria-label="Paper view">
          <button className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')}>
            Edit
          </button>
          <button className={mode === 'preview' ? 'active' : ''} onClick={() => setMode('preview')}>
            Preview
          </button>
        </div>
        <label className="research-inline-field">
          <span>Citation style</span>
          <select
            value={style}
            onChange={(event) => void patch({ citationStyle: event.target.value as CitationStyle })}
          >
            {CITATION_STYLES.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="research-inline-field">
          <span>Insert citation</span>
          <select value={citeSource} onChange={(event) => setCiteSource(event.target.value)}>
            <option value="">Source…</option>
            {session.sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.title}
              </option>
            ))}
          </select>
        </label>
        <label className="research-inline-field">
          <span>into</span>
          <select value={citeSection} onChange={(event) => setCiteSection(event.target.value)}>
            {activePaper.sections.map((section) => (
              <option key={section.id} value={section.id}>
                {section.heading || 'Untitled section'}
              </option>
            ))}
          </select>
        </label>
        <button className="secondary-btn small" onClick={insertCitation} disabled={!citeSource || !citeSection}>
          Insert
        </button>
      </div>

      {mode === 'preview' ? (
        <article className="research-paper-preview">
          <h1>{activePaper.title}</h1>
          {activePaper.subtitle && <p className="research-paper-subtitle">{activePaper.subtitle}</p>}
          {abstractPreview && (
            <>
              <h2>Abstract</h2>
              <MarkdownPreview content={abstractPreview} />
            </>
          )}
          {sectionPreviews.map(({ section, text }) => (
            <section key={section.id}>
              <h2>{section.heading}</h2>
              <MarkdownPreview content={text} />
            </section>
          ))}
          {bibliography.length > 0 && (
            <section className="research-paper-references">
              <h2>References</h2>
              <ol>
                {bibliography.map((reference) => (
                  <li key={reference.id}>{reference.text}</li>
                ))}
              </ol>
            </section>
          )}
        </article>
      ) : (
        <div className="research-paper-editor">
          <AutoField
            className="research-paper-title"
            value={activePaper.title}
            ariaLabel="Paper title"
            placeholder="Paper title"
            onSave={(title) => void patch({ title })}
          />
          <AutoField
            className="research-paper-subtitle-input"
            value={activePaper.subtitle}
            ariaLabel="Paper subtitle"
            placeholder="Subtitle (optional)"
            onSave={(subtitle) => void patch({ subtitle })}
          />
          <label className="research-paper-abstract-label">
            <span>Abstract</span>
            <AutoField
              multiline
              rows={5}
              className="research-paper-abstract"
              value={activePaper.abstract}
              ariaLabel="Paper abstract"
              placeholder="A short abstract. Citations work here too."
              onSave={(abstract) => void patch({ abstract })}
            />
          </label>

          <div className="research-paper-sections">
            {activePaper.sections.map((section, index) => (
              <div className="research-paper-block" key={section.id}>
                <div className="research-paper-block-head">
                  <span className="research-paper-block-index">{index + 1}</span>
                  <AutoField
                    className="research-paper-heading"
                    value={section.heading}
                    ariaLabel="Section heading"
                    onSave={(heading) => {
                      const sections = activePaper.sections.map((candidate) =>
                        candidate.id === section.id ? { ...candidate, heading } : candidate
                      )
                      updateSections(sections)
                    }}
                  />
                  <button
                    className="icon-btn"
                    title="Move up"
                    disabled={index === 0}
                    onClick={() => {
                      const next = [...activePaper.sections]
                      const [moved] = next.splice(index, 1)
                      next.splice(index - 1, 0, moved)
                      updateSections(next)
                    }}
                  >
                    <Icon name="back" size={13} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Move down"
                    disabled={index === activePaper.sections.length - 1}
                    onClick={() => {
                      const next = [...activePaper.sections]
                      const [moved] = next.splice(index, 1)
                      next.splice(index + 1, 0, moved)
                      updateSections(next)
                    }}
                  >
                    <Icon name="forward" size={13} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Delete section"
                    onClick={() => updateSections(activePaper.sections.filter((candidate) => candidate.id !== section.id))}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>
                <AutoField
                  multiline
                  rows={10}
                  className="research-paper-body"
                  value={section.body}
                  ariaLabel={`${section.heading} body`}
                  placeholder="Write this section. Use [[cite:source-id]] to cite a saved reference."
                  onSave={(body) => {
                    const sections = activePaper.sections.map((candidate) =>
                      candidate.id === section.id ? { ...candidate, body } : candidate
                    )
                    updateSections(sections)
                  }}
                />
              </div>
            ))}
          </div>
          <button
            className="secondary-btn small research-add-section"
            onClick={() =>
              updateSections([
                ...activePaper.sections,
                { id: `sec-${Date.now().toString(36)}`, heading: 'New section', body: '' },
              ])
            }
          >
            <Icon name="plus" size={13} /> Add section
          </button>
        </div>
      )}
    </section>
  )
}

/* ------------------------------------------------------------------ */
/* References                                                         */
/* ------------------------------------------------------------------ */

const REFERENCE_TYPES: Array<{ id: ReferenceType; label: string }> = [
  { id: 'journal', label: 'Journal article' },
  { id: 'book', label: 'Book' },
  { id: 'chapter', label: 'Book chapter' },
  { id: 'conference', label: 'Conference paper' },
  { id: 'website', label: 'Website' },
  { id: 'report', label: 'Report' },
  { id: 'thesis', label: 'Thesis' },
  { id: 'news', label: 'News article' },
  { id: 'other', label: 'Other' },
]

const EMPTY_SOURCE: {
  type: ReferenceType
  title: string
  authors: string
  year: string
  container: string
  publisher: string
  place: string
  volume: string
  issue: string
  pages: string
  url: string
  doi: string
} = {
  type: 'website',
  title: '',
  authors: '',
  year: '',
  container: '',
  publisher: '',
  place: '',
  volume: '',
  issue: '',
  pages: '',
  url: '',
  doi: '',
}

const ReferencesView: React.FC<{
  session: ResearchSession
  onRefresh: () => void
  notify: (text: string, kind?: NoticeKind) => void
}> = ({ session, onRefresh, notify }) => {
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState({ ...EMPTY_SOURCE })
  const [style, setStyle] = useState<CitationStyle>('apa')

  const addSource = async () => {
    if (!draft.title.trim() && !draft.url.trim()) {
      notify('Add at least a title or URL for the source.', 'warning')
      return
    }
    try {
      await window.electronAPI.research.addSource(session.id, {
        ...draft,
        accessedAt: Date.now(),
      })
      setDraft({ ...EMPTY_SOURCE })
      setAdding(false)
      onRefresh()
      notify('Reference saved', 'success')
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  const bibliography = buildBibliography(session.sources, style)

  return (
    <section className="research-section">
      <div className="research-section-bar">
        <div>
          <h2>References</h2>
          <p>Structured source records. Ariadne formats each one in six citation styles and exports them with your papers.</p>
        </div>
        <div className="research-paper-actions">
          <select value={style} onChange={(event) => setStyle(event.target.value as CitationStyle)} aria-label="Bibliography style">
            {CITATION_STYLES.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.short}
              </option>
            ))}
          </select>
          <button className="primary-btn small" onClick={() => setAdding((open) => !open)}>
            <Icon name="plus" size={14} /> Add source
          </button>
        </div>
      </div>

      {adding && (
        <div className="research-source-form">
          <div className="research-source-form-grid">
            <label>
              <span>Type</span>
              <select
                value={draft.type}
                onChange={(event) => setDraft((current) => ({ ...current, type: event.target.value as ReferenceType }))}
              >
                {REFERENCE_TYPES.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="wide">
              <span>Title</span>
              <input value={draft.title} onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} placeholder="Article or page title" />
            </label>
            <label className="wide">
              <span>Authors</span>
              <input value={draft.authors} onChange={(event) => setDraft((current) => ({ ...current, authors: event.target.value }))} placeholder="Doe, Jane; Smith, John" />
            </label>
            <label>
              <span>Year</span>
              <input value={draft.year} onChange={(event) => setDraft((current) => ({ ...current, year: event.target.value }))} placeholder="2026" />
            </label>
            <label>
              <span>Container / journal</span>
              <input value={draft.container} onChange={(event) => setDraft((current) => ({ ...current, container: event.target.value }))} />
            </label>
            <label>
              <span>Publisher</span>
              <input value={draft.publisher} onChange={(event) => setDraft((current) => ({ ...current, publisher: event.target.value }))} />
            </label>
            <label>
              <span>Volume</span>
              <input value={draft.volume} onChange={(event) => setDraft((current) => ({ ...current, volume: event.target.value }))} />
            </label>
            <label>
              <span>Issue</span>
              <input value={draft.issue} onChange={(event) => setDraft((current) => ({ ...current, issue: event.target.value }))} />
            </label>
            <label>
              <span>Pages</span>
              <input value={draft.pages} onChange={(event) => setDraft((current) => ({ ...current, pages: event.target.value }))} />
            </label>
            <label className="wide">
              <span>URL</span>
              <input value={draft.url} onChange={(event) => setDraft((current) => ({ ...current, url: event.target.value }))} placeholder="https://…" />
            </label>
            <label>
              <span>DOI</span>
              <input value={draft.doi} onChange={(event) => setDraft((current) => ({ ...current, doi: event.target.value }))} placeholder="10.…" />
            </label>
          </div>
          <div className="research-source-form-actions">
            <button className="text-btn" onClick={() => setAdding(false)}>
              Cancel
            </button>
            <button className="primary-btn small" onClick={() => void addSource()}>
              <Icon name="check" size={13} /> Save reference
            </button>
          </div>
        </div>
      )}

      {session.sources.length === 0 ? (
        <div className="research-empty">
          <Icon name="copy" size={26} />
          <h3>No references yet</h3>
          <p>The agent saves pages it reads. You can also add a reference by hand with the fields a citation manager needs.</p>
        </div>
      ) : (
        <div className="reference-list">
          {session.sources.map((source) => (
            <ReferenceCard
              key={source.id}
              session={session}
              source={source}
              style={style}
              onRefresh={onRefresh}
              notify={notify}
            />
          ))}
        </div>
      )}

      {bibliography.length > 0 && (
        <div className="research-bibliography">
          <div className="research-section-bar compact">
            <h3>Formatted bibliography</h3>
            <button
              className="text-btn"
              onClick={() => {
                void navigator.clipboard.writeText(bibliography.map((entry) => entry.text).join('\n\n')).then(
                  () => notify('Bibliography copied', 'success'),
                  () => notify('Could not copy the bibliography', 'error')
                )
              }}
            >
              <Icon name="copy" size={12} /> Copy all
            </button>
          </div>
          <ol>
            {bibliography.map((entry) => (
              <li key={entry.id} value={entry.number}>
                {entry.text}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  )
}

const ReferenceCard: React.FC<{
  session: ResearchSession
  source: ResearchSource
  style: CitationStyle
  onRefresh: () => void
  notify: (text: string, kind?: NoticeKind) => void
}> = ({ session, source, style, onRefresh, notify }) => {
  const save = (patch: Partial<ResearchSource>) =>
    window.electronAPI.research
      .updateSource(session.id, source.id, patch)
      .then(onRefresh)
      .catch((error) => notify(String(error), 'error'))

  return (
    <details className="reference-card">
      <summary>
        <span className="reference-type">{source.type}</span>
        <span className="reference-summary-title">{source.title}</span>
        <span className="reference-summary-meta">
          {[source.authors, source.year].filter(Boolean).join(' · ') || 'No author yet'}
        </span>
      </summary>
      <div className="reference-body">
        <p className="reference-formatted">{formatBibliographyEntry(source, style)}</p>
        <div className="research-source-form-grid">
          <label>
            <span>Type</span>
            <select value={source.type} onChange={(event) => void save({ type: event.target.value as ReferenceType })}>
              {REFERENCE_TYPES.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>
          <label className="wide">
            <span>Title</span>
            <AutoField value={source.title} onSave={(title) => void save({ title })} ariaLabel="Reference title" />
          </label>
          <label className="wide">
            <span>Authors</span>
            <AutoField value={source.authors} onSave={(authors) => void save({ authors })} ariaLabel="Reference authors" placeholder="Doe, Jane; Smith, John" />
          </label>
          <label>
            <span>Year</span>
            <AutoField value={source.year} onSave={(year) => void save({ year })} ariaLabel="Reference year" />
          </label>
          <label>
            <span>Container</span>
            <AutoField value={source.container} onSave={(container) => void save({ container })} ariaLabel="Reference container" />
          </label>
          <label>
            <span>Publisher</span>
            <AutoField value={source.publisher} onSave={(publisher) => void save({ publisher })} ariaLabel="Reference publisher" />
          </label>
          <label>
            <span>Place</span>
            <AutoField value={source.place} onSave={(place) => void save({ place })} ariaLabel="Reference place" />
          </label>
          <label>
            <span>Volume</span>
            <AutoField value={source.volume} onSave={(volume) => void save({ volume })} ariaLabel="Reference volume" />
          </label>
          <label>
            <span>Issue</span>
            <AutoField value={source.issue} onSave={(issue) => void save({ issue })} ariaLabel="Reference issue" />
          </label>
          <label>
            <span>Pages</span>
            <AutoField value={source.pages} onSave={(pages) => void save({ pages })} ariaLabel="Reference pages" />
          </label>
          <label className="wide">
            <span>URL</span>
            <AutoField value={source.url} onSave={(url) => void save({ url })} ariaLabel="Reference URL" />
          </label>
          <label>
            <span>DOI</span>
            <AutoField value={source.doi} onSave={(doi) => void save({ doi })} ariaLabel="Reference DOI" />
          </label>
        </div>
        <div className="research-source-form-actions">
          <button
            className="text-btn"
            onClick={() => {
              void navigator.clipboard.writeText(formatBibliographyEntry(source, style)).then(
                () => notify('Reference copied', 'success'),
                () => notify('Could not copy the reference', 'error')
              )
            }}
          >
            <Icon name="copy" size={12} /> Copy formatted reference
          </button>
          <button
            className="text-btn danger"
            onClick={async () => {
              if (!window.confirm(`Delete “${source.title}” from this session?`)) return
              try {
                await window.electronAPI.research.deleteSource(session.id, source.id)
                onRefresh()
              } catch (error) {
                notify(String(error), 'error')
              }
            }}
          >
            <Icon name="trash" size={12} /> Delete
          </button>
        </div>
      </div>
    </details>
  )
}

/* ------------------------------------------------------------------ */
/* Personality vault                                                  */
/* ------------------------------------------------------------------ */

const PersonalityView: React.FC<{ notify: (text: string, kind?: NoticeKind) => void }> = ({ notify }) => {
  const [notes, setNotes] = useState<PersonalityNoteDTO[]>([])
  const [selected, setSelected] = useState<string>('')
  const [draft, setDraft] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [newNote, setNewNote] = useState('')

  const loadNotes = useCallback(async (keep?: string) => {
    try {
      const list = await window.electronAPI.personality.list()
      setNotes(list)
      const next = keep || selected || list.find((note) => note.name === 'Profile.md')?.name || list[0]?.name || ''
      if (next) {
        setSelected(next)
        const note = await window.electronAPI.personality.read(next)
        setDraft(note?.content || '')
      }
    } catch (error) {
      notify(String(error), 'error')
    } finally {
      setLoading(false)
    }
  }, [notify, selected])

  useEffect(() => {
    void loadNotes()
    // Run once: the selected note is managed locally afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const selectNote = async (name: string) => {
    setSelected(name)
    try {
      const note = await window.electronAPI.personality.read(name)
      setDraft(note?.content || '')
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  const save = async () => {
    if (!selected) return
    setSaving(true)
    try {
      await window.electronAPI.personality.save(selected, draft)
      notify(`${selected} saved`, 'success')
      await loadNotes(selected)
    } catch (error) {
      notify(String(error), 'error')
    } finally {
      setSaving(false)
    }
  }

  const createNote = async () => {
    const name = newNote.trim().replace(/\.md$/i, '')
    if (!name) return
    try {
      await window.electronAPI.personality.create(`${name}.md`, `# ${name}\n\n`)
      setNewNote('')
      await loadNotes(`${name}.md`)
      notify('Note created', 'success')
    } catch (error) {
      notify(String(error), 'error')
    }
  }

  return (
    <section className="research-section">
      <div className="research-section-bar">
        <div>
          <h2>Personality vault</h2>
          <p>Plain Markdown notes in your Ariadne profile folder. The agent reads them when filling forms and writing for you.</p>
        </div>
        <div className="research-paper-actions">
          <button
            className="secondary-btn small"
            onClick={() => {
              void window.electronAPI.personality
                .openFolder()
                .catch((error) => notify(String(error), 'error'))
            }}
          >
            <Icon name="folder" size={13} /> Open folder
          </button>
          {selected && (
            <button className="primary-btn small" onClick={() => void save()} disabled={saving}>
              <Icon name="check" size={13} /> {saving ? 'Saving…' : 'Save note'}
            </button>
          )}
        </div>
      </div>

      <div className="personality-layout">
        <aside className="personality-notes">
          {loading ? (
            <p className="research-muted">Loading notes…</p>
          ) : (
            notes.map((note) => (
              <button
                key={note.name}
                className={selected === note.name ? 'active' : ''}
                onClick={() => void selectNote(note.name)}
              >
                <Icon name="copy" size={13} />
                <span>{note.name.replace(/\.md$/i, '')}</span>
              </button>
            ))
          )}
          <div className="personality-new-note">
            <input
              value={newNote}
              onChange={(event) => setNewNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void createNote()
              }}
              placeholder="New note name"
              aria-label="New personality note name"
            />
            <button className="icon-btn" onClick={() => void createNote()} disabled={!newNote.trim()} title="Create note">
              <Icon name="plus" size={14} />
            </button>
          </div>
        </aside>

        <div className="personality-editor">
          {selected ? (
            <>
              <div className="personality-editor-head">
                <strong>{selected}</strong>
                <span>Markdown · {draft.length.toLocaleString()} characters</span>
              </div>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                spellCheck
                aria-label={`${selected} content`}
              />
              {selected === 'Profile.md' && (
                <p className="personality-note">
                  Keep this factual and reusable. Passwords, one-time codes, government IDs and payment details are
                  never stored in the vault and never filled by the agent.
                </p>
              )}
            </>
          ) : (
            <div className="research-empty">
              <Icon name="user" size={26} />
              <h3>No notes yet</h3>
              <p>Create a note to tell Ariadne how you write and what to put in forms. Notes stay on this device.</p>
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
