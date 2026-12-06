import Store from 'electron-store'

const store = new Store({ name: 'tool-approvals' }) as unknown as {
  get(key: string): unknown
  set(key: string, value: unknown): void
}

const decisions = new Map<string, boolean>()

function approvalKey(tool: string, origin: string): string {
  return `tool|${tool}|${origin}`
}

export function initToolApprovals(): void {
  const saved = store.get('decisions')
  if (saved && typeof saved === 'object') {
    for (const [entry, value] of Object.entries(saved as Record<string, unknown>)) {
      if (typeof value === 'boolean') decisions.set(entry, value)
    }
  }
}

export function getToolApprovalDecisions(): Record<string, boolean> {
  return Object.fromEntries(decisions)
}

export function isToolAllowed(tool: string, origin: string): boolean | undefined {
  return decisions.get(approvalKey(tool, origin))
}

export function setToolAllowed(tool: string, origin: string, allowed: boolean): void {
  decisions.set(approvalKey(tool, origin), allowed)
  persist()
}

export function clearToolApprovals(origin?: string, tool?: string): void {
  if (!origin && !tool) {
    decisions.clear()
  } else {
    for (const key of Array.from(decisions.keys())) {
      const first = key.indexOf('|')
      const last = key.lastIndexOf('|')
      if (first === -1 || last <= first) continue
      const entryTool = key.slice(first + 1, last)
      const entryOrigin = key.slice(last + 1)
      if ((!tool || entryTool === tool) && (!origin || entryOrigin === origin)) {
        decisions.delete(key)
      }
    }
  }
  persist()
}

function persist(): void {
  store.set('decisions', Object.fromEntries(decisions))
}
