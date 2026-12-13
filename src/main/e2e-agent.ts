import { app, BrowserWindow, nativeImage, webContents } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as http from 'http'
import { log } from './safe-logger'
import { AGENT_TOOLS } from './ai/agent-tools'
import { getTabById, getTabs } from './tabs'

/**
 * End-to-end agent verification.
 *
 * Enabled only when ARIADNE_E2E_DIR is set. It drives the shipped UI exactly
 * like a user would: adds a real provider (Ollama), enables agent mode, asks
 * the agent to perform tasks, clicks the approval buttons, and records what
 * the agent actually did. Writes a JSON report and screenshots into the
 * directory, then quits.
 */

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function run(window: BrowserWindow, script: string): Promise<unknown> {
  return window.webContents.executeJavaScript(script)
}

async function click(window: BrowserWindow, selector: string): Promise<boolean> {
  const escaped = selector.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  return (await run(
    window,
    `(() => { const el = document.querySelector('${escaped}'); if (el) { el.click(); return true } return false })()`
  )) as boolean
}

async function clickText(window: BrowserWindow, text: string): Promise<boolean> {
  const escaped = text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  return (await run(
    window,
    `(() => {
      const target = Array.from(document.querySelectorAll('button, a, [role="button"]'))
        .find((el) => (el.textContent || '').trim() === '${escaped}')
      if (target) { target.click(); return true }
      return false
    })()`
  )) as boolean
}

async function selectLabel(window: BrowserWindow, label: string, value: string): Promise<boolean> {
  const escapedLabel = label.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const escapedValue = value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  return (await run(
    window,
    `(() => {
      const labels = Array.from(document.querySelectorAll('label'))
      const label = labels.find((el) => (el.querySelector('span')?.textContent || '').trim() === '${escapedLabel}')
      const select = label?.querySelector('select')
      if (!select) return false
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
      setter.call(select, '${escapedValue}')
      select.dispatchEvent(new Event('change', { bubbles: true }))
      return select.value === '${escapedValue}'
    })()`
  )) as boolean
}

async function fillLabel(window: BrowserWindow, label: string, value: string): Promise<boolean> {
  const escapedLabel = label.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const escapedValue = value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  return (await run(
    window,
    `(() => {
      const labels = Array.from(document.querySelectorAll('label'))
      const label = labels.find((el) => (el.querySelector('span')?.textContent || '').trim() === '${escapedLabel}')
      const input = label?.querySelector('input, textarea')
      if (!input) return false
      const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
      setter.call(input, '${escapedValue}')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`
  )) as boolean
}

async function fillTextarea(window: BrowserWindow, selector: string, value: string): Promise<boolean> {
  const escapedSelector = selector.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
  const escapedValue = JSON.stringify(value)
  return (await run(
    window,
    `(() => {
      const el = document.querySelector('${escapedSelector}')
      if (!el) return false
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(el, ${escapedValue})
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return true
    })()`
  )) as boolean
}

function tabWebContents(tabId?: string): Electron.WebContents | null {
  if (!tabId) return null
  const tab = getTabById(tabId)
  if (!tab?.webContentsId) return null
  const contents = webContents.fromId(tab.webContentsId)
  return contents && !contents.isDestroyed() ? contents : null
}

async function captureTabImage(window: BrowserWindow, tabId?: string): Promise<Electron.NativeImage | null> {
  const contents = tabWebContents(tabId) || tabWebContents(getTabs(window.id).find((tab) => tab.active)?.id)
  if (!contents) return null
  try {
    const image = await contents.capturePage()
    if (image.getSize().width > 0 && image.getSize().height > 0) return image
  } catch {
    // Windows can refuse a surface capture while the view is being resized or
    // occluded. A viewport-rect capture goes through a different path.
  }
  try {
    const viewport = (await contents.executeJavaScript(
      `({ width: Math.max(1, window.innerWidth), height: Math.max(1, window.innerHeight) })`
    )) as { width: number; height: number }
    const image = await contents.capturePage({ x: 0, y: 0, width: viewport.width, height: viewport.height })
    if (image.getSize().width > 0 && image.getSize().height > 0) return image
  } catch {
    // Fall through to the DevTools renderer, which does not need a surface.
  }
  const client = contents.debugger
  const alreadyAttached = client.isAttached()
  try {
    if (!alreadyAttached) client.attach('1.3')
    const result = (await client.sendCommand('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
    })) as { data?: string }
    if (!result?.data) return null
    const image = nativeImage.createFromBuffer(Buffer.from(result.data, 'base64'))
    return image.getSize().width > 0 && image.getSize().height > 0 ? image : null
  } catch {
    return null
  } finally {
    if (!alreadyAttached && client.isAttached()) {
      try {
        client.detach()
      } catch {
        // The page may have navigated while the debugger was attached.
      }
    }
  }
}

function saveImage(directory: string, relative: string, image: Electron.NativeImage, jpeg = true): string {
  const file = path.join(directory, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, jpeg ? image.toJPEG(72) : image.toPNG())
  return relative
}

