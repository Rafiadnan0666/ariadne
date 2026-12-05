import { webContents } from 'electron'
import { log } from './safe-logger'

/**
 * Translation is performed in the main process so the same pipeline works for
 * selected text, whole pages and detached windows. Google's public gtx
 * endpoint is used because it does not require an account or an API key; all
 * requests are explicit user actions and are never made in the background.
 */
const TRANSLATE_ENDPOINT = 'https://translate.googleapis.com/translate_a/single'
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'

export interface TranslationResult {
  text: string
  detectedSource: string
  target: string
}

export interface PageTranslationResult {
  translated: number
  skipped: number
  target: string
}

interface TranslateResponse {
  text: string
  detectedSource: string
}

function splitForApi(text: string, maxChars = 4200): string[] {
  if (text.length <= maxChars) return [text]
  const chunks: string[] = []
  let current = ''
  const pieces = text.split(/(?<=[.!?。！？\n])\s*/)
  for (const piece of pieces) {
    if (!piece) continue
    if (piece.length > maxChars) {
      if (current) {
        chunks.push(current)
        current = ''
      }
      for (let index = 0; index < piece.length; index += maxChars) {
        chunks.push(piece.slice(index, index + maxChars))
      }
      continue
    }
    if ((current + piece).length > maxChars) {
      chunks.push(current)
      current = piece
    } else {
      current += piece
    }
  }
  if (current) chunks.push(current)
  return chunks.length ? chunks : [text]
}

