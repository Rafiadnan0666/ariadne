import type { DesignDocument } from '../../shared/design'
import type { DocDocument } from '../../shared/docs'
import type { ResearchSession } from '../../shared/research'
import {
  ChatSessionLinks,
  LinkedArtifactSummary,
  LinkedResearchSummary,
  SessionLinkOptions,
  SessionReferenceSummary,
  cleanSessionId,
} from '../../shared/sessions'
import { ChatLinkKind, chatSessionStore } from '../ai/chat-sessions'
import { designStore } from '../design/store'
import { docsStore } from '../docs/store'
import { researchStore } from '../research/store'

export interface LinkContext {
  chatSessionId?: string
  researchSessionId?: string
}

function validChat(chatSessionId?: string | null) {
  const id = cleanSessionId(chatSessionId)
  if (!id) return null
  return chatSessionStore.get(id) || null
}

function validResearch(researchSessionId?: string | null): ResearchSession | null {
  const id = cleanSessionId(researchSessionId)
  if (!id) return null
  return researchStore.findSession(id)
}

function chatIdOfResearch(research: ResearchSession | null): string | undefined {
  const candidate = cleanSessionId(research?.chatSessionId)
  return candidate && validChat(candidate) ? candidate : undefined
}

function pushUnique(list: string[], value?: string): string[] {
  if (!value) return list
  return list.includes(value) ? list : [...list, value]
}

export function getActiveChatSessionId(): string | undefined {
  const active = cleanSessionId(chatSessionStore.getState().activeSessionId)
  return active && validChat(active) ? active : undefined
}

/**
 * Find or create the research workspace owned by a chat session. The chat is
 * the top-level work unit, so every chat gets its own research workspace the
 * first time it needs one.
 */
export function ensureResearchForChat(
  chatSessionIdInput: string,
  options: { title?: string; topic?: string; adoptActive?: boolean } = {}
): LinkContext | null {
  const chatId = cleanSessionId(chatSessionIdInput)
  if (!chatId) return null
  const chat = validChat(chatId)
  if (!chat) return null

  for (const researchId of chat.researchSessionIds || []) {
    const research = validResearch(researchId)
    if (!research) continue
    if (research.chatSessionId !== chatId) researchStore.setChatSession(research.id, chatId)
    chatSessionStore.linkArtifact(chatId, 'research', research.id)
    return { chatSessionId: chatId, researchSessionId: research.id }
  }

  const linked = researchStore
    .getState()
    .sessions.find((session) => cleanSessionId(session.chatSessionId) === chatId)
  if (linked) {
    chatSessionStore.linkArtifact(chatId, 'research', linked.id)
    return { chatSessionId: chatId, researchSessionId: linked.id }
  }

  if (options.adoptActive !== false) {
    const activeId = researchStore.getState().activeSessionId
    const active = validResearch(activeId)
    if (active && !cleanSessionId(active.chatSessionId)) {
      researchStore.setChatSession(active.id, chatId)
      chatSessionStore.linkArtifact(chatId, 'research', active.id)
      return { chatSessionId: chatId, researchSessionId: active.id }
    }
  }

  const fallbackTitle =
    options.title?.trim() ||
    (chat.title && chat.title !== 'New chat' ? chat.title : 'Research workspace')
  const created = researchStore.createSession(
    fallbackTitle.slice(0, 120),
    options.topic?.trim() || '',
    chatId
  )
  chatSessionStore.linkArtifact(chatId, 'research', created.id)
  return { chatSessionId: chatId, researchSessionId: created.id }
}

/** Attach a research session to a chat session, keeping both sides in sync. */
export function linkResearchToChat(
  researchSessionIdInput: string,
  chatSessionIdInput: string
): LinkContext | null {
  const research = validResearch(researchSessionIdInput)
  const chat = validChat(chatSessionIdInput)
  if (!research || !chat) return null
  const previousChat = cleanSessionId(research.chatSessionId)
  if (previousChat && previousChat !== chat.id) {
    chatSessionStore.unlinkArtifact(previousChat, 'research', research.id)
  }
  researchStore.setChatSession(research.id, chat.id)
  chatSessionStore.linkArtifact(chat.id, 'research', research.id)
  return { chatSessionId: chat.id, researchSessionId: research.id }
}

