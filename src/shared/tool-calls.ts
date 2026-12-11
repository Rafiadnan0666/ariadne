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
  newTab: 'open_tabs',
  new_tab: 'open_tabs',
  switchTab: 'switch_tab',
  switch_tab: 'switch_tab',
  listTabs: 'list_tabs',
  list_tabs: 'list_tabs',
  list_open_tabs: 'list_tabs',
  listOpenTabs: 'list_tabs',
  readSession: 'read_session',
  read_session: 'read_session',
  readWorkspace: 'read_session',
  read_workspace: 'read_session',
  getSession: 'read_session',
  get_session: 'read_session',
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
  uploadFile: 'fileUpload',
  upload_file: 'fileUpload',
  getPageText: 'extract',
  getPageMarkdown: 'extract',
  getPageContent: 'extract',
  get_page_text: 'extract',
  get_page_markdown: 'extract',
  get_page_content: 'extract',
  readPage: 'extract',
  pageText: 'extract',
  page_text: 'extract',
  read_url: 'extract',
  readUrl: 'extract',
  read_page: 'extract',
  fetch_page: 'extract',
  fetchPage: 'extract',
  extract: 'extract',
  navigate: 'navigate',
  goTo: 'navigate',
  goto: 'navigate',
  go_to: 'navigate',
  visit: 'navigate',
  browse: 'navigate',
  openUrl: 'navigate',
  open_url: 'navigate',
  loadUrl: 'navigate',
  load_url: 'navigate',
  search: 'search',
  webSearch: 'search',
  web_search: 'search',
  searchWeb: 'search',
  search_web: 'search',
  googleSearch: 'search',
  google_search: 'search',
  research: 'research',
  deepResearch: 'research',
  deep_research: 'research',
  webResearch: 'research',
  web_research: 'research',
  appendPaperSection: 'append_paper_section',
  append_paper_section: 'append_paper_section',
  readPaper: 'read_paper',
  read_paper: 'read_paper',
  exportDocument: 'export_document',
  export_document: 'export_document',
  exportPaper: 'export_document',
  export_paper: 'export_document',
  retrieve: 'retrieve',
  rag: 'retrieve',
  screenshot: 'screenshot',
  takeScreenshot: 'screenshot',
  take_screenshot: 'screenshot',
  captureScreenshot: 'screenshot',
  find: 'find',
  findText: 'find',
  find_text: 'find',
  click: 'click',
  clickElement: 'click',
  click_element: 'click',
  tap: 'click',
  type: 'type',
  typeText: 'type',
  type_text: 'type',
  input: 'type',
  inputText: 'type',
  input_text: 'type',
  fill: 'type',
  fillInput: 'type',
  fill_input: 'type',
  select: 'select',
  selectOption: 'select',
  select_option: 'select',
  check: 'check',
  uncheck: 'uncheck',
  submit: 'submit',
  submitForm: 'submit',
  submit_form: 'submit',
  scroll: 'scroll',
  scrollPage: 'scroll',
  scroll_page: 'scroll',
  wait: 'wait',
  waitFor: 'wait',
  wait_for: 'wait',
  highlight: 'highlight',
  goBack: '',
  goForward: '',
  reload: '',
  closeTab: '',
};

const TOOL_ALIASES_LOWER = new Map(
  Object.entries(TOOL_ALIASES).map(([alias, name]) => [alias.toLowerCase(), name])
);

/** Aliases and namespaces such as `functions.search` are common in model text. */
function baseToolName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed.includes('.')) return trimmed;
  const segments = trimmed.split('.').filter(Boolean);
  return segments.length > 0 ? segments[segments.length - 1] : trimmed;
}

let callSequence = 0;

/** Map common camelCase / legacy tool names onto the real agent tool names. */
export function normalizeToolName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const name = baseToolName(raw);
  if (!name) return '';

  // Preserve the canonical spelling from the alias table.
  const direct = TOOL_ALIASES[name];
  if (direct !== undefined) return direct;

  // Models are not consistent about case: Search, WEB_SEARCH, Open_Tabs.
  const lower = name.toLowerCase();
  const aliased = TOOL_ALIASES_LOWER.get(lower);
  if (aliased !== undefined) return aliased;

  return name;
}

export function isToolNameShape(name: string): boolean {
  return /^[A-Za-z_][\w.-]*$/.test(name);
}

