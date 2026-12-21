import { aiSystem } from '../ai'
import { designStore } from '../design/store'
import { docsStore } from '../docs/store'
import type { SessionLinkOptions } from '../../shared/sessions'
import {
  DesignDocument,
  DesignNode,
  DesignOperation,
  activeDesignPage,
  breakdownToNodes,
  buildDesignTemplate,
  extractJsonValue,
  htmlToDesign,
} from '../../shared/design'
import {
  DocBlock,
  DocDocument,
  DocOperation,
  createDocBlock,
  docBlockToMarkdown,
  docDocumentToMarkdown,
  htmlToPlainText,
  markdownToDocBlocks,
} from '../../shared/docs'

const STUDIO_SLOT_ORDER = ['fastBrowsing', 'research', 'coding', 'reasoning', 'verification'] as const

function modelForStudio(): string | null {
  const registry = aiSystem.getRegistry()
  const modelsById = new Map(registry.getAllModels().map((model) => [model.id, model]))
  const slots = registry.getAllModelSlots()
  const slotIds = Array.from(
    new Set(
      STUDIO_SLOT_ORDER.map((slot) => slots[slot]).filter((id): id is string => Boolean(id))
    )
  )

  // Prefer an explicitly assigned slot that can call tools and see images.
  for (const id of slotIds) {
    const model = modelsById.get(id)
    if (model?.capabilities?.supportsTools === true && model.capabilities?.supportsVision === true) return id
  }
  const bestVisionTools = registry.pickBestModel({ requireTools: true, requireVision: true })
  if (bestVisionTools) return bestVisionTools.id
  // Otherwise any tools-capable slot, then the strongest tools model overall.
  for (const id of slotIds) {
    if (modelsById.get(id)?.capabilities?.supportsTools === true) return id
  }
  const bestTools = registry.pickBestModel({ requireTools: true })
  if (bestTools) return bestTools.id
  return slotIds[0] || registry.pickBestModel()?.id || registry.getAllModels()[0]?.id || null
}

function modelSupportsVision(modelId: string): boolean {
  const registry = aiSystem.getRegistry()
  return registry.getAllModels().find((model) => model.id === modelId)?.capabilities?.supportsVision === true
}

function visionModelForStudio() {
  const registry = aiSystem.getRegistry()
  return (
    registry.pickBestModel({ requireTools: true, requireVision: true }) ||
    registry.pickBestModel({ requireVision: true })
  )
}

function cleanReferenceImages(input: unknown): string[] {
  return (Array.isArray(input) ? input : [])
    .filter((value): value is string => typeof value === 'string' && /^(data:image\/|https?:\/\/)/i.test(value))
    .slice(0, 3)
}

function extractHtml(content: string): string {
  const text = String(content || '')
  const fenced = text.match(/```(?:html)?\s*([\s\S]*?)```/i)
  if (fenced?.[1]) return fenced[1].trim()
  const first = text.indexOf('<')
  const last = text.lastIndexOf('>')
  if (first !== -1 && last > first) return text.slice(first, last + 1)
  return text.trim()
}

function extractMarkdown(content: string): string {
  const text = String(content || '')
  const fenced = text.match(/```(?:markdown|md)?\s*([\s\S]*?)```/i)
  return (fenced?.[1] || text).trim()
}

const DESIGN_SYSTEM = `You are the design engine inside Ariadne Studio, a Figma-like canvas.
Return ONE complete, self-contained HTML document for the requested screen.
Rules:
- Inline CSS only. No <script>, no external CSS, fonts or images.
- Use semantic sections with clear backgrounds, generous spacing and modern typography.
- Design at 1440px width (or 390px for a phone screen). The visible composition should be 900-1100px tall.
- Use real, specific copy, not lorem ipsum or placeholders.
- Build the visual hierarchy with headings, body copy, cards, buttons, badges and navigation.
- Prefer border-radius, subtle 1px borders, soft shadows and a deliberate 2-3 colour palette.
- No <html>/<body> requirement: a fragment is fine, but valid HTML is best.
Return HTML only.`

const DOCS_SYSTEM = `You are the document engine inside Ariadne Documents, a Word-compatible editor.
Write the requested document in Markdown. Use # / ## / ### headings, paragraphs, bullet lists, numbered lists, > quotes and pipe tables where useful. Write finished, specific prose with real structure — never a plan or an outline of what you would write. Do not wrap the entire answer in a code fence.`

