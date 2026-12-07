/**
 * Tool-call recovery for models and proxies that put calls in the message
 * text instead of the OpenAI `tool_calls` field.
 *
 * Ariadne has always understood native tool calls. Some providers (notably
 * local proxies and models with missing capability metadata) instead return
 * things like:
 *
 *   {"tool": "search", "args": {"query": "..."}}
 *   search({"query": "..."})
 *   <tool_call>{"name": "search", "arguments": {"query": "..."}}</tool_call>
 *
 * This module turns those into real tool calls and removes the markup from the
 * user-visible answer. It is deliberately dependency-free so it can be tested
 * without Electron.
 */

export interface ParsedToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ParseToolCallOptions {
  /** Only these tool names are accepted when they appear as loose JSON. */
  knownTools?: Iterable<string>;
  /**
   * How to turn a single scalar argument into an object. Tool schemas know
   * whether `search("cats")` means `{"query":"cats"}` or something else.
   */
  singleArgKeys?: Record<string, string | { key: string; array?: boolean }>;
  /**
   * Accept unknown names inside explicit wrappers such as `<tool_call>`.
   * The agent loop then returns a useful "unknown tool" observation instead
   * of silently showing the call to the user as prose.
   */
  allowUnknown?: boolean;
  idPrefix?: string;
}

export interface ParsedAssistantContent {
  text: string;
  toolCalls: ParsedToolCall[];
  hadToolCalls: boolean;
}

export interface NormalizeToolCallOptions {
  knownTools?: Iterable<string>;
  singleArgKeys?: Record<string, string | { key: string; array?: boolean }>;
  allowUnknown?: boolean;
  idPrefix?: string;
}

const TOOL_ALIASES: Record<string, string> = {
  openTab: 'open_tabs',
  createTab: 'open_tabs',
  open_tabs: 'open_tabs',
  openTabs: 'open_tabs',
  switchTab: 'switch_tab',
  switch_tab: 'switch_tab',
  listTabs: 'list_tabs',
  list_tabs: 'list_tabs',
  readSession: 'read_session',
  read_session: 'read_session',
  updateSummary: 'update_summary',
  update_summary: 'update_summary',
  addFinding: 'add_finding',
  add_finding: 'add_finding',
  addSource: 'add_source',
  add_source: 'add_source',
  writePaper: 'write_paper',
  write_paper: 'write_paper',
  readPersonality: 'read_personality',
  read_personality: 'read_personality',
  requestUserAction: 'request_user_action',
  request_user_action: 'request_user_action',
  file_upload: 'fileUpload',
  fileUpload: 'fileUpload',
  getPageText: 'extract',
  getPageMarkdown: 'extract',
  getPageContent: 'extract',
  readPage: 'extract',
  extract: 'extract',
  navigate: 'navigate',
  search: 'search',
  retrieve: 'retrieve',
  screenshot: 'screenshot',
  find: 'find',
  click: 'click',
  type: 'type',
  select: 'select',
  check: 'check',
  uncheck: 'uncheck',
  submit: 'submit',
  scroll: 'scroll',
  wait: 'wait',
  highlight: 'highlight',
  goBack: '',
  goForward: '',
  reload: '',
  closeTab: '',
};

let callSequence = 0;

/** Map common camelCase / legacy tool names onto the real agent tool names. */
export function normalizeToolName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const name = raw.trim();
  if (!name) return '';
  if (TOOL_ALIASES[name] !== undefined) return TOOL_ALIASES[name];
  // Also accept snake_case versions of the camelCase-only tools.
  if (name === 'file_upload') return 'fileUpload';
  return name;
}

export function isToolNameShape(name: string): boolean {
  return /^[A-Za-z_][\w.-]*$/.test(name);
}

function generatedId(prefix = 'call'): string {
  callSequence += 1;
  return `${prefix}_${Date.now().toString(36)}_${callSequence.toString(36)}`;
}

function singleArgKey(
  name: string,
  options: ParseToolCallOptions
): string | { key: string; array?: boolean } | undefined {
  return options.singleArgKeys?.[name];
}

function encodeScalarArgument(
  name: string,
  value: unknown,
  options: ParseToolCallOptions
): string {
  const spec = singleArgKey(name, options);
  if (typeof spec === 'string') return JSON.stringify({ [spec]: value });
  if (spec && typeof spec === 'object') {
    return JSON.stringify({ [spec.key]: spec.array ? [value] : value });
  }
  return JSON.stringify({ input: value });
}

function safeParseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function repairLooseJson(raw: string): string {
  let text = raw
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/\bTrue\b/g, 'true')
    .replace(/\bFalse\b/g, 'false')
    .replace(/\bNone\b/g, 'null');

  // Single quoted pseudo-JSON is common in model output. Only run this repair
  // after strict JSON.parse failed, and keep escaped characters intact.
  if (text.includes("'")) {
    let out = '';
    let inDouble = false;
    let inSingle = false;
    let escaped = false;
    for (const char of text) {
      if (inDouble) {
        out += char;
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inDouble = false;
        continue;
      }
      if (inSingle) {
        if (escaped) {
          out += char;
          escaped = false;
        } else if (char === '\\') {
          out += char;
          escaped = true;
        } else if (char === "'") {
          out += '"';
          inSingle = false;
        } else if (char === '"') {
          out += '\\"';
        } else {
          out += char;
        }
        continue;
      }
      if (char === '"') {
        inDouble = true;
        out += char;
      } else if (char === "'") {
        inSingle = true;
        out += '"';
      } else {
        out += char;
      }
    }
    if (inSingle) return text;
    text = out;
  }

  // Bare keys: {tool: "search"} -> {"tool": "search"}
  text = text.replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":');
  return text;
}

function parseLooseJson(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const strict = safeParseJson(trimmed);
  if (strict !== undefined) return strict;
  const repaired = repairLooseJson(trimmed);
  const loose = safeParseJson(repaired);
  if (loose !== undefined) return loose;
  return undefined;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function argumentsToJson(
  name: string,
  raw: unknown,
  options: ParseToolCallOptions
): string {
  if (raw === undefined || raw === null) return '{}';
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return '{}';
    const parsed = parseLooseJson(trimmed);
    if (parsed !== undefined && typeof parsed === 'object' && parsed !== null) {
      const spec = singleArgKey(name, options);
      if (Array.isArray(parsed) && spec && typeof spec === 'object' && spec.array) {
        return JSON.stringify({ [spec.key]: parsed });
      }
      return JSON.stringify(parsed);
    }
    return encodeScalarArgument(name, parsed !== undefined ? parsed : trimmed, options);
  }
  if (typeof raw === 'object') return JSON.stringify(raw);
  return encodeScalarArgument(name, raw, options);
}

interface MutableCall {
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
}

function objectToCall(
  value: unknown,
  options: ParseToolCallOptions,
  explicit: boolean
): ParsedToolCall | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const object = value as Record<string, unknown>;

  // OpenAI native shape, or a text copy of it: {type, function:{name, arguments}}
  const fn = object.function;
  if (fn && typeof fn === 'object' && !Array.isArray(fn)) {
    const f = fn as Record<string, unknown>;
    const name = normalizeToolName(f.name);
    if (name) {
      return finalizeCall({ id: object.id, name, arguments: f.arguments ?? f.parameters }, options, explicit);
    }
  }

  const name = normalizeToolName(
    object.tool ?? object.tool_name ?? object.name ?? object.action
  );
  if (!name) return null;

  const args =
    object.arguments ??
    object.args ??
    object.parameters ??
    object.input ??
    object.payload ??
    object.params;

  return finalizeCall({ id: object.id, name, arguments: args }, options, explicit);
}

function finalizeCall(
  call: MutableCall,
  options: ParseToolCallOptions,
  explicit: boolean
): ParsedToolCall | null {
  const name = normalizeToolName(call.name);
  if (!name || !isToolNameShape(name)) return null;

  const known = options.knownTools ? new Set(options.knownTools) : null;
  if (known && !known.has(name) && !(explicit && options.allowUnknown !== false)) {
    return null;
  }

  return {
    id: typeof call.id === 'string' && call.id.trim() ? call.id : generatedId(options.idPrefix),
    type: 'function',
    function: { name, arguments: argumentsToJson(name, call.arguments, options) },
  };
}

function inspectValue(
  value: unknown,
  options: ParseToolCallOptions,
  explicit: boolean,
  calls: ParsedToolCall[],
  depth = 0
): boolean {
  if (depth > 8) return false;

  if (Array.isArray(value)) {
    let found = false;
    for (const item of value) {
      if (inspectValue(item, options, explicit, calls, depth + 1)) found = true;
    }
    return found;
  }

  if (!value || typeof value !== 'object') return false;
  const object = value as Record<string, unknown>;

  // Explicit tool call arrays.
  let found = false;
  for (const key of ['tool_calls', 'toolCalls', 'calls', 'function_calls', 'functionCalls']) {
    const list = object[key];
    if (Array.isArray(list)) {
      for (const item of list) {
        if (inspectValue(item, options, explicit, calls, depth + 1)) found = true;
      }
    }
  }

  const direct = objectToCall(object, options, explicit);
  if (direct) {
    calls.push(direct);
    found = true;
  } else if (object.function && typeof object.function === 'object') {
    const nested = objectToCall(object.function, options, explicit);
    if (nested) {
      calls.push(nested);
      found = true;
    }
  }

  return found;
}

