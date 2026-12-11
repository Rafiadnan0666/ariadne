import { app, BrowserWindow } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as http from 'http'
import { log } from './safe-logger'
import { AGENT_TOOLS } from './ai/agent-tools'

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
  <div style="height:1800px"></div>
  <p id="result">No result yet</p>
</body>
</html>`

function startTestServer(): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(TEST_PAGE)
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({
        url: `http://127.0.0.1:${port}/`,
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
}

interface Report {
  startedAt: string
  finishedAt?: string
  providerConfigured: boolean
  providerCheck?: unknown
  scenarios: ScenarioResult[]
  toolRuns?: Array<{ name: string; passed: boolean; success: boolean; error?: string; result?: unknown; approvalEvents: number }>
  passed: number
  failed: number
}

async function waitForAgentDone(window: BrowserWindow, timeoutMs: number): Promise<void> {
  const started = Date.now()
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
    await waitForAgentDone(window, timeoutMs)
    await delay(800)
    const output = await readAgentOutput(window)
    result.finalText = output.text
    result.steps = output.steps
    result.approvals = output.approvals
    result.passed = expected.test(output.text)
    const image = await window.webContents.capturePage()
    fs.writeFileSync(path.join(directory, screenshotName), image.toPNG())
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
  }
  result.durationMs = Date.now() - started
  log.log(`[e2e] ${name}: ${result.passed ? 'PASS' : 'FAIL'} (${result.durationMs}ms) — ${result.finalText.slice(0, 160).replace(/\n/g, ' ')}`)
  return result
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
    await run(window, `window.electronAPI.settings.set({ agentPermissions: { ...${JSON.stringify(settingsBeforeE2E.agentPermissions || {})}, enabled: true, autoApproveResearch: false, autoApproveForms: false, allowNavigate: true, allowOpenTabs: true, allowSearch: true, allowType: true, allowSelect: true, allowCheck: true, allowSubmit: true, allowUpload: true, allowWorkspace: true } })`)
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

    const e2eTabId = await run(window, `window.electronAPI.tab.getAll().then((tabs) => tabs.find((t) => t.active)?.id || tabs[0]?.id || '')`)
    await run(window, `window.electronAPI.tab.navigate(${JSON.stringify(e2eTabId)}, ${JSON.stringify(server.url)})`)
    await delay(900)
    const fixturePath = path.join(directory, 'agent-fixture.txt')
    const tools = AGENT_TOOLS.map((tool) => tool.function.name)
    const toolArgs: Record<string, Record<string, unknown>> = {
      navigate: { url: server.url }, search: { query: 'Ariadne E2E test', engine: 'wikipedia' },
      research: { query: 'Ariadne E2E test', engine: 'wikipedia', maxSources: 2 },
      open_tabs: { urls: [server.url], background: true }, list_tabs: {}, switch_tab: { tabId: e2eTabId },
      click: { selector: '#submit' }, type: { selector: '#name', text: 'e2e' },
      select: { selector: '#choice', value: 'two' }, check: { selector: '#check' },
      uncheck: { selector: '#check' }, submit: { selector: '#form' },
      fileUpload: { selector: '#file', files: [fixturePath] },
      scroll: { direction: 'top' }, find: { text: 'Ariadne Agent Test Page', highlight: false },
      highlight: { selector: '#name', duration: 0 }, extract: { selector: '#result' },
      retrieve: { query: 'Ariadne E2E test' }, screenshot: { selector: '#result' }, wait: { condition: 'element', selector: '#result', timeout: 1000 },
      read_session: {}, update_summary: { append: '\n\nE2E deterministic tool check.' },
      add_finding: { title: 'E2E fixture finding', body: 'Deterministic test fixture.' },
      add_source: { title: 'E2E fixture source', type: 'website', url: server.url },
      write_paper: { title: 'E2E fixture paper', sections: [{ heading: 'Test', body: 'Fixture.' }] },
      append_paper_section: { title: 'E2E fixture paper', heading: 'Append test', body: 'Fixture.' },
      read_paper: {}, export_document: { target: 'paper', format: 'html' },
      read_personality: {}, request_user_action: { reason: 'E2E fixture handoff' },
    }
    const toolRuns = await run(window, `(() => {
      const names = ${JSON.stringify(tools)}
      const args = ${JSON.stringify(toolArgs)}
      const api = window.electronAPI.ai
      const events = []
      const pending = new Map()
      const unsubscribe = api.onAgentToolCall((event) => {
        events.push({ name: event.toolCall.function.name, requiresApproval: event.requiresApproval, origin: event.origin })
        const resolve = pending.get(event.toolCall.id)
        if (resolve) {
          pending.delete(event.toolCall.id)
          api.approveTool(event.toolCall.id, true, false, event.origin, event.toolCall.function.name).then(resolve)
        }
      })
      return (async () => {
        const runs = []
        try {
          for (const name of names) {
            if (!['navigate', 'search', 'research', 'open_tabs'].includes(name)) {
              await window.electronAPI.tab.navigate(${JSON.stringify(e2eTabId)}, ${JSON.stringify(server.url)})
              await new Promise((resolve) => setTimeout(resolve, 600))
            }
            await api.clearToolApprovals(new URL(${JSON.stringify(server.url)}).origin, name)
            const id = 'e2e-' + name + '-' + Date.now()
            const before = events.length
            const call = { id, type: 'function', function: { name, arguments: JSON.stringify(args[name] || {}) } }
            let response, error
            const approval = new Promise((resolve) => pending.set(id, resolve))
            try {
              const execution = api.executeAgentTools([call], { tabId: ${JSON.stringify(e2eTabId)}, windowId: 0 })
              const outcome = await Promise.race([execution.then((value) => ({ value })), approval.then(() => ({ approved: true }))])
              if ('approved' in outcome) response = await execution
              else { response = outcome.value; pending.delete(id) }
            } catch (e) { error = String(e); pending.delete(id) }
            const item = response?.results?.[0]
            const requiresApproval = ['navigate','search','research','open_tabs','click','type','select','check','uncheck','submit','fileUpload','export_document'].includes(name)
            const approvalEvents = events.slice(before)
            const approvalPassed = requiresApproval ? approvalEvents.some((event) => event.name === name && event.requiresApproval) : approvalEvents.length === 0
            runs.push({ name, success: item?.success === true, passed: item?.success === true && approvalPassed, error: error || item?.error || (!approvalPassed ? 'Approval policy mismatch' : undefined), result: item?.result, approvalEvents: approvalEvents.length })
          }
          return runs
        } finally { unsubscribe() }
      })()
    })()`)
    report.toolRuns = toolRuns as Report['toolRuns']
    log.log(`[e2e] tools: ${report.toolRuns?.filter((item) => item.passed).length}/${tools.length} succeeded`)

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
    report.finishedAt = new Date().toISOString()
    fs.writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2))
    log.log(`[e2e] done: ${report.passed}/${report.scenarios.length} scenarios passed`)
    app.quit()
  }
}