interface GeneratedDesignContent {
  nodes: Array<Partial<DesignNode>>
  width: number
  height: number
  background: string
  engine: 'ai' | 'local'
  note?: string
}

/** Produce editable design nodes without materializing a store document. */
async function generateDesignContent(
  prompt: string,
  options: { width?: number; height?: number; title?: string; referenceImages?: string[] } = {}
): Promise<GeneratedDesignContent> {
  const cleanPrompt = String(prompt || '').trim() || 'A modern product landing page'
  const modelId = modelForStudio()
  if (modelId) {
    try {
      const references = cleanReferenceImages(options.referenceImages)
      const textPrompt = `${cleanPrompt}\n\nCanvas width: ${options.width || 1440}px. ${
        options.width && options.width < 600 ? 'This is a mobile screen.' : 'Use a desktop composition.'
      } Include a complete navigation, hero and at least two content sections.${
        references.length > 0 ? '\nReference images are attached — borrow their palette, mood and composition.' : ''
      }`
      const userContent =
        references.length > 0 && modelSupportsVision(modelId)
          ? [
              { type: 'text' as const, text: textPrompt },
              ...references.map((url) => ({ type: 'image_url' as const, image_url: { url, detail: 'low' as const } })),
            ]
          : [{ type: 'text' as const, text: textPrompt }]
      const response = await aiSystem.getRegistry().chatCompletion({
        model: modelId,
        messages: [
          { role: 'system', content: DESIGN_SYSTEM },
          { role: 'user', content: userContent as never },
        ],
        temperature: 0.75,
        maxTokens: 5000,
        metadata: { slot: 'fastBrowsing', userInitiated: true },
      })
      const html = extractHtml(String(response.choices[0]?.message?.content || ''))
      if (html.length > 80 && /[<][a-z]/i.test(html)) {
        const converted = htmlToDesign(html, {
          width: options.width,
          height: options.height,
          title: options.title || cleanPrompt.slice(0, 70),
        })
        return {
          nodes: converted.document.pages[0]?.nodes || [],
          width: converted.document.width,
          height: converted.document.height,
          background: converted.document.pages[0]?.background || '#101116',
          engine: 'ai',
        }
      }
      throw new Error('The model did not return usable HTML')
    } catch (error) {
      const built = buildDesignTemplate(cleanPrompt, { width: options.width, height: options.height })
      return {
        nodes: built.nodes,
        width: built.width,
        height: built.height,
        background: '#0b0d12',
        engine: 'local',
        note: `The model could not design this time, so the local layout engine built the canvas. ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
  const built = buildDesignTemplate(cleanPrompt, { width: options.width, height: options.height })
  return {
    nodes: built.nodes,
    width: built.width,
    height: built.height,
    background: '#0b0d12',
    engine: 'local',
    note: 'No AI model is configured, so Ariadne used its local design engine. Add a provider in Settings → AI for generated layouts.',
  }
}

export async function generateDesign(
  prompt: string,
  options: {
    width?: number
    height?: number
    title?: string
    referenceImages?: string[]
  } & SessionLinkOptions = {}
): Promise<{ document: DesignDocument; engine: 'ai' | 'local'; note?: string }> {
  const cleanPrompt = String(prompt || '').trim() || 'A modern product landing page'
  const content = await generateDesignContent(cleanPrompt, options)
  const document = designStore.createDocument({
    title: options.title || cleanPrompt.slice(0, 70),
    width: content.width,
    height: content.height,
    nodes: content.nodes,
    background: content.background,
    source: content.engine === 'ai' ? 'ai' : 'template',
    chatSessionId: options.chatSessionId,
    researchSessionId: options.researchSessionId,
  })
  return { document, engine: content.engine, note: content.note }
}

export type DocsGenerateMode = 'new' | 'edit'

export async function generateDocument(
  prompt: string,
  options: {
    title?: string
    documentId?: string
    mode?: DocsGenerateMode
  } & SessionLinkOptions = {}
): Promise<{ document: DocDocument; engine: 'ai' | 'local'; note?: string }> {
  // "Edit this document" rewrites the open document in place — the user
  // explicitly chose the current workspace instead of a new instance.
  if (options.mode === 'edit' && options.documentId) {
    return editDocumentInPlace(options.documentId, prompt)
  }
  const cleanPrompt = String(prompt || '').trim() || 'A concise project brief'
  const title = String(options.title || cleanPrompt.split(/[.\n]/)[0] || 'Untitled document').slice(0, 120)
  const modelId = modelForStudio()
  if (modelId) {
    try {
      const response = await aiSystem.getRegistry().chatCompletion({
        model: modelId,
        messages: [
          { role: 'system', content: DOCS_SYSTEM },
          { role: 'user', content: cleanPrompt },
        ],
        temperature: 0.65,
        maxTokens: 4500,
        metadata: { slot: 'fastBrowsing', userInitiated: true },
      })
      const markdown = extractMarkdown(String(response.choices[0]?.message?.content || ''))
      if (markdown.length > 40) {
        const document = docsStore.createDocument({
          title,
          markdown,
          source: 'ai',
          chatSessionId: options.chatSessionId,
          researchSessionId: options.researchSessionId,
        })
        return { document, engine: 'ai' }
      }
      throw new Error('The model returned an empty document')
    } catch (error) {
      const document = localDocument(cleanPrompt, title, options)
      return {
        document,
        engine: 'local',
        note: `The model could not write this document, so Ariadne created a structured local draft. ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
  return {
    document: localDocument(cleanPrompt, title, options),
    engine: 'local',
    note: 'No AI model is configured, so Ariadne created a local draft. Add a provider in Settings → AI for generated prose.',
  }
}

function localDocument(prompt: string, title: string, links: SessionLinkOptions = {}): DocDocument {
  const blocks = [
    createDocBlock({ type: 'title', html: title }),
    createDocBlock({ type: 'subtitle', html: 'A working draft created in Ariadne Documents' }),
    createDocBlock({ type: 'heading1', html: 'Brief' }),
    createDocBlock({ type: 'paragraph', html: escape(prompt) }),
    createDocBlock({ type: 'heading1', html: 'Overview' }),
    createDocBlock({
      type: 'paragraph',
      html: 'Use this page as the starting point. Replace the prompts below with the real argument, evidence and decisions. Every block is editable, and the document exports to a proper Word file.',
    }),
    createDocBlock({ type: 'heading2', html: 'Key points' }),
    createDocBlock({ type: 'bullet', html: 'What matters most to the reader?' }),
    createDocBlock({ type: 'bullet', html: 'Which evidence or example makes the point concrete?' }),
    createDocBlock({ type: 'bullet', html: 'What decision or next step should follow?' }),
    createDocBlock({ type: 'heading2', html: 'Next steps' }),
    createDocBlock({ type: 'number', html: 'Review the brief with the team.' }),
    createDocBlock({ type: 'number', html: 'Add supporting detail and links.' }),
    createDocBlock({ type: 'number', html: 'Export to DOCX or share the live session.' }),
    createDocBlock({ type: 'divider', html: '' }),
    createDocBlock({
      type: 'caption',
      html: 'Add an AI provider in Settings → AI to turn prompts like this into finished prose.',
    }),
  ]
  return docsStore.createDocument({
    title,
    blocks,
    source: 'template',
    chatSessionId: links.chatSessionId,
    researchSessionId: links.researchSessionId,
  })
}

/* ------------------------------------------------------------------ */
/* Block-anchored AI: improve one block / edit in place                 */
/* ------------------------------------------------------------------ */

type StudioMessage = { role: 'system' | 'user' | 'assistant'; content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> }

async function studioChat(messages: StudioMessage[], maxTokens = 3000, temperature = 0.6): Promise<string> {
  const modelId = modelForStudio()
  if (!modelId) throw new Error('No AI model is configured. Add a provider in Settings → AI, then try again.')
  const response = await aiSystem.getRegistry().chatCompletion({
    model: modelId,
    messages: messages as never,
    temperature,
    maxTokens,
    metadata: { slot: 'fastBrowsing', userInitiated: true },
  })
  const content = response.choices[0]?.message?.content
  return typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => (part.type === 'text' ? part.text : '')).filter(Boolean).join('\n')
      : ''
}

const NO_MODEL_HINT = 'Add a provider in Settings → AI to use AI actions.'

/**
 * Copilot-style block improve: rewrite ONLY the selected block (or table /
 * image caption) according to the instruction and apply it in place.
 * The document id never changes — no new instance is created.
 */
export async function improveDocBlock(
  documentId: string,
  blockId: string,
  instruction: string
): Promise<{ document: DocDocument; engine: 'ai'; blockId: string }> {
  const document = docsStore.getDocument(documentId)
  if (!document) throw new Error('Document not found')
  const index = document.blocks.findIndex((block) => block.id === blockId)
  if (index === -1) throw new Error('Selected block no longer exists — select it again and retry.')
  const block = document.blocks[index]
  const cleanInstruction = String(instruction || '').trim() || 'Improve this, keeping the same meaning.'
  if (block.type === 'page-break' || block.type === 'divider') {
    throw new Error('This block has no text to improve. Select a paragraph, heading or table instead.')
  }

  const neighbours = document.blocks
    .slice(Math.max(0, index - 2), index + 3)
    .map((entry, offset, arr) => {
      const label = entry.id === blockId ? '>>> SELECTED <<<' : 'context'
      const text = docBlockToMarkdown(entry).slice(0, 600)
      return text ? `[${label}] ${text}` : ''
    })
    .filter(Boolean)
    .join('\n\n')

  const isTable = block.type === 'table'
  const isImage = block.type === 'image'
  const system = isTable
    ? `You improve ONE table in a Word document. The user selects a table and gives an instruction (e.g. "add a totals row", "fix column order", "shorten the labels"). Return ONLY the replacement table as a Markdown pipe table — no explanation, no code fence. Keep the same columns unless the instruction says otherwise; keep cell text concise.`
    : isImage
      ? `You rewrite ONE image caption for a Word document. Return ONLY the replacement caption text — one or two sentences, no quotes, no explanation.`
      : `You improve ONE block of a Word document (Copilot-style). The user selects a block and tells you what to change: improve the writing, shorten it, expand it, change colour emphasis in Markdown like **bold**, change tone, restyle as a heading/list/quote, etc. Return ONLY the replacement for that single block in Markdown (# heading, ## heading, - bullet, 1. numbered, > quote, plain paragraph). Do not repeat surrounding blocks, do not explain, do not use a code fence unless the block itself is code. Keep the facts; change only what the instruction asks.`

  let reply = ''
  try {
    reply = await studioChat(
      [
        { role: 'system', content: system },
        {
          role: 'user',
          content: `Instruction: ${cleanInstruction}\n\nDocument context (only the SELECTED block is replaced):\n${neighbours || '(empty document)'}`,
        },
      ],
      isTable ? 2500 : 1500,
      0.55
    )
  } catch (error) {
    throw new Error(`AI improve failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  reply = String(reply || '').trim()
  if (!reply) throw new Error('The model returned an empty rewrite. Try again or rephrase the instruction.')

  if (isImage && block.image) {
    const caption = reply.replace(/^["']|["']$/g, '').slice(0, 500)
    const updated = docsStore.applyOperations(documentId, [
      { op: 'update', id: blockId, patch: { image: { ...block.image, caption, alt: caption } } as Partial<DocBlock> },
    ])
    if (!updated) throw new Error('Could not apply the new caption')
    return { document: updated, engine: 'ai', blockId }
  }

  const parsed = markdownToDocBlocks(extractMarkdown(reply))
  if (parsed.length === 0) throw new Error('The model returned a rewrite that could not be read as blocks.')

  const ops: DocOperation[] = []
  if (isTable) {
    const table = parsed.find((entry) => entry.type === 'table' && entry.table) || parsed[0]
    if (!table?.table) throw new Error('The model did not return a readable table. Ask it to return a Markdown pipe table.')
    ops.push({
      op: 'update',
      id: blockId,
      patch: { type: 'table', html: '', table: table.table } as Partial<DocBlock>,
    })
  } else {
    const [first, ...rest] = parsed
    ops.push({
      op: 'update',
      id: blockId,
      // A document title stays the title block even if the model returned
      // it as a Markdown `#` heading.
      patch: { type: block.type === 'title' ? 'title' : first.type, html: first.html || '' },
    })
    rest.forEach((extra, offset) => {
      ops.push({ op: 'insert', index: index + 1 + offset, block: extra })
    })
  }
  const updated = docsStore.applyOperations(documentId, ops)
  if (!updated) throw new Error('Could not apply the rewrite to this document')
  return { document: updated, engine: 'ai', blockId }
}

/** Rewrite the whole open document in place (same id, page setup and citations kept). */
export async function editDocumentInPlace(
  documentId: string,
  instruction: string
): Promise<{ document: DocDocument; engine: 'ai'; note?: string }> {
  const document = docsStore.getDocument(documentId)
  if (!document) throw new Error('Document not found')
  const cleanInstruction = String(instruction || '').trim()
  if (!cleanInstruction) throw new Error('Describe what to change in this document.')
  const reply = await studioChat(
    [
      {
        role: 'system',
        content: `You edit an existing Word document in place. Apply the user's instruction to the document below and return the COMPLETE revised document in Markdown (# / ## / ### headings, paragraphs, lists, quotes, pipe tables). Keep everything the instruction does not ask to change. No explanation, no code fence around the whole document.`,
      },
      {
        role: 'user',
        content: `Instruction: ${cleanInstruction}\n\nCurrent document:\n\n${docDocumentToMarkdown(document).slice(0, 18000)}`,
      },
    ],
    6000,
    0.6
  )
  const parsed = markdownToDocBlocks(extractMarkdown(reply))
  if (parsed.length === 0) throw new Error('The model returned an unreadable rewrite — the document was left unchanged.')
  const titleBlock = parsed.find((entry) => entry.type === 'title')
  const blocks = parsed.filter((entry) => entry !== titleBlock)
  const ops: DocOperation[] = [{ op: 'replace-blocks', blocks }]
  if (titleBlock) ops.push({ op: 'title', title: htmlToPlainText(titleBlock.html || '').slice(0, 200) || document.title })
  const updated = docsStore.applyOperations(documentId, ops)
  if (!updated) throw new Error('Could not apply the rewrite')
  return { document: updated, engine: 'ai' }
}

/* ------------------------------------------------------------------ */
/* Design: revise selected nodes in place + image breakdown             */
/* ------------------------------------------------------------------ */

function summarizeNode(node: DesignNode): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    id: node.id,
    type: node.type,
    name: node.name,
    x: Math.round(node.x),
    y: Math.round(node.y),
    width: Math.round(node.width),
    height: Math.round(node.height),
    rotation: Math.round(node.rotation),
    fill: node.fill,
    stroke: node.stroke,
    strokeWidth: node.strokeWidth,
    strokeStyle: node.strokeStyle,
    radius: Math.round(node.radius),
    opacity: node.opacity,
  }
  if (node.blur) summary.blur = node.blur
  if (node.backdropBlur) summary.backdropBlur = node.backdropBlur
  if (node.type === 'frame') summary.clipContent = node.clipContent !== false
  if (node.animation) summary.animation = node.animation
  if (node.shadow) summary.shadow = node.shadow
  if (node.text) summary.text = node.text.slice(0, 300)
  if (node.type === 'text') {
    summary.fontSize = node.fontSize
    summary.fontWeight = node.fontWeight
    summary.color = node.color
    summary.textAlign = node.textAlign
  }
  if (node.src && node.src.startsWith('data:')) summary.src = '[embedded image]'
  if (node.src && !node.src.startsWith('data:')) summary.src = node.src
  return summary
}