interface JsonSpan {
  start: number;
  end: number;
  value: unknown;
}

/** Scan balanced JSON objects/arrays, tolerating quoted braces. */

function scanJsonSpans(text: string): JsonSpan[] {
  const spans: JsonSpan[] = [];
  for (let i = 0; i < text.length; i++) {
    const first = text[i];
    if (first !== '{' && first !== '[') continue;

    let depth = 0;
    let inString = false;
    let quote = '';
    let escaped = false;
    let end = -1;

    for (let j = i; j < text.length; j++) {
      const char = text[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === quote) inString = false;
        continue;
      }
      if (char === '"' || char === "'") {
        inString = true;
        quote = char;
        continue;
      }
      if (char === '{' || char === '[') depth += 1;
      else if (char === '}' || char === ']') {
        depth -= 1;
        if (depth === 0) {
          end = j + 1;
          break;
        }
      }
    }

    if (end === -1) continue;
    const value = parseLooseJson(text.slice(i, end));
    if (value !== undefined) spans.push({ start: i, end, value });
    i = end - 1;
  }
  return spans;
}

interface TextEdit {
  start: number;
  end: number;
}

function applyEdits(text: string, edits: TextEdit[]): string {
  if (edits.length === 0) return text;
  const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let cursor = 0;
  for (const edit of sorted) {
    if (edit.start < cursor) continue;
    out += text.slice(cursor, edit.start);
    cursor = edit.end;
  }
  out += text.slice(cursor);
  return out;
}

function parseXmlParameters(body: string): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const parameterRe = /<parameter\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/parameter>/gi;
  let match: RegExpExecArray | null;
  while ((match = parameterRe.exec(body)) !== null) {
    const name = match[1];
    const raw = decodeXmlEntities(match[2]).trim();
    const parsed = parseLooseJson(raw);
    args[name] = parsed !== undefined ? parsed : raw;
  }

  // <arg name="query">cats</arg> is also common.
  const argRe = /<arg\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/arg>/gi;
  while ((match = argRe.exec(body)) !== null) {
    const name = match[1];
    const raw = decodeXmlEntities(match[2]).trim();
    const parsed = parseLooseJson(raw);
    args[name] = parsed !== undefined ? parsed : raw;
  }

  return args;
}