/** Wait for React layout plus two compositor frames before capturing the shell. */
async function settleLayout(window: BrowserWindow): Promise<void> {
  await delay(160)
  await run(
    window,
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`
  ).catch(() => undefined)
}

function evidenceTabId(name: string, result: any): string | undefined {
  if (!result || typeof result !== 'object') return undefined
  if (name === 'switch_tab') return result.activeTabId
  if (name === 'open_tabs') return result.tabs?.[0]?.id || result.activeTabId
  if (name === 'research') return result.pages?.[0]?.tabId || result.opened?.[0]?.tabId
  return undefined
}

async function captureToolEvidence(
  window: BrowserWindow,
  directory: string,
  index: number,
  name: string,
  result: any
): Promise<string | undefined> {
  const base = `${String(index + 1).padStart(2, '0')}-${name}`
  if (name === 'screenshot' && typeof result?.path === 'string') {
    if (!fs.existsSync(result.path)) return undefined
    const relative = `tool-screenshots/${base}.png`
    const target = path.join(directory, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(result.path, target)
    return relative
  }
  const targetTab = evidenceTabId(name, result)
  const image = (await captureTabImage(window, targetTab)) || (targetTab ? await captureTabImage(window) : null)
  if (!image) return undefined
  return saveImage(directory, `tool-screenshots/${base}.jpg`, image)
}

async function executeToolThroughIpc(
  window: BrowserWindow,
  name: string,
  args: Record<string, unknown>,
  tabId: string,
  origin: string
): Promise<Pick<ToolRunResult, 'success' | 'error' | 'result' | 'approvalEvents' | 'approvalNames'>> {
  const callId = `e2e-${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  return (await run(
    window,
    `(async () => {
      const api = window.electronAPI.ai
      const call = { id: ${JSON.stringify(callId)}, type: 'function', function: { name: ${JSON.stringify(name)}, arguments: ${JSON.stringify(JSON.stringify(args))} } }
      const events = []
      const unsubscribe = api.onAgentToolCall((event) => {
        events.push({ name: event.toolCall.function.name, requiresApproval: event.requiresApproval, origin: event.origin })
        void api.approveTool(event.toolCall.id, true, false, event.origin, event.toolCall.function.name)
      })
      try {
        await api.clearToolApprovals(${JSON.stringify(origin)}, ${JSON.stringify(name)})
        const response = await api.executeAgentTools([call], { tabId: ${JSON.stringify(tabId)}, windowId: 0 })
        const item = response?.results?.[0]
        return {
          success: item?.success === true,
          error: item?.error,
          result: item?.result,
          approvalEvents: events.length,
          approvalNames: events.map((event) => event.name)
        }
      } catch (error) {
        return { success: false, error: String(error), approvalEvents: events.length, approvalNames: events.map((event) => event.name) }
      } finally {
        unsubscribe()
      }
    })()`
  )) as Pick<ToolRunResult, 'success' | 'error' | 'result' | 'approvalEvents' | 'approvalNames'>
}

async function executeToolBatchThroughIpc(
  window: BrowserWindow,
  calls: Array<{ name: string; args: Record<string, unknown> }>,
  tabId: string,
  origin: string
): Promise<Array<Pick<ToolRunResult, 'success' | 'error' | 'result'>>> {
  const toolCalls = calls.map((call, index) => ({
    id: `e2e-batch-${Date.now()}-${index}`,
    type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  }))
  return (await run(
    window,
    `(async () => {
      const api = window.electronAPI.ai
      const unsubscribe = api.onAgentToolCall((event) => {
        void api.approveTool(event.toolCall.id, true, false, event.origin, event.toolCall.function.name)
      })
      try {
        await api.clearToolApprovals(${JSON.stringify(origin)}, 'click')
        await api.clearToolApprovals(${JSON.stringify(origin)}, 'type')
        await api.clearToolApprovals(${JSON.stringify(origin)}, 'find')
        await api.clearToolApprovals(${JSON.stringify(origin)}, 'highlight')
        await api.clearToolApprovals(${JSON.stringify(origin)}, 'screenshot')
        await api.clearToolApprovals(${JSON.stringify(origin)}, 'switch_tab')
        const response = await api.executeAgentTools(${JSON.stringify(toolCalls)}, { tabId: ${JSON.stringify(tabId)}, windowId: 0 })
        return (response?.results || []).map((item) => ({ success: item?.success === true, error: item?.error, result: item?.result }))
      } catch (error) {
        return [{ success: false, error: String(error) }]
      } finally {
        unsubscribe()
      }
    })()`
  )) as Array<Pick<ToolRunResult, 'success' | 'error' | 'result'>>
}

async function dismissPendingApprovals(window: BrowserWindow): Promise<number> {
  const count = (await run(
    window,
    `(() => {
      const items = Array.from(document.querySelectorAll('.ai-agent-approval-item'))
      items.forEach((item) => item.querySelector('.danger-btn')?.click())
      return items.length
    })()`
  )) as number
  if (count > 0) await delay(250)
  return count
}

interface ApprovalPanelState {
  visible: boolean
  animationName?: string
  rect?: { left: number; top: number; right: number; bottom: number }
  sidebarRect?: { left: number; top: number; right: number; bottom: number } | null
  buttons?: string[]
  itemNames?: string[]
}

async function runApprovalFlow(
  window: BrowserWindow,
  directory: string,
  tabId: string,
  origin: string,
  decision: 'allow' | 'deny'
): Promise<ApprovalTest> {
  const toolName = 'click'
  const result: ApprovalTest = { name: decision, panelVisible: false, approved: false, success: false }
  try {
    // Per-tool smoke checks auto-approve behind the panel; clear those stale
    // cards so this test sees only the call it deliberately made.
    await dismissPendingApprovals(window)
    await run(window, `window.electronAPI.tab.navigate(${JSON.stringify(tabId)}, ${JSON.stringify(`${origin}/`)})`)
    await delay(600)
    await run(window, `window.electronAPI.ai.clearToolApprovals(${JSON.stringify(origin)}, 'click')`)
    await run(
      window,
      `(() => {
        const api = window.electronAPI.ai
        window.__e2eApprovalUnsub?.()
        window.__e2eApprovalEvents = []
        window.__e2eApprovalSettled = null
        window.__e2eApprovalUnsub = api.onAgentToolCall((event) => {
          window.__e2eApprovalEvents.push({
            id: event.toolCall.id,
            name: event.toolCall.function.name,
            origin: event.origin,
            requiresApproval: event.requiresApproval
          })
        })
        const call = {
          id: 'e2e-approval-' + Date.now(),
          type: 'function',
          function: { name: '${toolName}', arguments: JSON.stringify({ selector: '#submit' }) }
        }
        const promise = api.executeAgentTools([call], { tabId: ${JSON.stringify(tabId)}, windowId: 0 })
        window.__e2eApprovalPromise = promise
        promise.then(
          (response) => { window.__e2eApprovalSettled = { response, error: null } },
          (error) => { window.__e2eApprovalSettled = { response: null, error: String(error) } }
        )
        return true
      })()`
    )
    const first = (await run(
      window,
      `(async () => {
        const started = Date.now()
        while (Date.now() - started < 10000) {
          const events = window.__e2eApprovalEvents || []
          if (events.length > 0) return { kind: 'event', events }
          if (window.__e2eApprovalSettled) return { kind: 'settled', settled: window.__e2eApprovalSettled }
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
        return { kind: 'timeout' }
      })()`
    )) as {
      kind: 'event' | 'settled' | 'timeout'
      events?: Array<{ name: string }>
      settled?: unknown
    }
    if (first.kind !== 'event') {
      throw new Error(
        first.kind === 'settled'
          ? `Approval request was not shown: ${JSON.stringify(first.settled)}`
          : 'No approval event arrived within 10s'
      )
    }

    const panel = (await run(
      window,
      `(async () => {
        const started = Date.now()
        while (Date.now() - started < 4000) {
          const container = document.querySelector('.ai-agent-approval')
          const item = Array.from(document.querySelectorAll('.ai-agent-approval-item')).find(
            (candidate) => (candidate.querySelector('strong')?.textContent || '').trim() === ${JSON.stringify(toolName)}
          )
          if (container && item) {
            const rect = item.getBoundingClientRect()
            const sidebar = document.querySelector('.ai-sidebar')
            const sidebarRect = sidebar?.getBoundingClientRect()
            const style = getComputedStyle(container)
            return {
              visible: true,
              animationName: style.animationName,
              rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
              sidebarRect: sidebarRect ? { left: sidebarRect.left, top: sidebarRect.top, right: sidebarRect.right, bottom: sidebarRect.bottom } : null,
              buttons: Array.from(item.querySelectorAll('button')).map((button) => (button.textContent || '').trim())
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
        return {
          visible: false,
          itemNames: Array.from(document.querySelectorAll('.ai-agent-approval-item strong')).map(
            (el) => (el.textContent || '').trim()
          )
        }
      })()`
    )) as ApprovalPanelState
    result.panelVisible = panel.visible
    result.panelAnimation = panel.animationName
    if (!panel.visible) {
      throw new Error(`Approval panel did not appear for ${toolName}. Pending: ${JSON.stringify(panel.itemNames || [])}`)
    }
    const insideSidebar = Boolean(
      panel.rect &&
        panel.sidebarRect &&
        panel.rect.left >= panel.sidebarRect.left - 2 &&
        panel.rect.right <= panel.sidebarRect.right + 2 &&
        panel.rect.top >= panel.sidebarRect.top - 2 &&
        panel.rect.bottom <= panel.sidebarRect.bottom + 2
    )
    if (!insideSidebar) throw new Error('Approval panel rendered outside the AI sidebar')
    if (!panel.buttons?.length) throw new Error('Approval buttons did not render')
    await settleLayout(window)
    const image = await window.webContents.capturePage()
    result.screenshot = saveImage(directory, `approvals/${decision}.png`, image, false)
    liveMotionChecks.push({
      name: `approval-${decision}`,
      detail: JSON.stringify({ animation: panel.animationName, buttons: panel.buttons, events: first.events }),
    })
    const clicked = (await run(
      window,
      `(() => {
        const item = Array.from(document.querySelectorAll('.ai-agent-approval-item')).find(
          (candidate) => (candidate.querySelector('strong')?.textContent || '').trim() === ${JSON.stringify(toolName)}
        )
        const button = item?.querySelector(${JSON.stringify(decision === 'allow' ? '.secondary-btn' : '.danger-btn')})
        if (!button) return false
        button.click()
        return true
      })()`
    )) as boolean
    if (!clicked) throw new Error(`Could not click ${decision} for ${toolName}`)
    result.approved = decision === 'allow'
    const outcome = (await run(
      window,
      `(async () => {
        const started = Date.now()
        while (Date.now() - started < 8000) {
          if (window.__e2eApprovalSettled) {
            const settled = window.__e2eApprovalSettled
            const item = settled.response?.results?.[0]
            return {
              settled: true,
              success: item?.success === true,
              denied: item?.denied === true,
              error: item?.error,
              result: item?.result
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 80))
        }
        return { settled: false }
      })()`
    )) as { settled: boolean; success?: boolean; denied?: boolean; error?: string; result?: unknown }
    if (!outcome.settled) throw new Error('Approval decision did not resume the tool call')
    result.success = outcome.success === true
    result.denied = outcome.denied === true
    result.error = outcome.error
    const expected = decision === 'allow' ? outcome.success === true && outcome.denied !== true : outcome.success !== true && outcome.denied === true
    if (!expected) throw new Error(`Approval ${decision} produced an unexpected result: ${JSON.stringify(outcome)}`)
    const remaining = (await run(
      window,
      `Array.from(document.querySelectorAll('.ai-agent-approval-item strong')).filter(
        (el) => (el.textContent || '').trim() === ${JSON.stringify(toolName)}
      ).length`
    )) as number
    if (remaining > 0) throw new Error('Approval item did not clear after the decision')
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
    result.success = false
  } finally {
    await run(window, `window.__e2eApprovalUnsub?.(); window.__e2eApprovalUnsub = null`).catch(() => undefined)
  }
  return result
}

const TOOL_ASSERTIONS: Record<string, { assertion: string; check: (result: any) => boolean }> = {
  navigate: { assertion: 'page reports loaded', check: (r) => r?.status === 'loaded' },
  search: { assertion: 'search returned results', check: (r) => Number(r?.resultCount) > 0 },
  research: {
    assertion: 'research opened and read sources',
    check: (r) => Array.isArray(r?.pages) && r.pages.length > 0 && Array.isArray(r?.sources) && r.sources.length > 0,
  },
  open_tabs: { assertion: 'at least one tab opened', check: (r) => Number(r?.count) >= 1 && Array.isArray(r?.tabs) },
  list_tabs: { assertion: 'tabs are listed', check: (r) => Array.isArray(r?.tabs) && r.tabs.length > 0 },
  switch_tab: { assertion: 'active tab changed', check: (r) => Boolean(r?.activeTabId) },
  click: { assertion: 'element clicked', check: (r) => r?.clicked === true },
  type: { assertion: 'text typed', check: (r) => r?.typed === true },
  select: { assertion: 'option selected', check: (r) => r?.selected === true && r?.value === 'two' },
  check: { assertion: 'checkbox checked', check: (r) => r?.checked === true },
  uncheck: { assertion: 'checkbox unchecked', check: (r) => r?.checked === false },
  submit: { assertion: 'form submitted', check: (r) => r?.submitted === true },
  fileUpload: { assertion: 'file attached', check: (r) => r?.uploaded === true && Number(r?.count) > 0 },
  scroll: { assertion: 'page scrolled', check: (r) => r?.scrolled === true },
  find: { assertion: 'text matches found', check: (r) => r?.count === 'highlighted' || Number(r?.count) > 0 },
  highlight: { assertion: 'overlay drawn', check: (r) => Number(r?.highlighted) >= 1 },
  extract: { assertion: 'page text extracted', check: (r) => typeof r?.text === 'string' && r.text.length > 0 },
  retrieve: { assertion: 'indexed passages returned', check: (r) => Number(r?.totalChunks) > 0 && typeof r?.context === 'string' },
  screenshot: { assertion: 'PNG captured', check: (r) => typeof r?.path === 'string' && Number(r?.width) > 0 && Number(r?.height) > 0 },
  wait: { assertion: 'element found', check: (r) => r?.found === true },
  read_session: { assertion: 'session returned', check: (r) => Boolean(r?.state?.id) },
  update_summary: { assertion: 'summary persisted', check: (r) => Number(r?.summaryLength) > 0 },
  add_finding: { assertion: 'finding created', check: (r) => Boolean(r?.finding?.id) },
  add_source: { assertion: 'citation source created', check: (r) => Boolean(r?.source?.id) && typeof r?.citationToken === 'string' },
  write_paper: { assertion: 'paper created', check: (r) => Boolean(r?.paper?.id) },
  append_paper_section: { assertion: 'section appended', check: (r) => Number(r?.sectionCount) >= 2 },
  read_paper: { assertion: 'paper returned', check: (r) => Boolean(r?.paper?.id) && Array.isArray(r?.paper?.sections) },
  export_document: { assertion: 'document file written', check: (r) => typeof r?.path === 'string' && fs.existsSync(r.path) },
  read_personality: { assertion: 'vault read', check: (r) => typeof r?.content === 'string' },
  request_user_action: { assertion: 'handoff returned', check: (r) => r?.handoff === true },
}

function htmlEscape(value: unknown): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const TEST_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Ariadne Agent Test Page</title>
<style>body{font-family:system-ui;margin:40px;max-width:640px}input,button{font-size:16px;padding:8px;margin:8px 0}</style>
</head>
<body>
  <h1>Ariadne Agent Test Page</h1>
  <p>Fill the name field and press Submit.</p>
  <label for="name">Name</label>
  <form id="form" onsubmit="event.preventDefault(); document.getElementById('result').textContent = 'Hello, ' + document.getElementById('name').value + '!';">
    <input id="name" name="name" type="text" placeholder="Your name">
    <select id="choice"><option value="one">One</option><option value="two">Two</option></select>
    <input id="check" type="checkbox">
    <input id="file" type="file">
    <button id="submit" type="submit">Submit</button>
  </form>
  <a id="fixture-link" href="${'http://127.0.0.1'}">Fixture link</a>
  <p id="result">No result yet</p>
  <p>Ariadne turns a browser into an agent workspace. The agent can open several tabs, read their text, search within pages, fill forms and record findings and sources for later citations.</p>
  <p>This fixture page is served locally for deterministic runtime checks. It contains enough readable prose for extraction and retrieval, a form for interaction tools, and long spacing so scrolling can be verified without touching an external website.</p>
  <p>Each control has a stable id. That lets the end-to-end harness type a name, choose an option, tick a checkbox, attach a file, submit the form and then highlight the result with an overlay.</p>
  <div style="height:1800px"></div>
</body>
</html>`

const TEST_PAGE_TWO = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Ariadne Secondary Page</title>
<style>body{font-family:system-ui;margin:40px;max-width:640px}input,button{font-size:16px;padding:8px;margin:8px 0}.spacer{height:1200px}</style>
</head>
<body>
  <h1>Ariadne Secondary Page</h1>
  <p>This second tab proves switching, typing, clicking and highlighting across pages.</p>
  <label for="second-name">Second name</label>
  <form id="second-form" onsubmit="event.preventDefault(); document.getElementById('second-result').textContent = 'Secondary hello, ' + document.getElementById('second-name').value + '!';">
    <input id="second-name" name="second-name" type="text" placeholder="Second name">
    <button id="second-submit" type="submit">Send</button>
  </form>
  <div class="spacer"></div>
  <p id="second-result">No secondary result yet</p>
</body>
</html>`

const RHINO_SOURCE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sumatran rhinoceros field notes</title></head>
<body>
  <h1>Sumatran rhinoceros field notes</h1>
  <p>The Sumatran rhinoceros is the smallest living rhinoceros and the only Asian species with two horns. It lives in dense tropical forest and is critically endangered.</p>
  <p>Field survey teams use camera traps, footprint counts and DNA from dung to estimate how many animals remain. Each confirmed sighting is logged with a location, date and habitat description.</p>
  <p>Conservation work focuses on protecting forest corridors, removing snares and building small managed breeding groups. A single calf is born after a long gestation, so population recovery is slow.</p>
</body></html>`

const RHINO_HABITAT = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sumatran rhinoceros habitat</title></head>
<body>
  <h1>Sumatran rhinoceros habitat</h1>
  <p>Sumatran rhinoceroses need lowland and hill forest with reliable water, salt licks and dense understory. They browse leaves, twigs and fruit rather than grazing open grassland.</p>
  <p>Habitat loss and fragmentation are the main long-term threats. Roads and plantations can split a forest into pieces too small for a breeding population, which makes protected corridors essential.</p>
  <p>Local rangers patrol the same routes repeatedly so that signs of animals, snares and illegal logging are recorded consistently across seasons.</p>
</body></html>`

const TEST_SEARCH_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Ariadne Research Search</title></head>
<body>
  <h1>Search results for “Sumatran rhinoceros”</h1>
  <p>A controlled search page used to verify deep research end to end.</p>
  <ol>
    <li><a href="__RHINO_SOURCE__">Sumatran rhinoceros field notes</a><p>Survey methods, population pressure and conservation work.</p></li>
    <li><a href="__RHINO_HABITAT__">Sumatran rhinoceros habitat</a><p>Forest requirements, fragmentation and ranger patrols.</p></li>
  </ol>
</body></html>`

function startTestServer(): Promise<{
  url: string
  secondUrl: string
  searchUrl: string
  sourceUrls: string[]
  close: () => void
}> {
  return new Promise((resolve) => {
    let boundPort = 0
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      if (req.url?.startsWith('/second')) {
        res.end(TEST_PAGE_TWO)
        return
      }
      if (req.url?.startsWith('/source/rhino')) {
        res.end(RHINO_SOURCE)
        return
      }
      if (req.url?.startsWith('/source/habitat')) {
        res.end(RHINO_HABITAT)
        return
      }
      if (req.url?.startsWith('/search')) {
        const sourceHost = `http://127.0.0.1:${boundPort}`
        res.end(
          TEST_SEARCH_PAGE.replace('__RHINO_SOURCE__', `${sourceHost}/source/rhino`).replace(
            '__RHINO_HABITAT__',
            `${sourceHost}/source/habitat`
          )
        )
        return
      }
      res.end(TEST_PAGE)
    })
    // Bind all loopback interfaces so the research fixture can use a second
    // host (127.0.0.2) for its results page while sources live on 127.0.0.1.
    server.listen(0, '0.0.0.0', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      boundPort = port
      const searchHost = `http://127.0.0.2:${port}`
      const sourceHost = `http://127.0.0.1:${port}`
      const sourceUrls = [`${sourceHost}/source/rhino`, `${sourceHost}/source/habitat`]
      resolve({
        url: `${sourceHost}/`,
        secondUrl: `${sourceHost}/second`,
        searchUrl: `${searchHost}/search?q=Sumatran+rhinoceros`,
        sourceUrls,
        close: () => server.close(),
      })
    })
  })
}