/**
 * Resolve and validate session links supplied by IPC/agent callers. When a chat
 * is present we also find its research workspace, optionally creating one.
 */
export function resolveLinkContext(
  input?: SessionLinkOptions | null,
  options: { ensureResearch?: boolean; adoptActiveResearch?: boolean } = {}
): LinkContext {
  const chat = validChat(input?.chatSessionId)
  let research = validResearch(input?.researchSessionId)

  let chatId = chat?.id
  if (!chatId && research) chatId = chatIdOfResearch(research)

  if (!research && chat) {
    for (const researchId of chat.researchSessionIds || []) {
      const candidate = validResearch(researchId)
      if (candidate) {
        research = candidate
        break
      }
    }
    if (!research) {
      const linked = researchStore
        .getState()
        .sessions.find((session) => cleanSessionId(session.chatSessionId) === chat.id)
      if (linked) research = linked
    }
    if (!research && options.ensureResearch) {
      const ensured = ensureResearchForChat(chat.id, {
        adoptActive: options.adoptActiveResearch !== false,
      })
      if (ensured) return ensured
    }
  }

  if (!chatId && research) chatId = chatIdOfResearch(research)

  const result: LinkContext = {}
  if (chatId) result.chatSessionId = chatId
  if (research?.id) result.researchSessionId = research.id
  return result
}

/** Validated link fields for creating a new artifact in the given context. */
export function prepareArtifactLinks(
  input?: SessionLinkOptions | null,
  options: { ensureResearch?: boolean; adoptActiveResearch?: boolean } = {}
): LinkContext {
  return resolveLinkContext(input, options)
}

function syncResearchToChat(researchSessionId?: string, chatSessionId?: string): void {
  if (!researchSessionId || !chatSessionId) return
  const research = validResearch(researchSessionId)
  const chat = validChat(chatSessionId)
  if (!research || !chat) return
  if (research.chatSessionId !== chat.id) researchStore.setChatSession(research.id, chat.id)
  chatSessionStore.linkArtifact(chat.id, 'research', research.id)
}

/** Update the reverse index in the chat store after an artifact link changes. */
export function syncArtifactChatLink(
  kind: ChatLinkKind,
  artifactId: string,
  previousChatSessionId: string | undefined,
  next: LinkContext
): void {
  if (previousChatSessionId && previousChatSessionId !== next.chatSessionId) {
    chatSessionStore.unlinkArtifact(previousChatSessionId, kind, artifactId)
  }
  if (next.chatSessionId) {
    chatSessionStore.linkArtifact(next.chatSessionId, kind, artifactId)
    syncResearchToChat(next.researchSessionId, next.chatSessionId)
  }
}

function currentArtifact(
  kind: ChatLinkKind,
  artifactId: string
): DesignDocument | DocDocument | ResearchSession | null {
  if (kind === 'research') return validResearch(artifactId)
  if (kind === 'design') return designStore.getDocument(artifactId)
  return docsStore.getDocument(artifactId)
}

/**
 * Link an existing artifact (design, document or research) to a chat/research
 * session. Links are mirrored on the chat session list.
 */