function parseExplicitPayload(
  payload: string,
  options: ParseToolCallOptions
): ParsedToolCall | null {
  const trimmed = payload.trim();
  if (!trimmed) return null;

  const parsed = parseLooseJson(trimmed);
  if (parsed !== undefined) {
    const calls: ParsedToolCall[] = [];
    const explicitOptions = { ...options, allowUnknown: options.allowUnknown !== false };
    if (inspectValue(parsed, explicitOptions, true, calls)) return calls[0] ?? null;
  }

  // <invoke name="search"><parameter name="query">cats</parameter></invoke>
  const invokeRe = /<invoke\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/invoke>/i;
  const invoke = trimmed.match(invokeRe);
  if (invoke) {
    const body = invoke[2];
    const args = parseXmlParameters(body);
    // Some models put JSON directly inside <invoke>.
    const jsonBody = body.replace(/<parameter[\s\S]*?<\/parameter>/gi, '').trim();
    const extra = jsonBody ? parseLooseJson(jsonBody) : undefined;
    return finalizeCall(
      {
        name: invoke[1],
        arguments: extra !== undefined && typeof extra === 'object' ? extra : args,
      },
      options,
      true
    );
  }

  // Function syntax inside the wrapper.
  const functionRe = /^\.?([A-Za-z_][\w.-]*)\s*\(([\s\S]*)\)\s*$/;
  const functionMatch = trimmed.match(functionRe);
  if (functionMatch) {
    return finalizeCall(
      { name: functionMatch[1], arguments: functionMatch[2] },
      options,
      true
    );
  }

  // Last resort: name: "search" + args/arguments: {...}
  const nameMatch = trimmed.match(/(?:tool|name|tool_name)\s*[:=]\s*["']?([A-Za-z_][\w.-]*)/i);
  const argsMatch = trimmed.match(/(?:args|arguments|parameters|input)\s*[:=]\s*([\s\S]+)/i);
  if (nameMatch) {
    return finalizeCall(
      {
        name: nameMatch[1],
        arguments: argsMatch ? argsMatch[1] : {},
      },
      options,
      true
    );
  }

  return null;
}

function extractExplicitBlocks(
  text: string,
  options: ParseToolCallOptions,
  edits: TextEdit[],
  calls: ParsedToolCall[]
): void {
  const blockNames = ['tool_call', 'tool_calls', 'function_call', 'function_calls'];
  for (const blockName of blockNames) {
    const re = new RegExp(`<${blockName}>([\\s\\S]*?)<\\/${blockName}>`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const parsed = parseExplicitPayload(match[1], options);
      if (parsed) {
        calls.push(parsed);
        edits.push({ start: match.index, end: match.index + match[0].length });
      }
    }
  }

  // <invoke> blocks are accepted both bare and inside <function_calls>.
  const invokeRe = /<invoke\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/invoke>/gi;
  let invokeMatch: RegExpExecArray | null;
  while ((invokeMatch = invokeRe.exec(text)) !== null) {
    const parsed = finalizeCall(
      { name: invokeMatch[1], arguments: parseXmlParameters(invokeMatch[2]) },
      options,
      true
    );
    if (parsed) {
      calls.push(parsed);
      edits.push({ start: invokeMatch.index, end: invokeMatch.index + invokeMatch[0].length });
    }
  }
}

/**
 * Find `tool(...)` syntax anywhere in the text. Parentheses are balanced with
 * string/escape awareness so a query such as `"cats (domestic)"` stays one
 * argument. Only object/array/string/scalar-shaped arguments are accepted;
 * prose like `the search (which I ran)` must not become a tool call.
 */
function extractFunctionSyntax(
  text: string,
  options: ParseToolCallOptions,
  edits: TextEdit[],
  calls: ParsedToolCall[]
): void {
  const known = options.knownTools ? new Set(options.knownTools) : null;
  const nameRe = /([A-Za-z_][\w.-]*)\s*\(/g;
  let match: RegExpExecArray | null;

  while ((match = nameRe.exec(text)) !== null) {
    const name = normalizeToolName(match[1]);
    if (!name || (known && !known.has(name))) continue;

    const open = match.index + match[0].length - 1;
    let cursor = open + 1;
    while (/\s/.test(text[cursor] || '')) cursor++;
    const first = text[cursor];
    const scalarSpec = options.singleArgKeys?.[name];
    const rest = text.slice(cursor);
    // Bare scalars stay accepted only when they are the whole argument. This
    // keeps prose such as `the search (which took a while)` from turning into
    // a search call while still allowing `search(cats)`.
    const looksLikeArgs =
      first === '{' ||
      first === '[' ||
      first === '"' ||
      first === "'" ||
      /^(?:true|false|null)\s*\)/.test(rest) ||
      /^-?\d+(?:\.\d+)?\s*\)/.test(rest) ||
      (scalarSpec !== undefined && /^[A-Za-z_][\w.-]*\s*\)/.test(rest));
    if (!looksLikeArgs) continue;

    let depth = 0;
    let inString = false;
    let quote = '';
    let escaped = false;
    let end = -1;
    for (let i = open; i < text.length; i++) {
      const char = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === quote) inString = false;
        continue;
      }
      if (char === '"' || char === "'") {
        inString = true;
        quote = char;
        continue;
      }
      if (char === '(') depth++;
      else if (char === ')') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end === -1) continue;

    const parsed = finalizeCall(
      { name, arguments: text.slice(open + 1, end - 1) },
      options,
      false
    );
    if (parsed) {
      calls.push(parsed);
      edits.push({ start: match.index, end });
      nameRe.lastIndex = end;
    }
  }
}

function extractLooseJson(
  text: string,
  options: ParseToolCallOptions,
  edits: TextEdit[],
  calls: ParsedToolCall[]
): void {
  for (const span of scanJsonSpans(text)) {
    const parsedCalls: ParsedToolCall[] = [];
    if (inspectValue(span.value, options, false, parsedCalls)) {
      calls.push(...parsedCalls);
      edits.push({ start: span.start, end: span.end });
    }
  }
}

