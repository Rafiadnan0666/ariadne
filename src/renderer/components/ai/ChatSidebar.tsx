import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ModelInfoDTO, ProviderConfigDTO, TabDTO } from '../../types'
import { Icon } from '../Icon'
import { Logo } from '../Logo'
import { parseToolCallsInContent, type ParsedToolCall } from '../../../shared/tool-calls'
import type { AgentPlanItem } from '../../../shared/agent'
import type {
  ChatSessionLinks,
  LinkedArtifactSummary,
  LinkedResearchSummary,
  SessionReferenceSummary,
} from '../../../shared/sessions'

// Simple markdown renderer for AI responses
const MarkdownRenderer: React.FC<{ content: string }> = ({ content }) => {
  const [html, setHtml] = useState('')

  useEffect(() => {
    // Simple markdown -> HTML conversion
    let result = content
      // Escape HTML first
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      // Code blocks
      .replace(/```(\w+)?\n([\s\S]*?)```/g, (_, lang, code) =>
        `<pre class="ai-code-block"><code class="${lang ? `language-${lang}` : ''}">${code}</code></pre>`
      )
      // Inline code
      .replace(/`([^`]+)`/g, '<code class="ai-inline-code">$1</code>')
      // Bold
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      // Italic
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      // Links
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      // Headers
      .replace(/^### (.*$)/gm, '<h3>$1</h3>')
      .replace(/^## (.*$)/gm, '<h2>$1</h2>')
      .replace(/^# (.*$)/gm, '<h1>$1</h1>')
      // Unordered lists
      .replace(/^\- (.*$)/gm, '<li>$1</li>')
      .replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>')
      // Ordered lists
      .replace(/^\d+\. (.*$)/gm, '<li>$1</li>')
      // Tables - simple conversion
      .replace(/\|(.+)\|\n\|([\-:\| ]+)\|\n((?:\|.+\|\n?)+)/g, (_, header, sep, rows) => {
        const headers = header.split('|').map((h: string) => h.trim()).filter(Boolean)
        const rowList = rows.trim().split('\n').map((r: string) => r.split('|').map((c: string) => c.trim()).filter(Boolean))
        const headerHtml = headers.map((h: string) => `<th>${h}</th>`).join('')
        const rowsHtml = rowList.map((r: string[]) => `<tr>${r.map((c: string) => `<td>${c}</td>`).join('')}</tr>`).join('')
        return `<table class="ai-markdown-table"><thead><tr>${headerHtml}</tr></thead><tbody>${rowsHtml}</tbody></table>`
      })
      // Paragraphs
      .replace(/^\s*$(?:\n)/gm, '</p><p>')
      .replace(/^(?!<[hultp]|<table|<pre)(.+)$/gm, '<p>$1</p>')
      // Clean up empty paragraphs
      .replace(/<p>\s*<\/p>/g, '')
      .replace(/<p>(<table|<ul|<ol|<pre)/g, '$1')
      .replace(/(<\/table>|<\/ul>|<\/ol>|<\/pre>)<\/p>/g, '$1')
    setHtml(result)
  }, [content])

  return <div className="ai-markdown" dangerouslySetInnerHTML={{ __html: html }} />
}

type ModelSlot = 'fastBrowsing' | 'research' | 'reasoning' | 'coding' | 'verification'

export type SidebarPosition = 'left' | 'right' | 'top' | 'bottom'

const SLOTS: Array<{ id: ModelSlot; label: string; hint: string }> = [
  { id: 'fastBrowsing', label: 'Fast', hint: 'Quick lookups and summaries' },
  { id: 'research', label: 'Research', hint: 'Cross-tab reading and synthesis' },
  { id: 'reasoning', label: 'Reasoning', hint: 'Harder analysis' },
  { id: 'coding', label: 'Coding', hint: 'Code and developer tasks' },
  { id: 'verification', label: 'Verify', hint: 'Check claims against sources' },
]

interface PageContext {
  url: string
  title: string
  readableText: string
  selectedText?: string
  headings: Array<{ level: number; text: string }>
  metadata: Record<string, string>
  links: Array<{ url: string; text: string; title?: string }>
  timestamp: number
  tabId: string
  isPrivate: boolean
}

interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

interface AgentToolDefinition {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

interface AgentStep {
  type: 'plan' | 'execute' | 'observe'
  content: string
  plan?: AgentPlanItem[]
}

interface ToolResult {
  success: boolean
  result?: unknown
  error?: string
  requiresApproval?: boolean
  preview?: string
}

interface PendingToolCall {
  toolCall: ToolCall
  preview: string
  requiresApproval: boolean
  origin?: string
}

interface RagResult {
  context: string
  sources: Array<{ tabId: string; title: string; url: string }>
  totalChunks: number
}

interface ChatAttachment {
  name: string
  type: string
  data: string
  size: number
}

interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  streaming?: boolean
  stopped?: boolean
  error?: string
  sources?: Array<{ tabId: string; url: string; title: string }>
  toolCalls?: ToolCall[]
  toolResults?: ToolResultEntry[]
  steps?: AgentStep[]
  plan?: AgentPlanItem[]
  attachments?: ChatAttachment[]
  timestamp?: number
}

interface SavedChatSummary extends ChatSessionLinks {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount?: number
  preview?: string
}

type StudioOpenTarget = {
  sessionId?: string
  documentId?: string
}

function emptyChatLinks(): ChatSessionLinks {
  return { researchSessions: [], designs: [], docs: [], references: [] }
}

function normalizeArtifactList(value: unknown): LinkedArtifactSummary[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      id: String(entry.id || ''),
      title: String(entry.title || 'Untitled'),
      updatedAt: Number(entry.updatedAt) || 0,
      meta: typeof entry.meta === 'string' ? entry.meta : undefined,
    }))
    .filter((entry) => entry.id)
}

function normalizeResearchList(value: unknown): LinkedResearchSummary[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      id: String(entry.id || ''),
      title: String(entry.title || 'Untitled research'),
      topic: String(entry.topic || ''),
      updatedAt: Number(entry.updatedAt) || 0,
      sources: Number(entry.sources) || 0,
      findings: Number(entry.findings) || 0,
      papers: Number(entry.papers) || 0,
    }))
    .filter((entry) => entry.id)
}

function normalizeReferenceList(value: unknown): SessionReferenceSummary[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      id: String(entry.id || ''),
      title: String(entry.title || 'Untitled source'),
      url: typeof entry.url === 'string' ? entry.url : undefined,
      kind: entry.kind === 'source' ? 'source' as const : 'web' as const,
      sourceId: typeof entry.sourceId === 'string' ? entry.sourceId : undefined,
    }))
    .filter((entry) => entry.id)
}

function timeAgo(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp)
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString()
}

/** Returns '' when the text is only punctuation/symbols (e.g. "}"). */
import { isGarbageAssistantText, trimRepetition } from '../../../shared/output-guard'

function cleanFinalReply(text: string): string {
  let value = trimRepetition(String(text || '')).trim()
  if (!value) return ''
  // Drop stray symbol-only lines at the very start (e.g. a leading "}").
  const lines = value.split('\n')
  while (lines.length > 1 && /^[}\]>{\[)(;:,.!?\\/|-]{1,3}$/.test(lines[0].trim())) lines.shift()
  value = trimRepetition(lines.join('\n')).trim()
  if (!value) return ''
  if (isGarbageAssistantText(value)) return ''
  return value
}

interface ToolResultEntry {
  toolCallId: string
  success: boolean
  result?: unknown
  error?: string
}

/** CAPTCHA / login / verification handoff from the main process. */
interface AgentHandoff {
  kind: string
  label?: string
  reason: string
  selector?: string
  rect?: { x: number; y: number; width: number; height: number }
  tabId?: string
  url?: string
}

type SwarmTaskStatus = 'running' | 'done' | 'error' | 'skipped'

interface SwarmTaskState {
  index: number
  title: string
  status: SwarmTaskStatus
  summary?: string
  error?: string
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number }
}

const ToolCallList: React.FC<{ calls: ToolCall[] }> = ({ calls }) => (
  <div className="ai-tool-calls">
    {calls.map((tc, idx) => (
      <div key={`${tc.id}-${idx}`} className="ai-tool-call">
        <div className="ai-tool-call-name">{tc.function.name}</div>
        <div className="ai-tool-call-args">{tc.function.arguments}</div>
      </div>
    ))}
  </div>
)

const ToolResultList: React.FC<{ results: ToolResultEntry[] }> = ({ results }) => (
  <div className="ai-tool-results">
    {results.map((tr, idx) => (
      <div key={`${tr.toolCallId}-${idx}`} className={`ai-tool-result ${tr.success ? 'success' : 'error'}`}>
        <div className="ai-tool-result-status">
          {tr.success ? <Icon name="check" size={12} /> : <Icon name="alert" size={12} />}
          <span>Tool result</span>
        </div>
        {Boolean(tr.result) && (
          <pre className="ai-tool-result-data">{JSON.stringify(tr.result, null, 2).slice(0, 2000)}</pre>
        )}
        {tr.error && <div className="ai-tool-result-error">{tr.error}</div>}
      </div>
    ))}
  </div>
)

const AgentPlanList: React.FC<{ plan: AgentPlanItem[]; compact?: boolean }> = ({ plan, compact }) => {
  const completed = plan.filter((item) => item.status === 'completed').length
  return (
    <div className={`ai-agent-plan ${compact ? 'is-compact' : ''}`}>
      <div className="ai-agent-plan-header">
        <span className="ai-agent-plan-title">
          <Icon name="layers" size={11} /> Plan
        </span>
        <span className="ai-agent-plan-count">
          {completed}/{plan.length} done
        </span>
      </div>
      <ol className="ai-agent-plan-items">
        {plan.map((item, index) => (
          <li key={`${index}-${item.content}`} className={`ai-agent-plan-item ${item.status}`}>
            <span className="ai-agent-plan-marker" aria-hidden="true">
              {item.status === 'completed' ? <Icon name="check" size={10} /> : null}
            </span>
            <span className="ai-agent-plan-content">{item.content}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}

const AgentTrace: React.FC<{
  steps: AgentStep[]
  toolCalls?: ToolCall[]
  toolResults?: ToolResultEntry[]
}> = ({ steps, toolCalls, toolResults }) => (
  <details className="ai-agent-trace">
    <summary className="ai-agent-trace-summary">
      <Icon name="bot" size={12} />
      <span>Agent trace</span>
      <span className="ai-agent-trace-count">{steps.length} steps</span>
    </summary>
    <div className="ai-agent-trace-body">
      <div className="ai-agent-steps-list">
        {steps.map((step, index) => (
          <div key={index} className={`ai-agent-step ${step.type}`}>
            <span className="ai-agent-step-type">{step.type.toUpperCase()}</span>
            <span className="ai-agent-step-content">{step.content}</span>
          </div>
        ))}
      </div>
      {toolCalls && toolCalls.length > 0 && <ToolCallList calls={toolCalls} />}
      {toolResults && toolResults.length > 0 && <ToolResultList results={toolResults} />}
    </div>
  </details>
)

interface ChatSidebarProps {
  isOpen: boolean
  onClose: () => void
  activeTab: TabDTO | null
  isPrivate: boolean
  width: number
  height: number
  position: SidebarPosition
  onPositionChange: (pos: SidebarPosition) => void
  onDetach: () => void
  /** Rendered as the contents of a standalone detached AI window. */
  windowed?: boolean
  /** Hide the redock affordance when the component fills an in-app workspace. */
  hideDetach?: boolean
  onOpenTab: (tabId: string) => void
  onOpenContext: () => void
  onOpenSettings: () => void
  /** Jump to a linked Studio workspace (research summary, design or document). */
  onOpenStudioPage?: (
    page: 'summary' | 'design' | 'docs',
    target?: StudioOpenTarget
  ) => void
  notify: (message: string, type?: 'info' | 'success' | 'error' | 'warning') => void
}

interface ProviderForm {
  type: string
  name: string
  baseUrl: string
  modelId: string
  modelName: string
  contextWindow: string
  apiKey: string
}

const EMPTY_PROVIDER_FORM: ProviderForm = {
  type: 'openai',
  name: '',
  baseUrl: '',
  modelId: '',
  modelName: '',
  contextWindow: '128000',
  apiKey: '',
}

const TYPE_DEFAULTS: Record<string, { name: string; baseUrl: string }> = {
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { name: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  mistral: { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1' },
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' },
  groq: { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1' },
  together: { name: 'Together AI', baseUrl: 'https://api.together.xyz/v1' },
  deepseek: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  xai: { name: 'xAI (Grok)', baseUrl: 'https://api.x.ai/v1' },
  perplexity: { name: 'Perplexity', baseUrl: 'https://api.perplexity.ai' },
  gemini: { name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  cohere: { name: 'Cohere', baseUrl: 'https://api.cohere.com/v2' },
  '9router': { name: '9Router', baseUrl: 'http://localhost:20128/v1' },
  lmstudio: { name: 'LM Studio (local)', baseUrl: 'http://localhost:1234/v1' },
  ollama: { name: 'Ollama (local)', baseUrl: 'http://localhost:11434' },
  custom: { name: 'Custom', baseUrl: '' },
}

function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isNewTab(url?: string): boolean {
  return !url || url === 'about:blank' || url === 'ariadne://newtab'
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}

export const ChatSidebar: React.FC<ChatSidebarProps> = ({
  isOpen,
  onClose,
  activeTab,
  isPrivate,
  width,
  height,
  position,
  onPositionChange,
  onDetach,
  windowed = false,
  hideDetach = false,
  onOpenTab,
  onOpenContext,
  onOpenSettings,
  onOpenStudioPage,
  notify,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null)
  const [editInput, setEditInput] = useState('')
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [chatSessions, setChatSessions] = useState<SavedChatSummary[]>([])
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const activeSessionIdRef = useRef<string | null>(null)
  const chatSessionsRef = useRef<SavedChatSummary[]>([])
  const historyRestoredRef = useRef(false)
  chatSessionsRef.current = chatSessions
  const [models, setModels] = useState<ModelInfoDTO[]>([])
  const [slots, setSlots] = useState<Record<ModelSlot, string>>({
    fastBrowsing: '',
    research: '',
    reasoning: '',
    coding: '',
    verification: '',
  })
  const [providers, setProviders] = useState<ProviderConfigDTO[]>([])
  const [providerTypes, setProviderTypes] = useState<string[]>(['openai', 'anthropic', '9router', 'lmstudio'])
  const [systemPrompt, setSystemPrompt] = useState('')
  const [promptDraft, setPromptDraft] = useState('')
  const [promptSaved, setPromptSaved] = useState(true)
  const [selectedSlot, setSelectedSlot] = useState<ModelSlot>('fastBrowsing')
  const [pageContext, setPageContext] = useState<PageContext | null>(null)
  const [includePage, setIncludePage] = useState(true)
  const [extractState, setExtractState] = useState<'idle' | 'loading' | 'ready' | 'error' | 'private' | 'empty'>('idle')
  const [extractError, setExtractError] = useState('')
  const [extractNonce, setExtractNonce] = useState(0)
  const [showSettings, setShowSettings] = useState(false)
  const [showDockBar, setShowDockBar] = useState(false)
  const [compact, setCompact] = useState(false)
  const sidebarRef = useRef<HTMLElement | null>(null)
  const [showProviderForm, setShowProviderForm] = useState(false)
  const [showAutoConfig, setShowAutoConfig] = useState(false)
  const [autoConfig, setAutoConfig] = useState({
    type: 'openai',
    name: '',
    baseUrl: '',
    apiKey: '',
  })
  const [autoConfigBusy, setAutoConfigBusy] = useState(false)
  const [discoveredModels, setDiscoveredModels] = useState<ModelInfoDTO[]>([])
  const [discoverBusy, setDiscoverBusy] = useState(false)
  const [providerForm, setProviderForm] = useState<ProviderForm>(EMPTY_PROVIDER_FORM)
  const [providerBusy, setProviderBusy] = useState(false)
  const [providerStatus, setProviderStatus] = useState<Record<string, string>>({})
  const [settingsError, setSettingsError] = useState('')
  const providerFormRef = useRef<HTMLDivElement>(null)

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const activeRequestRef = useRef<string | null>(null)

  // Agent state
  const [agentMode, setAgentMode] = useState(false)
  const [agentTools, setAgentTools] = useState<AgentToolDefinition[]>([])
  const [agentSteps, setAgentSteps] = useState<AgentStep[]>([])
  const [agentPlan, setAgentPlan] = useState<AgentPlanItem[]>([])
  const [agentRunning, setAgentRunning] = useState(false)
  const [pendingToolCall, setPendingToolCall] = useState<PendingToolCall | null>(null)
  const [pendingToolCalls, setPendingToolCalls] = useState<PendingToolCall[]>([])
  const [agentHandoff, setAgentHandoff] = useState<AgentHandoff | null>(null)
  const [swarmTasks, setSwarmTasks] = useState<SwarmTaskState[]>([])
  const [ragMode, setRagMode] = useState<'off' | 'active' | 'all'>('off')
  const [ragBusy, setRagBusy] = useState(false)
  const [ragInfo, setRagInfo] = useState<{ sources: number; chunks: number } | null>(null)
  const [ragError, setRagError] = useState('')
  const messagesRef = useRef<ChatMessage[]>([])

  activeSessionIdRef.current = activeSessionId

  // Agent events arrive faster than React state updates; refs keep the final
  // message complete even when the loop finishes during a render.
  const agentTraceRef = useRef<AgentStep[]>([])
  const agentPlanRef = useRef<AgentPlanItem[]>([])
  const agentCallsRef = useRef<ToolCall[]>([])
  const agentResultsRef = useRef<Array<{ toolCallId: string; success: boolean; result?: unknown; error?: string }>>([])

  messagesRef.current = messages

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [])

  useEffect(() => {
    scrollToBottom()
  }, [messages, scrollToBottom])

  // Short top/bottom docks cannot fit the full welcome block. Track the real
  // panel height so the compact layout also adapts to resized and detached
  // windows instead of assuming a particular dock position.
  // Reopening after a detach should not resurrect the previous dock menu.
  useEffect(() => {
    if (isOpen) setShowDockBar(false)
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const element = sidebarRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const update = (height: number) => {
      setCompact(height > 0 && height < 480)
    }
    update(element.getBoundingClientRect().height)
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) update(entry.contentRect.height)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [isOpen])

  const refreshAi = useCallback(async () => {
    try {
      const [modelsData, slotsData, providersData, prompt, types] = await Promise.all([
        window.electronAPI.ai.getModels(),
        window.electronAPI.ai.getModelSlots(),
        window.electronAPI.ai.getProviders(),
        window.electronAPI.ai.getSystemPrompt(),
        window.electronAPI.ai.getProviderTypes(),
      ])
      setModels(modelsData)
      setSlots({
        fastBrowsing: slotsData.fastBrowsing || '',
        research: slotsData.research || '',
        reasoning: slotsData.reasoning || '',
        coding: slotsData.coding || '',
        verification: slotsData.verification || '',
      })
      setProviders(providersData)
      setSystemPrompt(prompt)
      setPromptDraft((draft) => (promptSaved ? prompt : draft))
      setProviderTypes(types)
      const preferred = (['fastBrowsing', 'research', 'reasoning', 'coding', 'verification'] as ModelSlot[]).find(
        (slot) => slotsData[slot]
      )
      if (preferred) setSelectedSlot((current) => (slotsData[current] ? current : preferred))
    } catch (error) {
      setSettingsError(`Could not load AI settings: ${errorText(error)}`)
    }
  }, [promptSaved])

  useEffect(() => {
    if (!isOpen) return
    void refreshAi()
    // Only reload when the panel opens or the page changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  // Saved chat sessions ------------------------------------------------------
  const refreshSessionList = useCallback(async () => {
    try {
      const list = await window.electronAPI.ai.listChatSessions()
      setChatSessions(
        (Array.isArray(list) ? list : []).map((entry: any) => ({
          id: String(entry.id),
          title: String(entry.title || 'New chat'),
          createdAt: Number(entry.createdAt) || Date.now(),
          updatedAt: Number(entry.updatedAt) || Date.now(),
          messageCount: Number(entry.messageCount) || 0,
          preview: typeof entry.preview === 'string' ? entry.preview : '',
          researchSessions: normalizeResearchList(entry.researchSessions),
          designs: normalizeArtifactList(entry.designs),
          docs: normalizeArtifactList(entry.docs),
          references: normalizeReferenceList(entry.references),
        }))
      )
    } catch {
      /* history is best-effort */
    }
  }, [])

  /** Ensure a chat session exists in the main store before an agent run. */
  const ensureActiveChatSession = useCallback(
    async (titleHint?: string): Promise<string | null> => {
      if (activeSessionIdRef.current) return activeSessionIdRef.current
      const firstUser = messagesRef.current.find((message) => message.role === 'user')
      const title = String(firstUser?.content || titleHint || 'New chat')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80)
      try {
        const created = await window.electronAPI.ai.createChatSession({
          title: title || 'New chat',
          messages: messagesRef.current.map((message) => ({ ...message, streaming: false })),
          modelId: slots[selectedSlot] || undefined,
          agentMode,
        })
        if (!created?.id) return null
        activeSessionIdRef.current = created.id
        setActiveSessionId(created.id)
        await refreshSessionList()
        return String(created.id)
      } catch {
        return null
      }
    },
    [refreshSessionList, slots, selectedSlot, agentMode]
  )

  const activeChatSummary = useMemo(
    () => chatSessions.find((entry) => entry.id === activeSessionId) || null,
    [chatSessions, activeSessionId]
  )

  const openLinked = useCallback(
    (page: 'summary' | 'design' | 'docs', target?: StudioOpenTarget) => {
      setShowHistory(false)
      if (onOpenStudioPage) onOpenStudioPage(page, target)
    },
    [onOpenStudioPage]
  )

  const openSavedSession = useCallback(async (sessionId: string) => {
    try {
      const session = await window.electronAPI.ai.getChatSession(sessionId)
      if (!session) return
      const restored: ChatMessage[] = (Array.isArray(session.messages) ? session.messages : []).map((message: any) => ({
        ...message,
        id: typeof message.id === 'string' ? message.id : `${sessionId}-${Math.random().toString(36).slice(2)}`,
        streaming: false,
        stopped: false,
      }))
      activeSessionIdRef.current = session.id
      setActiveSessionId(session.id)
      setMessages(restored)
      setAgentSteps([])
      setAgentPlan([])
      agentPlanRef.current = []
      setPendingToolCalls([])
      setAgentHandoff(null)
      setSwarmTasks([])
      if (session.agentMode === true) setAgentMode(true)
      setShowHistory(false)
      void window.electronAPI.ai.setActiveChatSession(session.id).catch(() => undefined)
      void refreshSessionList()
    } catch (error) {
      notify(`Could not open the saved chat: ${errorText(error)}`, 'error')
    }
  }, [notify, refreshSessionList])

  // Cross-workspace navigation: Research/Design/Docs pages can request a chat
  // session to open without remounting the always-on Studio chat surface.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ chatSessionId?: string; sessionId?: string }>).detail || {}
      const sessionId =
        typeof detail.chatSessionId === 'string'
          ? detail.chatSessionId
          : typeof detail.sessionId === 'string'
            ? detail.sessionId
            : ''
      if (!sessionId) return
      void openSavedSession(sessionId)
    }
    window.addEventListener('ariadne:open-chat-session', handler)
    return () => window.removeEventListener('ariadne:open-chat-session', handler)
  }, [openSavedSession])

  const deleteSavedSession = useCallback(
    async (sessionId: string) => {
      try {
        await window.electronAPI.ai.deleteChatSession(sessionId)
        if (activeSessionIdRef.current === sessionId) {
          activeSessionIdRef.current = null
          setActiveSessionId(null)
          setMessages([])
        }
        await refreshSessionList()
      } catch (error) {
        notify(`Could not delete the chat: ${errorText(error)}`, 'error')
      }
    },
    [notify, refreshSessionList]
  )

  useEffect(() => {
    if (!isOpen) return
    void refreshSessionList()
    if (historyRestoredRef.current) return
    historyRestoredRef.current = true
    let cancelled = false
    void window.electronAPI.ai
      .getChatSessionState()
      .then((state: any) => {
        if (cancelled || !state) return
        const sessions = Array.isArray(state.sessions) ? state.sessions : []
        const active = sessions.find((session: any) => session.id === state.activeSessionId) || sessions[0]
        if (!active || !Array.isArray(active.messages) || active.messages.length === 0) return
        activeSessionIdRef.current = active.id
        setActiveSessionId(active.id)
        setMessages(
          active.messages.map((message: any) => ({
            ...message,
            streaming: false,
            stopped: false,
          }))
        )
        if (active.agentMode === true) setAgentMode(true)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [isOpen, refreshSessionList])

  // Persist the active conversation whenever an exchange settles. While a
  // reply is streaming we wait so partial/garbled text is never saved.
  useEffect(() => {
    if (!isOpen || loading || agentRunning) return
    if (messages.length === 0) return
    if (!messages.some((message) => message.role === 'user')) return
    const timer = window.setTimeout(() => {
      const sessionId = activeSessionIdRef.current
      const firstUser = messages.find((message) => message.role === 'user')
      const payload = {
        id: sessionId || undefined,
        title:
          chatSessionsRef.current.find((entry) => entry.id === sessionId)?.title ||
          (firstUser?.content || 'New chat').replace(/\s+/g, ' ').trim().slice(0, 64) ||
          'New chat',
        messages: messages.map((message) => ({ ...message, streaming: false })),
        modelId: slots[selectedSlot] || undefined,
        agentMode,
      }
      const request = sessionId
        ? window.electronAPI.ai.saveChatSession(payload)
        : window.electronAPI.ai.createChatSession(payload)
      void request
        .then((saved: any) => {
          if (saved?.id && !activeSessionIdRef.current) {
            activeSessionIdRef.current = saved.id
            setActiveSessionId(saved.id)
          }
          return refreshSessionList()
        })
        .catch(() => undefined)
    }, 400)
    return () => window.clearTimeout(timer)
  }, [messages, loading, agentRunning, isOpen, agentMode, slots, selectedSlot, refreshSessionList])

  // Retrieval-augmented generation is opt-in and persisted with the rest of
  // the browser settings, so the same choice follows docked and detached use.
  useEffect(() => {
    if (!isOpen) return
    let cancelled = false
    void window.electronAPI.settings
      .get()
      .then((config) => {
        if (!cancelled && config.ragMode) setRagMode(config.ragMode)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [isOpen])

  const changeRagMode = useCallback(
    (mode: 'off' | 'active' | 'all') => {
      setRagMode(mode)
      setRagInfo(null)
      setRagError('')
      void window.electronAPI.settings.set({ ragMode: mode }).catch((error) => {
        notify(`Could not save the RAG setting: ${errorText(error)}`, 'error')
      })
    },
    [notify]
  )

  const retrieveRag = useCallback(
    async (query: string, chatSessionId?: string | null): Promise<RagResult | null> => {
      if (ragMode === 'off') {
        setRagInfo(null)
        return null
      }
      if (isPrivate) return null
      if (ragMode === 'active') {
        if (!activeTab || isNewTab(activeTab.url)) return null
      }
      setRagBusy(true)
      setRagError('')
      try {
        const result = await window.electronAPI.ai.ragContext(
          query,
          ragMode === 'active' && activeTab ? [activeTab.id] : undefined,
          chatSessionId || undefined
        )
        if (!result.context) {
          setRagInfo(null)
          setRagError(result.totalChunks === 0 ? 'No matching passages in the selected tabs.' : '')
          return result
        }
        setRagInfo({ sources: result.sources.length, chunks: result.totalChunks })
        return result
      } catch (error) {
        setRagInfo(null)
        setRagError(errorText(error))
        return null
      } finally {
        setRagBusy(false)
      }
    },
    [ragMode, isPrivate, activeTab]
  )

  const handleFileSelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files
    if (!files || files.length === 0) return
    const list = Array.from(files)
    const isTextLike = (file: File) =>
      file.type.startsWith('text/') ||
      /\.(md|markdown|txt|json|csv|tsv|xml|svg|html|css|js|mjs|ts|tsx|jsx|py|yaml|yml|log|ini|cfg)$/i.test(file.name)
    Promise.all(
      list.map(
        (file) =>
          new Promise<{ name: string; type: string; data: string; size: number }>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = (e) =>
              resolve({
                name: file.name,
                type: file.type || (isTextLike(file) ? 'text/plain' : 'application/octet-stream'),
                data: String(e.target?.result ?? ''),
                size: file.size,
              })
            reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}`))
            if (isTextLike(file) && file.size <= 200_000) reader.readAsText(file)
            else reader.readAsDataURL(file)
          })
      )
    )
      .then((loaded) => setAttachments((prev) => [...prev, ...loaded]))
      .catch((error) => notify(error instanceof Error ? error.message : 'Could not read file', 'error'))
    event.target.value = ''
  }, [notify])

  const clearAttachments = useCallback(() => {
    setAttachments([])
  }, [])

  // Opening the provider form must not leave it hidden below the fold.
  useEffect(() => {
    if (!showProviderForm) return
    const timer = window.setTimeout(() => {
      providerFormRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }, 40)
    return () => window.clearTimeout(timer)
  }, [showProviderForm])

  // Extract the active page when it changes ------------------------------
  useEffect(() => {
    if (!isOpen || !includePage) {
      setExtractState('idle')
      return
    }
    if (!activeTab) {
      setPageContext(null)
      setExtractState('empty')
      return
    }
    if (isPrivate) {
      setPageContext(null)
      setExtractState('private')
      return
    }
    if (isNewTab(activeTab.url)) {
      setPageContext(null)
      setExtractState('empty')
      return
    }
    let cancelled = false
    setExtractState('loading')
    setExtractError('')
    window.electronAPI.ai
      .extractPage(activeTab.id)
      .then((context: PageContext | null) => {
        if (cancelled) return
        if (context && context.readableText) {
          setPageContext(context)
          setExtractState('ready')
        } else {
          setPageContext(null)
          setExtractState('error')
          setExtractError('This page has no readable text to extract.')
        }
      })
      .catch((error) => {
        if (cancelled) return
        setPageContext(null)
        setExtractState('error')
        setExtractError(errorText(error))
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, includePage, activeTab?.id, activeTab?.url, isPrivate, extractNonce])

  // Agent: load available tools
  useEffect(() => {
    if (!isOpen) return
    window.electronAPI.ai.getAgentTools().then(setAgentTools).catch(console.error)
  }, [isOpen])

  // Agent: listen for step updates. Subscribed whenever the sidebar is open so
  // events emitted before React flips agentRunning are never dropped.
  useEffect(() => {
    if (!isOpen) return
    const unsub = window.electronAPI.ai.onAgentStep((step: AgentStep) => {
      agentTraceRef.current = [...agentTraceRef.current, step]
      setAgentSteps((prev) => [...prev, step])
      if (Array.isArray(step.plan) && step.plan.length > 0) {
        agentPlanRef.current = step.plan
        setAgentPlan(step.plan)
      }
    })
    return () => unsub()
  }, [isOpen])

  // Agent: listen for tool calls requiring approval
  useEffect(() => {
    if (!isOpen) return
    const unsub = window.electronAPI.ai.onAgentToolCall((payload: { toolCall: ToolCall; preview: string; requiresApproval: boolean; origin?: string }) => {
      setPendingToolCalls((prev) => [
        ...prev.filter((pending) => pending.toolCall.id !== payload.toolCall.id),
        { toolCall: payload.toolCall, preview: payload.preview, requiresApproval: payload.requiresApproval, origin: payload.origin },
      ])
    })
    return () => unsub()
  }, [isOpen])

  // Agent: listen for tool results
  useEffect(() => {
    if (!isOpen) return
    const unsub = window.electronAPI.ai.onAgentToolResult?.((payload: { toolCall: ToolCall; result: { success: boolean; result?: unknown; error?: string } }) => {
      const resultEntry = {
        toolCallId: payload.toolCall.id,
        success: payload.result.success,
        result: payload.result.result,
        error: payload.result.error,
      }
      agentCallsRef.current = [
        ...agentCallsRef.current.filter((call) => call.id !== payload.toolCall.id),
        payload.toolCall,
      ]
      agentResultsRef.current = [
        ...agentResultsRef.current.filter((entry) => entry.toolCallId !== payload.toolCall.id),
        resultEntry,
      ]
      // The main process already streams an `observe` step with the result.
      // Keep this handler to accumulate structured calls/results for the
      // final trace without duplicating that line.
      // Fallback: a tool result can itself carry a handoff (older runs or
      // direct execute-tools batches) even if the dedicated event missed us.
      const rawResult = payload.result.result as
        | { handoff?: boolean; reason?: string; challenge?: { kind?: string; label?: string; selector?: string }; url?: string; tabId?: string }
        | undefined
      if (rawResult?.handoff) {
        setAgentHandoff({
          kind: rawResult.challenge?.kind || 'verification',
          label: rawResult.challenge?.label,
          reason: rawResult.reason || 'Ariadne needs you to complete a verification step in the browser window.',
          selector: rawResult.challenge?.selector,
          tabId: rawResult.tabId,
          url: rawResult.url,
        })
      }
    })
    return () => unsub()
  }, [isOpen])

  // Agent: human-verification handoff (CAPTCHA / login / OTP / Cloudflare).
  // The main process has already switched to the blocked tab, highlighted the
  // exact element and focused/flashed the window; this card tells the user
  // what to do and offers Resume.
  useEffect(() => {
    if (!isOpen) return
    const unsub = window.electronAPI.ai.onAgentHandoff?.((payload: AgentHandoff) => {
      setAgentHandoff(payload)
    })
    return () => unsub?.()
  }, [isOpen])

  // Agent: swarm sub-agent progress.
  useEffect(() => {
    if (!isOpen) return
    const unsub = window.electronAPI.ai.onAgentSwarm?.((event: any) => {
      const index = Number(event?.index)
      if (!Number.isFinite(index)) return
      const title = String(event.title || `Task ${index + 1}`)
      setSwarmTasks((prev) => {
        const next = [...prev]
        const existing = next.findIndex((task) => task.index === index)
        const status: SwarmTaskStatus =
          event.type === 'done' ? 'done' : event.type === 'error' ? 'error' : event.type === 'skipped' ? 'skipped' : 'running'
        const entry: SwarmTaskState = {
          index,
          title,
          status,
          summary: event.summary ? String(event.summary) : existing >= 0 ? next[existing].summary : undefined,
          error: event.error ? String(event.error) : undefined,
          usage: event.usage || (existing >= 0 ? next[existing].usage : undefined),
        }
        if (existing >= 0) next[existing] = entry
        else next.push(entry)
        return next.sort((a, b) => a.index - b.index)
      })
    })
    return () => unsub?.()
  }, [isOpen])

  const currentModel = models.find((model) => model.id === slots[selectedSlot]) || null
  const contextWindow = currentModel?.capabilities.contextWindow || 8192
  const historyTokens = useMemo(
    () => messages.reduce((total, message) => total + Math.ceil(message.content.length / 4) + 4, 0),
    [messages]
  )
  const pageTokens = pageContext ? Math.ceil(pageContext.readableText.length / 4) : 0
  const systemTokens = Math.ceil(systemPrompt.length / 4) + 24
  const usedTokens = historyTokens + (includePage ? pageTokens : 0) + systemTokens
  const budgetRatio = Math.min(1, usedTokens / contextWindow)

  const buildRequest = useCallback(
    async (text: string, history: ChatMessage[], ragContext?: string, currentAttachments?: ChatAttachment[]) => {
      if (!currentModel) return null
      const chatMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string | Array<{ type: 'text' | 'image_url'; text?: string; image_url?: { url: string } }> }> = []
      if (systemPrompt.trim()) chatMessages.push({ role: 'system', content: systemPrompt.trim() })
      // Compact behavioural reminder so custom system prompts still avoid
      // repetition loops and stray-symbol replies.
      chatMessages.push({
        role: 'system',
        content:
          'Output rules: never repeat the same sentence, paragraph, email or form value; write each section once and move on. Always produce complete, readable text, never a lone symbol like "}". If a request is ambiguous, ask one brief question.',
      })

      // Token budget: the model context is shared between the system prompt,
      // page/rag context, conversation history and the reply.
      const replyReserve = Math.max(700, Math.floor(contextWindow * 0.22))
      const contextBudget = Math.max(1200, contextWindow - replyReserve - Math.ceil(systemPrompt.length / 4) - 260)

      if (includePage && pageContext) {
        const pageBudget = Math.max(600, Math.floor(contextBudget * 0.4))
        const pageText = pageContext.readableText.slice(0, pageBudget * 4)
        chatMessages.push({
          role: 'system',
          content: [
            `The user is viewing this page in tab ${pageContext.tabId}.`,
            `Title: ${pageContext.title}`,
            `URL: ${pageContext.url}`,
            pageContext.selectedText ? `Selected text:\n${pageContext.selectedText}` : '',
            'Page text (truncated to fit the context budget):',
            pageText,
            'Answer using this page when it is relevant. Say when the page does not contain the answer.',
          ]
            .filter(Boolean)
            .join('\n\n'),
        })
      }

      if (ragContext && ragContext.trim()) {
        const ragBudget = Math.max(500, Math.floor(contextBudget * 0.3))
        chatMessages.push({
          role: 'system',
          content: [
            'The following passages were retrieved from the tabs the user explicitly scoped for this question.',
            'Prefer them when they answer the question, and cite the source title or URL. Say when they do not contain the answer.',
            ragContext.slice(0, ragBudget * 4),
          ].join('\n\n'),
        })
      }

      // Windowed history + deterministic compaction of older turns. Keeping the
      // newest exchanges verbatim and summarising the rest prevents small
      // context models from being overloaded while preserving continuity.
      const candidates = history.filter(
        (message) =>
          (message.role === 'user' || message.role === 'assistant') &&
          message.content.trim().length > 0 &&
          !message.error
      )
      const historyBudget = Math.max(900, Math.floor(contextBudget * 0.55))
      const kept: ChatMessage[] = []
      let keptTokens = 0
      let cutIndex = candidates.length
      for (let index = candidates.length - 1; index >= 0; index--) {
        const message = candidates[index]
        const tokens = Math.ceil(message.content.length / 4) + 8
        if (kept.length >= 2 && keptTokens + tokens > historyBudget) break
        kept.unshift(message)
        keptTokens += tokens
        cutIndex = index
      }
      const older = candidates.slice(0, cutIndex)
      if (older.length > 0) {
        const summaryBudget = Math.max(1000, Math.min(5000, Math.floor(historyBudget * 4 * 0.3)))
        const lines = older.map((message) => {
          const compact = message.content.replace(/\s+/g, ' ').trim().slice(0, 220)
          return `${message.role === 'user' ? 'User' : 'Ariadne'}: ${compact}`
        })
        let summary = lines.join('\n')
        if (summary.length > summaryBudget) summary = summary.slice(summary.length - summaryBudget)
        chatMessages.push({
          role: 'system',
          content: `Summary of earlier conversation (compacted to fit the model context; ${older.length} earlier messages):\n${summary}`,
        })
      }
      for (const message of kept) {
        chatMessages.push({ role: message.role as 'user' | 'assistant', content: message.content })
      }

      // Build user message with optional attachments
      const attList = currentAttachments || attachments
      if (attList.length > 0) {
        const parts: Array<{ type: 'text' | 'image_url'; text?: string; image_url?: { url: string } }> = []
        const textParts: string[] = [text]
        let hasImages = false
        for (const att of attList) {
          if (att.type.startsWith('image/') && att.data.startsWith('data:image/')) {
            hasImages = true
            parts.push({ type: 'image_url', image_url: { url: att.data } })
          } else if (!att.data.startsWith('data:')) {
            const snippet = att.data.slice(0, 16000)
            const suffix = att.data.length > 16000 ? '\n…[truncated]' : ''
            textParts.push(`\n\n--- Attached file: ${att.name} (${att.type}, ${(att.size / 1024).toFixed(1)} KB) ---\n${snippet}${suffix}`)
          } else {
            // Binary attachment (PDF/DOCX/ZIP/...): persist it to disk so the
            // agent's fileUpload / docs import tools can use a real path.
            let savedPath = ''
            try {
              const comma = att.data.indexOf(',')
              const base64 = comma >= 0 ? att.data.slice(comma + 1) : att.data
              const saved = await window.electronAPI.ai.saveAttachment({
                name: att.name,
                type: att.type,
                dataBase64: base64,
              })
              savedPath = saved?.path || ''
            } catch {
              savedPath = ''
            }
            textParts.push(
              `\n\n--- Attached file: ${att.name} (${att.type}, ${(att.size / 1024).toFixed(1)} KB) ---\n` +
                (savedPath
                  ? `[Binary file saved at: ${savedPath}. Use this filePath for fileUpload, docs import or design image tools.]`
                  : '[Binary file attached.]')
            )
          }
        }
        if (hasImages) {
          const imageCount = parts.filter((part) => part.type === 'image_url').length
          parts.unshift({
            type: 'text',
            text: textParts.join('') + (imageCount > 0 ? `\n\n[${imageCount} attached image(s) follow.]` : ''),
          })
          chatMessages.push({ role: 'user', content: parts })
        } else {
          chatMessages.push({ role: 'user', content: textParts.join('') })
        }
      } else {
        chatMessages.push({ role: 'user', content: text })
      }

      return {
        model: currentModel.id,
        messages: chatMessages,
        temperature: 0.7,
        stream: true,
      }
    },
    [currentModel, systemPrompt, includePage, pageContext, contextWindow, attachments]
  )

  const sendMessage = useCallback(
    async (text: string, baseMessages: ChatMessage[] = messagesRef.current) => {
      const trimmed = text.trim()
      if (!trimmed || loading || ragBusy) return
      if (!currentModel) {
        notify('Choose a model for this task before sending a message.', 'error')
        setShowSettings(true)
        return
      }

      // Snapshot attachments before the composer is cleared so the message
      // bubble and saved history show what was sent.
      const pendingAttachments: ChatAttachment[] = attachments.map((att) => ({
        name: att.name,
        type: att.type,
        size: att.size,
        data: att.type.startsWith('image/') ? att.data : '',
      }))
      // Every exchange belongs to a chat session before RAG/tool calls so
      // retrieval and artifacts stay scoped to this conversation.
      const chatSessionId = await ensureActiveChatSession(trimmed)
      const rag = await retrieveRag(trimmed, chatSessionId)
      const request = await buildRequest(trimmed, baseMessages, rag?.context || undefined)
      if (!request) return

      const assistantId = uid()
      const requestId = uid()
      const userMessage: ChatMessage = {
        id: uid(),
        role: 'user',
        content: trimmed,
        attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        timestamp: Date.now(),
      }
      const sourceMap = new Map<string, { tabId: string; title: string; url: string }>()
      if (includePage && pageContext) {
        sourceMap.set(pageContext.tabId, { tabId: pageContext.tabId, title: pageContext.title, url: pageContext.url })
      }
      for (const source of rag?.sources || []) {
        if (source.tabId && !sourceMap.has(source.tabId)) sourceMap.set(source.tabId, source)
      }
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        streaming: true,
        timestamp: Date.now(),
        sources: sourceMap.size > 0 ? Array.from(sourceMap.values()) : undefined,
      }

      setMessages([...baseMessages, userMessage, assistantMessage])
      setInput('')
      clearAttachments()
      setLoading(true)
      activeRequestRef.current = requestId

      const unsubscribe = window.electronAPI.ai.onStreamChunk(({ requestId: incoming, chunk }) => {
        if (incoming !== requestId) return
        const choice = chunk.choices?.[0]
        const delta = choice?.delta?.content || ''
        if (delta) {
          setMessages((current) =>
            current.map((message) =>
              message.id === assistantId ? { ...message, content: message.content + delta } : message
            )
          )
        }
        if (choice?.finishReason) {
          setMessages((current) =>
            current.map((message) => (message.id === assistantId ? { ...message, streaming: false } : message))
          )
        }
      })

      try {
        await window.electronAPI.ai.chatStream(request, requestId)

        // After stream completes, check for tool calls in the response
        const finalMessages = messagesRef.current
        const assistantMsg = finalMessages.find((m) => m.id === assistantId)
        if (assistantMsg) {
          const parsed = parseToolCallsInContent(assistantMsg.content)
          if (parsed.hadToolCalls && parsed.toolCalls.length > 0 && activeTab && !isPrivate) {
            // Execute tool calls via agent infrastructure
            notify(`Executing ${parsed.toolCalls.length} tool call(s)...`, 'info')
            try {
              const toolContext = {
                tabId: activeTab.id,
                windowId: (await window.electronAPI.window.getInfo?.())?.id || 0,
                chatSessionId: chatSessionId || undefined,
              }
              const toolCalls = parsed.toolCalls.map((tc) => ({
                id: tc.id,
                type: 'function' as const,
                function: tc.function,
              }))
              const result = await window.electronAPI.ai.executeAgentTools(toolCalls, toolContext)
              // Append tool results to the conversation
              const toolResults = result.results?.map((r: any, i: number) => ({
                toolCallId: toolCalls[i].id,
                name: toolCalls[i].function.name,
                result: r.success ? r.result : `Error: ${r.error}`,
                error: r.error,
              })) || []
              setMessages((current) =>
                current.map((msg) =>
                  msg.id === assistantId
                    ? {
                        ...msg,
                        streaming: false,
                        content: parsed.text,
                        toolCalls: parsed.toolCalls,
                        toolResults,
                      }
                    : msg
                )
              )
            } catch (toolError) {
              notify(`Tool execution failed: ${errorText(toolError)}`, 'error')
            }
          } else {
            setMessages((current) =>
              current.map((message) => {
                if (message.id !== assistantId) return message
                const cleaned = cleanFinalReply(message.content)
                return {
                  ...message,
                  streaming: false,
                  content:
                    cleaned ||
                    (message.content.trim()
                      ? '(The model returned an unusable fragment instead of a complete answer. Try again or switch models in Settings → AI.)'
                      : '(The model returned an empty response.)'),
                }
              })
            )
          }
        }
      } catch (error) {
        const message = errorText(error)
        const cancelled = /cancel/i.test(message)
        setMessages((current) =>
          current.map((entry) =>
            entry.id === assistantId
              ? {
                  ...entry,
                  streaming: false,
                  stopped: cancelled,
                  error: cancelled ? undefined : message,
                  content: cancelled ? entry.content : entry.content,
                }
              : entry
          )
        )
        if (!cancelled) notify(`AI request failed: ${message}`, 'error')
      } finally {
        unsubscribe()
        if (activeRequestRef.current === requestId) {
          activeRequestRef.current = null
          setLoading(false)
        }
      }
    },
    [loading, ragBusy, currentModel, buildRequest, retrieveRag, includePage, pageContext, attachments, notify, ensureActiveChatSession]
  )

  const stopGeneration = useCallback(async () => {
    try {
      await window.electronAPI.ai.cancelChat()
    } catch {
      /* the stream will also settle on its own */
    }
    setMessages((current) =>
      current.map((message) => (message.streaming ? { ...message, streaming: false, stopped: true } : message))
    )
    setLoading(false)
    setAgentRunning(false)
    setAgentSteps([])
    setAgentPlan([])
    agentPlanRef.current = []
    setPendingToolCalls([])
    setAgentHandoff(null)
    setSwarmTasks([])
  }, [])

  const retry = useCallback(
    (assistantId: string) => {
      const current = messagesRef.current
      const index = current.findIndex((message) => message.id === assistantId)
      if (index < 0) return
      const user = [...current.slice(0, index)].reverse().find((message) => message.role === 'user')
      if (!user) return
      const history = current.filter((message) => message.id !== assistantId && message.id !== user.id)
      void sendMessage(user.content, history)
    },
    [sendMessage]
  )

  const startEdit = useCallback((messageId: string) => {
    const message = messagesRef.current.find((m) => m.id === messageId)
    if (!message || message.role !== 'user') return
    setEditingMessageId(messageId)
    setEditInput(message.content)
  }, [])

  const cancelEdit = useCallback(() => {
    setEditingMessageId(null)
    setEditInput('')
  }, [])

  const saveEdit = useCallback(
    (messageId: string) => {
      const current = messagesRef.current
      const index = current.findIndex((m) => m.id === messageId)
      if (index < 0) return
      const message = current[index]
      if (message.role !== 'user') return
      const newContent = editInput.trim()
      if (!newContent) return
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, content: newContent } : m))
      )
      const history = current.slice(0, index + 1).map((m) =>
        m.id === messageId ? { ...m, content: newContent } : m
      )
      setEditingMessageId(null)
      setEditInput('')
      void sendMessage(newContent, history.slice(0, -1))
    },
    [editInput, sendMessage]
  )

  // Agent: run agent loop
  const runAgent = useCallback(
    async (text: string, baseMessages: ChatMessage[] = messagesRef.current) => {
      const trimmed = text.trim()
      if (!trimmed || loading || ragBusy) return
      if (!currentModel) {
        notify('Choose a model for this task before sending a message.', 'error')
        setShowSettings(true)
        return
      }
      if (!activeTab || isPrivate) {
        notify('Agent mode requires a non-private tab.', 'error')
        return
      }

      const pendingAttachments: ChatAttachment[] = attachments.map((att) => ({
        name: att.name,
        type: att.type,
        size: att.size,
        data: att.type.startsWith('image/') ? att.data : '',
      }))
      const chatSessionId = await ensureActiveChatSession(trimmed)
      const rag = await retrieveRag(trimmed, chatSessionId)
      const request = await buildRequest(trimmed, baseMessages, rag?.context || undefined)
      if (!request) return

      const assistantId = uid()
      const userMessage: ChatMessage = {
        id: uid(),
        role: 'user',
        content: trimmed,
        attachments: pendingAttachments.length > 0 ? pendingAttachments : undefined,
        timestamp: Date.now(),
      }
      const toolModeNote = currentModel.capabilities?.supportsTools === false ? ' · text tool protocol' : ''
      const assistantMessage: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: `🤖 Starting agent${toolModeNote}…`,
        streaming: false,
        toolCalls: [],
        toolResults: [],
        steps: [],
        sources: rag?.sources.length ? rag.sources : undefined,
      }

      agentTraceRef.current = []
      agentPlanRef.current = []
      agentCallsRef.current = []
      agentResultsRef.current = []

      setMessages([...baseMessages, userMessage, assistantMessage])
      setInput('')
      clearAttachments()
      setLoading(true)
      setAgentRunning(true)
      setAgentSteps([])
      setAgentPlan([])
      setPendingToolCalls([])
      setAgentHandoff(null)
      setSwarmTasks([])

      try {
        // The main process resolves the live webContents from the tab id.
        const result = await window.electronAPI.ai.runAgent(request, {
          tabId: activeTab.id,
          windowId: (await window.electronAPI.window.getInfo?.())?.id || 0,
          chatSessionId: chatSessionId || undefined,
        })

        const finalToolCalls = agentCallsRef.current
        const finalToolResults = agentResultsRef.current
        const finalSteps = agentTraceRef.current
        const finalPlan = agentPlanRef.current.length > 0 ? agentPlanRef.current : undefined
        const rawContent = result.choices?.[0]?.message?.content
        const finalContent = Array.isArray(rawContent)
          ? rawContent
              .map((part: { type?: string; text?: string }) => (part?.type === 'text' ? part.text || '' : ''))
              .filter(Boolean)
              .join('\n')
          : typeof rawContent === 'string'
            ? rawContent
            : ''

        // Final response plus the complete execution trace. Keeping the trace
        // on the message makes the run reviewable after the live panel hides.
        const cleanedFinal = cleanFinalReply(finalContent)
        setMessages((current) =>
          current.map((message) =>
            message.id === assistantId
              ? {
                  ...message,
                  streaming: false,
                  content:
                    cleanedFinal ||
                    (finalContent.trim()
                      ? '(The model returned an unusable fragment instead of a complete answer. Try again or switch models in Settings → AI.)'
                      : 'Agent completed.'),
                  toolCalls: finalToolCalls,
                  toolResults: finalToolResults,
                  steps: finalSteps,
                  plan: finalPlan,
                }
              : message
          )
        )
      } catch (error) {
        const message = errorText(error)
        setMessages((current) =>
          current.map((entry) =>
            entry.id === assistantId
              ? {
                  ...entry,
                  streaming: false,
                  error: message,
                  content: entry.content || `Agent error: ${message}`,
                  toolCalls: agentCallsRef.current,
                  toolResults: agentResultsRef.current,
                  steps: agentTraceRef.current,
                  plan: agentPlanRef.current.length > 0 ? agentPlanRef.current : undefined,
                }
              : entry
          )
        )
        notify(`Agent failed: ${message}`, 'error')
      } finally {
        setLoading(false)
        setAgentRunning(false)
      }
    },
    [loading, ragBusy, currentModel, buildRequest, retrieveRag, activeTab, isPrivate, attachments, notify, ensureActiveChatSession]
  )

  // Agent: handle tool approval
  const handleToolApproval = useCallback(
    (toolCallId: string, approved: boolean, remember: boolean = false) => {
      const pending = pendingToolCalls.find((p) => p.toolCall.id === toolCallId)
      setPendingToolCalls((prev) => prev.filter((p) => p.toolCall.id !== toolCallId))
      // Tell the main process so the waiting agent loop resumes (or aborts) and
      // persist the decision when the user chose "Always allow/deny".
      window.electronAPI.ai
        .approveTool(toolCallId, approved, remember, pending?.origin, pending?.toolCall.function.name)
        .catch((error) => {
          notify(`Failed to send approval: ${errorText(error)}`, 'error')
        })
    },
    [pendingToolCalls, notify]
  )

  // Agent: resume after the user completes a CAPTCHA/login/verification step.
  // The agent loop pauses on handoff, so resuming starts a fresh run on the
  // current page with full context of what was blocked.
  const resumeAfterHandoff = useCallback(async () => {
    setAgentHandoff(null)
    await runAgent(
      "I've completed the verification step in the browser window. Continue the previous task from the current page."
    )
  }, [runAgent])

  const clearChat = useCallback(() => {
    setMessages([])
    setAgentSteps([])
    setAgentPlan([])
    agentPlanRef.current = []
    setPendingToolCalls([])
    setAgentHandoff(null)
    setSwarmTasks([])
    setAgentMode(false)
    activeSessionIdRef.current = null
    setActiveSessionId(null)
    setShowHistory(false)
    void window.electronAPI.ai.setActiveChatSession(null).catch(() => undefined)
  }, [])

  const savePrompt = useCallback(async () => {
    try {
      await window.electronAPI.ai.setSystemPrompt(promptDraft)
      setSystemPrompt(promptDraft)
      setPromptSaved(true)
      notify('System prompt saved', 'success')
    } catch (error) {
      setSettingsError(`Could not save prompt: ${errorText(error)}`)
    }
  }, [promptDraft, notify])

  const changeSlot = useCallback(
    async (slot: ModelSlot, modelId: string) => {
      setSlots((current) => ({ ...current, [slot]: modelId }))
      try {
        await window.electronAPI.ai.setModelSlot(slot, modelId)
      } catch (error) {
        notify(`Could not set model: ${errorText(error)}`, 'error')
      }
    },
    [notify]
  )

  const addProvider = useCallback(async () => {
    if (!providerForm.modelId.trim() && !providerForm.baseUrl.trim()) {
      setSettingsError('Enter a model ID or a base URL to discover models.')
      return
    }
    const keylessTypes = ['lmstudio', 'ollama', 'custom']
    if (!keylessTypes.includes(providerForm.type) && !providerForm.apiKey.trim()) {
      setSettingsError('This provider requires an API key.')
      return
    }
    setProviderBusy(true)
    setSettingsError('')
    const id = `${providerForm.type}-${Date.now().toString(36)}`
    const modelId = providerForm.modelId.trim()
    const config = {
      id,
      name: providerForm.name.trim() || TYPE_DEFAULTS[providerForm.type]?.name || providerForm.type,
      type: providerForm.type,
      baseUrl: providerForm.baseUrl.trim() || TYPE_DEFAULTS[providerForm.type]?.baseUrl,
      enabled: true,
      models: [
        {
          id: modelId,
          name: providerForm.modelName.trim() || modelId,
          provider: id,
          capabilities: {
            contextWindow: Math.max(1024, Number(providerForm.contextWindow) || 128000),
            supportsVision: false,
            supportsTools: true,
            supportsStreaming: true,
          },
        },
      ],
      defaultModel: modelId,
    }
    try {
      const apiKey = providerForm.apiKey.trim()
      // Auto-discover models if we have a base URL but no model ID
      if (!modelId && providerForm.baseUrl.trim()) {
        try {
          const models = await window.electronAPI.ai.discoverModels(
            providerForm.type,
            providerForm.baseUrl.trim(),
            apiKey || undefined
          )
          if (models.length > 0) {
            config.models = models.map((m: any) => ({
              id: m.id,
              name: m.name,
              provider: id,
              capabilities: m.capabilities || { contextWindow: 4096, supportsVision: false, supportsTools: true, supportsStreaming: true },
            }))
            config.defaultModel = models[0].id
            setProviderForm((current) => ({ ...current, modelId: models[0].id, modelName: models[0].name }))
          }
        } catch (e) {
          // Discovery failed, continue with manual model ID
          console.warn('Auto-discovery failed:', e)
        }
      }
      await window.electronAPI.ai.addProvider(config, apiKey ? [apiKey] : undefined)
      await refreshAi()
      setProviderForm(EMPTY_PROVIDER_FORM)
      setShowProviderForm(false)
      notify('Provider added and ready to use.', 'success')
    } catch (error) {
      setSettingsError(`Could not add provider: ${errorText(error)}`)
    } finally {
      setProviderBusy(false)
    }
  }, [providerForm, refreshAi, notify])

  const handleDiscoverModels = useCallback(async () => {
    if (!providerForm.baseUrl.trim()) {
      setSettingsError('Enter a base URL first.')
      return
    }
    setDiscoverBusy(true)
    setDiscoveredModels([])
    setSettingsError('')
    try {
      const models = await window.electronAPI.ai.discoverModels(
        providerForm.type,
        providerForm.baseUrl.trim(),
        ['lmstudio', 'ollama'].includes(providerForm.type) ? undefined : (providerForm.apiKey.trim() || undefined)
      )
      if (models.length > 0) {
        setDiscoveredModels(models)
        setProviderForm((current) => ({ ...current, modelId: models[0].id, modelName: models[0].name }))
        notify(`Discovered ${models.length} models. First model selected.`, 'success')
      } else {
        setSettingsError('No models found. Check the base URL and API key.')
      }
    } catch (error) {
      setSettingsError(`Discovery failed: ${errorText(error)}`)
    } finally {
      setDiscoverBusy(false)
    }
  }, [providerForm, notify])

  const handleAutoConfig = useCallback(async () => {
    if (!autoConfig.apiKey.trim() && !['lmstudio', 'ollama'].includes(autoConfig.type)) {
      setSettingsError('Enter an API key (not required for LM Studio).')
      return
    }
    if (!autoConfig.name.trim()) {
      setSettingsError('Enter a display name.')
      return
    }
    setAutoConfigBusy(true)
    setSettingsError('')
    try {
      const result = await window.electronAPI.ai.addProviderAuto({
        type: autoConfig.type,
        name: autoConfig.name.trim(),
        baseUrl: autoConfig.baseUrl.trim() || TYPE_DEFAULTS[autoConfig.type]?.baseUrl || '',
        apiKey: autoConfig.apiKey.trim() || undefined,
      })
      if (result.success) {
        await refreshAi()
        setAutoConfig({ type: 'openai', name: '', baseUrl: '', apiKey: '' })
        setShowAutoConfig(false)
        notify('Provider added, models discovered, and first model assigned.', 'success')
      } else {
        setSettingsError('Auto-configure failed.')
      }
    } catch (error) {
      setSettingsError(`Auto-configure failed: ${errorText(error)}`)
    } finally {
      setAutoConfigBusy(false)
    }
  }, [autoConfig, refreshAi, notify])

  const testProvider = useCallback(
    async (provider: ProviderConfigDTO) => {
      setProviderStatus((current) => ({ ...current, [provider.id]: 'Testing…' }))
      try {
        const result = await window.electronAPI.ai.testProvider(provider.id)
        setProviderStatus((current) => ({
          ...current,
          [provider.id]: result.success ? 'Healthy' : `Failed: ${result.error || 'unknown error'}`,
        }))
      } catch (error) {
        setProviderStatus((current) => ({ ...current, [provider.id]: `Failed: ${errorText(error)}` }))
      }
    },
    []
  )

  const removeProvider = useCallback(
    async (provider: ProviderConfigDTO) => {
      if (!window.confirm(`Remove provider “${provider.name}”?`)) return
      try {
        await window.electronAPI.ai.removeProvider(provider.id)
        await refreshAi()
      } catch (error) {
        setSettingsError(`Could not remove provider: ${errorText(error)}`)
      }
    },
    [refreshAi]
  )

  if (!isOpen) return null

  const pageTitle = activeTab?.title || (activeTab ? hostOf(activeTab.url) : 'No page')
  const modelLabel = currentModel ? `${currentModel.name} · ${currentModel.provider}` : 'No model configured'
  const contextStateLabel =
    extractState === 'loading'
      ? 'Reading page…'
      : extractState === 'ready'
        ? `${formatTokens(pageTokens)} tokens`
        : extractState === 'private'
          ? 'Private tab — not read'
          : extractState === 'error'
            ? 'Extraction failed'
            : extractState === 'empty'
              ? 'Nothing to read'
              : 'Page context off'

  const sidebarStyle: React.CSSProperties = windowed
    ? { width: '100%', height: '100%', minWidth: 0, maxWidth: 'none' }
    : {
        width: position === 'left' || position === 'right' ? width : undefined,
        height: position === 'top' || position === 'bottom' ? height : undefined,
        minWidth: position === 'left' || position === 'right' ? 320 : undefined,
        maxWidth: position === 'left' || position === 'right' ? 620 : undefined,
        minHeight: position === 'top' || position === 'bottom' ? 240 : undefined,
        maxHeight: position === 'top' || position === 'bottom' ? 500 : undefined,
      }

  return (
    <aside
      ref={sidebarRef}
      className={`ai-sidebar ai-sidebar-${position} ${windowed ? 'ai-sidebar-window' : ''} ${compact ? 'ai-compact' : ''}`}
      style={sidebarStyle}
      aria-label="Ariadne AI assistant"
      aria-busy={agentRunning}
    >
      <header className="ai-header">
        <div className="ai-title">
          <span className="ai-title-mark">
            <Logo size={22} withBackground />
          </span>
          <div>
            <strong>Ask Ariadne</strong>
            <span className="ai-subtitle">{modelLabel}</span>
          </div>
        </div>
        <div className="ai-header-actions">
          <button
            className={`icon-btn ${showHistory ? 'active' : ''}`}
            onClick={() => {
              setShowHistory((open) => !open)
              void refreshSessionList()
            }}
            title="Saved chats"
            aria-label="Saved chats"
            aria-expanded={showHistory}
          >
            <Icon name="history" size={15} />
          </button>
          <button
            className="icon-btn"
            onClick={clearChat}
            title="New chat"
            aria-label="New chat"
          >
            <Icon name="plus" size={15} />
          </button>
          <button
            className={`icon-btn ${agentMode ? 'active' : ''} ${agentRunning ? 'agent-running' : ''}`}
            onClick={() => setAgentMode((v) => !v)}
            title={agentMode ? 'Disable agent mode (autonomous browsing)' : 'Enable agent mode (autonomous browsing)'}
            aria-label={agentMode ? 'Disable agent mode' : 'Enable agent mode'}
            aria-pressed={agentMode}
            disabled={agentRunning}
          >
            <Icon name="bot" size={15} />
          </button>
          {agentMode && (
            <button
              className="icon-btn"
              onClick={() => {
                clearChat()
                notify('New agent session started', 'info')
              }}
              title="Start new agent session"
              aria-label="New agent session"
            >
              <Icon name="plus" size={15} />
            </button>
          )}
          <button
            className="icon-btn"
            onClick={onOpenContext}
            title="Cross-tab context"
            aria-label="Cross-tab context"
          >
            <Icon name="layers" size={15} />
          </button>
          <button
            className={`icon-btn ${showSettings ? 'active' : ''}`}
            onClick={() => setShowSettings((open) => !open)}
            title="AI settings"
          >
            <Icon name="settings" size={15} />
          </button>
          {!windowed && (
            <button
              className={`icon-btn ${showDockBar ? 'active' : ''}`}
              onClick={() => setShowDockBar((open) => !open)}
              title="Dock and window options"
              aria-label="Dock and window options"
              aria-expanded={showDockBar}
            >
              <Icon name="layout" size={15} />
            </button>
          )}
          {windowed && !hideDetach && (
            <button
              className="icon-btn active"
              onClick={onDetach}
              title="Dock back into the browser window"
              aria-label="Dock sidebar"
            >
              <Icon name="dock" size={15} />
            </button>
          )}
          <button className="icon-btn" onClick={onClose} title={windowed ? 'Close AI window' : 'Close AI sidebar (Ctrl+Shift+A)'}>
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>

      {showHistory && (
        <div className="ai-session-panel">
          <div className="ai-session-panel-head">
            <strong>Saved chats</strong>
            <button className="text-btn" onClick={clearChat}>
              New chat
            </button>
          </div>
          <div className="ai-session-list">
            {chatSessions.length === 0 && (
              <div className="ai-muted">No saved chats yet. Conversations are saved automatically.</div>
            )}
            {chatSessions.map((session) => (
              <div
                key={session.id}
                className={`ai-session-item ${session.id === activeSessionId ? 'active' : ''}`}
              >
                <button
                  className="ai-session-open"
                  onClick={() => void openSavedSession(session.id)}
                  title={session.title}
                >
                  <strong>{session.title}</strong>
                  <span>
                    {timeAgo(session.updatedAt)}
                    {session.messageCount ? ` · ${session.messageCount} messages` : ''}
                  </span>
                  {session.preview && <span className="ai-session-preview">{session.preview}</span>}
                </button>
                <button
                  className="icon-btn"
                  title="Delete chat"
                  aria-label={`Delete chat ${session.title}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    void deleteSavedSession(session.id)
                  }}
                >
                  <Icon name="trash" size={12} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {showDockBar && !windowed && (
        <div className="ai-dock-bar">
          <span className="ai-dock-label">Dock</span>
          <div className="ai-dock-options" role="group" aria-label="Dock position">
            {(['left', 'right', 'top', 'bottom'] as SidebarPosition[]).map((dock) => (
              <button
                key={dock}
                className={`ai-dock-option ${position === dock ? 'active' : ''}`}
                onClick={() => {
                  onPositionChange(dock)
                  setShowDockBar(false)
                }}
                aria-pressed={position === dock}
              >
                {dock[0].toUpperCase() + dock.slice(1)}
              </button>
            ))}
          </div>
          <button
            className="ai-dock-option ai-dock-detach"
            onClick={() => {
              setShowDockBar(false)
              onDetach()
            }}
            title="Open in a separate window"
          >
            <Icon name="external" size={12} /> Window
          </button>
        </div>
      )}

      {agentMode && agentTools.length > 0 && (
        <details className="ai-agent-tools-bar" title="Available agent tools">
          <summary className="ai-agent-tools-label">{agentTools.length} tools available</summary>
          <div className="ai-agent-tools-list">
            {agentTools.map((tool) => (
              <span key={tool.function.name} className="ai-agent-tool-chip" title={tool.function.description}>
                {tool.function.name}
              </span>
            ))}
            {currentModel?.capabilities.supportsTools === false && (
              <span className="ai-agent-tool-chip warning" title="Native tool calls are unavailable; Ariadne recovers them from the model's text output">
                Text protocol
              </span>
            )}
          </div>
        </details>
      )}

      {showSettings && (
        <div className={`ai-settings ${showProviderForm ? 'expanded' : ''}`}>
          <div className="ai-settings-head">
            <strong>AI settings</strong>
            <button className="text-btn" onClick={onOpenSettings}>
              Open full settings
            </button>
          </div>

          {settingsError && <div className="ai-inline-error">{settingsError}</div>}

          <label className="ai-field">
            <span>Task model slots</span>
            {SLOTS.map((slot) => (
              <div className="ai-slot-row" key={slot.id}>
                <span title={slot.hint}>{slot.label}</span>
                <select value={slots[slot.id]} onChange={(event) => void changeSlot(slot.id, event.target.value)}>
                  <option value="">Not set</option>
                  {models.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.name} ({model.provider}){model.capabilities?.supportsTools === false ? ' ⚠' : ' 🔧'}
                    </option>
                  ))}
                </select>
                {slots[slot.id] && models.find(m => m.id === slots[slot.id])?.capabilities.supportsTools === false && (
                  <span className="ai-slot-warning" title="This model does not advertise native tool calling; agent mode will use the text tool protocol">Text tool protocol</span>
                )}
              </div>
            ))}
          </label>

          <label className="ai-field">
            <span>System prompt</span>
            <textarea
              value={promptDraft}
              onChange={(event) => {
                setPromptDraft(event.target.value)
                setPromptSaved(false)
              }}
              rows={4}
            />
            <div className="ai-field-actions">
              <button className="text-btn" disabled={promptSaved} onClick={() => void savePrompt()}>
                {promptSaved ? 'Saved' : 'Save prompt'}
              </button>
            </div>
          </label>

          <div className="ai-field">
            <span>Providers</span>
            {providers.length === 0 && <div className="ai-muted">No providers configured yet.</div>}
            {providers.map((provider) => (
              <div className="ai-provider" key={provider.id}>
                <span className={`provider-dot ${provider.enabled ? 'on' : 'off'}`} />
                <span className="ai-provider-copy">
                  <strong>{provider.name}</strong>
                  <span>
                    {provider.type}
                    {provider.baseUrl ? ` · ${provider.baseUrl}` : ''}
                  </span>
                  {providerStatus[provider.id] && <span className="ai-provider-status">{providerStatus[provider.id]}</span>}
                </span>
                <button className="mini-btn" onClick={() => void testProvider(provider)}>
                  Test
                </button>
                <button className="mini-btn danger" onClick={() => void removeProvider(provider)}>
                  Remove
                </button>
              </div>
            ))}

            {!showProviderForm ? (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button className="text-btn" onClick={() => setShowProviderForm(true)}>
                  + Add provider
                </button>
                <button className="primary-btn small" onClick={() => setShowAutoConfig(true)}>
                  Add provider + key
                </button>
              </div>
            ) : (
              <div className="provider-form" ref={providerFormRef}>
                <div className="provider-form-grid">
                  <label>
                    <span>Type</span>
                    <select
                      value={providerForm.type}
                      onChange={(event) => {
                        const type = event.target.value
                        setProviderForm((current) => ({
                          ...current,
                          type,
                          name: current.name || TYPE_DEFAULTS[type]?.name || '',
                          baseUrl: current.baseUrl || TYPE_DEFAULTS[type]?.baseUrl || '',
                        }))
                      }}
                    >
                      {providerTypes.map((type) => (
                        <option key={type} value={type}>
                          {TYPE_DEFAULTS[type]?.name || type}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Display name</span>
                    <input
                      value={providerForm.name}
                      onChange={(event) => setProviderForm((current) => ({ ...current, name: event.target.value }))}
                      placeholder={TYPE_DEFAULTS[providerForm.type]?.name}
                    />
                  </label>
                  <label className="span-2">
                    <span>Base URL</span>
                    <input
                      value={providerForm.baseUrl}
                      onChange={(event) => setProviderForm((current) => ({ ...current, baseUrl: event.target.value }))}
                      placeholder={TYPE_DEFAULTS[providerForm.type]?.baseUrl}
                    />
                  </label>
                  <label style={{ position: 'relative' }}>
                    <span>Model ID</span>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'flex-end' }}>
                      {discoveredModels.length > 0 ? (
                        <select
                          value={providerForm.modelId}
                          onChange={(event) => {
                            const model = discoveredModels.find(m => m.id === event.target.value)
                            setProviderForm((current) => ({
                              ...current,
                              modelId: event.target.value,
                              modelName: model?.name || event.target.value,
                            }))
                          }}
                          style={{ flex: 1, minWidth: 0 }}
                        >
                          {discoveredModels.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ({m.id})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          value={providerForm.modelId}
                          onChange={(event) => setProviderForm((current) => ({ ...current, modelId: event.target.value }))}
                          placeholder="gpt-4o-mini"
                          style={{ flex: 1 }}
                        />
                      )}
                      <button
                        className="mini-btn"
                        disabled={discoverBusy || !providerForm.baseUrl.trim() || (!['lmstudio', 'ollama'].includes(providerForm.type) && !providerForm.apiKey.trim())}
                        onClick={() => void handleDiscoverModels()}
                        style={{ whiteSpace: 'nowrap', height: '32px' }}
                      >
                        {discoverBusy ? 'Discovering…' : 'Discover Models'}
                      </button>
                    </div>
                  </label>
                  <label>
                    <span>Model label</span>
                    <input
                      value={providerForm.modelName}
                      onChange={(event) => setProviderForm((current) => ({ ...current, modelName: event.target.value }))}
                      placeholder="GPT-4o mini"
                    />
                  </label>
                  <label>
                    <span>Context window</span>
                    <input
                      value={providerForm.contextWindow}
                      onChange={(event) =>
                        setProviderForm((current) => ({ ...current, contextWindow: event.target.value }))
                      }
                      inputMode="numeric"
                    />
                  </label>
                  <label>
                    <span>API key</span>
                    <input
                      type="password"
                      value={providerForm.apiKey}
                      onChange={(event) => setProviderForm((current) => ({ ...current, apiKey: event.target.value }))}
                      placeholder={providerForm.type === 'lmstudio' ? 'Not required for local' : 'sk-…'}
                    />
                  </label>
                </div>
                <div className="ai-field-actions">
                  <button className="text-btn" onClick={() => setShowProviderForm(false)}>
                    Cancel
                  </button>
                  <button className="primary-btn small" disabled={providerBusy} onClick={() => void addProvider()}>
                    {providerBusy ? 'Adding…' : 'Add provider'}
                  </button>
                </div>
                <div className="ai-muted">
                  Keys are stored in the OS credential vault, never in the provider JSON.
                </div>
              </div>
            )}

            {showAutoConfig && (
              <div className="provider-form">
                <h4 style={{ margin: '0 0 12px', fontSize: '12px' }}>Add Provider + Key (Auto-Configure)</h4>
                <div className="provider-form-grid">
                  <label>
                    <span>Type</span>
                    <select
                      value={autoConfig.type}
                      onChange={(event) => {
                        const type = event.target.value
                        setAutoConfig((current) => ({
                          ...current,
                          type,
                          name: current.name || TYPE_DEFAULTS[type]?.name || '',
                          baseUrl: current.baseUrl || TYPE_DEFAULTS[type]?.baseUrl || '',
                        }))
                      }}
                    >
                      {providerTypes.map((type) => (
                        <option key={type} value={type}>
                          {TYPE_DEFAULTS[type]?.name || type}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>Display name</span>
                    <input
                      value={autoConfig.name}
                      onChange={(event) => setAutoConfig((current) => ({ ...current, name: event.target.value }))}
                      placeholder={TYPE_DEFAULTS[autoConfig.type]?.name}
                    />
                  </label>
                  <label className="span-2">
                    <span>Base URL</span>
                    <input
                      value={autoConfig.baseUrl}
                      onChange={(event) => setAutoConfig((current) => ({ ...current, baseUrl: event.target.value }))}
                      placeholder={TYPE_DEFAULTS[autoConfig.type]?.baseUrl}
                    />
                  </label>
                  <label>
                    <span>API key</span>
                    <input
                      type="password"
                      value={autoConfig.apiKey}
                      onChange={(event) => setAutoConfig((current) => ({ ...current, apiKey: event.target.value }))}
                      placeholder={autoConfig.type === 'lmstudio' ? 'Not required for local' : 'sk-…'}
                    />
                  </label>
                </div>
                <div className="ai-field-actions">
                  <button className="text-btn" onClick={() => { setAutoConfig({ type: 'openai', name: '', baseUrl: '', apiKey: '' }); setShowAutoConfig(false); }}>
                    Cancel
                  </button>
                  <button className="primary-btn small" disabled={autoConfigBusy} onClick={() => void handleAutoConfig()}>
                    {autoConfigBusy ? 'Discovering models & adding…' : 'Add & configure'}
                  </button>
                </div>
                <div className="ai-muted">
                  Tests the key, fetches available models, adds the provider, and assigns the first model to the Fast slot.
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="ai-context-bar">
        <button
          className="ai-context-toggle"
          onClick={() => setIncludePage((value) => !value)}
          aria-pressed={includePage}
          title={includePage ? 'Stop sending the current page' : 'Include the current page'}
        >
          <span className={`context-switch ${includePage ? 'on' : ''}`} />
          <span className="ai-context-copy">
            <span className="ai-context-title">{pageTitle}</span>
            <span className="ai-context-meta">
              {contextStateLabel}
              {extractState === 'ready' && ` · ${hostOf(pageContext?.url || '')}`}
            </span>
          </span>
        </button>
        <button
          className="icon-btn"
          title="Re-read this page"
          disabled={!activeTab || isPrivate || isNewTab(activeTab.url) || extractState === 'loading'}
          onClick={() => setExtractNonce((value) => value + 1)}
        >
          <Icon name="retry" size={13} />
        </button>
      </div>

      <div className="ai-rag-bar" title="Retrieval-augmented generation: retrieve matching passages before answering or running the agent.">
        <span className="ai-rag-label">
          <Icon name="layers" size={12} /> Advanced RAG
        </span>
        <div className="ai-rag-options" role="group" aria-label="Advanced RAG scope">
          {(
            [
              ['off', 'Off'],
              ['active', 'This tab'],
              ['all', 'All tabs'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              className={ragMode === mode ? 'active' : ''}
              onClick={() => changeRagMode(mode)}
              aria-pressed={ragMode === mode}
            >
              {label}
            </button>
          ))}
        </div>
        <span className={`ai-rag-status ${ragError ? 'error' : ''}`}>
          {ragBusy
            ? 'Retrieving…'
            : ragError
              ? ragError
              : ragInfo
                ? `${ragInfo.sources} sources · ${ragInfo.chunks} passages`
                : ragMode === 'off'
                  ? 'Off'
                  : 'Ready'}
        </span>
      </div>

      {extractState === 'error' && (
        <div className="ai-extract-error">
          <span>{extractError}</span>
          <button className="text-btn" onClick={() => setExtractNonce((value) => value + 1)}>
            Retry
          </button>
        </div>
      )}

      {isPrivate && (
        <div className="ai-extract-note">
          <Icon name="lock" size={12} /> Private tabs are never extracted or sent to a model.
        </div>
      )}

      <div className="ai-budget" title={`Estimated ${usedTokens.toLocaleString()} of ${contextWindow.toLocaleString()} tokens`}>
        <div className={`ai-budget-fill ${budgetRatio > 0.85 ? 'warn' : ''}`} style={{ width: `${budgetRatio * 100}%` }} />
        <span>
          {formatTokens(usedTokens)} / {formatTokens(contextWindow)} tokens
        </span>
      </div>

      {agentMode && agentRunning && (agentSteps.length > 0 || agentPlan.length > 0) && (
        <div className="ai-agent-steps">
          <div className="ai-agent-steps-header">
            <span className="ai-agent-steps-title">
              <Icon name="bot" size={12} /> Agent working…
              <span className="ai-agent-live-dot" aria-hidden="true" />
            </span>
            {activeTab && (
              <span className="ai-agent-steps-tab" title={activeTab.url}>
                <Icon name="external" size={10} />
                {activeTab.title || activeTab.url}
              </span>
            )}
          </div>
          {agentPlan.length > 0 && <AgentPlanList plan={agentPlan} compact />}
          <div className="ai-agent-steps-list">
            {agentSteps.map((step, index) => (
              <div key={index} className={`ai-agent-step ${step.type}`}>
                <span className="ai-agent-step-type">{step.type.toUpperCase()}</span>
                <span className="ai-agent-step-content">{step.content}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {swarmTasks.length > 0 && (
        <div className="ai-agent-swarm">
          <div className="ai-agent-swarm-header">
            <span className="ai-agent-swarm-title">
              <Icon name="layers" size={12} /> Swarm sub-agents
            </span>
            <span className="ai-agent-swarm-count">
              {swarmTasks.filter((task) => task.status === 'done').length}/{swarmTasks.length} done
            </span>
          </div>
          <div className="ai-agent-swarm-list">
            {swarmTasks.map((task) => (
              <div key={task.index} className={`ai-agent-swarm-task ${task.status}`}>
                <span className="ai-agent-swarm-status" aria-hidden="true">
                  {task.status === 'running' ? '…' : task.status === 'done' ? '✓' : task.status === 'skipped' ? '−' : '!'}
                </span>
                <span className="ai-agent-swarm-task-main">
                  <span className="ai-agent-swarm-task-title">{task.title}</span>
                  {task.status === 'done' && task.summary && (
                    <span className="ai-agent-swarm-task-summary">{task.summary}</span>
                  )}
                  {(task.status === 'error' || task.status === 'skipped') && task.error && (
                    <span className="ai-agent-swarm-task-error">{task.error}</span>
                  )}
                </span>
                {task.usage && task.usage.totalTokens > 0 && (
                  <span className="ai-agent-swarm-task-tokens">{formatTokens(task.usage.totalTokens)} tok</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {pendingToolCalls.length > 0 && (
        <div className="ai-agent-approval">
          <div className="ai-agent-approval-header">
            <span className="ai-agent-approval-title">
              <Icon name="alert-triangle" size={12} /> Tool requires approval
            </span>
          </div>
          {pendingToolCalls.map((pending) => (
            <div key={pending.toolCall.id} className="ai-agent-approval-item">
              <div className="ai-agent-approval-preview">
                <strong>{pending.toolCall.function.name}</strong>
                <span>{pending.preview}</span>
                {pending.origin && (
                  <span className="ai-agent-approval-origin" title={pending.origin}>
                    @ {new URL(pending.origin).hostname}
                  </span>
                )}
              </div>
              <div className="ai-agent-approval-args">
                {pending.toolCall.function.arguments}
              </div>
              <div className="ai-agent-approval-actions">
                <button
                  className="danger-btn small"
                  onClick={() => handleToolApproval(pending.toolCall.id, false, false)}
                >
                  Deny
                </button>
                <button
                  className="secondary-btn small"
                  onClick={() => handleToolApproval(pending.toolCall.id, true, false)}
                >
                  Allow once
                </button>
                <button
                  className="primary-btn small"
                  onClick={() => handleToolApproval(pending.toolCall.id, true, true)}
                >
                  <Icon name="check" size={12} /> Always allow
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {agentHandoff && (
        <div className="ai-agent-handoff" role="alert">
          <div className="ai-agent-handoff-header">
            <span className="ai-agent-handoff-title">
              <Icon name="alert-triangle" size={12} /> {agentHandoff.label || 'Verification needed'}
            </span>
            <span className="ai-agent-handoff-pulse" aria-hidden="true" />
          </div>
          <p className="ai-agent-handoff-reason">{agentHandoff.reason}</p>
          {agentHandoff.url && (
            <p className="ai-agent-handoff-url" title={agentHandoff.url}>
              {hostOf(agentHandoff.url)}
              {agentHandoff.selector ? ` · ${agentHandoff.selector}` : ''}
            </p>
          )}
          <p className="ai-agent-handoff-hint">
            The blocking element is highlighted in the browser window. Complete it there, then resume.
          </p>
          <div className="ai-agent-handoff-actions">
            <button className="secondary-btn small" onClick={() => setAgentHandoff(null)}>
              Dismiss
            </button>
            <button
              className="primary-btn small"
              disabled={loading || agentRunning}
              onClick={() => void resumeAfterHandoff()}
            >
              <Icon name="check" size={12} /> I&apos;m done — continue
            </button>
          </div>
        </div>
      )}

      <div className="ai-messages" role="log" aria-live="polite">
        {messages.length === 0 && (
          <div className="ai-welcome">
            <div className="ai-welcome-mark">
              <Logo size={28} withBackground />
            </div>
            <h3>What should I look into?</h3>
            <p>
              Ask about the current page, or switch on Agent mode to have Ariadne open several
              tabs, read them and build a cited research workspace.
            </p>
            <div className="ai-prompts">
              {[
                'Summarize this page in five bullets.',
                'What are the main claims and how strong is the evidence?',
                'Explain this in simpler terms.',
              ].map((prompt) => (
                <button key={prompt} className="ai-prompt" onClick={() => setInput(prompt)}>
                  {prompt}
                </button>
              ))}
              <button
                className="ai-prompt context"
                onClick={() => {
                  setAgentMode(true)
                  setInput('Research this topic across several independent sources: ')
                }}
                title="Switches to Agent mode: searches, opens several tabs, reads each page and cites the findings"
              >
                <Icon name="bot" size={12} /> Deep research — open and read several sources
              </button>
              <button className="ai-prompt" onClick={onOpenContext}>
                Compare tabs with sources…
              </button>
            </div>
            {!currentModel && (
              <button className="primary-btn small" onClick={() => setShowSettings(true)}>
                Configure a model
              </button>
            )}
          </div>
        )}

        {messages.map((message) => {
          const isEditing = editingMessageId === message.id
          return (
            <div key={message.id} className={`ai-message ${message.role} ${message.error ? 'has-error' : ''} ${isEditing ? 'editing' : ''}`}>
              <div className="ai-message-head">
                <span>{message.role === 'user' ? 'You' : 'Ariadne'}</span>
                {message.stopped && <span className="ai-stopped">stopped</span>}
                {!isEditing && message.role === 'user' && !message.error && (
                  <button className="text-btn small" onClick={() => startEdit(message.id)} title="Edit and re-run">
                    <Icon name="layout" size={11} />
                  </button>
                )}
              </div>
              <>
                {isEditing ? (
                  <div className="ai-message-edit">
                    <textarea
                      value={editInput}
                      onChange={(e) => setEditInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                          saveEdit(message.id)
                        } else if (e.key === 'Escape') {
                          cancelEdit()
                        }
                      }}
                      rows={3}
                      autoFocus
                      placeholder="Edit your message... (Cmd+Enter to save, Esc to cancel)"
                    />
                    <div className="ai-edit-actions">
                      <button className="secondary-btn small" onClick={() => cancelEdit()}>
                        Cancel
                      </button>
                      <button className="primary-btn small" onClick={() => saveEdit(message.id)}>
                        Save & Re-run
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="ai-message-body">
                    {message.content ? (
                      <MarkdownRenderer content={message.content} />
                    ) : (
                      message.streaming ? <span className="ai-typing">...</span> : ''
                    )}
                    {message.streaming && <span className="ai-caret" />}
                  </div>
                )}
                {message.attachments && message.attachments.length > 0 && (
                  <div className="ai-message-attachments">
                    {message.attachments.map((att, idx) =>
                      att.type.startsWith('image/') && att.data?.startsWith('data:image/') ? (
                        <img
                          key={`${att.name}-${idx}`}
                          className="ai-message-image"
                          src={att.data}
                          alt={att.name}
                          title={att.name}
                        />
                      ) : (
                        <span key={`${att.name}-${idx}`} className="ai-attachment-chip">
                          <Icon name="paperclip" size={11} />
                          {att.name}
                          {att.size ? ` (${(att.size / 1024).toFixed(1)} KB)` : ''}
                        </span>
                      )
                    )}
                  </div>
                )}
                {message.plan && message.plan.length > 0 && (
                  <AgentPlanList plan={message.plan} />
                )}
                {message.steps && message.steps.length > 0 ? (
                  <AgentTrace
                    steps={message.steps}
                    toolCalls={message.toolCalls}
                    toolResults={message.toolResults}
                  />
                ) : (
                  <>
                    {message.toolCalls && message.toolCalls.length > 0 && (
                      <ToolCallList calls={message.toolCalls} />
                    )}
                    {message.toolResults && message.toolResults.length > 0 && (
                      <ToolResultList results={message.toolResults} />
                    )}
                  </>
                )}
                {message.sources && message.sources.length > 0 && (
                  <div className="ai-sources">
                    <span className="ai-sources-label">Source</span>
                    {message.sources.map((source) => (
                      <button
                        key={`${source.tabId}-${source.url}`}
                        className="source-chip"
                        onClick={() => onOpenTab(source.tabId)}
                        title={source.url}
                      >
                        <Icon name="panel" size={12} />
                        {source.title || hostOf(source.url)}
                      </button>
                    ))}
                  </div>
                )}
                {message.error && (
                  <div className="ai-message-error">
                    <span>{message.error}</span>
                    <button className="text-btn" onClick={() => retry(message.id)}>
                      Retry
                    </button>
                  </div>
                )}
              </>
            </div>
          )
        })}
        <div ref={messagesEndRef} />
      </div>

      <div className="ai-composer">
        {agentRunning && (
          <div className="ai-composer-progress" aria-hidden="true">
            <span />
          </div>
        )}
        {attachments.length > 0 && (
          <div className="ai-attachments">
            {attachments.map((att, idx) => (
              <span key={idx} className="ai-attachment-chip">
                <Icon name="paperclip" size={11} />
                {att.name} ({(att.size / 1024).toFixed(1)} KB)
                <button className="ai-attachment-remove" onClick={() => setAttachments(prev => prev.filter((_, i) => i !== idx))}>
                  <Icon name="close" size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
        <input type="file" ref={fileInputRef} multiple onChange={handleFileSelect} style={{ display: 'none' }} />
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              const trimmed = input.trim()
              if (trimmed && !loading && !ragBusy) {
                void (agentMode ? runAgent(trimmed) : sendMessage(trimmed))
              }
            }
          }}
          placeholder={
            !currentModel
              ? 'Configure a model to start'
              : agentMode
                ? 'Give the agent a task — it can open and read several pages…'
                : 'Ask about this page…'
          }
          rows={2}
          disabled={loading}
        />
        <div className="ai-composer-row">
          <div className="ai-composer-left">
            <button
              className="ai-mode-toggle"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading || agentRunning}
              title="Attach files (PDF, DOCX, images, text, etc.)"
            >
              <Icon name="paperclip" size={11} />
              Attach
            </button>
            <button
              className={`ai-mode-toggle ${agentMode ? 'active' : ''}`}
              onClick={() => setAgentMode((value) => !value)}
              disabled={agentRunning}
              aria-pressed={agentMode}
              title={agentMode ? 'Agent mode is on. Click for normal chat.' : 'Turn on agent mode to let Ariadne browse, open tabs and use tools.'}
            >
              <Icon name="bot" size={11} />
              {agentMode ? 'Agent on' : 'Agent'}
            </button>
            <span className="ai-composer-hint">
              <kbd>Enter</kbd> send · <kbd>Shift</kbd> <kbd>Enter</kbd> newline
              {agentMode && currentModel?.capabilities.supportsTools === false && (
                <span className="ai-agent-warning"> · Text tool protocol</span>
              )}
            </span>
          </div>
          {loading || agentRunning ? (
            <button className="danger-btn small" onClick={() => void stopGeneration()}>
              <Icon name="stop" size={13} /> {agentRunning ? 'Stop Agent' : 'Stop'}
            </button>
          ) : (
            <button
              className="primary-btn small"
              disabled={!input.trim()}
              onClick={() => void (agentMode ? runAgent(input) : sendMessage(input))}
            >
              {agentMode ? 'Run Agent' : 'Send'}
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