function generatedId(prefix = 'call'): string {
  callSequence += 1;
  return `${prefix}_${Date.now().toString(36)}_${callSequence.toString(36)}`;
}

/**
 * Scalar fallbacks for tools whose schema does not have exactly one required
 * property (click has selector/text, scroll has no required args, and so on).
 * They let `click("Submit")`, `scroll("bottom")` and `find("pricing")` work
 * when a text-protocol model omits the parameter name.
 */
const SCALAR_ARG_FALLBACKS: Record<string, string | { key: string; array?: boolean }> = {
  navigate: 'url',
  search: 'query',
  research: 'query',
  retrieve: 'query',
  open_tabs: { key: 'urls', array: true },
  switch_tab: 'tabId',
  read_paper: 'paperId',
  click: 'text',
  find: 'text',
  highlight: 'selector',
  extract: 'selector',
  screenshot: 'selector',
  scroll: 'direction',
  wait: 'condition',
  update_summary: 'append',
  add_source: 'title',
  write_paper: 'title',
  request_user_action: 'reason',
}

function singleArgKey(
  name: string,
  options: ParseToolCallOptions
): string | { key: string; array?: boolean } | undefined {
  return options.singleArgKeys?.[name] ?? SCALAR_ARG_FALLBACKS[name]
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
  const trimmed = stripCodeFence(raw).trim();
  if (!trimmed) return undefined;
  const strict = safeParseJson(trimmed);
  if (strict !== undefined) return strict;
  const repaired = repairLooseJson(trimmed);
  const loose = safeParseJson(repaired);
  if (loose !== undefined) return loose;
  return undefined;
}

/** Remove one layer of Markdown fences around an otherwise plain payload. */
function stripCodeFence(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('```')) return raw;
  const withoutOpen = trimmed.replace(/^```[A-Za-z0-9_-]*[ \t]*\r?\n?/, '');
  const withoutClose = withoutOpen.replace(/\r?\n?[ \t]*```[ \t]*$/, '');
  return withoutClose;
}

/**
 * Parse Python-style keyword arguments used by many local models:
 * `query="cats", engine='google', limit=5`.
 */
