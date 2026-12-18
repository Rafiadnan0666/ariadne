import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ProviderRegistry } from '../src/main/ai/registry';
import { DEFAULT_AGENT_PERMISSIONS } from '../src/shared/agent';

type FakeTurn = {
  content?: string;
  toolCalls?: Array<{ id?: string; name: string; arguments?: unknown }>;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
};

function createRegistry(
  turns: FakeTurn[],
  options: {
    supportsTools: boolean;
    maxSteps?: number;
    onRequest?: (request: any) => void;
    chatCompletion?: (request: any) => Promise<any>;
  } = { supportsTools: false }
) {
  const registry = new ProviderRegistry();
  const internals = registry as unknown as {
    providers: Map<string, unknown>;
    configs: Map<string, unknown>;
  };

  const provider = {
    config: {
      id: 'fake',
      name: 'Fake',
      type: 'custom',
      baseUrl: '',
      enabled: true,
      models: [],
      defaultModel: 'fake-model',
      allowedFallback: false,
      fallbackPriority: 10,
    },
    initialize: async () => undefined,
    shutdown: async () => undefined,
    healthCheck: async () => ({ healthy: true, lastChecked: Date.now() }),
    rotateApiKey: async () => false,
    cancelActiveRequest: () => undefined,
    calculateCost: () => undefined,
    chatCompletion: async (request?: any) => {
      options.onRequest?.(request);
      if (options.chatCompletion) return options.chatCompletion(request);
      const turn = turns.shift() ?? { content: 'Done.' };
      return {
        id: `fake-${Date.now()}`,
        model: 'fake-model',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant' as const,
              content: turn.content ?? '',
              toolCalls: turn.toolCalls?.map((call) => ({
                id: call.id ?? `native-${Math.random().toString(36).slice(2)}`,
                type: 'function' as const,
                function: {
                  name: call.name,
                  arguments:
                    typeof call.arguments === 'string'
                      ? call.arguments
                      : JSON.stringify(call.arguments ?? {}),
                },
              })),
            },
            finishReason: turn.toolCalls?.length ? 'tool_calls' : 'stop',
          },
        ],
        usage: turn.usage,
      };
    },
  };

  internals.providers.set('fake', provider);
  internals.configs.set('fake', {
    id: 'fake',
    name: 'Fake',
    type: 'custom',
    baseUrl: '',
    enabled: true,
    models: [
      {
        id: 'fake-model',
        name: 'Fake Model',
        provider: 'fake',
        capabilities: {
          contextWindow: 16000,
          supportsVision: false,
          supportsTools: options.supportsTools,
          supportsStreaming: false,
        },
      },
    ],
    defaultModel: 'fake-model',
  });

  return { registry, turns, maxSteps: options.maxSteps ?? 10 };
}

async function run(
  harness: ReturnType<typeof createRegistry>,
  task = 'list my tabs'
): Promise<{
  text: string;
  toolCalls: Array<{ name: string; args: Record<string, unknown>; success: boolean; error?: string }>;
  steps: Array<{ type: string; content: string; plan?: Array<{ content: string; status: string }> }>;
}> {
  const { registry, maxSteps } = harness;
  const toolCalls: Array<{ name: string; args: Record<string, unknown>; success: boolean; error?: string }> = [];
  const steps: Array<{ type: string; content: string; plan?: Array<{ content: string; status: string }> }> = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = () => undefined;
  console.warn = () => undefined;
  let result;
  try {
    result = await registry.runAgentLoop(
      { model: 'fake-model', messages: [{ role: 'user', content: task }] },
      {
        tabId: 'tab-1',
        webContentsId: 1,
        window: null as never,
        permissions: { ...DEFAULT_AGENT_PERMISSIONS, maxSteps },
        requestApproval: async () => true,
        listTabs: () => [
          { id: 'tab-1', title: 'One', url: 'https://one.test', active: true },
          { id: 'tab-2', title: 'Two', url: 'https://two.test', active: false },
        ],
        openTabs: async (urls) => urls.map((url, index) => ({
          id: `opened-${index}`,
          title: `Source ${index + 1}`,
          url,
          active: false,
        })),
        getTabContents: () => null,
        ingestTab: async () => undefined,
      },
      (toolCall, result) => {
        toolCalls.push({
          name: toolCall.function.name,
          args: JSON.parse(toolCall.function.arguments || '{}'),
          success: result.success,
          error: result.error,
        });
      },
      (step) => steps.push(step)
    );
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }

  return {
    text: String(result.choices[0].message.content ?? ''),
    toolCalls,
    steps,
  };
}