function dedupeCalls(calls: ParsedToolCall[]): ParsedToolCall[] {
  const seen = new Set<string>();
  const out: ParsedToolCall[] = [];
  for (const call of calls) {
    const key = `${call.function.name}:${call.function.arguments}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(call);
  }
  return out;
}

function tidyText(text: string): string {
  return text
    // Remove code fences that held nothing but a recovered tool call. The
    // extracted JSON/XML leaves the opening and closing fence behind.
    .replace(/```[A-Za-z0-9_-]*[ \t]*(?:\r?\n[ \t]*)*```/g, '')
    // Drop boilerplate labels left on their own line.
    .replace(/^[ \t]*(?:Action|Tool call|Tool|Call|Invoke)[ \t]*:[ \t]*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * Extract embedded tool calls from an assistant message.
 *
 * `knownTools` is important: loose JSON like `{"name":"Ariadne","version":1}`
 * must stay in the answer. Only explicitly wrapped calls may use unknown names.
 */
export function parseToolCallsInContent(
  content: unknown,
  options: ParseToolCallOptions = {}
): ParsedAssistantContent {
  const text = typeof content === 'string' ? content : '';
  if (!text.trim()) return { text: '', toolCalls: [], hadToolCalls: false };

  const calls: ParsedToolCall[] = [];
  const edits: TextEdit[] = [];

  extractExplicitBlocks(text, options, edits, calls);
  extractFunctionSyntax(text, options, edits, calls);
  extractLooseJson(text, options, edits, calls);

  const cleaned = tidyText(applyEdits(text, edits));
  const unique = dedupeCalls(calls);
  return {
    text: unique.length > 0 ? cleaned : text.trim(),
    toolCalls: unique,
    hadToolCalls: unique.length > 0,
  };
}

/** Normalize a native provider tool call into the shared shape. */
export function normalizeToolCall(
  raw: unknown,
  options: NormalizeToolCallOptions = {}
): ParsedToolCall | null {
  if (!raw || typeof raw !== 'object') return null;
  const object = raw as Record<string, unknown>;
  const fn = object.function;
  const fnObject = fn && typeof fn === 'object' ? (fn as Record<string, unknown>) : null;

  const name = normalizeToolName(
    fnObject?.name ?? object.name ?? object.tool ?? object.tool_name
  );
  if (!name || !isToolNameShape(name)) return null;

  const known = options.knownTools ? new Set(options.knownTools) : null;
  if (known && !known.has(name) && options.allowUnknown === false) return null;

  const args = fnObject?.arguments ?? object.arguments ?? object.args ?? object.parameters ?? object.input;
  const id =
    typeof object.id === 'string' && object.id.trim()
      ? object.id
      : generatedId(options.idPrefix ?? 'call');

  const parseOptions: ParseToolCallOptions = {
    knownTools: options.knownTools,
    singleArgKeys: options.singleArgKeys,
    allowUnknown: options.allowUnknown,
    idPrefix: options.idPrefix,
  };

  return {
    id,
    type: 'function',
    function: {
      name,
      arguments: argumentsToJson(name, args, parseOptions),
    },
  };
}

/** Merge native calls with calls recovered from the message text. */
export function mergeToolCalls(
  nativeCalls: unknown,
  parsedCalls: ParsedToolCall[]
): ParsedToolCall[] {
  const merged: ParsedToolCall[] = [];
  if (Array.isArray(nativeCalls)) {
    for (const raw of nativeCalls) {
      const call = normalizeToolCall(raw, { allowUnknown: true });
      if (call) merged.push(call);
    }
  }
  merged.push(...parsedCalls);
  return dedupeCalls(merged);
}

/** Build the single-argument map from agent tool schemas. */
export function singleArgMapFromTools(
  tools: Array<{ function: { name: string; parameters?: Record<string, unknown> } }>
): Record<string, string | { key: string; array?: boolean }> {
  const map: Record<string, string | { key: string; array?: boolean }> = {};
  for (const tool of tools) {
    const name = tool.function.name;
    const parameters = tool.function.parameters || {};
    const required = Array.isArray(parameters.required)
      ? (parameters.required as unknown[]).map((item) => String(item))
      : [];
    if (required.length !== 1) continue;
    const properties =
      parameters.properties && typeof parameters.properties === 'object'
        ? (parameters.properties as Record<string, unknown>)
        : {};
    const property = properties[required[0]];
    if (!property || typeof property !== 'object') continue;
    const type = (property as Record<string, unknown>).type;
    if (type === 'string') {
      map[name] = required[0];
    } else if (type === 'array') {
      map[name] = { key: required[0], array: true };
    }
  }
  return map;
}
