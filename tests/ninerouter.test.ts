import { test } from 'node:test';
import assert from 'node:assert/strict';

import { NineRouterProvider } from '../src/main/ai/providers/ninerouter';

function createProvider(): NineRouterProvider {
  return new NineRouterProvider({
    id: 'nine',
    name: '9Router',
    type: '9router',
    baseUrl: 'http://localhost:20128/v1',
    enabled: true,
    models: [],
    defaultModel: 'kelas',
  } as never);
}

test('9router response promotes reasoning_content into content', () => {
  const provider = createProvider();
  const transformed = (provider as unknown as {
    transformResponse: (value: unknown) => {
      choices: Array<{ message: { content: string; toolCalls?: Array<{ function: { name: string } }> } }>;
    };
  }).transformResponse({
    id: 'resp-1',
    model: 'kelas',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: '',
          reasoning_content: 'I should check the tabs first.',
        },
        finish_reason: 'stop',
      },
    ],
  });

  assert.equal(transformed.choices[0].message.content, 'I should check the tabs first.');
});

test('9router response preserves tool calls next to reasoning', () => {
  const provider = createProvider();
  const transformed = (provider as unknown as {
    transformResponse: (value: unknown) => {
      choices: Array<{
        message: {
          content: string;
          toolCalls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
    };
  }).transformResponse({
    id: 'resp-2',
    model: 'kelas',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: null,
          reasoning_content: 'Listing tabs.',
          tool_calls: [
            {
              id: 'call-1',
              type: 'function',
              function: { name: 'list_tabs', arguments: '{}' },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
  });

  assert.equal(transformed.choices[0].message.content, 'Listing tabs.');
  assert.equal(transformed.choices[0].message.toolCalls?.[0]?.function.name, 'list_tabs');
  assert.equal(transformed.choices[0].message.toolCalls?.[0]?.function.arguments, '{}');
});

test('9router stream chunks surface reasoning deltas', () => {
  const provider = createProvider();
  const transformed = (provider as unknown as {
    transformStreamChunk: (value: unknown) => { choices: Array<{ delta: { content: string } }> } | null;
  }).transformStreamChunk({
    id: 'chunk-1',
    model: 'kelas',
    choices: [{ index: 0, delta: { reasoning_content: 'Checking the page.' }, finish_reason: null }],
  });

  assert.equal(transformed?.choices[0].delta.content, 'Checking the page.');
});
