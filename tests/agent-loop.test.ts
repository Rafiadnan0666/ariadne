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
  options: { supportsTools: boolean; maxSteps?: number } = { supportsTools: false }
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
    chatCompletion: async () => {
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
  steps: Array<{ type: string; content: string }>;
}> {
  const { registry, maxSteps } = harness;
  const toolCalls: Array<{ name: string; args: Record<string, unknown>; success: boolean; error?: string }> = [];
  const steps: Array<{ type: string; content: string }> = [];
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
