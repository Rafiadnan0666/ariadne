/**
 * Session linkage summaries shared between the main process and the renderer.
 *
 * A chat is the top-level unit of work. Research sessions, designs and
 * documents record which chat/research session created them, and the chat
 * history list shows those connections so any artifact can be reopened in the
 * context it came from.
 */

export interface LinkedResearchSummary {
  id: string
  title: string
  topic: string
  updatedAt: number
  sources: number
  findings: number
  papers: number
}

export interface LinkedArtifactSummary {
  id: string
  title: string
  updatedAt: number
  meta?: string
}

export interface SessionReferenceSummary {
  id: string
  title: string
  url?: string
  kind: 'web' | 'source'
  sourceId?: string
}

export interface ChatSessionLinks {
  researchSessions: LinkedResearchSummary[]
  designs: LinkedArtifactSummary[]
  docs: LinkedArtifactSummary[]
  references: SessionReferenceSummary[]
}

export interface ChatSessionSummary extends ChatSessionLinks {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  preview: string
}

export interface LinkedChatSummary {
  id: string
  title: string
  updatedAt: number
  messageCount: number
}

export interface SessionLinkOptions {
  chatSessionId?: string
  researchSessionId?: string
}

export function cleanSessionId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const id = value.trim().slice(0, 160)
  return id || undefined
}

export function cleanSessionIds(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of value) {
    const id = cleanSessionId(entry)
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result.slice(0, 200)
}
