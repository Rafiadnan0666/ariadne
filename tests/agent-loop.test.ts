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
  toolCalls: Array<{ name: string; args: Record<string, unknown>; success: boolean }>;
  steps: Array<{ type: string; content: string }>;
}> {
  const { registry, maxSteps } = harness;
  const toolCalls: Array<{ name: string; args: Record<string, unknown>; success: boolean }> = [];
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