const REVISE_SYSTEM = `You are the layout editor inside Ariadne Studio, a Figma-like canvas. The user selected layer(s) and gave an instruction (improve layout, change colour, restyle, resize, move, add a shadow...). Return ONLY a JSON array of operations to apply to the CURRENT page — no prose, no code fence.
Allowed operations:
{"op":"update","id":"<existing id>","patch":{...node fields...}}
{"op":"add","node":{"type":"rect|text|ellipse|line","name":"...","x":0,"y":0,"width":10,"height":10,"fill":"#hex","radius":8}}
{"op":"delete","id":"<existing id>"}
{"op":"background","background":"#hex"}
Patch fields you may use: x,y,width,height,rotation,fill,stroke,strokeWidth,strokeStyle("solid"|"dashed"|"dotted"),radius,opacity,blur,backdropBlur,clipContent,text,fontSize,fontWeight,fontFamily,color,textAlign,lineHeight,letterSpacing,shadow {"x":0,"y":8,"blur":24,"spread":0,"color":"rgba(0,0,0,0.35)"} or null, animation {"type":"fade-in|slide-up|slide-down|slide-left|slide-right|zoom-in|pop|float|pulse|spin|blink","duration":600,"delay":0,"easing":"ease|ease-in|ease-out|ease-in-out|linear","loop":false,"trigger":"load|hover|click"} or null, src (only http/https URLs, never data:).
Rules: only update/delete ids that exist; keep coordinates inside the page; preserve everything not mentioned; prefer small, safe patches.`