interface ScenarioResult {
  name: string
  task: string
  passed: boolean
  finalText: string
  expected: string
  approvals: number
  steps: string[]
  durationMs: number
  error?: string
  screenshot?: string
}

interface ToolRunResult {
  name: string
  passed: boolean
  success: boolean
  error?: string
  result?: any
  approvalEvents: number
  approvalNames?: string[]
  assertion?: string
  screenshot?: string
  detail?: unknown
}

interface WorkflowStep {
  name: string
  passed: boolean
  detail?: string
  screenshot?: string
}

interface ApprovalTest {
  name: string
  panelVisible: boolean
  approved: boolean
  success: boolean
  denied?: boolean
  error?: string
  screenshot?: string
  panelAnimation?: string
}

interface PositionCheck {
  surface: 'ai' | 'tabs'
  position: string
  passed: boolean
  detail: string
  screenshot?: string
}

interface Report {
  startedAt: string
  finishedAt?: string
  providerConfigured: boolean
  providerCheck?: unknown
  scenarios: ScenarioResult[]
  toolRuns?: ToolRunResult[]
  workflow?: WorkflowStep[]
  approvalTests?: ApprovalTest[]
  positions?: PositionCheck[]
  motion?: Array<{ name: string; detail: string }>
  allChecksPassed?: boolean
  passed: number
  failed: number
}