async function requestTranslation(text: string, target: string): Promise<TranslateResponse> {
  const url = `${TRANSLATE_ENDPOINT}?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(text)}`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json,text/plain,*/*',
      },
    })
    if (!response.ok) {
      throw new Error(`Translation service returned ${response.status}`)
    }
    const data = (await response.json()) as unknown
    const segments = Array.isArray(data) ? (data[0] as unknown) : null
    if (!Array.isArray(segments)) throw new Error('Translation service returned an unexpected response.')
    const translated = segments
      .map((segment) => (Array.isArray(segment) && typeof segment[0] === 'string' ? segment[0] : ''))
      .join('')
    const detectedSource =
      Array.isArray(data) && typeof data[2] === 'string' ? data[2] : 'auto'
    return { text: translated, detectedSource }
  } finally {
    clearTimeout(timer)
  }
}

/** Translate a piece of text. Long input is split into safe request sizes. */
export async function translateText(
  text: string,
  target = 'en',
  source = 'auto'
): Promise<TranslationResult> {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n')
  if (!normalized.trim()) return { text: '', detectedSource: source, target }
  const targetCode = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(target) ? target : 'en'
  const chunks = splitForApi(normalized)
  const results: TranslateResponse[] = []
  for (const chunk of chunks) {
    results.push(await requestTranslation(chunk, targetCode))
  }
  return {
    text: results.map((result) => result.text).join(''),
    detectedSource: results[0]?.detectedSource || source,
    target: targetCode,
  }
}

function chunkTexts(texts: string[], maxChars = 3600, maxItems = 12): string[][] {
  const batches: string[][] = []
  let batch: string[] = []
  let size = 0
  for (const text of texts) {
    if (batch.length > 0 && (size + text.length > maxChars || batch.length >= maxItems)) {
      batches.push(batch)
      batch = []
      size = 0
    }
    batch.push(text)
    size += text.length
  }
  if (batch.length) batches.push(batch)
  return batches
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

function parseMarkedResponse(raw: string, count: number): string[] | null {
  const parts = raw.split(/\[\[\s*(\d+)\s*\]\]/)
  const found = new Map<number, string>()
  for (let index = 1; index < parts.length; index += 2) {
    const marker = Number(parts[index])
    const value = parts[index + 1]
    if (Number.isFinite(marker) && typeof value === 'string') {
      found.set(marker, value.replace(/^\s*\n/, '').trim())
    }
  }
  if (found.size !== count) return null
  const ordered: string[] = []
  for (let index = 0; index < count; index += 1) {
    const value = found.get(index)
    if (typeof value !== 'string') return null
    ordered.push(value)
  }
  return ordered
}

async function translateBatch(texts: string[], target: string): Promise<string[]> {
  if (texts.length === 1) {
    return [(await requestTranslation(texts[0], target)).text]
  }
  const payload = texts.map((text, index) => `[[${index}]]\n${text}`).join('\n')
  try {
    const raw = await requestTranslation(payload, target)
    const parsed = parseMarkedResponse(raw.text, texts.length)
    if (parsed) return parsed
    log.warn('[Translate] Batch markers were not preserved; falling back to individual requests')
  } catch (error) {
    log.warn('[Translate] Batch translation failed; falling back to individual requests:', error)
  }
  return mapLimit(texts, 3, async (text) => (await requestTranslation(text, target)).text)
}

const COLLECT_SCRIPT = `(() => {
  if (!document.body) return { count: 0, already: false };
  const previous = window.__ariadneTranslation;
  if (previous && Array.isArray(previous.nodes) && previous.nodes.length > 0) {
    return { count: previous.nodes.length, already: true };
  }
  const skipTags = new Set(['SCRIPT','STYLE','NOSCRIPT','TEXTAREA','INPUT','SELECT','OPTION','CODE','PRE','KBD','SAMP','SVG','CANVAS','IFRAME','VIDEO','AUDIO','MATH','TEMPLATE']);
  const skipSelector = '[contenteditable="true"],[translate="no"],.notranslate,[data-ariadne-translate="off"]';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (skipTags.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest(skipSelector)) return NodeFilter.FILTER_REJECT;
      const value = node.nodeValue || '';
      const trimmed = value.trim();
      if (trimmed.length < 2 || trimmed.length > 2000) return NodeFilter.FILTER_REJECT;
      if (!/\\p{L}/u.test(trimmed)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const nodes = [];
  const texts = [];
  let node = walker.nextNode();
  while (node && nodes.length < 500) {
    const value = node.nodeValue || '';
    const trimmed = value.trim();
    nodes.push({ node, original: value, leading: value.match(/^\\s*/)[0] || '', trailing: value.match(/\\s*$/)[0] || '' });
    texts.push(trimmed);
    node = walker.nextNode();
  }
  window.__ariadneTranslation = { nodes, target: null };
  return { count: nodes.length, already: false };
})()`

function applyTranslationScript(translated: string[], target: string): string {
  return `(() => {
    const state = window.__ariadneTranslation;
    if (!state || !Array.isArray(state.nodes)) return 0;
    const values = ${JSON.stringify(translated)};
    let applied = 0;
    state.nodes.forEach((entry, index) => {
      const value = values[index];
      if (typeof value !== 'string' || !value.trim()) return;
      try {
        entry.node.nodeValue = entry.leading + value + entry.trailing;
        applied += 1;
      } catch {}
    });
    state.target = ${JSON.stringify(target)};
    document.documentElement.setAttribute('data-ariadne-translated', ${JSON.stringify(target)});
    return applied;
  })()`
}

const RESTORE_SCRIPT = `(() => {
  const state = window.__ariadneTranslation;
  if (!state || !Array.isArray(state.nodes)) return 0;
  let restored = 0;
  state.nodes.forEach((entry) => {
    try {
      entry.node.nodeValue = entry.original;
      restored += 1;
    } catch {}
  });
  window.__ariadneTranslation = null;
  document.documentElement.removeAttribute('data-ariadne-translated');
  return restored;
})()`

export async function translatePage(
  contents: Electron.WebContents,
  target: string,
  onProgress?: (done: number, total: number) => void
): Promise<PageTranslationResult> {
  const targetCode = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(target) ? target : 'en'
  let collected = (await contents.executeJavaScript(COLLECT_SCRIPT, true)) as {
    count?: number
    already?: boolean
  }
  if (collected.already) {
    const currentTarget = (await contents.executeJavaScript(
      'window.__ariadneTranslation?.target || null',
      true
    )) as string | null
    if (currentTarget === targetCode) {
      return { translated: collected.count || 0, skipped: 0, target: targetCode }
    }
    await contents.executeJavaScript(RESTORE_SCRIPT, true)
    collected = (await contents.executeJavaScript(COLLECT_SCRIPT, true)) as {
      count?: number
      already?: boolean
    }
  }
  const texts = (await contents.executeJavaScript(
    `(() => {
      const state = window.__ariadneTranslation;
      return state && Array.isArray(state.nodes)
        ? state.nodes.map((entry) => (entry.original || '').trim())
        : [];
    })()`,
    true
  )) as string[]
  if (!Array.isArray(texts) || texts.length === 0) return { translated: 0, skipped: 0, target: targetCode }

  // Repeated strings (navigation labels, "Read more", etc.) only need one
  // request. Keep an index map so the original node order is restored.
  const unique: string[] = []
  const seen = new Map<string, number>()
  const indexes: number[] = []
  for (const text of texts) {
    const key = text.toLowerCase()
    const existing = seen.get(key)
    if (existing !== undefined) {
      indexes.push(existing)
      continue
    }
    const index = unique.length
    seen.set(key, index)
    unique.push(text)
    indexes.push(index)
  }

  const batches = chunkTexts(unique)
  const translatedUnique: string[] = []
  let done = 0
  for (const batch of batches) {
    const values = await translateBatch(batch, targetCode)
    translatedUnique.push(...values)
    done += batch.length
    onProgress?.(done, unique.length)
  }
  const translated = indexes.map((index) => translatedUnique[index] ?? '')
  const applied = (await contents.executeJavaScript(applyTranslationScript(translated, targetCode), true)) as number
  return {
    translated: typeof applied === 'number' ? applied : 0,
    skipped: Math.max(0, texts.length - (typeof applied === 'number' ? applied : 0)),
    target: targetCode,
  }
}

export async function restorePage(contents: Electron.WebContents): Promise<number> {
  const restored = (await contents.executeJavaScript(RESTORE_SCRIPT, true)) as number
  return typeof restored === 'number' ? restored : 0
}

export function translateTab(tabWebContentsId: number): Electron.WebContents | null {
  const contents = webContents.fromId(tabWebContentsId)
  if (!contents || contents.isDestroyed()) return null
  return contents
}

export const TRANSLATE_LANGUAGES: Array<{ code: string; name: string }> = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'it', name: 'Italian' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'nl', name: 'Dutch' },
  { code: 'id', name: 'Indonesian' },
  { code: 'ms', name: 'Malay' },
  { code: 'tr', name: 'Turkish' },
  { code: 'ru', name: 'Russian' },
  { code: 'uk', name: 'Ukrainian' },
  { code: 'ar', name: 'Arabic' },
  { code: 'hi', name: 'Hindi' },
  { code: 'bn', name: 'Bengali' },
  { code: 'th', name: 'Thai' },
  { code: 'vi', name: 'Vietnamese' },
  { code: 'zh-CN', name: 'Chinese (Simplified)' },
  { code: 'zh-TW', name: 'Chinese (Traditional)' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'pl', name: 'Polish' },
  { code: 'sv', name: 'Swedish' },
  { code: 'da', name: 'Danish' },
  { code: 'fi', name: 'Finnish' },
  { code: 'no', name: 'Norwegian' },
  { code: 'cs', name: 'Czech' },
  { code: 'ro', name: 'Romanian' },
  { code: 'hu', name: 'Hungarian' },
  { code: 'el', name: 'Greek' },
  { code: 'he', name: 'Hebrew' },
  { code: 'fa', name: 'Persian' },
  { code: 'ur', name: 'Urdu' },
  { code: 'fil', name: 'Filipino' },
]