test('registry denies approval-required calls without an approval callback', async () => {
  const { registry } = createRegistry([], { supportsTools: false });
  const result = await registry.executeToolCall(
    { id: 'search-1', type: 'function', function: { name: 'search', arguments: '{"query":"test"}' } },
    {
      tabId: 'tab-1',
      webContentsId: 1,
      window: null as never,
      permissions: { ...DEFAULT_AGENT_PERMISSIONS },
    }
  );
  assert.equal(result.success, false);
  assert.equal(result.denied, true);
  assert.match(result.error || '', /requires user approval/i);
});

test('registry denies tool calls when agent is disabled', async () => {
  const { registry } = createRegistry([], { supportsTools: false });
  const result = await registry.executeToolCall(
    { id: 'tabs-1', type: 'function', function: { name: 'list_tabs', arguments: '{}' } },
    {
      tabId: 'tab-1',
      webContentsId: 1,
      window: null as never,
      permissions: { ...DEFAULT_AGENT_PERMISSIONS, enabled: false },
    }
  );
  assert.equal(result.success, false);
  assert.equal(result.denied, true);
  assert.match(result.error || '', /agent is disabled/i);
});

test('text protocol continues after a zero-argument call', async () => {
  const harness = createRegistry(
    [
      { content: 'list_tabs()' },
      { content: 'There are two tabs open.' },
    ],
    { supportsTools: false }
  );

  const output = await run(harness);

  assert.equal(output.toolCalls.length, 1);
  assert.equal(output.toolCalls[0].name, 'list_tabs');
  assert.equal(output.toolCalls[0].success, true);
  assert.match(output.text, /two tabs/i);
  assert.ok(output.steps.some((step) => step.type === 'execute'));
});

test('text protocol continues after a ReAct Action call', async () => {
  const harness = createRegistry(
    [
      { content: 'Thought: I need the tab list.\nAction: list_tabs\nAction Input: {}' },
      { content: 'The active tab is One.' },
    ],
    { supportsTools: false }
  );

  const output = await run(harness);

  assert.equal(output.toolCalls.length, 1);
  assert.equal(output.toolCalls[0].name, 'list_tabs');
  assert.match(output.text, /active tab is One/i);
});

test('unparsed tool markup triggers a retry instead of ending the run', async () => {
  const harness = createRegistry(
    [
      { content: '<tool_call></tool_call>' },
      { content: '{"tool":"list_tabs","args":{}}' },
      { content: 'Finished after reading the tabs.' },
    ],
    { supportsTools: false }
  );

  const output = await run(harness);

  assert.equal(output.toolCalls.length, 1);
  assert.equal(output.toolCalls[0].name, 'list_tabs');
  assert.match(output.text, /finished after reading the tabs/i);
  assert.ok(output.steps.some((step) => /could not parse/i.test(step.content)));
});

