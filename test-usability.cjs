const { _electron: electron } = require('playwright');
const path = require('path');
const fs = require('fs');
const http = require('http');

const PROJECT = process.cwd();
const USER_DATA = path.join(require('os').tmpdir(), 'ariadne-usability-' + Date.now());
fs.mkdirSync(USER_DATA, { recursive: true });

// Simple test page server
function startPageServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const pages = {
        '/': `
<!DOCTYPE html>
<html>
<head><title>Usability Test Page</title></head>
<body>
  <h1>Test Page</h1>
  <p>Welcome to the usability test page.</p>
  <button id="approve-btn">Approve me</button>
  <button id="deny-btn">Deny me</button>
  <select id="color">
    <option value="red">Red</option>
    <option value="blue">Blue</option>
    <option value="green">Green</option>
  </select>
  <input type="file" id="upload" multiple />
  <div id="content">Some page content here</div>
</body>
</html>
        `,
        '/page2': `
<!DOCTYPE html>
<html>
<head><title>Page 2</title></head>
<body>
  <h1>Second Page</h1>
  <p>Another test page for multi-tab testing.</p>
</body>
</html>
        `
      };
      const content = pages[req.url] || pages['/'];
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(content);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

// Mock provider that simulates a text-protocol model
function startMockProvider(pageUrl) {
  return new Promise((resolve) => {
    const requests = [];
    const server = http.createServer((req, res) => {
      if (req.url !== '/v1/chat/completions') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch {}
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const hasToolResult = messages.some(m => m.role === 'tool' || (typeof m.content === 'string' && m.content.startsWith('Tool result')));
        const taskMessage = [...messages].reverse().find(m => m.role === 'user' && typeof m.content === 'string' && !m.content.startsWith('Tool result'));
        const task = taskMessage ? taskMessage.content : '';
        console.log(`   [Mock] Request task: "${task.slice(0, 80)}"`);
        console.log(`   [Mock] hasToolResult: ${hasToolResult}`);
        const index = requests.filter(e => e.task === task).length;
        requests.push({ task: task.slice(0, 120), hasToolResult, index });

        let content;
        if (!hasToolResult) {
          if (/list.*tab|what.*tab|show.*tab/i.test(task)) {
            content = 'list_tabs()';
          } else if (/go to.*test page|what.*button|button.*there/i.test(task)) {
            content = 'list_tabs()';
          } else if (/click.*approve/i.test(task)) {
            content = '{"tool":"click","args":{"selector":"#approve-btn"}}';
          } else if (/click.*deny/i.test(task)) {
            content = '{"tool":"click","args":{"selector":"#deny-btn"}}';
          } else if (/select.*blue/i.test(task)) {
            content = '{"tool":"select","args":{"selector":"#color","value":"blue"}}';
          } else if (/upload|file/i.test(task)) {
            content = '{"tool":"fileUpload","args":{"selector":"#upload","files":["C:\\\\Users\\\\BRAVO\\\\AppData\\\\Local\\\\Temp\\\\test-upload.txt"]}}';
          } else if (/stop|halt|quit/i.test(task)) {
            content = 'Agent stopped by user.';
          } else {
            console.log(`   [Mock] No pattern matched, defaulting to list_tabs()`);
            content = 'list_tabs()';
          }
        } else {
          console.log(`   [Mock] Has tool result, returning final answer`);
          if (/list.*tab|what.*tab|show.*tab|go to.*test page|what.*button|button.*there/i.test(task)) {
            content = 'There are tabs open and the zero-argument tool completed.';
          } else if (/click.*approve/i.test(task)) {
            content = 'The click ran after approval.';
          } else if (/click.*deny/i.test(task)) {
            content = 'I stopped because you denied the click.';
          } else if (/select.*blue/i.test(task)) {
            content = 'Selected the blue option.';
          } else if (/upload|file/i.test(task)) {
            content = 'Uploaded the file successfully.';
          } else if (/stop|halt|quit/i.test(task)) {
            content = 'Agent stopped.';
          } else {
            content = 'Task completed successfully.';
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: `mock-${requests.length}`,
          object: 'chat.completion',
          model: 'mock-model',
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 }
        }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}/v1` });
    });
  });
}

function writeRegistry(baseUrl) {
  const registry = {
    providers: [{
      id: 'mock-provider',
      name: 'Mock Provider',
      type: 'custom',
      baseUrl,
      enabled: true,
      timeout: 60000,
      models: [{
        id: 'mock-model',
        name: 'Mock Model',
        provider: 'mock-provider',
        capabilities: { contextWindow: 32000, supportsVision: false, supportsTools: false, supportsStreaming: true }
      }],
      defaultModel: 'mock-model',
      apiKeyRefs: [],
      allowedFallback: false,
      fallbackPriority: 10,
      maxRetries: 2,
      healthCheckInterval: 300000,
    }],
    modelSlots: {
      fastBrowsing: 'mock-model',
      research: 'mock-model',
      reasoning: 'mock-model',
      coding: 'mock-model',
      verification: 'mock-model'
    }
  };
  const regPath = path.join(USER_DATA, 'ai-providers.json');
  fs.writeFileSync(regPath, JSON.stringify(registry, null, 2));
  console.log(`   Registry written to: ${regPath}`);
  console.log(`   Registry content: ${JSON.stringify(registry, null, 2)}`);
}

async function readState(page) {
  return page.evaluate(() => {
    const bodies = document.querySelectorAll('.ai-message.assistant');
    const last = bodies[bodies.length - 1];
    const trace = document.querySelectorAll('.ai-agent-trace');
    const lastTrace = trace[trace.length - 1];
    const approvals = Array.from(document.querySelectorAll('.ai-agent-approval-actions .secondary-btn'))
      .filter(el => (el.textContent || '').trim() === 'Allow once');
    return {
      running: document.querySelector('.ai-composer button[title*="Stop"]') !== null,
      assistantCount: bodies.length,
      text: last ? last.innerText.trim() : '',
      traceText: lastTrace ? lastTrace.textContent || '' : '',
      approvals: approvals.length,
      toolsBar: !!document.querySelector('.ai-agent-tools-bar'),
      textProtocolChip: Array.from(document.querySelectorAll('.ai-agent-tool-chip')).some(el => (el.textContent || '').includes('Text protocol')),
    };
  });
}

async function clickApproval(page, label) {
  const button = page.locator('.ai-agent-approval-actions button', { hasText: label }).last();
  if (await button.isVisible().catch(() => false)) {
    await button.click();
    return true;
  }
  return false;
}

async function runUsabilityTest(page, name, task, expectedPattern, options = {}) {
  console.log(`\n🧪 Testing: ${name}`);
  console.log(`   Task: "${task}"`);

  const before = await readState(page);
  const textarea = page.locator('.ai-composer textarea');
  await textarea.fill(task);
  await page.locator('.ai-composer button', { hasText: 'Run Agent' }).click();

  if (options.stop) {
    await page.locator('.ai-composer button', { hasText: 'Stop Agent' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(600);
    await page.locator('.ai-composer button', { hasText: 'Stop Agent' }).click();
  }

  const started = Date.now();
  let sawRunning = false;
  let approvals = 0;
  let state = await readState(page);

  while (Date.now() - started < 45000) {
    if (options.decision && (await clickApproval(page, options.decision))) approvals++;
    state = await readState(page);
    if (state.running) sawRunning = true;

    const changed = state.assistantCount > before.assistantCount || state.text !== before.text;
    const settled = (sawRunning || changed) && !state.running && state.approvals === 0 && state.text.length > 0 &&
      !state.text.includes('Starting agent') && !state.text.includes('Agent completed.');

    if (settled) {
      const passed = expectedPattern.test(state.text);
      console.log(`   ${passed ? '✅ PASS' : '❌ FAIL'} - ${passed ? 'Matched expected' : 'Did not match'}`);
      console.log(`   Response: "${state.text.slice(0, 120)}..."`);
      console.log(`   Approvals: ${approvals}, Saw Running: ${sawRunning}`);
      return { name, passed, text: state.text, approvals, sawRunning };
    }
    await new Promise(r => setTimeout(r, 250));
  }
  console.log(`   ❌ FAIL - Timeout`);
  return { name, passed: false, text: state.text, approvals, sawRunning, error: 'timeout' };
}

async function main() {
  console.log('🚀 Starting Ariadne Usability Test');
  console.log(`   User Data: ${USER_DATA}`);

  const pageServer = await startPageServer();
  console.log(`   Test page: ${pageServer.url}`);

  const mock = await startMockProvider(pageServer.url);
  console.log(`   Mock provider: ${mock.url}`);

  writeRegistry(mock.url);

  const app = await electron.launch({
    args: ['.', '--remote-debugging-port=9333'],
    cwd: PROJECT,
    env: { ...process.env, NODE_ENV: 'production', ARIADNE_USER_DATA: USER_DATA },
    timeout: 90000,
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(2500);
    console.log('   App launched ✓');

    await page.click('[aria-label="Toggle AI sidebar"]');
    await page.waitForSelector('.ai-composer textarea', { timeout: 10000 });
    console.log('   AI sidebar opened ✓');

    // Navigate to test page
    const tabId = await page.evaluate(async (url) => {
      const tabs = await window.electronAPI.tab.getAll();
      const active = tabs.find(t => t.active) || tabs[0];
      if (!active) throw new Error('no tab');
      await window.electronAPI.tab.navigate(active.id, url);
      return active.id;
    }, pageServer.url);
    await page.waitForTimeout(1500);
    console.log(`   Tab loaded (${tabId}) ✓`);

    // Verify mock provider is loaded
    const modelInfo = await page.evaluate(async () => {
      const models = await window.electronAPI.ai.getModels();
      const slots = await window.electronAPI.ai.getModelSlots();
      return { models, slots };
    });
    console.log(`   Models loaded:`, JSON.stringify(modelInfo.models.models?.map(m => m.id) || []));
    console.log(`   Model slots:`, JSON.stringify(modelInfo.slots));
    const mockModelLoaded = modelInfo.models.models?.some(m => m.id === 'mock-model');
    if (!mockModelLoaded) {
      console.log('   ⚠️  Mock model NOT loaded! Check registry.');
    } else {
      console.log('   Mock model loaded ✓');
    }

    // Enable agent mode
    await page.click('[title^="Enable agent mode"]');
    await page.waitForSelector('.ai-agent-tools-bar', { timeout: 10000 });
    console.log('   Agent mode enabled ✓');

    // Create test upload file
    const uploadFile = path.join(USER_DATA, 'test-upload.txt');
    fs.writeFileSync(uploadFile, 'Test upload content\nLine 2\nLine 3');

    const results = [];

    // Test 1: List tabs (zero-arg call)
    results.push(await runUsabilityTest(page, 'List Tabs (Zero-Arg)',
      'List my open tabs',
      /tab|open/i));

    // Test 2: ReAct-style task
    results.push(await runUsabilityTest(page, 'Multi-step Task',
      'Go to the test page and tell me what buttons are there',
      /button|approve|deny/i));

    // Test 3: Click with approval
    results.push(await runUsabilityTest(page, 'Click with Approval',
      'Click the approve button',
      /approve|click/i,
      { decision: 'Allow once' }));

    // Test 4: Click denied
    results.push(await runUsabilityTest(page, 'Click Denied',
      'Click the deny button',
      /deny|stop/i,
      { decision: 'Deny' }));

    // Test 5: Select dropdown
    results.push(await runUsabilityTest(page, 'Select Dropdown',
      'Select the blue option in the dropdown',
      /blue|select/i,
      { decision: 'Allow once' }));

    // Test 6: File upload
    results.push(await runUsabilityTest(page, 'File Upload',
      `Upload the file ${uploadFile} into the file input`,
      /upload|file/i,
      { decision: 'Allow once' }));

    // Test 7: Stop agent
    results.push(await runUsabilityTest(page, 'Stop Agent',
      'List all tabs and then keep going',
      /stop|agent stopped/i,
      { stop: true }));

    // Test 8: Agent toggle persistence
    console.log('\n🧪 Testing: Agent Mode Toggle');
    await page.click('[title^="Disable agent mode"]');
    await page.waitForTimeout(500);
    const toolsBarHidden = !(await page.locator('.ai-agent-tools-bar').isVisible().catch(() => false));
    await page.click('[title^="Enable agent mode"]');
    await page.waitForSelector('.ai-agent-tools-bar', { timeout: 5000 });
    const toolsBarShown = await page.locator('.ai-agent-tools-bar').isVisible().catch(() => false);
    console.log(`   ${toolsBarHidden && toolsBarShown ? '✅ PASS' : '❌ FAIL'} - Toggle works`);
    results.push({ name: 'Agent Toggle', passed: toolsBarHidden && toolsBarShown });

    // Test 9: Chat clearing
    console.log('\n🧪 Testing: Clear Chat');
    await page.click('.ai-composer button[title="New chat"]');
    await page.waitForTimeout(500);
    const messagesAfterClear = await page.locator('.ai-message').count();
    console.log(`   ${messagesAfterClear === 0 ? '✅ PASS' : '❌ FAIL'} - Chat cleared`);
    results.push({ name: 'Clear Chat', passed: messagesAfterClear === 0 });

    // Test 10: Settings persistence - agent permissions
    console.log('\n🧪 Testing: Settings Persistence');
    await page.click('[aria-label="Open settings"]');
    await page.waitForSelector('text=Agent', { timeout: 5000 });
    await page.click('text=Agent');
    await page.waitForTimeout(500);
    console.log('   Settings panel accessible ✓');
    await page.keyboard.press('Escape');
    results.push({ name: 'Settings Access', passed: true });

    // Summary
    console.log('\n📊 USABILITY TEST SUMMARY');
    console.log('='.repeat(50));
    const passed = results.filter(r => r.passed).length;
    const total = results.length;
    results.forEach(r => console.log(`  ${r.passed ? '✅' : '❌'} ${r.name}`));
    console.log('='.repeat(50));
    console.log(`  ${passed}/${total} tests passed`);

    if (passed === total) {
      console.log('\n🎉 ALL USABILITY TESTS PASSED!');
      process.exit(0);
    } else {
      console.log('\n⚠️  Some tests failed');
      process.exit(1);
    }

  } finally {
    await app.close().catch(() => {});
    mock.server.close();
    pageServer.server.close();
    // Cleanup
    try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch {}
  }
}

main().catch(e => {
  console.error('❌ Test failed:', e);
  process.exit(1);
});