/**
 * Apply an AI instruction to the selected nodes of the current page.
 * Never creates a new document — the design id is unchanged.
 */
export async function reviseDesign(
  documentId: string,
  instruction: string,
  targetNodeIds: string[] = [],
  pageId?: string,
  referenceImages: string[] = []
): Promise<{ document: DesignDocument; engine: 'ai'; applied: number }> {
  const document = designStore.getDocument(documentId)
  if (!document) throw new Error('Design not found')
  const cleanInstruction = String(instruction || '').trim() || 'Improve the selected layer(s): better spacing, polish and hierarchy.'
  if (pageId && pageId !== document.activePageId && document.pages.some((page) => page.id === pageId)) {
    designStore.applyOperations(documentId, [{ op: 'set-page', pageId }])
  }
  const fresh = designStore.getDocument(documentId) || document
  const page = activeDesignPage(fresh)
  const targets = page.nodes.filter((node) => targetNodeIds.includes(node.id))
  const context = {
    page: { name: page.name, background: page.background, width: fresh.width, height: fresh.height },
    selected: (targets.length > 0 ? targets : []).map(summarizeNode),
    allLayers: page.nodes.map((node) => ({ id: node.id, type: node.type, name: node.name })),
  }
  const references = cleanReferenceImages(referenceImages)
  const modelId = modelForStudio()
  const textPrompt = `Instruction: ${cleanInstruction}\n\nCanvas context:\n${JSON.stringify(context, null, 1).slice(0, 12000)}${
    references.length > 0 ? '\nReference images are attached — borrow their palette, mood and styling.' : ''
  }`
  const userContent =
    references.length > 0 && modelId && modelSupportsVision(modelId)
      ? [
          { type: 'text' as const, text: textPrompt },
          ...references.map((url) => ({ type: 'image_url' as const, image_url: { url, detail: 'low' as const } })),
        ]
      : textPrompt
  const reply = await studioChat(
    [
      { role: 'system', content: REVISE_SYSTEM },
      { role: 'user', content: userContent as never },
    ],
    3000,
    0.5
  )
  const parsed = extractJsonValue(reply)
  const rawOps = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && Array.isArray((parsed as { operations?: unknown }).operations) ? (parsed as { operations: unknown[] }).operations : []
  const knownIds = new Set(page.nodes.map((node) => node.id))
  const ops: DesignOperation[] = []
  for (const raw of rawOps.slice(0, 40)) {
    if (!raw || typeof raw !== 'object') continue
    const op = raw as Record<string, unknown>
    if (op.op === 'update' && typeof op.id === 'string' && knownIds.has(op.id) && op.patch && typeof op.patch === 'object') {
      const patch = { ...(op.patch as Record<string, unknown>) } as Partial<DesignNode>
      delete (patch as Record<string, unknown>).id
      if (typeof patch.src === 'string' && patch.src.startsWith('data:')) delete patch.src
      ops.push({ op: 'update', id: op.id, patch })
    } else if (op.op === 'delete' && typeof op.id === 'string' && knownIds.has(op.id)) {
      ops.push({ op: 'delete', id: op.id })
    } else if (op.op === 'add' && op.node && typeof op.node === 'object') {
      const node = { ...(op.node as Partial<DesignNode>), parentId: null } as Partial<DesignNode>
      if (typeof node.src === 'string' && node.src.startsWith('data:')) delete node.src
      ops.push({ op: 'add', node })
    } else if (op.op === 'background' && typeof op.background === 'string') {
      ops.push({ op: 'background', background: op.background })
    }
  }
  if (ops.length === 0) throw new Error('The model returned no usable edits for the selected layer(s). Try rephrasing.')
  const updated = designStore.applyOperations(documentId, ops)
  if (!updated) throw new Error('Could not apply the design edits')
  return { document: updated, engine: 'ai', applied: ops.length }
}

