import { aiSystem } from '../ai'
import { designStore } from '../design/store'
import { docsStore } from '../docs/store'
import { DesignDocument, buildDesignTemplate } from '../../shared/design'
import { DocDocument, createDocBlock, createDocDocument } from '../../shared/docs'

function modelForStudio(): string | null {
  const registry = aiSystem.getRegistry()
  const slot = registry.getModelSlot('fastBrowsing') || registry.getModelSlot('research') || registry.getModelSlot('coding')
  if (slot) return slot
  return registry.getAllModels()[0]?.id || null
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

export async function generateDesign(
  prompt: string,
  options: { width?: number; height?: number; title?: string } = {}
): Promise<{ document: DesignDocument; engine: 'ai' | 'local'; note?: string }> {
  const cleanPrompt = String(prompt || '').trim() || 'A modern product landing page'
  const modelId = modelForStudio()
  if (modelId) {
    try {
      const response = await aiSystem.getRegistry().chatCompletion({
        model: modelId,
        messages: [
          { role: 'system', content: DESIGN_SYSTEM },
          {
            role: 'user',
            content: `${cleanPrompt}\n\nCanvas width: ${options.width || 1440}px. ${
              options.width && options.width < 600 ? 'This is a mobile screen.' : 'Use a desktop composition.'
            } Include a complete navigation, hero and at least two content sections.`,
          },
        ],
        temperature: 0.75,
        maxTokens: 5000,
        metadata: { slot: 'fastBrowsing', userInitiated: true },
      })
      const html = extractHtml(String(response.choices[0]?.message?.content || ''))
      if (html.length > 80 && /[<][a-z]/i.test(html)) {
        const document = designStore.createFromHtml(html, options.title || cleanPrompt.slice(0, 70), {
          width: options.width,
          height: options.height,
        })
        return { document, engine: 'ai' }
      }
      throw new Error('The model did not return usable HTML')
    } catch (error) {
      const built = buildDesignTemplate(cleanPrompt, { width: options.width, height: options.height })
      const document = designStore.createDocument({
        title: options.title || cleanPrompt.slice(0, 70),
        width: built.width,
        height: built.height,
        template: cleanPrompt,
        source: 'template',
      })
      return {
        document,
        engine: 'local',
        note: `The model could not design this time, so the local layout engine built the canvas. ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
  const built = buildDesignTemplate(cleanPrompt, { width: options.width, height: options.height })
  const document = designStore.createDocument({
    title: options.title || cleanPrompt.slice(0, 70),
    width: built.width,
    height: built.height,
    template: cleanPrompt,
    source: 'template',
  })
  return {
    document,
    engine: 'local',
    note: 'No AI model is configured, so Ariadne used its local design engine. Add a provider in Settings → AI for generated layouts.',
  }
}

export async function generateDocument(
  prompt: string,
  options: { title?: string } = {}
): Promise<{ document: DocDocument; engine: 'ai' | 'local'; note?: string }> {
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
        const document = docsStore.createDocument({ title, markdown, source: 'ai' })
        return { document, engine: 'ai' }
      }
      throw new Error('The model returned an empty document')
    } catch (error) {
      const document = localDocument(cleanPrompt, title)
      return {
        document,
        engine: 'local',
        note: `The model could not write this document, so Ariadne created a structured local draft. ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }
  return {
    document: localDocument(cleanPrompt, title),
    engine: 'local',
    note: 'No AI model is configured, so Ariadne created a local draft. Add a provider in Settings → AI for generated prose.',
  }
}

function localDocument(prompt: string, title: string): DocDocument {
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
  const document = createDocDocument(title, { blocks, source: 'template' })
  docsStore.replaceDocument(document)
  return document
}

function escape(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