test('open ten tabs and return every opened tab', async () => {
  const urls = Array.from({ length: 10 }, (_, index) => `https://source${index + 1}.test`);
  const harness = createRegistry(
    [
      { content: JSON.stringify({ tool: 'open_tabs', args: { urls, background: true } }) },
      { content: 'Opened ten tabs.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness, 'Open these ten URLs in separate background tabs.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['open_tabs']);
  assert.equal(output.toolCalls[0].success, true);
  assert.equal((output.toolCalls[0].args.urls as string[]).length, 10);
  assert.match(output.text, /opened ten tabs/i);
});

test('open all Instagram profiles from the prior answer in separate tabs', async () => {
  const harness = createRegistry(
    [
      { content: 'I can open the eight verified profiles, but I cannot perform the tab-opening action in this turn.' },
      { content: '{"tool":"open_tabs","args":{"urls":["https://www.instagram.com/zendaya/","https://www.instagram.com/taylorswift/","https://www.instagram.com/beyonce/","https://www.instagram.com/badgalriri/","https://www.instagram.com/selenagomez/","https://www.instagram.com/arianagrande/","https://www.instagram.com/billieeilish/","https://www.instagram.com/therock/"],"background":true}}' },
      { content: 'Opened eight profiles in background tabs.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness, 'Open all of them in separate tabs.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['open_tabs']);
  assert.equal((output.toolCalls[0].args.urls as string[]).length, 8);
  assert.equal(output.toolCalls[0].args.background, true);
  assert.match(output.text, /opened eight profiles/i);
});

test('open request turns URLs from prior assistant answers into an open_tabs action', async () => {
  const harness = createRegistry(
    [
      { content: 'I can’t open those profiles. Use https://www.imdb.com/name/nm0647634/ and https://www.imdb.com/name/nm0424060/.' },
      { content: 'I will open both IMDb pages.' },
      { content: '{"tool":"open_tabs","args":{"urls":["https://www.imdb.com/name/nm0647634/","https://www.imdb.com/name/nm0424060/"]}}' },
      { content: 'Opened both IMDb profiles in separate tabs.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness, 'Yeah, click the link and open it on separate tabs. Open IMDb for Elizabeth Olsen and Scarlett Johansson.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['open_tabs']);
  assert.deepEqual(output.toolCalls[0].args.urls, [
    'https://www.imdb.com/name/nm0647634/',
    'https://www.imdb.com/name/nm0424060/',
  ]);
  assert.match(output.text, /opened both imdb profiles/i);
});

test('text protocol retries once when the model announces a plan without calling a tool', async () => {
  const harness = createRegistry(
    [
      { content: "I'll list the open tabs now." },
      { content: '{"tool":"list_tabs","args":{}}' },
      { content: 'I listed the open tabs.' },
    ],
    { supportsTools: false }
  );

  const output = await run(harness, 'Open tabs and tell me what is open.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['list_tabs']);
  assert.equal(output.toolCalls[0].success, true);
  assert.match(output.text, /listed the open tabs/i);
  assert.ok(output.steps.some((step) => /announced a plan without acting/i.test(step.content)));
});

test('plan-only research retries in text protocol until the model calls a tool', async () => {
  const harness = createRegistry(
    [
      { content: 'Searching interviews and career profiles across independent outlets.' },
      { content: 'I will search the web now.' },
      { content: '{"tool":"research","args":{"query":"Scarlett Johansson career interviews","maxSources":3}}' },
      { content: 'I read three independent sources.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness, 'Search for Scarlett Johansson career interviews, open 3 independent sources, compare them.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['research']);
  assert.equal(output.toolCalls[0].args.query, 'Scarlett Johansson career interviews');
  assert.equal(output.toolCalls[0].args.maxSources, 3);
  assert.match(output.text, /read three independent sources/i);
  assert.ok(output.steps.some((step) => /requiring a real tool call|forcing a text-protocol tool call/i.test(step.content)));
});

test('text protocol turns claimed access failure into one real attempt', async () => {
  const harness = createRegistry(
    [
      { content: 'I can\'t search the web from this chat session.' },
      { content: '{"tool":"search","args":{"query":"life beyond Earth journal articles","engine":"wikipedia"}}' },
      { content: 'I attempted the search, but the target tab is unavailable in this test.' },
    ],
    { supportsTools: false }
  );

  const output = await run(harness, 'Search the web for journal articles about life beyond Earth.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['search']);
  assert.equal(output.toolCalls[0].success, false);
  assert.match(output.toolCalls[0].error || '', /target tab .* not available/i);
  assert.match(output.text, /attempted the search/i);
});

test('native tool calls continue the loop', async () => {
  const harness = createRegistry(
    [
      { toolCalls: [{ id: 'call-1', name: 'list_tabs', arguments: {} }] },
      { content: 'Native tool calling worked.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness);

  assert.equal(output.toolCalls.length, 1);
  assert.equal(output.toolCalls[0].name, 'list_tabs');
  assert.match(output.text, /native tool calling worked/i);
});

test('update_plan emits a live checklist and does not count as a real action', async () => {
  const harness = createRegistry(
    [
      {
        toolCalls: [
          {
            id: 'plan-1',
            name: 'update_plan',
            arguments: {
              plan: [
                { content: 'List open tabs', status: 'in_progress' },
                { content: 'Summarize the result', status: 'pending' },
              ],
            },
          },
        ],
      },
      { toolCalls: [{ id: 'tabs-1', name: 'list_tabs', arguments: {} }] },
      {
        toolCalls: [
          {
            id: 'plan-2',
            name: 'update_plan',
            arguments: {
              plan: [
                { content: 'List open tabs', status: 'completed' },
                { content: 'Summarize the result', status: 'in_progress' },
              ],
            },
          },
        ],
      },
      { content: 'There are two tabs open.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness, 'List my tabs.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['update_plan', 'list_tabs', 'update_plan']);
  assert.equal(output.toolCalls.every((call) => call.success), true);
  const planSteps = output.steps.filter((step) => Array.isArray(step.plan));
  assert.equal(planSteps.length, 2);
  assert.equal(planSteps[0].plan?.length, 2);
  assert.equal(planSteps[1].plan?.[1].status, 'in_progress');
  assert.match(output.text, /two tabs open/i);
});

test('update_plan normalizes multiple in-progress items and allows different nested plans', async () => {
  const harness = createRegistry(
    [
      {
        toolCalls: [
          {
            id: 'plan-a',
            name: 'update_plan',
            arguments: {
              plan: [
                { content: 'Step A', status: 'in_progress' },
                { content: 'Step B', status: 'in_progress' },
              ],
            },
          },
        ],
      },
      {
        toolCalls: [
          {
            id: 'plan-b',
            name: 'update_plan',
            arguments: {
              plan: [
                { content: 'Step C', status: 'in_progress' },
                { content: 'Step D', status: 'pending' },
              ],
            },
          },
        ],
      },
      { content: 'Plan refined and ready.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness, 'Make a plan.');

  assert.equal(output.toolCalls.length, 2);
  assert.equal(output.toolCalls.every((call) => call.success), true);
  assert.ok(!output.steps.some((step) => /blocked duplicate/i.test(step.content)));
  const planSteps = output.steps.filter((step) => Array.isArray(step.plan));
  const firstPlan = planSteps[0].plan || [];
  assert.equal(firstPlan.filter((item) => item.status === 'in_progress').length, 1);
  assert.equal(firstPlan[1].status, 'in_progress');
  assert.match(output.text, /plan refined/i);
});

test('plan-only retry keeps native tools enabled for native models', async () => {
  const requests: any[] = [];
  const harness = createRegistry(
    [
      { content: "I'll list the tabs now." },
      { toolCalls: [{ id: 'tabs-1', name: 'list_tabs', arguments: {} }] },
      { content: 'Listed the open tabs.' },
    ],
    { supportsTools: true, onRequest: (request) => requests.push(request) }
  );

  const output = await run(harness, 'Open tabs and tell me what is open.');

  assert.deepEqual(output.toolCalls.map((call) => call.name), ['list_tabs']);
  assert.ok(Array.isArray(requests[1]?.tools) && requests[1].tools.length > 0, 'native tools stay enabled');
  assert.ok(output.steps.some((step) => /requiring a real tool call/i.test(step.content)));
  assert.match(output.text, /listed the open tabs/i);
});

test('repeated distinct tool failures trigger a change-of-approach nudge', async () => {
  const harness = createRegistry(
    [
      { toolCalls: [{ id: 's1', name: 'switch_tab', arguments: { tabId: 'missing-1' } }] },
      { toolCalls: [{ id: 's2', name: 'switch_tab', arguments: { tabId: 'missing-2' } }] },
      { toolCalls: [{ id: 's3', name: 'switch_tab', arguments: { tabId: 'missing-3' } }] },
      { content: 'I could not switch tabs because those tab ids are not open.' },
    ],
    { supportsTools: true }
  );

  const output = await run(harness, 'Switch to the missing tab.');

  assert.equal(output.toolCalls.length, 3);
  assert.equal(output.toolCalls.every((call) => call.success === false), true);
  assert.ok(output.steps.some((step) => /three consecutive tool calls failed/i.test(step.content)));
  assert.match(output.text, /could not switch tabs/i);
});

test('six consecutive tool failures stop the loop gracefully', async () => {
  const turns: FakeTurn[] = Array.from({ length: 6 }, (_, index) => ({
    toolCalls: [{ id: `fail-${index}`, name: 'switch_tab', arguments: { tabId: `missing-${index}` } }],
  }));
  const harness = createRegistry(turns, { supportsTools: true, maxSteps: 12 });

  const output = await run(harness, 'Switch to a missing tab.');

  assert.equal(output.toolCalls.length, 6);
  assert.ok(output.steps.some((step) => /six consecutive tool failures/i.test(step.content)));
  assert.match(output.text, /several tool calls failed/i);
});

test('duplicate calls are blocked and the loop still finishes', async () => {
  const harness = createRegistry(
    [
      { content: '{"tool":"list_tabs","args":{}}' },
      { content: '{"tool":"list_tabs","args":{}}' },
      { content: 'Here is the answer using the first result.' },
    ],
    { supportsTools: false }
  );

  const output = await run(harness);

  // The duplicate is rejected before execution, so only the first call reaches
  // onToolCall. The run still ends with a written answer.
  assert.equal(output.toolCalls.length, 1);
  assert.equal(output.toolCalls[0].success, true);
  assert.ok(output.steps.some((step) => /blocked duplicate/i.test(step.content)));
  assert.match(output.text, /first result/i);
});

async function runWithContext(
  registry: ProviderRegistry,
  contextExtra: Record<string, unknown> = {}
): Promise<string> {
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = () => undefined;
  console.warn = () => undefined;
  try {
    const result = await registry.runAgentLoop(
      { model: 'fake-model', messages: [{ role: 'user', content: 'research this topic' }] },
      {
        tabId: 'tab-1',
        webContentsId: 1,
        window: null as never,
        permissions: { ...DEFAULT_AGENT_PERMISSIONS, maxSteps: 5 },
        requestApproval: async () => true,
        listTabs: () => [],
        ...contextExtra,
      } as never,
      () => undefined,
      () => undefined
    );
    return String(result.choices[0].message.content ?? '');
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
}

test('agent loop times out a hanging provider gracefully', async () => {
  const previousTimeout = process.env.ARIADNE_AGENT_TIMEOUT_MS;
  process.env.ARIADNE_AGENT_TIMEOUT_MS = '80';
  let calls = 0;
  let capturedSignal: AbortSignal | undefined;
  const { registry } = createRegistry([], {
    supportsTools: true,
    chatCompletion: (request) => {
      calls++;
      capturedSignal = request?.signal;
      return new Promise(() => undefined);
    },
  });

  const started = Date.now();
  try {
    const text = await runWithContext(registry);
    assert.match(text, /time limit/i);
  } finally {
    if (previousTimeout === undefined) delete process.env.ARIADNE_AGENT_TIMEOUT_MS;
    else process.env.ARIADNE_AGENT_TIMEOUT_MS = previousTimeout;
  }
  assert.ok(Date.now() - started < 2000, 'hanging provider should be cut off promptly');
  assert.equal(calls, 1);
  assert.equal(capturedSignal?.aborted, true);
});

test('agent loop stops a hanging provider when its abort signal fires', async () => {
  let calls = 0;
  let capturedSignal: AbortSignal | undefined;
  const controller = new AbortController();
  const { registry } = createRegistry([], {
    supportsTools: true,
    chatCompletion: (request) => {
      calls++;
      capturedSignal = request?.signal;
      return new Promise(() => undefined);
    },
  });

  const timer = setTimeout(() => controller.abort(), 30);
  try {
    const text = await runWithContext(registry, { signal: controller.signal });
    assert.match(text, /stopped/i);
  } finally {
    clearTimeout(timer);
  }
  assert.equal(calls, 1);
  assert.equal(capturedSignal?.aborted, true);
});

test('agent loop treats CANCELLED as final instead of retrying', async () => {
  let calls = 0;
  const { registry } = createRegistry([], {
    supportsTools: true,
    chatCompletion: async () => {
      calls++;
      throw new Error('CANCELLED');
    },
  });

  const text = await runWithContext(registry);
  assert.match(text, /stopped/i);
  assert.equal(calls, 1);
});
