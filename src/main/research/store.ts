import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'
import { log } from '../safe-logger'
import {
  CitationStyle,
  NewSourceInput,
  ResearchFinding,
  ResearchPaper,
  ResearchPaperSection,
  ResearchSession,
  ResearchSource,
  ResearchState,
  ReferenceType,
} from '../../shared/research'

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function now(): number {
  return Date.now()
}

function clean(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function normalizeUrl(raw: string): string {
  const value = clean(raw)
  if (!value) return ''
  try {
    const url = new URL(value)
    url.hash = ''
    return url.toString().replace(/\/$/, '').toLowerCase()
  } catch {
    return value.toLowerCase()
  }
}

function defaultSummary(): string {
  return `## Research overview

This workspace collects the sources, findings and draft papers produced in Ariadne.

### How to use it

- Ask the agent to research a topic. It opens real browser tabs, reads them, and records findings here.
- Use **Add source** or let the agent cite a page automatically.
- Insert citations into a paper with \`[[cite:source-id]]\`; Ariadne formats the in-text citation and bibliography.
- Edit anything on this page. Changes are saved locally and the agent sees them on its next run.
- Share this page with **Copy link** (\`//ariadne/session/summary\`) or export it to DOCX.
`
}

function emptySession(title: string, topic: string, chatSessionId?: string): ResearchSession {
  const timestamp = now()
  return {
    id: uid('session'),
    title: title || 'Untitled research',
    topic: topic || '',
    summary: defaultSummary(),
    findings: [],
    sources: [],
    papers: [],
    activePaperId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    chatSessionId: chatSessionId || undefined,
  }
}

function blankPaper(title = 'Untitled paper'): ResearchPaper {
  const timestamp = now()
  return {
    id: uid('paper'),
    title,
    subtitle: '',
    abstract: '',
    sections: [
      { id: uid('sec'), heading: 'Introduction', body: '' },
      { id: uid('sec'), heading: 'Analysis', body: '' },
      { id: uid('sec'), heading: 'Conclusion', body: '' },
    ],
    sourceIds: [],
    citationStyle: 'apa',
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

export class ResearchStore {
  private filePath: string | null = null
  private state: ResearchState = { sessions: [], activeSessionId: null }
  private loaded = false
  onChange: (() => void) | null = null

  private getFile(): string {
    if (!this.filePath) {
      const dir = path.join(app.getPath('userData'), 'research')
      fs.mkdirSync(dir, { recursive: true })
      this.filePath = path.join(dir, 'sessions.json')
    }
    return this.filePath
  }

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    const file = this.getFile()
    try {
      if (fs.existsSync(file)) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as ResearchState
        if (parsed && Array.isArray(parsed.sessions)) {
          this.state = {
            sessions: parsed.sessions.map((session) => this.normalizeSession(session)),
            activeSessionId: parsed.activeSessionId ?? parsed.sessions[0]?.id ?? null,
          }
        }
      }
    } catch (error) {
      log.warn('[Research] Could not load sessions:', error)
    }
    if (this.state.sessions.length === 0) {
      const session = emptySession('Research workspace', '')
      this.state = { sessions: [session], activeSessionId: session.id }
      this.persist()
    }
  }

  private normalizeSession(raw: Partial<ResearchSession>): ResearchSession {
    const timestamp = now()
    return {
      id: raw.id || uid('session'),
      title: raw.title || 'Untitled research',
      topic: raw.topic || '',
      summary: typeof raw.summary === 'string' ? raw.summary : defaultSummary(),
      findings: Array.isArray(raw.findings) ? raw.findings : [],
      sources: Array.isArray(raw.sources) ? raw.sources : [],
      papers: Array.isArray(raw.papers) ? raw.papers : [],
      activePaperId: raw.activePaperId ?? raw.papers?.[0]?.id ?? null,
      createdAt: raw.createdAt || timestamp,
      updatedAt: raw.updatedAt || timestamp,
      chatSessionId:
        typeof raw.chatSessionId === 'string' && raw.chatSessionId.trim()
          ? raw.chatSessionId.trim().slice(0, 160)
          : undefined,
    }
  }

  private persist(): void {
    try {
      const file = this.getFile()
      const temp = `${file}.tmp`
      fs.writeFileSync(temp, JSON.stringify(this.state, null, 2), 'utf-8')
      fs.renameSync(temp, file)
    } catch (error) {
      log.error('[Research] Could not save sessions:', error)
    }
  }

  private changed(): void {
    this.persist()
    try {
      this.onChange?.()
    } catch (error) {
      log.warn('[Research] Change listener failed:', error)
    }
  }

  private session(sessionId?: string): ResearchSession {
    this.ensureLoaded()
    const id = sessionId || this.state.activeSessionId
    const found = id ? this.state.sessions.find((session) => session.id === id) : undefined
    if (!found) {
      const fallback = this.state.sessions[0]
      if (!fallback) throw new Error('No research session exists')
      this.state.activeSessionId = fallback.id
      return fallback
    }
    return found
  }

  getState(): ResearchState {
    this.ensureLoaded()
    return JSON.parse(JSON.stringify(this.state)) as ResearchState
  }

  getActiveSession(): ResearchSession {
    return JSON.parse(JSON.stringify(this.session())) as ResearchSession
  }

  getSession(sessionId?: string): ResearchSession {
    return JSON.parse(JSON.stringify(this.session(sessionId))) as ResearchSession
  }

  /** Look up a research session without falling back to the active/first one. */
  findSession(sessionId?: string): ResearchSession | null {
    this.ensureLoaded()
    if (!sessionId) return null
    const found = this.state.sessions.find((session) => session.id === sessionId)
    return found ? (JSON.parse(JSON.stringify(found)) as ResearchSession) : null
  }

  hasSession(sessionId?: string): boolean {
    this.ensureLoaded()
    return Boolean(sessionId && this.state.sessions.some((session) => session.id === sessionId))
  }

  createSession(title: string, topic = '', chatSessionId?: string): ResearchSession {
    this.ensureLoaded()
    const session = emptySession(clean(title) || 'Untitled research', clean(topic), chatSessionId)
    this.state.sessions.unshift(session)
    this.state.activeSessionId = session.id
    this.changed()
    return JSON.parse(JSON.stringify(session)) as ResearchSession
  }

  /** Link (or clear) the chat session this research workspace belongs to. */
  setChatSession(sessionId: string | undefined, chatSessionId: string | undefined): ResearchSession | null {
    this.ensureLoaded()
    const target = sessionId
      ? this.state.sessions.find((entry) => entry.id === sessionId)
      : this.state.sessions.find((entry) => entry.id === this.state.activeSessionId)
    if (!target) return null
    const next = clean(chatSessionId || '') || undefined
    if (target.chatSessionId === next) return JSON.parse(JSON.stringify(target)) as ResearchSession
    target.chatSessionId = next
    this.changed()
    return JSON.parse(JSON.stringify(target)) as ResearchSession
  }

  /** Clear chat linkage from every research session that belonged to a deleted chat. */
  unlinkChatSession(chatSessionId: string): number {
    this.ensureLoaded()
    let count = 0
    for (const session of this.state.sessions) {
      if (session.chatSessionId !== chatSessionId) continue
      delete session.chatSessionId
      count += 1
    }
    if (count > 0) this.changed()
    return count
  }

  setActiveSession(sessionId: string): ResearchState {
    this.ensureLoaded()
    if (this.state.sessions.some((session) => session.id === sessionId)) {
      this.state.activeSessionId = sessionId
      this.changed()
    }
    return this.getState()
  }

  deleteSession(sessionId: string): ResearchState {
    this.ensureLoaded()
    this.state.sessions = this.state.sessions.filter((session) => session.id !== sessionId)
    if (this.state.sessions.length === 0) {
      const session = emptySession('Research workspace', '')
      this.state.sessions.push(session)
      this.state.activeSessionId = session.id
    } else if (!this.state.sessions.some((session) => session.id === this.state.activeSessionId)) {
      this.state.activeSessionId = this.state.sessions[0].id
    }
    this.changed()
    return this.getState()
  }

  updateSession(
    sessionId: string | undefined,
    patch: { title?: string; topic?: string; summary?: string; appendSummary?: string }
  ): ResearchSession {
    const session = this.session(sessionId)
    if (patch.title !== undefined) session.title = clean(patch.title) || session.title
    if (patch.topic !== undefined) session.topic = clean(patch.topic)
    if (patch.summary !== undefined) session.summary = String(patch.summary)
    if (patch.appendSummary) {
      session.summary = `${session.summary || ''}${session.summary ? '\n\n' : ''}${patch.appendSummary}`
    }
    session.updatedAt = now()
    this.changed()
    return this.getSession(session.id)
  }

  addOrUpdateSource(input: NewSourceInput, sessionId?: string): ResearchSource {
    const session = this.session(sessionId)
    const timestamp = now()
    const urlKey = normalizeUrl(clean(input.url))
    const doiKey = clean(input.doi).toLowerCase()
    const existing = session.sources.find((source) => {
      if (urlKey && normalizeUrl(source.url) === urlKey) return true
      if (doiKey && clean(source.doi).toLowerCase() === doiKey) return true
      return false
    })

    const title = clean(input.title)
    const fields: Omit<ResearchSource, 'id' | 'createdAt' | 'updatedAt'> = {
      type: (input.type || 'website') as ReferenceType,
      title: title || 'Untitled source',
      authors: clean(input.authors),
      year: clean(input.year),
      container: clean(input.container),
      publisher: clean(input.publisher),
      place: clean(input.place),
      volume: clean(input.volume),
      issue: clean(input.issue),
      pages: clean(input.pages),
      url: clean(input.url),
      doi: clean(input.doi),
      accessedAt: input.accessedAt || timestamp,
      notes: clean(input.notes),
    }

    if (existing) {
      for (const [key, value] of Object.entries(fields) as Array<[keyof typeof fields, string | number]>) {
        if (key === 'accessedAt') {
          if (!existing.accessedAt) existing.accessedAt = Number(value)
          continue
        }
        if (value && !clean(existing[key] as string)) {
          ;(existing as unknown as Record<string, unknown>)[key] = value
        }
      }
      existing.updatedAt = timestamp
      session.updatedAt = timestamp
      this.changed()
      return JSON.parse(JSON.stringify(existing)) as ResearchSource
    }

    const source: ResearchSource = {
      id: uid('src'),
      ...fields,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    session.sources.push(source)
    session.updatedAt = timestamp
    this.changed()
    return JSON.parse(JSON.stringify(source)) as ResearchSource
  }

  updateSource(sourceId: string, patch: Partial<NewSourceInput>, sessionId?: string): ResearchSource | null {
    const session = this.session(sessionId)
    const source = session.sources.find((candidate) => candidate.id === sourceId)
    if (!source) return null
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      ;(source as unknown as Record<string, unknown>)[key] = value
    }
    source.updatedAt = now()
    session.updatedAt = source.updatedAt
    this.changed()
    return JSON.parse(JSON.stringify(source)) as ResearchSource
  }

  deleteSource(sourceId: string, sessionId?: string): ResearchState {
    const session = this.session(sessionId)
    session.sources = session.sources.filter((source) => source.id !== sourceId)
    for (const finding of session.findings) {
      finding.sourceIds = finding.sourceIds.filter((id) => id !== sourceId)
    }
    for (const paper of session.papers) {
      paper.sourceIds = paper.sourceIds.filter((id) => id !== sourceId)
      paper.sections = paper.sections.map((section) => ({
        ...section,
        body: section.body.replace(new RegExp(`\\[\\[cite:${sourceId}(?:[^\\]]*)\\]\\]`, 'g'), ''),
      }))
    }
    session.updatedAt = now()
    this.changed()
    return this.getState()
  }

  addFinding(
    input: { title: string; body: string; sourceIds?: string[] },
    sessionId?: string
  ): ResearchFinding {
    const session = this.session(sessionId)
    const timestamp = now()
    const sourceIds = Array.from(new Set((input.sourceIds || []).filter((id) => session.sources.some((s) => s.id === id))))
    // If the agent pasted source URLs into the finding, attach matching
    // references automatically instead of silently dropping the citation.
    for (const source of session.sources) {
      if (source.url && input.body.includes(source.url) && !sourceIds.includes(source.id)) {
        sourceIds.push(source.id)
      }
    }
    const finding: ResearchFinding = {
      id: uid('finding'),
      title: clean(input.title) || 'Finding',
      body: String(input.body ?? ''),
      sourceIds,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    session.findings.unshift(finding)
    session.updatedAt = timestamp
    this.changed()
    return JSON.parse(JSON.stringify(finding)) as ResearchFinding
  }

  updateFinding(
    findingId: string,
    patch: { title?: string; body?: string; sourceIds?: string[] },
    sessionId?: string
  ): ResearchFinding | null {
    const session = this.session(sessionId)
    const finding = session.findings.find((candidate) => candidate.id === findingId)
    if (!finding) return null
    if (patch.title !== undefined) finding.title = clean(patch.title) || finding.title
    if (patch.body !== undefined) finding.body = String(patch.body)
    if (patch.sourceIds !== undefined) {
      finding.sourceIds = patch.sourceIds.filter((id) => session.sources.some((source) => source.id === id))
    }
    finding.updatedAt = now()
    session.updatedAt = finding.updatedAt
    this.changed()
    return JSON.parse(JSON.stringify(finding)) as ResearchFinding
  }

  deleteFinding(findingId: string, sessionId?: string): ResearchState {
    const session = this.session(sessionId)
    session.findings = session.findings.filter((finding) => finding.id !== findingId)
    session.updatedAt = now()
    this.changed()
    return this.getState()
  }

  createPaper(
    input: { title?: string; subtitle?: string; abstract?: string; citationStyle?: CitationStyle; sections?: ResearchPaperSection[] },
    sessionId?: string
  ): ResearchPaper {
    const session = this.session(sessionId)
    const paper = blankPaper(clean(input.title) || 'Untitled paper')
    if (input.subtitle !== undefined) paper.subtitle = clean(input.subtitle)
    if (input.abstract !== undefined) paper.abstract = String(input.abstract)
    if (input.citationStyle) paper.citationStyle = input.citationStyle
    if (Array.isArray(input.sections) && input.sections.length > 0) {
      paper.sections = input.sections.map((section) => ({
        id: section.id || uid('sec'),
        heading: clean(section.heading) || 'Section',
        body: String(section.body ?? ''),
      }))
    }
    session.papers.unshift(paper)
    session.activePaperId = paper.id
    session.updatedAt = paper.createdAt
    this.changed()
    return JSON.parse(JSON.stringify(paper)) as ResearchPaper
  }

  updatePaper(
    paperId: string,
    patch: {
      title?: string
      subtitle?: string
      abstract?: string
      citationStyle?: CitationStyle
      sections?: ResearchPaperSection[]
      sourceIds?: string[]
    },
    sessionId?: string
  ): ResearchPaper | null {
    const session = this.session(sessionId)
    const paper = session.papers.find((candidate) => candidate.id === paperId)
    if (!paper) return null
    if (patch.title !== undefined) paper.title = clean(patch.title) || paper.title
    if (patch.subtitle !== undefined) paper.subtitle = String(patch.subtitle)
    if (patch.abstract !== undefined) paper.abstract = String(patch.abstract)
    if (patch.citationStyle) paper.citationStyle = patch.citationStyle
    if (patch.sourceIds) paper.sourceIds = Array.from(new Set(patch.sourceIds))
    if (patch.sections) {
      paper.sections = patch.sections.map((section) => ({
        id: section.id || uid('sec'),
        heading: clean(section.heading) || 'Section',
        body: String(section.body ?? ''),
      }))
    }
    paper.updatedAt = now()
    session.updatedAt = paper.updatedAt
    this.changed()
    return JSON.parse(JSON.stringify(paper)) as ResearchPaper
  }

  setActivePaper(paperId: string | null, sessionId?: string): ResearchState {
    const session = this.session(sessionId)
    session.activePaperId = paperId && session.papers.some((paper) => paper.id === paperId) ? paperId : null
    this.changed()
    return this.getState()
  }

  deletePaper(paperId: string, sessionId?: string): ResearchState {
    const session = this.session(sessionId)
    session.papers = session.papers.filter((paper) => paper.id !== paperId)
    if (session.activePaperId === paperId) session.activePaperId = session.papers[0]?.id ?? null
    session.updatedAt = now()
    this.changed()
    return this.getState()
  }

  /** Compact text injected into the agent prompt. */
  getContext(sessionId?: string, maxChars = 9000): string {
    const session = this.session(sessionId)
    const parts: string[] = []
    parts.push(`# Research session: ${session.title}`)
    if (session.topic) parts.push(`Topic: ${session.topic}`)
    parts.push(`Session id: ${session.id}`)
    if (session.summary.trim()) {
      parts.push(`## Current session summary\n${session.summary.slice(0, 3500)}`)
    }
    if (session.findings.length > 0) {
      parts.push('## Recorded findings')
      for (const finding of session.findings.slice(0, 12)) {
        parts.push(`### ${finding.title}\n${finding.body.slice(0, 1200)}`)
      }
    }
    if (session.sources.length > 0) {
      parts.push('## Saved references')
      for (const source of session.sources.slice(0, 40)) {
        parts.push(
          `- [${source.id}] ${source.title}${source.authors ? ` — ${source.authors}` : ''}${source.year ? ` (${source.year})` : ''}${source.url ? ` ${source.url}` : ''}`
        )
      }
    }
    if (session.papers.length > 0) {
      parts.push('## Papers')
      for (const paper of session.papers) {
        parts.push(`- [${paper.id}] ${paper.title} (${paper.sections.length} sections, ${paper.citationStyle})`)
      }
    }
    return parts.join('\n\n').slice(0, maxChars)
  }
}

export const researchStore = new ResearchStore()