export function linkArtifactToSession(
  kind: ChatLinkKind,
  artifactIdInput: string,
  context: SessionLinkOptions | null | undefined
): DesignDocument | DocDocument | ResearchSession | null {
  const artifactId = cleanSessionId(artifactIdInput)
  if (!artifactId) return null
  const current = currentArtifact(kind, artifactId)
  if (!current) return null

  if (kind === 'research') {
    const chat = validChat(context?.chatSessionId)
    if (!chat) return current
    const linked = linkResearchToChat(artifactId, chat.id)
    return linked ? validResearch(linked.researchSessionId) : current
  }

  const explicitChat = Boolean(context && context.chatSessionId !== undefined)
  const explicitResearch = Boolean(context && context.researchSessionId !== undefined)
  if (!explicitChat && !explicitResearch) return current

  const resolved = resolveLinkContext(context)
  const targetChat = resolved.chatSessionId
  const targetResearch = resolved.researchSessionId

  // Linking to a research session without naming its chat adopts that chat.
  const nextChat = explicitChat ? (targetChat ?? null) : (targetChat ?? undefined)
  const nextResearch = explicitResearch ? (targetResearch ?? null) : (targetResearch ?? undefined)

  const previousChat = cleanSessionId((current as DesignDocument | DocDocument).chatSessionId)
  const nextLinks: LinkContext = {
    chatSessionId: nextChat === null ? undefined : nextChat ?? previousChat,
    researchSessionId:
      nextResearch === null
        ? undefined
        : nextResearch ?? (current as DesignDocument | DocDocument).researchSessionId,
  }

  const updated =
    kind === 'design'
      ? designStore.linkSession(artifactId, {
          chatSessionId: nextChat,
          researchSessionId: nextResearch,
        })
      : docsStore.linkSession(artifactId, {
          chatSessionId: nextChat,
          researchSessionId: nextResearch,
        })

  if (previousChat !== nextLinks.chatSessionId) {
    if (previousChat) chatSessionStore.unlinkArtifact(previousChat, kind, artifactId)
  }
  if (nextLinks.chatSessionId) {
    chatSessionStore.linkArtifact(nextLinks.chatSessionId, kind, artifactId)
    syncResearchToChat(nextLinks.researchSessionId, nextLinks.chatSessionId)
  }
  return updated || current
}

export function linkResearchSession(
  researchSessionId: string,
  context?: SessionLinkOptions | null
): ResearchSession | null {
  const research = validResearch(researchSessionId)
  if (!research) return null
  const chatId =
    validChat(context?.chatSessionId)?.id ||
    (context?.chatSessionId === undefined ? chatIdOfResearch(research) : undefined)
  if (!chatId) return research
  const linked = linkResearchToChat(research.id, chatId)
  return linked ? validResearch(linked.researchSessionId) : research
}