function parseKwargs(raw: string): Record<string, unknown> | undefined {
  const text = stripCodeFence(raw).trim();
  if (!/^[A-Za-z_$][\w$]*\s*=/.test(text)) return undefined;

  const out: Record<string, unknown> = {};
  let i = 0;

  const skipSeparators = (): void => {
    while (i < text.length && /[\s,;]/.test(text[i])) i++;
  };

  const readKey = (): string | null => {
    const match = /^[A-Za-z_$][\w$]*/.exec(text.slice(i));
    if (!match) return null;
    i += match[0].length;
    return match[0];
  };

  const readQuoted = (): string => {
    const quote = text[i];
    i++;
    let value = '';
    let escaped = false;
    while (i < text.length) {
      const char = text[i];
      i++;
      if (escaped) {
        switch (char) {
          case 'n':
            value += '\n';
            break;
          case 'r':
            value += '\r';
            break;
          case 't':
            value += '\t';
            break;
          default:
            value += char;
        }
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === quote) return value;
      value += char;
    }
    return value;
  };

  const readValue = (): unknown => {
    while (i < text.length && /[ \t\r\n]/.test(text[i])) i++;
    if (text[i] === '"' || text[i] === "'") return readQuoted();
    if (text[i] === '{' || text[i] === '[') {
      const start = i;
      let depth = 0;
      let quote = '';
      let escaped = false;
      for (; i < text.length; i++) {
        const char = text[i];
        if (quote) {
          if (escaped) escaped = false;
          else if (char === '\\') escaped = true;
          else if (char === quote) quote = '';
          continue;
        }
        if (char === '"' || char === "'") {
          quote = char;
          continue;
        }
        if (char === '{' || char === '[') depth++;
        else if (char === '}' || char === ']') {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
      }
      return parseLooseJson(text.slice(start, i));
    }

    const start = i;
    while (i < text.length && text[i] !== ',' && text[i] !== ';') i++;
    const token = text.slice(start, i).trim();
    if (/^(?:true|false)$/i.test(token)) return token.toLowerCase() === 'true';
    if (/^null$/i.test(token)) return null;
    if (/^-?\d+(?:\.\d+)?$/.test(token)) return Number(token);
    return token;
  };

  while (i < text.length) {
    skipSeparators();
    if (i >= text.length) break;
    const key = readKey();
    if (!key) break;
    while (i < text.length && /[ \t\r\n]/.test(text[i])) i++;
    if (text[i] !== '=') break;
    i++;
    if (text[i] === '=') break;
    out[key] = readValue();
  }

  return Object.keys(out).length > 0 ? out : undefined;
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
    const parsed = parseLooseJson(trimmed) ?? parseKwargs(trimmed);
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

const CALL_META_KEYS = new Set([
  'id',
  'type',
  'tool',
  'tool_name',
  'toolName',
  'name',
  'action',
  'function',
  'arguments',
  'args',
  'parameters',
  'params',
  'input',
  'payload',
  'action_input',
  'actionInput',
  'tool_input',
  'toolInput',
  'thought',
  'reasoning',
]);

function collectLooseArguments(object: Record<string, unknown>): Record<string, unknown> | undefined {
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(object)) {
    if (CALL_META_KEYS.has(key)) continue;
    if (value === undefined) continue;
    extra[key] = value;
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

function toolNameFrom(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return normalizeToolName(value);
  }
  return '';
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

  // { "function": "search", "parameters": {...} }
  const name = toolNameFrom(
    object.tool,
    object.tool_name,
    object.toolName,
    object.name,
    object.action,
    typeof fn === 'string' ? fn : undefined
  );
  if (!name) return null;

  // Accept all common argument containers, including ReAct's action_input and
  // top-level parameters: {"tool":"search","query":"cats"}.
  let args =
    object.arguments ??
    object.args ??
    object.parameters ??
    object.params ??
    object.input ??
    object.payload ??
    object.action_input ??
    object.actionInput ??
    object.tool_input ??
    object.toolInput;
  if (args === undefined) args = collectLooseArguments(object);

  return finalizeCall({ id: object.id, name, arguments: args }, options, explicit);
}

function finalizeCall(
  call: MutableCall,
  options: ParseToolCallOptions,
  explicit: boolean
): ParsedToolCall | null {
  const name = normalizeToolName(call.name);
  if (!name || !isToolNameShape(name)) return null;

  // Tool names are case-sensitive in the schema, but models write Search,
  // OPEN_TABS and functions.extract. Resolve to the canonical spelling.
  let canonical = name;
  if (options.knownTools) {
    const known = new Map<string, string>();
    for (const tool of options.knownTools) {
      known.set(String(tool).toLowerCase(), String(tool));
    }
    const resolved = known.get(name.toLowerCase());
    if (resolved) {
      canonical = resolved;
    } else if (!(explicit && options.allowUnknown !== false)) {
      return null;
    }
  }

  return {
    id: typeof call.id === 'string' && call.id.trim() ? call.id : generatedId(options.idPrefix),
    type: 'function',
    function: { name: canonical, arguments: argumentsToJson(canonical, call.arguments, options) },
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
  const trimmed = stripCodeFence(payload).trim();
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

  // ReAct-style body: Action: search / Action Input: {...}
  const actionMatch = trimmed.match(
    /^(?:Action|Tool|Tool Call|Invoke)\s*[:\-]\s*([A-Za-z_][\w.-]*)\s*$/im
  );
  if (actionMatch) {
    const inputMatch = trimmed.match(
      /^(?:Action\s*Input|Action_Input|Tool\s*Input|Input|Arguments|Args|Parameters)\s*[:\-]\s*([\s\S]*)$/im
    );
    return finalizeCall(
      { name: actionMatch[1], arguments: inputMatch ? inputMatch[1] : {} },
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
    const re = new RegExp(
      `<${blockName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${blockName}>`,
      'gi'
    );
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const parsed = parseExplicitPayload(match[1], options);
      if (parsed) {
        calls.push(parsed);
        edits.push({ start: match.index, end: match.index + match[0].length });
      }
    }
  }

  // <function=search>...</function> and <function name="search">...</function>
  const functionTagRe =
    /<function(?:\s*=\s*["']?([A-Za-z_][\w.-]*)["']?|\s+name\s*=\s*["']([A-Za-z_][\w.-]*)["'])\s*>([\s\S]*?)<\/function>/gi;
  let functionTag: RegExpExecArray | null;
  while ((functionTag = functionTagRe.exec(text)) !== null) {
    const name = functionTag[1] || functionTag[2];
    const body = stripCodeFence(functionTag[3]).trim();
    const parsedBody = parseLooseJson(body);
    const xmlArgs = parseXmlParameters(body);
    const args =
      parsedBody !== undefined && typeof parsedBody === 'object'
        ? parsedBody
        : Object.keys(xmlArgs).length > 0
          ? xmlArgs
          : body;
    const parsed = finalizeCall({ name, arguments: args }, options, true);
    if (parsed) {
      calls.push(parsed);
      edits.push({ start: functionTag.index, end: functionTag.index + functionTag[0].length });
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
  const known = options.knownTools
    ? new Map([...options.knownTools].map((tool) => [String(tool).toLowerCase(), String(tool)]))
    : null;
  const nameRe = /([A-Za-z_][\w.-]*)\s*\(/g;
  let match: RegExpExecArray | null;

  while ((match = nameRe.exec(text)) !== null) {
    const name = normalizeToolName(match[1]);
    if (!name || (known && !known.has(name.toLowerCase()))) continue;

    const open = match.index + match[0].length - 1;
    let cursor = open + 1;
    while (/\s/.test(text[cursor] || '')) cursor++;
    const first = text[cursor];
    const scalarSpec = singleArgKey(name, options);
    const rest = text.slice(cursor);
    // A zero-argument call must stand alone on its line. This still recovers
    // `list_tabs()` as a real call but leaves prose such as "I used
    // list_tabs() to see the tabs." intact.
    if (first === ')') {
      const lineStart = Math.max(text.lastIndexOf('\n', match.index), text.lastIndexOf('\r', match.index)) + 1;
      const before = text.slice(lineStart, match.index);
      const lineEnd = text.indexOf('\n', cursor);
      const after = text.slice(cursor + 1, lineEnd === -1 ? text.length : lineEnd);
      const standalone = /^[ \t]*(?:[-*]|\d+[.)])?[ \t]*$/.test(before) && /^[ \t\r]*$/.test(after);
      if (!standalone) continue;
    }
    // Bare scalars stay accepted only when they are the whole argument. This
    // keeps prose such as `the search (which took a while)` from turning into
    // a search call while still allowing `search(cats)`.
    const looksLikeArgs =
      // Zero-argument calls are valid: list_tabs(), read_session(), extract().
      first === ')' ||
      first === '{' ||
      first === '[' ||
      first === '"' ||
      first === "'" ||
      /^(?:true|false|null)\s*\)/.test(rest) ||
      /^-?\d+(?:\.\d+)?\s*\)/.test(rest) ||
      // Python kwargs: search(query="cats")
      /^[A-Za-z_$][\w$]*\s*=/.test(rest) ||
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

/**
 * ReAct-style calls emitted by many local models:
 *
 *   Thought: I should search.
 *   Action: search
 *   Action Input: {"query": "cats"}
 *
 * Also handles a bare `search: {...}` line. These formats used to fall through
 * to the final answer, which made the agent stop after showing a tool call.
 */
function extractReactCalls(
  text: string,
  options: ParseToolCallOptions,
  edits: TextEdit[],
  calls: ParsedToolCall[]
): void {
  const known = options.knownTools
    ? new Map([...options.knownTools].map((tool) => [String(tool).toLowerCase(), String(tool)]))
    : null;

  const actionRe = /^[ \t]*(?:Action|Tool|Tool Call|ToolCall|Invoke)\s*(?:[:\-]|=>)\s*([A-Za-z_][\w.-]*)[ \t]*$/gim;
  let match: RegExpExecArray | null;
  const handled: TextEdit[] = [];

  while ((match = actionRe.exec(text)) !== null) {
    const name = normalizeToolName(match[1]);
    if (!name) continue;
    if (known && !known.has(name.toLowerCase()) && options.allowUnknown === false) continue;

    const actionEnd = match.index + match[0].length;
    const remaining = text.slice(actionEnd);
    const inputRe =
      /^[\s]*(?:Action[ \t]*Input|Action_Input|Tool[ \t]*Input|Input|Arguments|Args|Parameters)\s*[:\-]\s*([\s\S]*?)(?=\r?\n[ \t]*(?:Action|Observation|Thought|Final Answer|Tool|Call|Invoke)\s*(?:[:\-]|=>)|\s*$)/i;
    const input = remaining.match(inputRe);

    const parsed = finalizeCall(
      { name, arguments: input ? input[1] : {} },
      options,
      true
    );
    if (!parsed) continue;

    calls.push(parsed);
    if (input) {
      const inputStart = actionEnd + (input.index ?? 0);
      edits.push({ start: match.index, end: inputStart + input[0].length });
      handled.push({ start: match.index, end: inputStart + input[0].length });
    } else {
      edits.push({ start: match.index, end: actionEnd });
      handled.push({ start: match.index, end: actionEnd });
    }
  }

  // `search: {"query":"cats"}` or `list_tabs = {}`.
  const colonRe =
    /^[ \t]*([A-Za-z_][\w.-]*)\s*[:=]\s*(\{.*\}|\[.*\]|"[^"\r\n]*"|'[^'\r\n]*')[ \t]*$/gim;
  while ((match = colonRe.exec(text)) !== null) {
    const name = normalizeToolName(match[1]);
    if (!name) continue;
    if (known && !known.has(name.toLowerCase())) continue;
    if (handled.some((edit) => match!.index >= edit.start && match!.index < edit.end)) continue;
    const parsed = finalizeCall({ name, arguments: match[2] }, options, false);
    if (!parsed) continue;
    calls.push(parsed);
    edits.push({ start: match.index, end: match.index + match[0].length });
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
    // Chat-template tokens that some local models prepend to calls.
    .replace(/<\|(?:tool_call|tool_calls|function_call|python_tag|endoftext|im_end|eot_id|start_header_id|end_header_id)\|>/gi, '')
    .replace(/<\/?(?:tool_call|tool_calls|function_call|function_calls|invoke|function(?:\s*=[^>]*)?)(?:\s[^>]*)?>/gi, '')
    // Drop boilerplate labels left on their own line.
    .replace(/^[ \t]*(?:Action|Tool call|Tool|Call|Invoke)[ \t]*:[ \t]*$/gim, '')
    .replace(/^[ \t]*(?:Action[ \t]*Input|Tool[ \t]*Input)[ \t]*:[ \t]*$/gim, '')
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
  extractReactCalls(text, options, edits, calls);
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

/**
 * Detect an assistant turn that is clearly a tool call but that the recovery
 * parser could not turn into one. The agent loop uses this to ask the model
 * for a valid call instead of displaying the call as its final answer.
 */
export function looksLikeUnparsedToolCall(
  content: unknown,
  knownTools?: Iterable<string>
): boolean {
  const text = typeof content === 'string' ? content.trim() : '';
  if (!text) return false;

  if (/<\/?(?:tool_call|tool_calls|function_call|function_calls|invoke|function)\b/i.test(text)) return true;
  if (/<\|(?:tool_call|tool_calls|function_call|python_tag)\|>/i.test(text)) return true;
  if (/^[ \t]*(?:Action|Tool|Tool Call|Invoke)\s*(?:[:\-]|=>)\s*[A-Za-z_][\w.-]*[ \t]*$/im.test(text)) return true;
  if (/^[ \t]*(?:Action[ \t]*Input|Tool[ \t]*Input|Arguments|Args)\s*[:\-]/im.test(text)) return true;

  const known = knownTools
    ? new Map([...knownTools].map((tool) => [String(tool).toLowerCase(), String(tool)]))
    : null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 3) return false;

  for (const line of lines) {
    const call = line.match(/^(?:[A-Za-z_][\w.-]*\.)?([A-Za-z_][\w.-]*)\s*\(([\s\S]*)\)\s*$/);
    if (call) {
      const name = normalizeToolName(call[1]);
      if (name && (!known || known.has(name.toLowerCase()))) return true;
    }
    if (/^\{\s*["'](?:tool|tool_name|toolName|name|action)["']\s*:/i.test(line)) return true;
  }
  return false;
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

  const name = toolNameFrom(
    fnObject?.name,
    object.name,
    object.tool,
    object.tool_name,
    typeof object.function === 'string' ? object.function : undefined
  );
  if (!name || !isToolNameShape(name)) return null;

  let canonical = name;
  if (options.knownTools) {
    const known = new Map<string, string>();
    for (const tool of options.knownTools) known.set(String(tool).toLowerCase(), String(tool));
    const resolved = known.get(name.toLowerCase());
    if (resolved) {
      canonical = resolved;
    } else if (options.allowUnknown === false) {
      return null;
    }
  }

  const args =
    fnObject?.arguments ??
    object.arguments ??
    object.args ??
    object.parameters ??
    object.params ??
    object.input ??
    object.action_input ??
    object.actionInput;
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
      name: canonical,
      arguments: argumentsToJson(canonical, args, parseOptions),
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
