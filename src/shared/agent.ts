/**
 * User-controlled automation policy.
 *
 * Capability booleans decide *whether* the agent may perform an action at all.
 * The auto-approve flags decide whether an allowed action still needs a prompt.
 * Login fields are always blocked separately at runtime.
 */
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
  autoApproveForms: false,
  allowNavigate: true,
  allowOpenTabs: true,
  allowSearch: true,
  allowClick: true,
  allowType: true,
  allowSelect: true,
  allowCheck: true,
  // Submitting and uploading are higher-impact; the user opts in explicitly.
  allowSubmit: false,
  allowUpload: false,
  allowWorkspace: true,
  maxTabs: 20,
  maxSteps: 20,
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