/** Generate a fresh screen as a NEW PAGE inside the current design (same document id). */
export async function generateDesignPageInPlace(
  documentId: string,
  prompt: string,
  options: { width?: number; height?: number; pageName?: string; referenceImages?: string[] } = {}
): Promise<{ document: DesignDocument; engine: 'ai' | 'local'; pageId: string }> {
  const current = designStore.getDocument(documentId)
  if (!current) throw new Error('Design not found')
  const content = await generateDesignContent(prompt, {
    width: options.width,
    height: options.height,
    referenceImages: options.referenceImages,
  })
  const withPage = designStore.applyOperations(documentId, [
    {
      op: 'add-page',
      name: options.pageName || String(prompt || 'New page').slice(0, 60),
      background: content.background,
    },
  ])
  if (!withPage) throw new Error('Could not create the new page')
  const pageId = withPage.activePageId
  const ops: DesignOperation[] = content.nodes.map((node) => ({
    op: 'add' as const,
    node: { ...node, id: undefined, parentId: null },
  }))
  if (ops.length > 0) designStore.applyOperations(documentId, ops)
  const updated = designStore.getDocument(documentId) || withPage
  return { document: updated, engine: content.engine, pageId }
}

const BREAKDOWN_SYSTEM = `You break an image down into editable design layers, like a designer tracing it in Figma. Look at the image and return ONLY JSON (no prose, no fence):
{"background":"#rrggbb of the dominant background, or null","elements":[{"kind":"text|rect|ellipse|line","name":"short layer name","x":0.0,"y":0.0,"width":0.0,"height":0.0,"text":"exact visible text","fontSize":0.05,"color":"#rrggbb","fill":"#rrggbb","align":"left|center|right","weight":600,"radius":8}]}
Coordinates are fractions of the image size (x,y = top-left, 0..1). fontSize is a fraction of the image HEIGHT (e.g. 0.06). Include every text block with its exact wording and approximate colour/size/alignment, plus cards/buttons/panels/divider lines/shapes as rects/ellipses with their fill colour and corner radius. Do NOT include a full-image rect — the background field covers it. Order: background shapes first, text last.`