const liveMotionChecks: Array<{ name: string; detail: string }> = []

async function waitForAgentDone(
  window: BrowserWindow,
  timeoutMs: number,
  onSnapshot?: (kind: 'running' | 'approval') => Promise<void>
): Promise<void> {
  const started = Date.now()
  let capturedRunning = false
  let capturedApproval = false
  // Give React a moment to flip into the running state.
  await delay(1200)
  while (Date.now() - started < timeoutMs) {
    const state = (await run(
      window,
      `(() => {
        const stop = Array.from(document.querySelectorAll('.ai-composer button')).find((b) => (b.textContent || '').includes('Stop Agent'))
        const approvals = document.querySelectorAll('.ai-agent-approval-actions .primary-btn').length
        return { running: Boolean(stop), approvals }
      })()`
    )) as { running: boolean; approvals: number }
    if (state.approvals > 0) {
      if (!capturedApproval) {
        capturedApproval = true
        await onSnapshot?.('approval')
      }
      // Approve every pending mutating action.
      await run(
        window,
        `(() => {
          const buttons = Array.from(document.querySelectorAll('.ai-agent-approval-actions .primary-btn'))
          buttons.forEach((b) => b.click())
          return buttons.length
        })()`
      )
    }
    if (state.running && !capturedRunning && Date.now() - started > 4500) {
      capturedRunning = true
      await onSnapshot?.('running')
    }
    if (!state.running && Date.now() - started > 2500) return
    await delay(700)
  }
  await clickText(window, 'Stop Agent')
  await delay(1500)
  throw new Error('Agent did not finish within timeout; stop requested')
}

async function readAgentOutput(window: BrowserWindow): Promise<{ text: string; steps: string[]; approvals: number }> {
  return (await run(
    window,
    `(() => {
      const assistantMessages = Array.from(document.querySelectorAll('.ai-message.assistant'))
      const last = assistantMessages[assistantMessages.length - 1]
      const body = last?.querySelector('.ai-message-body')
      const text = body?.innerText || ''
      const steps = Array.from(last?.querySelectorAll('.ai-agent-step-content') || []).map((el) => el.textContent || '')
      const approvals = document.querySelectorAll('.ai-agent-approval-item').length
      return { text, steps, approvals }
    })()`
  )) as { text: string; steps: string[]; approvals: number }
}

async function runScenario(
  window: BrowserWindow,
  directory: string,
  name: string,
  task: string,
  expected: RegExp,
  timeoutMs: number,
  screenshotName: string
): Promise<ScenarioResult> {
  const started = Date.now()
  const result: ScenarioResult = {
    name,
    task,
    passed: false,
    finalText: '',
    expected: expected.source,
    approvals: 0,
    steps: [],
    durationMs: 0,
  }
  try {
    // Clear only the chat messages; keep the existing agent session enabled.
    await run(
      window,
      `Array.from(document.querySelectorAll('button[aria-label="New chat"]')).find((b) => b.title === 'New chat')?.click()`
    )
    await delay(400)
    const modeAfterNewChat = await run(window, `document.querySelector('[title^="Disable agent mode"]') !== null`)
    if (!modeAfterNewChat) {
      await click(window, '[title^="Enable agent mode"]')
      await delay(300)
    }
    const agentModeReady = await run(window, `document.querySelector('[title^="Disable agent mode"]') !== null`)
    if (!agentModeReady) throw new Error('Could not enable agent mode for scenario')
    const filled = await fillTextarea(window, '.ai-composer textarea', task)
    if (!filled) throw new Error('Composer textarea not found')
    await delay(200)
    const clicked = await clickText(window, 'Run Agent')
    if (!clicked) throw new Error('Run Agent button not found (agent mode off or model missing)')
    await waitForAgentDone(window, timeoutMs, async (kind) => {
      if (name !== 'navigate-and-read') return
      const image = await window.webContents.capturePage()
      fs.writeFileSync(
        path.join(directory, kind === 'approval' ? '05-agent-approval.png' : '05-agent-running.png'),
        image.toPNG()
      )
      const styles = await run(
        window,
        `(() => {
          const pick = (selector, property) => {
            const el = document.querySelector(selector)
            return el ? getComputedStyle(el)[property] : null
          }
          return {
            liveDot: pick('.ai-agent-live-dot', 'animationName'),
            progress: Boolean(document.querySelector('.ai-composer-progress')),
            step: pick('.ai-agent-step', 'animationName'),
            approval: pick('.ai-agent-approval', 'animationName'),
            message: pick('.ai-message', 'animationName')
          }
        })()`
      )
      liveMotionChecks.push({ name: `agent-${kind}`, detail: JSON.stringify(styles) })
    })
    await delay(800)
    const output = await readAgentOutput(window)
    result.finalText = output.text
    result.steps = output.steps
    result.approvals = output.approvals
    result.passed = expected.test(output.text)
    const image = await window.webContents.capturePage()
    fs.writeFileSync(path.join(directory, screenshotName), image.toPNG())
    result.screenshot = screenshotName
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }
  result.durationMs = Date.now() - started
  log.log(`[e2e] ${name}: ${result.passed ? 'PASS' : 'FAIL'} (${result.durationMs}ms) — ${result.finalText.slice(0, 160).replace(/\n/g, ' ')}`)
  return result
}