/** Rebuild the full linked-work summary for one chat session. */
export function describeChatSessionLinks(chatSessionIdInput: string): ChatSessionLinks | null {
  const chatId = cleanSessionId(chatSessionIdInput)
  if (!chatId) return null
  const chat = chatSessionStore.get(chatId)
  if (!chat) return null

  const researchState = researchStore.getState()
  const researchById = new Map(researchState.sessions.map((session) => [session.id, session]))
  const researchIds: string[] = []
  for (const id of chat.researchSessionIds || []) {
    if (researchById.has(id)) researchIds.push(id)
  }
  for (const session of researchState.sessions) {
    if (cleanSessionId(session.chatSessionId) === chatId) pushUnique(researchIds, session.id)
  }
  const researchSessions: LinkedResearchSummary[] = researchIds.map((id) => {
    const session = researchById.get(id)!
    return {
      id: session.id,
      title: session.title,
      topic: session.topic,
      updatedAt: session.updatedAt,
      sources: session.sources.length,
      findings: session.findings.length,
      papers: session.papers.length,
    }
  })

  const designState = designStore.getState()
  const designById = new Map(designState.documents.map((document) => [document.id, document]))
  const designIds: string[] = []
  for (const id of chat.designDocumentIds || []) {
    if (designById.has(id)) designIds.push(id)
  }
  for (const document of designState.documents) {
    if (cleanSessionId(document.chatSessionId) === chatId) pushUnique(designIds, document.id)
  }
  const designs: LinkedArtifactSummary[] = designIds.map((id) => {
    const document = designById.get(id)!
    const pages = document.pages.length
    return {
      id: document.id,
      title: document.title,
      updatedAt: document.updatedAt,
      meta: `${pages} page${pages === 1 ? '' : 's'}`,
    }
  })

  const docsState = docsStore.getState()
  const docById = new Map(docsState.documents.map((document) => [document.id, document]))
  const docIds: string[] = []
  for (const id of chat.docDocumentIds || []) {
    if (docById.has(id)) docIds.push(id)
  }
  for (const document of docsState.documents) {
    if (cleanSessionId(document.chatSessionId) === chatId) pushUnique(docIds, document.id)
  }
  const docs: LinkedArtifactSummary[] = docIds.map((id) => {
    const document = docById.get(id)!
    const blocks = document.blocks.length
    return {
      id: document.id,
      title: document.title,
      updatedAt: document.updatedAt,
      meta: `${blocks} block${blocks === 1 ? '' : 's'}`,
    }
  })

  const references: SessionReferenceSummary[] = []
  const seen = new Set<string>()
  const addReference = (entry: SessionReferenceSummary) => {
    const title = entry.title.replace(/\s+/g, ' ').trim()
    if (!title && !entry.url) return
    const key = entry.url ? `url:${entry.url.toLowerCase()}` : `title:${title.toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    references.push({ ...entry, title: title || entry.url || 'Untitled source' })
  }
  for (const reference of chat.references || []) {
    addReference({
      id: reference.id,
      title: reference.title,
      url: reference.url,
      kind: 'source',
    })
  }
  for (const researchId of researchIds) {
    const session = researchById.get(researchId)
    if (!session) continue
    for (const source of session.sources) {
      addReference({
        id: `${session.id}:${source.id}`,
        title: source.title || source.url || 'Untitled source',
        url: source.url || undefined,
        kind: 'source',
        sourceId: source.id,
      })
    }
  }
  for (const message of chat.messages || []) {
    const rawSources = (message as { sources?: unknown }).sources
    if (!Array.isArray(rawSources)) continue
    for (const raw of rawSources) {
      if (!raw || typeof raw !== 'object') continue
      const source = raw as { url?: unknown; title?: unknown; id?: unknown; tabId?: unknown }
      const url = typeof source.url === 'string' && source.url.trim() ? source.url.trim() : undefined
      const title = typeof source.title === 'string' && source.title.trim() ? source.title.trim() : url
      if (!title) continue
      const id =
        (typeof source.id === 'string' && source.id.trim()) ||
        (typeof source.tabId === 'string' && source.tabId.trim()) ||
        url ||
        title.toLowerCase()
      addReference({ id, title, url, kind: 'web' })
    }
  }

  return { researchSessions, designs, docs, references: references.slice(-120) }
}

/** Enrich a chat list entry with derived artifact/reference links. */
export function withChatSessionLinks<T extends { id: string }>(
  entry: T
): T & ChatSessionLinks {
  const links = describeChatSessionLinks(entry.id) || {
    researchSessions: [],
    designs: [],
    docs: [],
    references: [],
  }
  return { ...entry, ...links }
}

/** Clear back-links after a chat session is deleted. Artifacts are preserved. */
export function cleanupChatSession(chatSessionIdInput: string): void {
  const chatId = cleanSessionId(chatSessionIdInput)
  if (!chatId) return
  researchStore.unlinkChatSession(chatId)
  designStore.unlinkChatSession(chatId)
  docsStore.unlinkChatSession(chatId)
}

/** Clear back-links after a design/document/research session is deleted. */
export function cleanupArtifact(kind: ChatLinkKind, artifactIdInput: string): void {
  const artifactId = cleanSessionId(artifactIdInput)
  if (!artifactId) return
  chatSessionStore.unlinkArtifactEverywhere(kind, artifactId)
  if (kind === 'research') {
    designStore.unlinkResearchSession(artifactId)
    docsStore.unlinkResearchSession(artifactId)
  }
}