/**
 * "Break down" an uploaded image layer: a vision model separates it into a
 * background fill plus editable text/shape layers over the same bounds,
 * and the image node is replaced by those layers (single undoable batch).
 */
export async function breakdownDesignImage(
  documentId: string,
  nodeId: string
): Promise<{ document: DesignDocument; engine: 'ai'; created: number }> {
  const document = designStore.getDocument(documentId)
  if (!document) throw new Error('Design not found')
  const page = activeDesignPage(document)
  const node = page.nodes.find((entry) => entry.id === nodeId)
  if (!node || node.type !== 'image' || !node.src) throw new Error('Select an image layer first, then press Break down.')
  const src = node.src
  if (!src.startsWith('data:image/') && !/^https?:\/\//i.test(src)) {
    throw new Error('Break down needs an embedded or web image — this layer has no readable source.')
  }
  const registry = aiSystem.getRegistry()
  const visionModel = visionModelForStudio()
  const modelId = visionModel?.id || modelForStudio()
  if (!modelId) throw new Error(`No AI model is configured. ${NO_MODEL_HINT}`)
  if (!visionModel) {
    throw new Error('Break down needs a vision-capable model (one that supports image input). Enable one in Settings → AI.')
  }
  const response = await registry.chatCompletion({
    model: modelId,
    messages: [
      { role: 'system', content: BREAKDOWN_SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Break this image down into editable layers.' },
          { type: 'image_url', image_url: { url: src, detail: 'high' } },
        ] as never,
      },
    ] as never,
    temperature: 0.3,
    maxTokens: 3500,
    metadata: { slot: 'fastBrowsing', userInitiated: true },
  })
  const content = response.choices[0]?.message?.content
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => (part.type === 'text' ? part.text : '')).join('\n') : ''
  const parsed = extractJsonValue(text)
  const nodes = breakdownToNodes(parsed, { x: node.x, y: node.y, width: node.width, height: node.height })
  if (nodes.length === 0) throw new Error('The model could not read readable layers from this image. Try a clearer image.')
  const ops: DesignOperation[] = [
    { op: 'delete', id: node.id },
    ...nodes.map((entry) => ({ op: 'add' as const, node: { ...entry, parentId: node.parentId } })),
  ]
  const updated = designStore.applyOperations(documentId, ops)
  if (!updated) throw new Error('Could not replace the image with its layers')
  return { document: updated, engine: 'ai', created: nodes.length }
}

function escape(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
