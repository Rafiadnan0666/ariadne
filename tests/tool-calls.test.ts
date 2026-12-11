import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  looksLikeUnparsedToolCall,
  mergeToolCalls,
  normalizeToolCall,
  parseToolCallsInContent,
  singleArgMapFromTools,
} from '../src/shared/tool-calls';

const KNOWN = [
  'search',
  'open_tabs',
  'list_tabs',
  'extract',
  'retrieve',
  'switch_tab',
  'read_session',
  'screenshot',
];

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

test('does not treat a zero-argument mention in prose as a call', () => {
  for (const content of [
    'I used list_tabs() to see the open tabs.',
    'Use extract() to read the page, then answer.',
  ]) {
    const parsed = parseToolCallsInContent(content, {
      knownTools: KNOWN,
      singleArgKeys: SINGLE_ARG,
    });
    assert.equal(parsed.hadToolCalls, false, content);
    assert.equal(parsed.text, content);
  }
});

test('recovers a zero-argument call on its own line with a bullet', () => {
  const parsed = parseToolCallsInContent('Plan:\n- list_tabs()\n- extract()', {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });
  assert.equal(parsed.hadToolCalls, true);
  assert.deepEqual(
    parsed.toolCalls.map((call) => call.function.name),
    ['list_tabs', 'extract']
  );
  assert.match(parsed.text, /Plan:/);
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

test('recovers zero-argument function calls', () => {
  for (const content of ['list_tabs()', 'extract()', 'read_session()', 'screenshot()']) {
    const parsed = parseToolCallsInContent(content, { knownTools: KNOWN });
    assert.equal(parsed.hadToolCalls, true, content);
    assert.equal(parsed.toolCalls[0].function.name, content.slice(0, -2));
    assert.equal(parsed.text, '');
  }
});

test('recovers ReAct Action / Action Input lines', () => {
  const content = [
    'Thought: I need the tabs first.',
    'Action: list_tabs',
    'Action Input: {}',
    'Observation: pending',
  ].join('\n');
  const parsed = parseToolCallsInContent(content, { knownTools: KNOWN });

  assert.equal(parsed.hadToolCalls, true);
  assert.equal(parsed.toolCalls[0].function.name, 'list_tabs');
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {});
  assert.match(parsed.text, /Thought: I need the tabs first\./);
  assert.doesNotMatch(parsed.text, /Action Input/);
});

test('recovers ReAct action input written as a scalar', () => {
  const content = 'Action: search\nAction Input: arctic terns';
  const parsed = parseToolCallsInContent(content, {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    query: 'arctic terns',
  });
});

test('recovers namespaced function syntax', () => {
  const parsed = parseToolCallsInContent('functions.search({"query":"cats"})', {
    knownTools: KNOWN,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.equal(parsed.toolCalls[0].function.name, 'search');
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), { query: 'cats' });
});

test('recovers Python keyword arguments', () => {
  const parsed = parseToolCallsInContent('search(query="arctic terns", engine="wikipedia")', {
    knownTools: KNOWN,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    query: 'arctic terns',
    engine: 'wikipedia',
  });
});

test('keeps top-level JSON arguments instead of dropping them', () => {
  const parsed = parseToolCallsInContent('{"tool":"search","query":"cats"}', {
    knownTools: KNOWN,
  });

  assert.equal(parsed.hadToolCalls, true);
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), { query: 'cats' });
});

test('recovers action_input and function-string JSON shapes', () => {
  const reaction = parseToolCallsInContent('{"action":"search","action_input":"cats"}', {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });
  assert.equal(reaction.hadToolCalls, true);
  assert.deepEqual(JSON.parse(reaction.toolCalls[0].function.arguments), { query: 'cats' });

  const fn = parseToolCallsInContent('{"function":"search","parameters":{"query":"cats"}}', {
    knownTools: KNOWN,
  });
  assert.equal(fn.hadToolCalls, true);
  assert.equal(fn.toolCalls[0].function.name, 'search');
  assert.deepEqual(JSON.parse(fn.toolCalls[0].function.arguments), { query: 'cats' });
});

test('recovers <function=name> blocks and bare colon calls', () => {
  const fn = parseToolCallsInContent('<function=search>{"query":"cats"}</function>', {
    knownTools: KNOWN,
  });
  assert.equal(fn.hadToolCalls, true);
  assert.equal(fn.toolCalls[0].function.name, 'search');

  const colon = parseToolCallsInContent('search: {"query":"cats"}', { knownTools: KNOWN });
  assert.equal(colon.hadToolCalls, true);
  assert.deepEqual(JSON.parse(colon.toolCalls[0].function.arguments), { query: 'cats' });
});

test('accepts case-insensitive tool names and aliases', () => {
  const parsed = parseToolCallsInContent('OPEN_TABS(["https://a.test"])', {
    knownTools: KNOWN,
    singleArgKeys: SINGLE_ARG,
  });
  assert.equal(parsed.hadToolCalls, true);
  assert.equal(parsed.toolCalls[0].function.name, 'open_tabs');
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    urls: ['https://a.test'],
  });
});

test('flags tool-call text that could not be parsed', () => {
  assert.equal(looksLikeUnparsedToolCall('list_tabs()', KNOWN), true);
  assert.equal(looksLikeUnparsedToolCall('Action: list_tabs\nAction Input: {}', KNOWN), true);
  assert.equal(looksLikeUnparsedToolCall('<tool_call>{"name":"search"}</tool_call>', KNOWN), true);
  assert.equal(looksLikeUnparsedToolCall('The page has three tabs and one is active.', KNOWN), false);
  assert.equal(looksLikeUnparsedToolCall('Use search("x") to look things up.', KNOWN), false);
});

test('recovers deep research and paper tools in the text protocol', () => {
  const known = [...KNOWN, 'research', 'append_paper_section', 'read_paper', 'export_document'];
  const content = [
    'research("solid state batteries 2026")',
    'appendPaperSection({"heading":"History","body":"Early experiments."})',
    'readPaper("paper-1")',
    'exportDocument({"target":"paper","format":"pdf"})',
  ].join('\n');

  const parsed = parseToolCallsInContent(content, { knownTools: known });

  assert.deepEqual(
    parsed.toolCalls.map((call) => call.function.name),
    ['research', 'append_paper_section', 'read_paper', 'export_document']
  );
  assert.deepEqual(JSON.parse(parsed.toolCalls[0].function.arguments), {
    query: 'solid state batteries 2026',
  });
  assert.deepEqual(JSON.parse(parsed.toolCalls[1].function.arguments), {
    heading: 'History',
    body: 'Early experiments.',
  });
  assert.deepEqual(JSON.parse(parsed.toolCalls[2].function.arguments), { paperId: 'paper-1' });
  assert.deepEqual(JSON.parse(parsed.toolCalls[3].function.arguments), {
    target: 'paper',
    format: 'pdf',
  });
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
