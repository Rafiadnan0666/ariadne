import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  mergeToolCalls,
  normalizeToolCall,
  parseToolCallsInContent,
  singleArgMapFromTools,
} from '../src/shared/tool-calls';

const KNOWN = ['search', 'open_tabs', 'extract', 'retrieve', 'switch_tab'];

const SINGLE_ARG = {
  search: 'query',
  retrieve: 'query',
  open_tabs: { key: 'urls', array: true },
};

test('recovers an OpenAI-shaped call written into message text', () => {
  const content = [
    'I will look that up.',
    '',
    '```json',
    '{"tool_calls":[{"type":"function","function":{"name":"search","arguments":"{\\"query\\":\\"arctic terns\\"}"}}]}',
    '```',
  ].join('\n');

  const parsed = parseToolCallsInContent(content, { knownTools: KNOWN });

  assert.equal(parsed.hadToolCalls, true);
  assert.equal(parsed.toolCalls.length, 1);
  assert.equal(parsed.toolCalls[0].function.name, 'search');
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), { query: 'arctic terns' });
  assert.equal(parsed.text, 'I will look that up.');
});

test('recovers explicit <tool_call> and <invoke> blocks', () => {
  const content = [
    'Reading both sources.',
    '<tool_call>{"name":"extract","arguments":{"tabId":"tab-1"}}</tool_call>',
    '<invoke name="search"><parameter name="query">battery warranty</parameter></invoke>',
  ].join('\n');

  const parsed = parseToolCallsInContent(content, { knownTools: KNOWN });

  assert.equal(parsed.hadToolCalls, true);
  assert.deepEqual(
    parsed.toolCalls.map((call) => call.function.name),
    ['extract', 'search']
  );
  assert.deepEqual(JSON.parse(parsed.toolCalls[1].function.arguments), {
    query: 'battery warranty',
  });
  assert.equal(parsed.text, 'Reading both sources.');
});

test('recovers function syntax and coerces a scalar argument', () => {
  const content = 'search("migratory birds")';
  const parsed = parseToolCallsInContent(content, {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.equal(parsed.toolCalls[0].function.name, 'search');
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    query: 'migratory birds',
  });
  assert.equal(parsed.text, '');
});

test('recovers prefixed function syntax with balanced parentheses', () => {
  const content = 'Action: search({"query": "cats (domestic)"})';
  const parsed = parseToolCallsInContent(content, {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    query: 'cats (domestic)',
  });
  assert.equal(parsed.text, '');
});

test('does not treat prose that mentions a tool as a call', () => {
  const content = 'I ran the search (which took a while) and found nothing.';
  const parsed = parseToolCallsInContent(content, {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });

  assert.equal(parsed.hadToolCalls, false);
  assert.equal(parsed.text, content);
});

test('accepts a bare scalar when it is the entire argument', () => {
  const parsed = parseToolCallsInContent('search(cats)', {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), { query: 'cats' });
});

test('recovers loose JSON with single quotes, trailing commas and Python literals', () => {
  const content = "Let me save that.\n{'tool': 'open_tabs', 'args': {'urls': ['https://a.test'], 'background': True,},}";
  const parsed = parseToolCallsInContent(content, {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.equal(parsed.toolCalls[0].function.name, 'open_tabs');
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    urls: ['https://a.test'],
    background: true,
  });
  assert.equal(parsed.text, 'Let me save that.');
});

test('normalizes aliases and a single array argument', () => {
  const content = 'openTab(["https://example.com/one", "https://example.com/two"])';
  const parsed = parseToolCallsInContent(content, {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });

  assert.equal(parsed.toolCalls[0].function.name, 'open_tabs');
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    urls: ['https://example.com/one', 'https://example.com/two'],
  });
});

test('leaves ordinary JSON in prose untouched', () => {
  const content = 'The response is {"name":"Ariadne","version":1} from the server.';
  const parsed = parseToolCallsInContent(content, { knownTools: KNOWN });

  assert.equal(parsed.hadToolCalls, false);
  assert.equal(parsed.toolCalls.length, 0);
  assert.equal(parsed.text, content);
});

test('rejects unknown loose names but reports unknown explicit calls', () => {
  const loose = parseToolCallsInContent('{"tool":"delete_everything","args":{}}', {
    knownTools: KNOWN,
  });
  assert.equal(loose.hadToolCalls, false);

  const explicit = parseToolCallsInContent(
    '<tool_call>{"name":"delete_everything","arguments":{}}</tool_call>',
    { knownTools: KNOWN, allowUnknown: true }
  );
  assert.equal(explicit.hadToolCalls, true);
  assert.equal(explicit.toolCalls[0].function.name, 'delete_everything');
});

test('deduplicates the same call found in a wrapper and as loose JSON', () => {
  const content =
    '<tool_call>{"name":"search","arguments":{"query":"terns"}}</tool_call>\n{"tool":"search","args":{"query":"terns"}}';
  const parsed = parseToolCallsInContent(content, { knownTools: KNOWN });

  assert.equal(parsed.toolCalls.length, 1);
});

test('normalizes native provider calls and preserves ids', () => {
  const call = normalizeToolCall({
    id: 'call_42',
    type: 'function',
    function: { name: 'search', arguments: '{"query":"aurora"}' },
  });

  assert.ok(call);
  assert.equal(call.id, 'call_42');
  assert.equal(call.function.name, 'search');
  assert.deepEqual(JSON.parse(call.function.arguments), { query: 'aurora' });
});

test('merges native and recovered calls without duplicating them', () => {
  const merged = mergeToolCalls(
    [{ id: 'native_1', function: { name: 'search', arguments: '{"query":"aurora"}' } }],
    [
      { id: 'text_1', type: 'function', function: { name: 'search', arguments: '{"query":"aurora"}' } },
      { id: 'text_2', type: 'function', function: { name: 'retrieve', arguments: '{"query":"aurora"}' } },
    ]
  );

  assert.deepEqual(
    merged.map((call) => call.function.name),
    ['search', 'retrieve']
  );
});

test('builds single-argument coercions from tool schemas', () => {
  const map = singleArgMapFromTools([
    {
      function: {
        name: 'search',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
      },
    },
    {
      function: {
        name: 'open_tabs',
        parameters: {
          type: 'object',
          properties: { urls: { type: 'array' } },
          required: ['urls'],
        },
      },
    },
    {
      function: {
        name: 'switch_tab',
        parameters: {
          type: 'object',
          properties: { tabId: { type: 'string' } },
          required: [],
        },
      },
    },
  ]);

  assert.deepEqual(map, {
    search: 'query',
    open_tabs: { key: 'urls', array: true },
  });
});
