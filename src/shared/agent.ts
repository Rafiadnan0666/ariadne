/**
 * User-controlled automation policy.
 *
 * Capability booleans decide *whether* the agent may perform an action at all.
 * The auto-approve flags decide whether an allowed action still needs a prompt.
 * Login fields are always blocked separately at runtime.
 */
export type AgentPlanStatus = 'pending' | 'in_progress' | 'completed'

export interface AgentPlanItem {
  content: string
  status: AgentPlanStatus
}

/** Normalize a plan/todo list from a model tool call into a compact checklist. */
export function normalizePlanItems(input: unknown): AgentPlanItem[] {
  let raw: unknown[] = []
  if (Array.isArray(input)) {
    raw = input
  } else if (input && typeof input === 'object') {
    const record = input as Record<string, unknown>
    if (Array.isArray(record.plan)) raw = record.plan
    else if (Array.isArray(record.todos)) raw = record.todos
    else if (Array.isArray(record.items)) raw = record.items
    else if (Array.isArray(record.steps)) raw = record.steps
  }

  const items: AgentPlanItem[] = []
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const content = entry.replace(/\s+/g, ' ').trim()
      if (content) items.push({ content: content.slice(0, 240), status: 'pending' })
      continue
    }
    if (!entry || typeof entry !== 'object') continue
    const record = entry as Record<string, unknown>
    const content = String(record.content ?? record.title ?? record.step ?? record.text ?? record.task ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!content) continue
    const rawStatus = String(record.status ?? record.state ?? 'pending')
      .toLowerCase()
      .replace(/[\s-]+/g, '_')
    const status: AgentPlanStatus =
      rawStatus === 'completed' || rawStatus === 'complete' || rawStatus === 'done'
        ? 'completed'
        : rawStatus === 'in_progress' || rawStatus === 'inprogress' || rawStatus === 'active' || rawStatus === 'current' || rawStatus === 'doing'
          ? 'in_progress'
          : 'pending'
    items.push({ content: content.slice(0, 240), status })
    if (items.length >= 20) break
  }

  // Keep at most one active step. If a model leaves several old steps marked
  // in_progress, trust the latest one as the current step.
  const active = items
    .map((item, index) => (item.status === 'in_progress' ? index : -1))
    .filter((index) => index >= 0)
  if (active.length > 1) {
    const keep = active[active.length - 1]
    for (const index of active) {
      if (index !== keep) items[index] = { ...items[index], status: 'pending' }
    }
  }
  return items
}

export interface AgentPermissions {
  enabled: boolean
  autoApproveResearch: boolean
  autoApproveForms: boolean
  allowNavigate: boolean
  allowOpenTabs: boolean
  allowSearch: boolean
  allowClick: boolean
  allowType: boolean
  allowSelect: boolean
  allowCheck: boolean
  allowSubmit: boolean
  allowUpload: boolean
  allowWorkspace: boolean
  maxTabs: number
  maxSteps: number
}

export const DEFAULT_AGENT_PERMISSIONS: AgentPermissions = {
  enabled: true,
  // Research is read-only until the agent needs to interact with a page, so
  // tabs and navigation can run autonomously by default.
  autoApproveResearch: true,
  autoApproveForms: true,
  allowNavigate: true,
  allowOpenTabs: true,
  allowSearch: true,
  allowClick: true,
  allowType: true,
  allowSelect: true,
  allowCheck: true,
  // Submit/upload still opt-in but available in settings
  allowSubmit: false,
  allowUpload: false,
  allowWorkspace: true,
  maxTabs: 50,
  maxSteps: 50,
}

export const DEFAULT_AGENT_PERMISSIONS_KEY = 'agentPermissions'

export type AgentPermissionFlag =
  | 'allowNavigate'
  | 'allowOpenTabs'
  | 'allowSearch'
  | 'allowClick'
  | 'allowType'
  | 'allowSelect'
  | 'allowCheck'
  | 'allowSubmit'
  | 'allowUpload'
  | 'allowWorkspace'

export const TOOL_PERMISSION: Record<string, AgentPermissionFlag | null> = {
  navigate: 'allowNavigate',
  search: 'allowSearch',
  research: 'allowOpenTabs',
  open_tabs: 'allowOpenTabs',
  switch_tab: null,
  list_tabs: null,
  click: 'allowClick',
  type: 'allowType',
  select: 'allowSelect',
  check: 'allowCheck',
  uncheck: 'allowCheck',
  submit: 'allowSubmit',
  fileUpload: 'allowUpload',
  scroll: null,
  find: null,
  highlight: null,
  extract: null,
  screenshot: null,
  wait: null,
  retrieve: null,
  update_plan: null,
  read_session: null,
  update_summary: 'allowWorkspace',
  add_finding: 'allowWorkspace',
  add_source: 'allowWorkspace',
  write_paper: 'allowWorkspace',
  append_paper_section: 'allowWorkspace',
  read_paper: null,
  export_document: 'allowWorkspace',
  design_list: null,
  design_read: null,
  design_create: 'allowWorkspace',
  design_apply: 'allowWorkspace',
  design_from_html: 'allowWorkspace',
  design_export: 'allowWorkspace',
  design_draw: 'allowWorkspace',
  image_search: null,
  image_fetch: 'allowWorkspace',
  image_upscale: 'allowWorkspace',
  social_post: 'allowWorkspace',
  docs_list: null,
  docs_read: null,
  docs_create: 'allowWorkspace',
  docs_edit: 'allowWorkspace',
  docs_apply_template: 'allowWorkspace',
  docs_export: 'allowWorkspace',
  swarm: null,
  read_personality: null,
  request_user_action: null,
}

export const RESEARCH_APPROVAL_TOOLS = new Set(['navigate', 'search', 'research', 'open_tabs'])

export const FORM_APPROVAL_TOOLS = new Set([
  'click',
  'type',
  'select',
  'check',
  'uncheck',
  'submit',
  'fileUpload',
])

export function normalizeAgentPermissions(value: unknown): AgentPermissions {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const next: AgentPermissions = { ...DEFAULT_AGENT_PERMISSIONS }
  for (const key of Object.keys(DEFAULT_AGENT_PERMISSIONS) as Array<keyof AgentPermissions>) {
    const candidate = raw[key]
    if (typeof DEFAULT_AGENT_PERMISSIONS[key] === 'boolean') {
      if (typeof candidate === 'boolean') {
        ;(next as unknown as Record<string, unknown>)[key] = candidate
      }
    } else if (typeof DEFAULT_AGENT_PERMISSIONS[key] === 'number') {
      const number = Number(candidate)
      if (Number.isFinite(number)) {
        ;(next as unknown as Record<string, unknown>)[key] = Math.max(
          key === 'maxTabs' ? 1 : 2,
          Math.min(key === 'maxTabs' ? 20 : 60, Math.round(number))
        )
      }
    }
  }
  return next
}

export function permissionDeniedMessage(flag: AgentPermissionFlag): string {
  const labels: Record<AgentPermissionFlag, string> = {
    allowNavigate: 'navigate tabs',
    allowOpenTabs: 'open research tabs',
    allowSearch: 'search the web',
    allowClick: 'click page elements',
    allowType: 'type into fields',
    allowSelect: 'change dropdowns',
    allowCheck: 'check boxes and radio buttons',
    allowSubmit: 'submit forms',
    allowUpload: 'upload files',
    allowWorkspace: 'edit workspaces, designs and documents',
  }
  return `The user has not granted permission to ${labels[flag]}. Ask the user to enable it in Settings → Agent.`
}