function writeGallery(directory: string, report: Report): void {
  const toolRuns = report.toolRuns || []
  const workflow = report.workflow || []
  const approvals = report.approvalTests || []
  const positions = report.positions || []
  const shot = (src?: string) =>
    src
      ? `<img loading="lazy" src="${htmlEscape(src)}" alt="${htmlEscape(src)}">`
      : '<div class="no-shot">no screenshot</div>'
  const resultBlock = (value: unknown) =>
    `<details><summary>Result JSON</summary><pre>${htmlEscape(JSON.stringify(value, null, 2).slice(0, 5000))}</pre></details>`
  const toolCards = toolRuns
    .map(
      (run) => `
      <article class="card ${run.passed ? 'pass' : 'fail'}">
        <header><strong>${htmlEscape(run.name)}</strong><span>${run.passed ? 'PASS' : 'FAIL'}</span></header>
        <p class="assertion">${htmlEscape(run.assertion || '')}</p>
        ${shot(run.screenshot)}
        <p class="meta">approval events: ${run.approvalEvents}</p>
        ${run.error ? `<p class="error">${htmlEscape(run.error)}</p>` : ''}
        ${resultBlock(run.result)}
      </article>`
    )
    .join('')
  const workflowCards = workflow
    .map(
      (step) => `
      <article class="step ${step.passed ? 'pass' : 'fail'}">
        <header><strong>${htmlEscape(step.name)}</strong><span>${step.passed ? 'PASS' : 'FAIL'}</span></header>
        <p class="meta">${htmlEscape(step.detail || '')}</p>
        ${shot(step.screenshot)}
      </article>`
    )
    .join('')
  const approvalCards = approvals
    .map(
      (test) => `
      <article class="card ${test.success === (test.name === 'allow') && test.panelVisible ? 'pass' : 'fail'}">
        <header><strong>Approval: ${htmlEscape(test.name)}</strong><span>${test.panelVisible ? 'PANEL SHOWN' : 'NO PANEL'}</span></header>
        <p class="meta">animation: ${htmlEscape(test.panelAnimation || 'none')} · result: ${htmlEscape(test.error || (test.denied ? 'denied' : 'allowed'))}</p>
        ${shot(test.screenshot)}
      </article>`
    )
    .join('')
  const positionCards = positions
    .map(
      (check) => `
      <article class="card ${check.passed ? 'pass' : 'fail'}">
        <header><strong>${htmlEscape(check.surface)} dock: ${htmlEscape(check.position)}</strong><span>${check.passed ? 'PASS' : 'FAIL'}</span></header>
        <p class="meta"><code>${htmlEscape(check.detail)}</code></p>
        ${shot(check.screenshot)}
      </article>`
    )
    .join('')
  const motion = (report.motion || [])
    .map((entry) => `<li><strong>${htmlEscape(entry.name)}</strong><pre>${htmlEscape(entry.detail)}</pre></li>`)
    .join('')
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Ariadne E2E evidence</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px; background: #0c0d0f; color: #e6e8eb; font: 13px/1.5 system-ui, sans-serif; }
  h1, h2 { letter-spacing: -0.02em; }
  h2 { margin-top: 34px; border-bottom: 1px solid #262a31; padding-bottom: 8px; }
  .summary { display: flex; gap: 8px; flex-wrap: wrap; }
  .chip { padding: 4px 9px; border-radius: 999px; background: #16181c; border: 1px solid #262a31; color: #9298a3; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 12px; }
  .card, .step { background: #16181c; border: 1px solid #262a31; border-radius: 10px; padding: 12px; min-width: 0; }
  .card.pass, .step.pass { border-color: rgba(143,191,143,.35); }
  .card.fail, .step.fail { border-color: rgba(224,108,117,.5); }
  header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
  header span { font-size: 10px; font-weight: 700; letter-spacing: .04em; color: #9298a3; }
  .pass header span { color: #8fbf8f; }
  .fail header span { color: #e06c75; }
  img { width: 100%; border-radius: 6px; border: 1px solid #262a31; background: #0c0d0f; display: block; }
  .no-shot { height: 120px; display: grid; place-items: center; border: 1px dashed #343a44; border-radius: 6px; color: #6a707b; }
  .assertion, .meta { color: #9298a3; font-size: 11px; }
  .meta code { font-size: 10px; overflow-wrap: anywhere; }
  .error { color: #e06c75; font-size: 11px; }
  details { margin-top: 8px; }
  summary { cursor: pointer; color: #7aa2f7; font-size: 11px; }
  pre { max-height: 260px; overflow: auto; background: #0c0d0f; border: 1px solid #262a31; border-radius: 6px; padding: 8px; font-size: 10px; white-space: pre-wrap; }
  .wide { grid-column: 1 / -1; }
  ul { padding-left: 18px; }
</style></head><body>
<h1>Ariadne E2E evidence</h1>
<p class="summary">
  <span class="chip">${report.allChecksPassed ? 'ALL CHECKS PASSED' : 'SEE FAILURES BELOW'}</span>
  <span class="chip">${report.scenarios.filter((s) => s.passed).length}/${report.scenarios.length} model scenarios</span>
  <span class="chip">${toolRuns.filter((run) => run.passed).length}/${toolRuns.length} tools</span>
  <span class="chip">${workflow.filter((step) => step.passed).length}/${workflow.length} workflow steps</span>
  <span class="chip">${approvals.filter((test) => test.panelVisible).length}/${approvals.length} approval panels</span>
  <span class="chip">${positions.filter((check) => check.passed).length}/${positions.length} dock positions</span>
</p>
<h2>Model-driven scenarios</h2>
<div class="grid">
${report.scenarios
  .map(
    (scenario) => `<article class="card ${scenario.passed ? 'pass' : 'fail'}">
      <header><strong>${htmlEscape(scenario.name)}</strong><span>${scenario.passed ? 'PASS' : 'FAIL'}</span></header>
      <p class="meta">${htmlEscape(scenario.finalText.slice(0, 500))}</p>
      ${shot(scenario.screenshot)}
      ${scenario.error ? `<p class="error">${htmlEscape(scenario.error)}</p>` : ''}
    </article>`
  )
  .join('')}
</div>
<h2>Registered tools (${toolRuns.length})</h2>
<div class="grid">${toolCards}</div>
<h2>Continuous multi-tab workflow</h2>
<div class="grid">${workflowCards}</div>
<h2>Approval UI</h2>
<div class="grid">${approvalCards}</div>
<h2>Dock positioning</h2>
<div class="grid">${positionCards}</div>
<h2>Motion checks</h2>
<ul>${motion}</ul>
</body></html>`
  fs.writeFileSync(path.join(directory, 'gallery.html'), html)
}

export async function runAgentE2E(directory: string, getWindow: () => BrowserWindow | undefined): Promise<void> {
  fs.mkdirSync(directory, { recursive: true })
  const report: Report = {
    startedAt: new Date().toISOString(),
    providerConfigured: false,
    scenarios: [],
    passed: 0,
    failed: 0,
  }

  const deadline = Date.now() + 30000
  let window = getWindow()
  while (!window && Date.now() < deadline) {
    await delay(200)
    window = getWindow()
  }
  if (!window) {
    log.error('[e2e] no window available')
    app.quit()
    return
  }

  const server = await startTestServer()
  log.log(`[e2e] local test page: ${server.url}`)

  try {
    await delay(2500)
    const sidebarOpen = await click(window, '[aria-label="Toggle AI sidebar"]')
    await delay(1200)
    await click(window, '[title="AI settings"]')
    await delay(300)
    const settingsOpen = await run(window, `Boolean(document.querySelector('.ai-settings'))`).catch(() => false)
    if (!settingsOpen) await click(window, '[title="AI settings"]')
    await delay(700)
    const formOpened = await clickText(window, '+ Add provider')
    await delay(600)
    log.log('[e2e] ui steps:', JSON.stringify({ sidebarOpen, settingsOpen, formOpened }))
    if (!formOpened) {
      const buttons = await run(
        window,
        `Array.from(document.querySelectorAll('button')).map((b) => (b.textContent || '').trim()).filter(Boolean).slice(0, 60)`
      )
      throw new Error(`Provider form did not open. Buttons: ${JSON.stringify(buttons)}`)
    }

    const baseUrl = process.env.ARIADNE_E2E_BASE_URL || 'http://localhost:11434/v1'
    const modelId = process.env.ARIADNE_E2E_MODEL || 'qwen3.5:4b'
    const settingsBeforeE2E = await run(window, 'window.electronAPI.settings.get()') as { agentPermissions?: Record<string, unknown> }
    await run(window, `window.electronAPI.settings.set({ agentPermissions: { ...${JSON.stringify(settingsBeforeE2E.agentPermissions || {})}, enabled: true, autoApproveResearch: false, autoApproveForms: false, allowNavigate: true, allowOpenTabs: true, allowSearch: true, allowClick: true, allowType: true, allowSelect: true, allowCheck: true, allowSubmit: true, allowUpload: true, allowWorkspace: true } })`)
    fs.writeFileSync(path.join(directory, 'agent-fixture.txt'), 'Ariadne agent E2E fixture')

    const selectDebug = await run(
      window,
      `(() => {
        const labels = Array.from(document.querySelectorAll('.provider-form label'))
        const label = labels.find((el) => (el.querySelector('span')?.textContent || '').trim() === 'Type')
        const select = label?.querySelector('select')
        if (!select) return { found: false }
        const options = Array.from(select.options).map((o) => o.value)
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set
        setter.call(select, 'custom')
        const afterSetter = select.value
        select.dispatchEvent(new Event('change', { bubbles: true }))
        return { found: true, options, afterSetter, afterEvent: select.value, hasCustom: options.includes('custom') }
      })()`
    )
    log.log('[e2e] select debug:', JSON.stringify(selectDebug))
    await delay(300)
    const typeSet = await selectLabel(window, 'Type', 'custom')
    await delay(300)
    const baseSet = await fillLabel(window, 'Base URL', baseUrl)
    const modelSet = await fillLabel(window, 'Model ID', modelId)
    const labelSet = await fillLabel(window, 'Model label', `${modelId} (local)`)
    await delay(300)
    const formValues = await run(
      window,
      `(() => {
        const labels = Array.from(document.querySelectorAll('.provider-form label'))
        return labels.map((l) => ({
          label: (l.querySelector('span')?.textContent || '').trim(),
          value: l.querySelector('input, select')?.value
        }))
      })()`
    )
    log.log('[e2e] form values:', JSON.stringify({ typeSet, baseSet, modelSet, labelSet, formValues }))
    const addClicked = await clickText(window, 'Add provider')
    await delay(2500)
    const settingsError = await run(
      window,
      `document.querySelector('.ai-settings-error, .settings-error, .ai-error')?.textContent || ''`
    )
    log.log('[e2e] add provider clicked:', addClicked, 'error:', JSON.stringify(settingsError))

    const providerCheck = await run(
      window,
      `Promise.all([window.electronAPI.ai.getProviders(), window.electronAPI.ai.getModelSlots()]).then(([list, slots]) => ({
        providers: list.map((p) => ({ name: p.name, type: p.type, models: p.models.map((m) => m.id) })),
        slots
      }))`
    )
    report.providerCheck = providerCheck
    report.providerConfigured = Boolean(
      providerCheck &&
        typeof providerCheck === 'object' &&
        Array.isArray((providerCheck as { providers?: Array<{ models?: string[] }> }).providers) &&
        (providerCheck as { providers: Array<{ models?: string[] }> }).providers.some((provider) =>
          provider.models?.includes(modelId)
        )
    )
    log.log('[e2e] provider check:', JSON.stringify(providerCheck))
    await run(
      window,
      `window.electronAPI.ai.setModelSlot('fastBrowsing', ${JSON.stringify(modelId)}).then(() => 'assigned')`
    )
    const providerImage = await window.webContents.capturePage()
    fs.writeFileSync(path.join(directory, '01-provider-added.png'), providerImage.toPNG())
    if (!report.providerConfigured) {
      throw new Error(`Provider was not added. Check the form flow. (${JSON.stringify(providerCheck)})`)
    }

    // Navigate the initial tab to the test page before enabling agent mode.
    const initialTab = (await run(
      window,
      `window.electronAPI.tab.getAll().then((tabs) => tabs.find((t) => t.active)?.id || tabs[0]?.id || '')`
    )) as string | undefined
    if (initialTab) {
      await run(
        window,
        `window.electronAPI.tab.navigate('${initialTab}', '${server.url}').then(() => 'navigated').catch(() => 'failed')`
      )
      await delay(4000)
    }

    const e2eTabId = (await run(window, `window.electronAPI.tab.getAll().then((tabs) => tabs.find((t) => t.active)?.id || tabs[0]?.id || '')`)) as string
    await run(window, `window.electronAPI.tab.navigate(${JSON.stringify(e2eTabId)}, ${JSON.stringify(server.url)})`)
    await delay(900)
    const fixturePath = path.join(directory, 'agent-fixture.txt')
    const baseOrigin = new URL(server.url).origin
    const approvalTools = new Set([
      'navigate', 'search', 'research', 'open_tabs', 'click', 'type', 'select', 'check', 'uncheck',
      'submit', 'fileUpload', 'export_document',
    ])
    const tools = AGENT_TOOLS.map((tool) => tool.function.name)
    const toolArgs: Record<string, Record<string, unknown>> = {
      navigate: { url: server.url }, search: { query: server.searchUrl },
      research: { query: server.searchUrl, maxSources: 2 },
      open_tabs: { urls: [server.url], background: true }, list_tabs: {}, switch_tab: { tabId: e2eTabId },
      click: { selector: '#submit' }, type: { selector: '#name', text: 'e2e' },
      select: { selector: '#choice', value: 'two' }, check: { selector: '#check' },
      uncheck: { selector: '#check' }, submit: { selector: '#form' },
      fileUpload: { selector: '#file', files: [fixturePath] },
      scroll: { direction: 'top' }, find: { text: 'Ariadne Agent Test Page' },
      highlight: { selector: '#name', label: 'Name field', duration: 0 }, extract: {},
      retrieve: { query: 'Ariadne Agent Test Page' }, screenshot: { selector: '#result' },
      wait: { condition: 'element', selector: '#result', timeout: 1000 },
      read_session: {}, update_summary: { append: '\n\nE2E deterministic tool check.' },
      add_finding: { title: 'E2E fixture finding', body: 'Deterministic test fixture.' },
      add_source: { title: 'E2E fixture source', type: 'website', url: server.url },
      write_paper: { title: 'E2E fixture paper', sections: [{ heading: 'Test', body: 'Fixture.' }] },
      append_paper_section: { title: 'E2E fixture paper', heading: 'Append test', body: 'Fixture.' },
      read_paper: {}, export_document: { target: 'paper', format: 'html' },
      read_personality: {}, request_user_action: { reason: 'E2E fixture handoff' },
    }
    const toolRuns: ToolRunResult[] = []
    for (let index = 0; index < tools.length; index += 1) {
      const name = String(tools[index])
      if (!['navigate', 'search', 'research', 'open_tabs'].includes(name)) {
        await run(window, `window.electronAPI.tab.navigate(${JSON.stringify(e2eTabId)}, ${JSON.stringify(server.url)})`)
        await delay(550)
      }
      const runResult = await executeToolThroughIpc(window, name, toolArgs[name] || {}, e2eTabId, baseOrigin)
      await delay(250)
      const assertion = TOOL_ASSERTIONS[name] || { assertion: 'returned successfully', check: () => true }
      let assertionPassed = runResult.success === true && assertion.check(runResult.result)
      let detail: unknown
      if (name === 'highlight' && runResult.success) {
        const contents = tabWebContents(e2eTabId)
        if (contents) {
          detail = await contents.executeJavaScript(
            `(() => {
              const element = document.querySelector('#name')
              const overlay = document.querySelector('[data-ariadne-highlight]')
              if (!element || !overlay) return { found: false }
              const a = element.getBoundingClientRect()
              const b = overlay.getBoundingClientRect()
              const style = getComputedStyle(overlay)
              return {
                found: true,
                delta: Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height)),
                position: style.position,
                pointerEvents: style.pointerEvents,
                element: { left: a.left, top: a.top, width: a.width, height: a.height },
                overlay: { left: b.left, top: b.top, width: b.width, height: b.height }
              }
            })()`
          )
          const position = detail as { found?: boolean; delta?: number; position?: string; pointerEvents?: string }
          assertionPassed =
            assertionPassed &&
            position.found === true &&
            Number(position.delta) <= 2 &&
            position.position === 'fixed' &&
            position.pointerEvents === 'none'
        }
      }
      const approvalPolicyOk = approvalTools.has(name)
        ? runResult.approvalEvents >= 1
        : runResult.approvalEvents === 0
      const screenshot = await captureToolEvidence(window, directory, index, name, runResult.result)
      const passed = assertionPassed && approvalPolicyOk
      const error = runResult.error || (!approvalPolicyOk ? 'Approval policy mismatch' : undefined) || (!assertionPassed ? `Assertion failed: ${assertion.assertion}` : undefined)
      toolRuns.push({ ...runResult, name, assertion: assertion.assertion, passed, error, screenshot, detail })
      log.log(`[e2e] tool ${index + 1}/${tools.length} ${name}: ${passed ? 'PASS' : 'FAIL'}${error ? ` — ${error}` : ''}`)
    }
    report.toolRuns = toolRuns
    log.log(`[e2e] tools: ${toolRuns.filter((item) => item.passed).length}/${tools.length} succeeded`)
    const staleAfterTools = await dismissPendingApprovals(window)
    if (staleAfterTools > 0) log.log(`[e2e] cleared ${staleAfterTools} stale approval cards`)

    // Continuous multi-tab workflow: open two tabs, switch, type, submit,
    // highlight, screenshot, then return to the first tab and highlight again.
    const workflow: WorkflowStep[] = []
    const openWorkflow = await executeToolThroughIpc(
      window,
      'open_tabs',
      { urls: [server.url, server.secondUrl], background: false },
      e2eTabId,
      baseOrigin
    )
    await delay(500)
    const openedTabs = Array.isArray(openWorkflow.result?.tabs)
      ? (openWorkflow.result.tabs as Array<{ id: string; url: string }>)
      : []
    const secondTab = openedTabs.find((tab) => String(tab.url).includes('/second')) || openedTabs[openedTabs.length - 1]
    const firstTab = openedTabs.find((tab) => String(tab.url) === server.url) || getTabs(window.id).find((tab) => tab.id === e2eTabId)
    const shellShot = await window.webContents.capturePage()
    const shellShotPath = saveImage(directory, 'workflow/00-two-tabs-shell.jpg', shellShot)
    const openShot = await captureTabImage(window, secondTab?.id)
    const openShotPath = openShot ? saveImage(directory, 'workflow/01-open-tabs.jpg', openShot) : undefined
    workflow.push({
      name: 'open_tabs (foreground, two tabs)',
      passed: openWorkflow.success && openedTabs.length >= 2 && Boolean(secondTab) && Boolean(firstTab),
      detail: JSON.stringify(openedTabs),
      screenshot: openShotPath || shellShotPath,
    })

    const batchCalls: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: 'switch_tab', args: { tabId: secondTab?.id || e2eTabId } },
      { name: 'extract', args: {} },
      { name: 'type', args: { selector: '#second-name', text: 'Ariadne' } },
      { name: 'click', args: { selector: '#second-submit' } },
      { name: 'extract', args: { selector: '#second-result' } },
      { name: 'find', args: { text: 'Ariadne', highlight: true } },
      { name: 'highlight', args: { selector: '#second-name', label: 'Second name field', duration: 0 } },
      { name: 'screenshot', args: {} },
      { name: 'switch_tab', args: { tabId: firstTab?.id || e2eTabId } },
      { name: 'extract', args: {} },
      { name: 'highlight', args: { selector: '#name', label: 'Name field', duration: 0 } },
      { name: 'screenshot', args: {} },
    ]
    const batch = await executeToolBatchThroughIpc(window, batchCalls, e2eTabId, baseOrigin)
    await delay(400)
    const staleAfterBatch = await dismissPendingApprovals(window)
    if (staleAfterBatch > 0) log.log(`[e2e] cleared ${staleAfterBatch} stale workflow approval cards`)

    const copyBatchShot = (source: unknown, relative: string): string | undefined => {
      if (typeof source !== 'string' || !fs.existsSync(source)) return undefined
      const target = path.join(directory, relative)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(source, target)
      return relative
    }
    const secondHighlightShot = copyBatchShot(batch[7]?.result?.path, 'workflow/07-second-highlight.png')
    const firstHighlightShot = copyBatchShot(batch[11]?.result?.path, 'workflow/12-first-highlight.png')

    const workflowChecks: Array<{ label: string; index: number; check: (result: any) => boolean; detail: string; screenshot?: string }> = [
      { label: 'switch_tab → second page', index: 0, check: (r) => r?.activeTabId === (secondTab?.id || e2eTabId), detail: 'second tab active' },
      { label: 'extract second page', index: 1, check: (r) => String(r?.text || '').includes('Ariadne Secondary Page'), detail: 'secondary page text' },
      { label: 'type on second page', index: 2, check: (r) => r?.typed === true, detail: 'typed Ariadne' },
      { label: 'click on second page', index: 3, check: (r) => r?.clicked === true, detail: 'clicked Send' },
      { label: 'extract second result', index: 4, check: (r) => String(r?.text || '').includes('Secondary hello, Ariadne!'), detail: 'result text' },
      { label: 'find + highlight matches', index: 5, check: (r) => r?.count === 'highlighted' || Number(r?.count) > 0, detail: 'mark highlights' },
      { label: 'highlight second field', index: 6, check: (r) => Number(r?.highlighted) === 1, detail: 'blue overlay' },
      { label: 'screenshot second highlighted page', index: 7, check: (r) => typeof r?.path === 'string' && Number(r?.width) > 0, detail: 'PNG saved', screenshot: secondHighlightShot },
      { label: 'switch_tab → first page', index: 8, check: (r) => r?.activeTabId === (firstTab?.id || e2eTabId), detail: 'first tab active' },
      { label: 'extract first page', index: 9, check: (r) => String(r?.text || '').includes('Ariadne Agent Test Page'), detail: 'first page text' },
      { label: 'highlight first field', index: 10, check: (r) => Number(r?.highlighted) === 1, detail: 'blue overlay' },
      { label: 'screenshot first highlighted page', index: 11, check: (r) => typeof r?.path === 'string' && Number(r?.width) > 0, detail: 'PNG saved', screenshot: firstHighlightShot },
    ]
    for (const check of workflowChecks) {
      const entry = batch[check.index]
      const passed = entry?.success === true && check.check(entry.result)
      workflow.push({
        name: check.label,
        passed,
        detail: passed ? check.detail : JSON.stringify(entry?.error || entry?.result || 'missing result').slice(0, 400),
        screenshot: check.screenshot,
      })
    }

    const firstContents = tabWebContents(firstTab?.id || e2eTabId)
    let firstHighlightPosition: any = null
    if (firstContents) {
      firstHighlightPosition = await firstContents.executeJavaScript(
        `(() => {
          const element = document.querySelector('#name')
          const overlay = document.querySelector('[data-ariadne-highlight]')
          if (!element || !overlay) return { found: false }
          const a = element.getBoundingClientRect()
          const b = overlay.getBoundingClientRect()
          const style = getComputedStyle(overlay)
          return {
            found: true,
            delta: Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height)),
            position: style.position,
            pointerEvents: style.pointerEvents,
            element: { left: a.left, top: a.top, width: a.width, height: a.height },
            overlay: { left: b.left, top: b.top, width: b.width, height: b.height }
          }
        })()`
      )
    }
    const positionPassed = Boolean(
      firstHighlightPosition?.found &&
        Number(firstHighlightPosition?.delta) <= 2 &&
        firstHighlightPosition?.position === 'fixed' &&
        firstHighlightPosition?.pointerEvents === 'none'
    )
    const highlightedFirstShot = await captureTabImage(window, firstTab?.id || e2eTabId)
    const positionScreenshot = highlightedFirstShot ? saveImage(directory, 'workflow/13-highlight-position.jpg', highlightedFirstShot) : undefined
    workflow.push({
      name: 'highlight overlay positioning',
      passed: positionPassed,
      detail: JSON.stringify(firstHighlightPosition),
      screenshot: positionScreenshot,
    })
    report.workflow = workflow
    log.log(`[e2e] workflow: ${workflow.filter((step) => step.passed).length}/${workflow.length} steps passed`)

    // Keep only the original tab so model scenarios start from a clean tab bar.
    await run(
      window,
      `window.electronAPI.tab.getAll().then((tabs) => Promise.all(tabs.filter((tab) => tab.id !== ${JSON.stringify(e2eTabId)}).map((tab) => window.electronAPI.tab.close(tab.id).catch(() => null))))`
    )
    await delay(600)

    // Approval UI: wait for the real panel, capture it, then click Allow once or Deny.
    const settingsOpenNow = await run(window, `Boolean(document.querySelector('.ai-settings'))`)
    if (settingsOpenNow) {
      await click(window, '[title="AI settings"]')
      await delay(350)
    }
    const approvalTests: ApprovalTest[] = []
    approvalTests.push(await runApprovalFlow(window, directory, e2eTabId, baseOrigin, 'allow'))
    approvalTests.push(await runApprovalFlow(window, directory, e2eTabId, baseOrigin, 'deny'))
    report.approvalTests = approvalTests
    log.log('[e2e] approvals:', JSON.stringify(approvalTests.map((test) => ({ name: test.name, panel: test.panelVisible, success: test.success, denied: test.denied }))))

    // Enable agent mode.
    const agentEnabled = await click(window, '[title^="Enable agent mode"]')
    if (!agentEnabled) throw new Error('Agent mode toggle not found')
    await delay(500)

    const scenarios: Array<{ name: string; task: string; expected: RegExp; timeout: number; shot: string }> = [
      {
        name: 'navigate-and-read',
        task: 'Open https://example.com and tell me the exact page title.',
        expected: /example domain/i,
        timeout: 300000,
        shot: '02-agent-example.png',
      },
      {
        name: 'interact-with-form',
        task: `Open ${server.url} and type "ariadne" into the name field, then click the Submit button. Tell me the exact text shown in the result element.`,
        expected: /hello,\s*ariadne/i,
        timeout: 300000,
        shot: '03-agent-form.png',
      },
      {
        name: 'search-and-extract',
        task: 'Search Wikipedia for "Sumatran rhinoceros" and tell me the title of the article page you land on.',
        expected: /sumatran rhinoceros/i,
        timeout: 300000,
        shot: '04-agent-search.png',
      },
    ]

    for (const scenario of scenarios) {
      const result = await runScenario(
        window,
        directory,
        scenario.name,
        scenario.task,
        scenario.expected,
        scenario.timeout,
        scenario.shot
      )
      report.scenarios.push(result)
    }

    // Dock positioning: exercise every AI sidebar and tab strip edge live.
    const positions: PositionCheck[] = []
    const docks = ['left', 'right', 'top', 'bottom'] as const
    for (const dock of docks) {
      const applied = await run(
        window,
        `(async () => {
          const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
          const find = () => Array.from(document.querySelectorAll('.ai-dock-option')).find((button) => (button.textContent || '').trim().toLowerCase() === ${JSON.stringify(dock)})
          let button = find()
          if (!button) {
            document.querySelector('[title="Dock and window options"]')?.click()
            await sleep(120)
            button = find()
          }
          if (!button) return false
          button.click()
          await sleep(260)
          return true
        })()`
      )
      await settleLayout(window)
      const geometry = (await run(
        window,
        `(() => {
          const sidebar = document.querySelector('.ai-sidebar')
          const workspace = document.querySelector('.workspace')
          if (!sidebar || !workspace) return null
          const r = sidebar.getBoundingClientRect()
          const w = workspace.getBoundingClientRect()
          return {
            className: sidebar.className,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
            workspace: { left: w.left, top: w.top, right: w.right, bottom: w.bottom, width: w.width, height: w.height },
            viewport: { width: innerWidth, height: innerHeight }
          }
        })()`
      )) as {
        className: string
        rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }
        workspace: { left: number; top: number; right: number; bottom: number; width: number; height: number }
      } | null
      const classOk = String(geometry?.className || '').includes(`ai-sidebar-${dock}`)
      const orientationOk = geometry
        ? dock === 'left' || dock === 'right'
          ? geometry.rect.height > geometry.rect.width
          : geometry.rect.width > geometry.rect.height
        : false
      const edgeOk = geometry
        ? dock === 'left'
          ? Math.abs(geometry.rect.left - geometry.workspace.left) <= 2
          : dock === 'right'
            ? Math.abs(geometry.rect.right - geometry.workspace.right) <= 2
            : dock === 'top'
              ? Math.abs(geometry.rect.top - geometry.workspace.top) <= 2
              : Math.abs(geometry.rect.bottom - geometry.workspace.bottom) <= 2
        : false
      const passed = Boolean(applied) && Boolean(geometry) && classOk && orientationOk && edgeOk
      await settleLayout(window)
      const image = await window.webContents.capturePage()
      const screenshot = saveImage(directory, `positions/ai-${dock}.jpg`, image)
      positions.push({
        surface: 'ai',
        position: dock,
        passed,
        detail: JSON.stringify({ applied, classOk, orientationOk, edgeOk, rect: geometry?.rect }),
        screenshot,
      })
      log.log(`[e2e] AI dock ${dock}: ${passed ? 'PASS' : 'FAIL'}`)
    }

    for (const dock of docks) {
      const applied = await run(
        window,
        `(async () => {
          const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
          const find = () => Array.from(document.querySelectorAll('.dock-popover .dock-option')).find((button) => ((button.querySelector('.dock-option-copy strong')?.textContent || '').trim().toLowerCase() === ${JSON.stringify(dock)}))
          let button = find()
          if (!button) {
            document.querySelector('.rail-dock-btn')?.click()
            await sleep(120)
            button = find()
          }
          if (!button) return false
          button.click()
          await sleep(260)
          return true
        })()`
      )
      await settleLayout(window)
      const geometry = (await run(
        window,
        `(() => {
          const rail = document.querySelector('.tab-rail')
          const app = document.querySelector('.app')
          if (!rail || !app) return null
          const r = rail.getBoundingClientRect()
          const a = app.getBoundingClientRect()
          return {
            className: rail.className,
            dataPosition: app.dataset.tabPosition,
            rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
            app: { left: a.left, top: a.top, right: a.right, bottom: a.bottom, width: a.width, height: a.height }
          }
        })()`
      )) as {
        className: string
        dataPosition?: string
        rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }
        app: { left: number; top: number; right: number; bottom: number; width: number; height: number }
      } | null
      const classOk = String(geometry?.className || '').includes(`dock-${dock}`) && geometry?.dataPosition === dock
      const orientationOk = geometry
        ? dock === 'left' || dock === 'right'
          ? geometry.rect.height > geometry.rect.width
          : geometry.rect.width > geometry.rect.height
        : false
      const edgeOk = geometry
        ? dock === 'left'
          ? Math.abs(geometry.rect.left - geometry.app.left) <= 2
          : dock === 'right'
            ? Math.abs(geometry.rect.right - geometry.app.right) <= 2
            : dock === 'top'
              ? Math.abs(geometry.rect.top - geometry.app.top) <= 2
              : Math.abs(geometry.rect.bottom - geometry.app.bottom) <= 2
        : false
      const passed = Boolean(applied) && Boolean(geometry) && classOk && orientationOk && edgeOk
      await settleLayout(window)
      const image = await window.webContents.capturePage()
      const screenshot = saveImage(directory, `positions/tabs-${dock}.jpg`, image)
      positions.push({
        surface: 'tabs',
        position: dock,
        passed,
        detail: JSON.stringify({ applied, classOk, orientationOk, edgeOk, dataPosition: geometry?.dataPosition, rect: geometry?.rect }),
        screenshot,
      })
      log.log(`[e2e] tab dock ${dock}: ${passed ? 'PASS' : 'FAIL'}`)
    }
    report.positions = positions

    const motion = (await run(
      window,
      `(() => {
        const css = Array.from(document.styleSheets)
          .flatMap((sheet) => {
            try {
              return Array.from(sheet.cssRules).map((rule) => rule.cssText)
            } catch {
              return []
            }
          })
          .join('\\n')
        const pick = (selector, property) => {
          const el = document.querySelector(selector)
          return el ? getComputedStyle(el)[property] : null
        }
        return {
          hasMessageIn: css.includes('@keyframes ai-message-in'),
          hasStepIn: css.includes('@keyframes ai-step-in'),
          hasApprovalIn: css.includes('@keyframes ai-approval-in'),
          hasLiveDot: css.includes('@keyframes ai-live-dot'),
          hasProgressSweep: css.includes('@keyframes ai-progress-sweep'),
          messageAnimation: pick('.ai-message', 'animationName'),
          stepAnimation: pick('.ai-agent-step', 'animationName'),
          reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches
        }
      })()`
    )) as Record<string, unknown>
    report.motion = [...liveMotionChecks, { name: 'css-keyframes', detail: JSON.stringify(motion) }]
    log.log('[e2e] motion:', JSON.stringify(motion))
  } catch (error) {
    log.error('[e2e] harness error:', error)
    report.scenarios.push({
      name: 'harness',
      task: 'setup',
      passed: false,
      finalText: '',
      expected: '',
      approvals: 0,
      steps: [],
      durationMs: 0,
      error: error instanceof Error ? error.message : String(error),
    })
  } finally {
    server.close()
    report.passed = report.scenarios.filter((s) => s.passed).length
    report.failed = report.scenarios.length - report.passed
    report.allChecksPassed =
      report.scenarios.length > 0 &&
      report.scenarios.every((scenario) => scenario.passed) &&
      (report.toolRuns || []).length > 0 &&
      (report.toolRuns || []).every((run) => run.passed) &&
      (report.workflow || []).length > 0 &&
      (report.workflow || []).every((step) => step.passed) &&
      (report.positions || []).length === 8 &&
      (report.positions || []).every((check) => check.passed) &&
      (report.approvalTests || []).length === 2 &&
      (report.approvalTests || []).every(
        (test) => test.panelVisible && (test.name === 'allow' ? test.success && !test.denied : !test.success && test.denied)
      )
    report.finishedAt = new Date().toISOString()
    fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2))
    try {
      writeGallery(directory, report)
      log.log(`[e2e] gallery: ${path.join(directory, 'gallery.html')}`)
    } catch (error) {
      log.error('[e2e] gallery failed:', error)
    }
    log.log(`[e2e] done: ${report.passed}/${report.scenarios.length} scenarios passed`)
    app.quit()
  }
}
