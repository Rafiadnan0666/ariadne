import * as fs from 'fs'
import * as path from 'path'
import * as zlib from 'zlib'
import {
  DocBlock,
  DocBlockType,
  DocDocument,
  DocTemplate,
  DOC_PAGE_SIZES,
  createDocBlock,
  createDocDocument,
  escapeDocHtml,
  formatDocCitation,
  htmlToPlainText,
  normalizeDocTemplate,
  sanitizeDocHtml,
} from '../../shared/docs'
import { createZip, STYLES_XML, type ZipEntry } from '../research/docx'

/* ------------------------------------------------------------------ ZIP ---- */

interface ZipFileEntry {
  name: string
  data: Buffer
}

function readZip(buffer: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>()
  let eocd = -1
  for (let index = buffer.length - 22; index >= 0; index--) {
    if (buffer.readUInt32LE(index) === 0x06054b50) {
      eocd = index
      break
    }
  }
  if (eocd === -1) throw new Error('Not a valid DOCX package (missing ZIP directory)')
  const count = buffer.readUInt16LE(eocd + 10)
  const directoryOffset = buffer.readUInt32LE(eocd + 16)
  let offset = directoryOffset
  for (let index = 0; index < count; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf-8', offset + 46, offset + 46 + nameLength)
    if (localOffset + 30 <= buffer.length) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26)
      const localExtraLength = buffer.readUInt16LE(localOffset + 28)
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength
      const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize)
      try {
        entries.set(name, method === 0 ? Buffer.from(compressed) : zlib.inflateRawSync(compressed))
      } catch {
        // A malformed media part should not make the text unreadable.
      }
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/* ------------------------------------------------------------------ XML ----- */

function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function decodeXml(value: string): string {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&amp;/g, '&')
}

function plainXmlText(value: string): string {
  return decodeXml(
    String(value || '')
      .replace(/<w:tab\b[^>]*\/>/g, '\t')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<[^>]+>/g, '')
  )
}

/* ------------------------------------------------------------------ Write --- */

interface WriteContext {
  images: Array<{ rId: string; name: string; data: Buffer; contentType: string; extension: string }>
  links: Array<{ rId: string; url: string }>
  nextImage: number
  nextLink: number
  nextDrawing: number
}

const HEADING_STYLES: Record<string, string> = {
  title: 'Title',
  subtitle: 'Subtitle',
  heading1: 'Heading1',
  heading2: 'Heading2',
  heading3: 'Heading3',
  quote: 'Quote',
  code: 'CodeBlock',
  caption: 'Caption',
}

function imageInfo(src: string): { data: Buffer; extension: string; contentType: string } | null {
  const match = String(src || '').match(/^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]+)$/)
  if (!match) return null
  const rawType = match[1].toLowerCase()
  // Normalise the non-standard image/jpg alias so Word accepts the part.
  const type = rawType === 'jpg' ? 'jpeg' : rawType
  const extension = type === 'jpeg' ? 'jpg' : type === 'svg+xml' ? 'svg' : type
  const contentType = type === 'jpeg' ? 'image/jpeg' : type === 'svg+xml' ? 'image/svg+xml' : `image/${type}`
  try {
    return { data: Buffer.from(match[2], 'base64'), extension, contentType }
  } catch {
    return null
  }
}

function inlineRuns(html: string, context: WriteContext): string {
  const source = sanitizeDocHtml(html || '')
  const stack = { bold: false, italic: false, underline: false, strike: false, code: false, sup: false, sub: false, link: '' }
  const output: string[] = []
  let linkDepth = 0
  const tokenPattern = /<[^>]+>|[^<]+/g
  let match: RegExpExecArray | null
  const run = (text: string): string => {
    if (!text) return ''
    const props: string[] = []
    if (stack.bold) props.push('<w:b/>')
    if (stack.italic) props.push('<w:i/>')
    if (stack.underline) props.push('<w:u w:val="single"/>')
    if (stack.strike) props.push('<w:strike/>')
    if (stack.sup) props.push('<w:vertAlign w:val="superscript"/>')
    if (stack.sub) props.push('<w:vertAlign w:val="subscript"/>')
    if (stack.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/><w:color w:val="C7254E"/>')
    if (stack.link) props.push('<w:color w:val="1F5FBF"/><w:u w:val="single"/>')
    const rPr = props.length > 0 ? `<w:rPr>${props.join('')}</w:rPr>` : ''
    return text
      .split('\n')
      .map((part, index) => `${index > 0 ? '<w:r><w:br/></w:r>' : ''}${part ? `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(part)}</w:t></w:r>` : ''}`)
      .join('')
  }
  while ((match = tokenPattern.exec(source))) {
    const token = match[0]
    if (!token.startsWith('<')) {
      output.push(run(decodeXml(token)))
      continue
    }
    const closing = /^<\s*\//.test(token)
    const tagMatch = token.match(/^<\s*\/?\s*([a-zA-Z0-9]+)/)
    const tag = (tagMatch?.[1] || '').toLowerCase()
    if (tag === 'br') {
      output.push('<w:r><w:br/></w:r>')
      continue
    }
    if (tag === 'strong' || tag === 'b') stack.bold = !closing
    else if (tag === 'em' || tag === 'i') stack.italic = !closing
    else if (tag === 'u') stack.underline = !closing
    else if (tag === 's' || tag === 'strike' || tag === 'del') stack.strike = !closing
    else if (tag === 'code') stack.code = !closing
    else if (tag === 'sup') stack.sup = !closing
    else if (tag === 'sub') stack.sub = !closing
    else if (tag === 'a') {
      if (!closing) {
        const href = token.match(/href="([^"]*)"/i)?.[1] || ''
        const url = decodeXml(href)
        if (url) {
          const rId = `rIdLink${++context.nextLink}`
          context.links.push({ rId, url })
          stack.link = url
          linkDepth++
          output.push(`<w:hyperlink r:id="${rId}">`)
        } else {
          stack.link = ''
        }
      } else if (linkDepth > 0) {
        output.push('</w:hyperlink>')
        linkDepth--
        stack.link = ''
      }
    }
  }
  while (linkDepth > 0) {
    output.push('</w:hyperlink>')
    linkDepth--
  }
  return output.join('')
}

function paragraphXml(
  content: string,
  options: {
    style?: string
    align?: string
    indent?: number
    hanging?: number
    spaceAfter?: number
    spaceBefore?: number
    border?: boolean
    keepNext?: boolean
    numbering?: { numId: string; level?: number }
  } = {}
): string {
  const pPr: string[] = []
  if (options.style) pPr.push(`<w:pStyle w:val="${options.style}"/>`)
  if (options.numbering) {
    pPr.push(
      `<w:numPr><w:ilvl w:val="${options.numbering.level || 0}"/><w:numId w:val="${options.numbering.numId}"/></w:numPr>`
    )
  }
  if (options.align && options.align !== 'left') {
    const value = options.align === 'justify' ? 'both' : options.align
    pPr.push(`<w:jc w:val="${value}"/>`)
  }
  if (options.keepNext) pPr.push('<w:keepNext/>')
  if (options.indent !== undefined || options.hanging !== undefined) {
    const attrs: string[] = []
    if (options.indent !== undefined) attrs.push(`w:left="${Math.round(options.indent)}"`)
    if (options.hanging !== undefined) attrs.push(`w:hanging="${Math.round(options.hanging)}"`)
    pPr.push(`<w:ind ${attrs.join(' ')}/>`)
  }
  if (options.spaceAfter !== undefined || options.spaceBefore !== undefined) {
    const attrs: string[] = []
    if (options.spaceBefore !== undefined) attrs.push(`w:before="${Math.round(options.spaceBefore)}"`)
    if (options.spaceAfter !== undefined) attrs.push(`w:after="${Math.round(options.spaceAfter)}"`)
    pPr.push(`<w:spacing ${attrs.join(' ')}/>`)
  }
  if (options.border) {
    pPr.push('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="C9C4BA"/></w:pBdr>')
  }
  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${content}</w:p>`
}

function runText(text: string, style: { bold?: boolean; italic?: boolean; size?: number; color?: string } = {}): string {
  const props: string[] = []
  if (style.bold) props.push('<w:b/>')
  if (style.italic) props.push('<w:i/>')
  if (style.size) props.push(`<w:sz w:val="${style.size}"/><w:szCs w:val="${style.size}"/>`)
  if (style.color) props.push(`<w:color w:val="${style.color.replace('#', '')}"/>`)
  return `<w:r>${props.length ? `<w:rPr>${props.join('')}</w:rPr>` : ''}<w:t xml:space="preserve">${escapeXml(
    text
  )}</w:t></w:r>`
}

function imageDrawing(block: DocBlock, context: WriteContext): string {
  const image = block.image
  if (!image?.src) return ''
  const info = imageInfo(image.src)
  if (!info) {
    return paragraphXml(runText('[Image unavailable]', { italic: true, color: '888888' }), {
      style: 'Caption',
      align: 'center',
    })
  }
  const rId = `rIdImg${++context.nextImage}`
  const name = `image-${context.nextImage}.${info.extension}`
  context.images.push({ rId, name, data: info.data, contentType: info.contentType, extension: info.extension })
  const maxWidth = 6.5 * 914400
  const naturalWidth = (Number(image.width) || 640) * 9525
  const naturalHeight = (Number(image.height) || 360) * 9525
  const scale = Math.min(1, maxWidth / Math.max(1, naturalWidth))
  const width = Math.round(naturalWidth * scale)
  const height = Math.round(naturalHeight * scale)
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${width}" cy="${height}"/><wp:docPr id="${++context.nextDrawing}" name="${escapeXml(
    image.alt || 'Image'
  )}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${
    context.nextDrawing
  }" name="${escapeXml(name)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${width}" cy="${height}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
}

function tableXml(block: DocBlock, context: WriteContext): string {
  const table = block.table
  if (!table || table.rows.length === 0) return ''
  const rows = table.rows
  const columns = Math.max(1, ...rows.map((row) => row.length))
  const totalWidth = 9360
  const explicit = table.widths && table.widths.length === columns ? table.widths : null
  const sum = explicit?.reduce((total, value) => total + Math.max(0.1, value), 0) || columns
  const widths = Array.from({ length: columns }, (_, index) =>
    explicit ? Math.max(300, Math.round((Math.max(0.1, explicit[index]) / sum) * totalWidth)) : Math.floor(totalWidth / columns)
  )
  const border =
    '<w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="C9C4BA"/>`)
      .join('') +
    '</w:tblBorders>'
  const parts = [
    `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/>${border}<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>`,
    ...widths.map((width) => `<w:gridCol w:w="${width}"/>`),
    '</w:tblGrid>',
  ]
  rows.forEach((row, rowIndex) => {
    const header = table.header && rowIndex === 0
    parts.push(header ? '<w:tr><w:trPr><w:tblHeader/></w:trPr>' : '<w:tr>')
    for (let column = 0; column < columns; column++) {
      const cell = row[column] || ''
      const shaded = header ? '<w:shd w:val="clear" w:color="auto" w:fill="F2EEE5"/>' : ''
      const content = inlineRuns(cell, context)
      parts.push(
        `<w:tc><w:tcPr><w:tcW w:w="${widths[column]}" w:type="dxa"/>${shaded}</w:tcPr>${paragraphXml(
          content,
          { style: header ? 'TableHeader' : 'TableText', spaceAfter: 0, align: block.align }
        )}</w:tc>`
      )
    }
    parts.push('</w:tr>')
  })
  parts.push('</w:tbl>')
  parts.push(paragraphXml('', { spaceAfter: 0 }))
  return parts.join('')
}

function headerXmlFromText(text: string): string {
  const safe = escapeXml(text).slice(0, 600)
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="right"/><w:spacing w:after="0"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t xml:space="preserve">${safe}</w:t></w:r></w:p>
</w:hdr>`
}

function footerXmlFromTemplate(text: string, pageNumbers: boolean): string {
  const safe = escapeXml(text).slice(0, 600)
  if (!pageNumbers) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="0"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t xml:space="preserve">${safe}</w:t></w:r></w:p>
</w:ftr>`
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="0"/></w:pPr>
    ${safe ? `<w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t xml:space="preserve">${safe}  ·  </w:t></w:r>` : ''}
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t>1</w:t></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>`
}

function safeRawHeaderFooter(xml: string | undefined, root: 'hdr' | 'ftr'): string | undefined {
  if (!xml) return undefined
  const trimmed = xml.trim()
  if (!new RegExp(`<w:${root}\\b`).test(trimmed)) return undefined
  // Raw parts with image/hyperlink relationships would dangle without their rels.
  if (/<w:drawing\b|<a:blip\b|r:embed=|r:id=/.test(trimmed)) return undefined
  if (!/xmlns:w=/.test(trimmed)) return undefined
  // Local relationships inside header/footer are ignored, so remove reference attributes.
  return trimmed.replace(/\s+r:id="[^"]*"/g, '').slice(0, 300000)
}

function styleColorFromXml(xml: string, styleId: string, fallback?: string): string | undefined {
  const styleMatch = xml.match(
    new RegExp(`<w:style\\b[^>]*w:styleId="${styleId}"[\\s\\S]*?<\\/w:style>`, 'i')
  )?.[0]
  const scope = styleMatch || ''
  const color = scope.match(/<w:color\b[^>]*w:val="([0-9A-Fa-f]{6})"/)?.[1]
  if (color) return `#${color.toLowerCase()}`
  const themeColor = scope.match(/<w:color\b[^>]*w:themeColor="([^"]+)"/)?.[1]
  if (themeColor) {
    const themeMatch = xml.match(new RegExp(`<a:${themeColor}>[\\s\\S]*?val="([0-9A-Fa-f]{6})"`))
    if (themeMatch) return `#${themeMatch[1].toLowerCase()}`
  }
  return fallback
}

function applyTemplateStyles(xml: string, template: DocTemplate): string {
  let output = xml
  const bodyFont = template.fontFamily
  if (bodyFont) {
    const escaped = escapeXml(bodyFont)
    output = output.replace(
      /(<w:rPrDefault>[\s\S]*?<w:rFonts\b)([^>]*?)(\/>)/,
      (_match, start: string, attrs: string, end: string) => {
        let nextAttrs = attrs
        if (/w:ascii="/.test(nextAttrs)) nextAttrs = nextAttrs.replace(/w:ascii="[^"]*"/, `w:ascii="${escaped}"`)
        else nextAttrs += ` w:ascii="${escaped}"`
        if (/w:hAnsi="/.test(nextAttrs)) nextAttrs = nextAttrs.replace(/w:hAnsi="[^"]*"/, `w:hAnsi="${escaped}"`)
        else nextAttrs += ` w:hAnsi="${escaped}"`
        if (/w:cs="/.test(nextAttrs)) nextAttrs = nextAttrs.replace(/w:cs="[^"]*"/, `w:cs="${escaped}"`)
        return `${start}${nextAttrs}${end}`
      }
    )
  }
  if (template.fontSizePt) {
    const halfPoints = Math.round(template.fontSizePt * 2)
    output = output.replace(
      /(<w:rPrDefault>[\s\S]*?<w:sz\b[^>]*w:val=")\d+("[^>]*\/>[\s\S]*?<w:szCs\b[^>]*w:val=")\d+(")/,
      `$1${halfPoints}$2${halfPoints}$3`
    )
  }
  if (template.headingFontFamily) {
    const escaped = escapeXml(template.headingFontFamily)
    output = output.replace(
      /(<w:style\b[^>]*w:styleId="Heading1"[\s\S]*?<w:rFonts\b)([^>]*?)(\/>)/,
      (_match, start: string, attrs: string, end: string) => {
        let next = attrs
        if (/w:ascii="/.test(next)) next = next.replace(/w:ascii="[^"]*"/, `w:ascii="${escaped}"`)
        else next += ` w:ascii="${escaped}"`
        if (/w:hAnsi="/.test(next)) next = next.replace(/w:hAnsi="[^"]*"/, `w:hAnsi="${escaped}"`)
        else next += ` w:hAnsi="${escaped}"`
        return `${start}${next}${end}`
      }
    )
  }
  const tintStyle = (styleId: string, color?: string): void => {
    if (!color) return
    const hex = color.replace('#', '').toUpperCase()
    output = output.replace(
      new RegExp(`(<w:style\\b[^>]*w:styleId="${styleId}"[\\s\\S]*?)(<\\/w:style>)`, 'i'),
      (whole: string, inner: string, end: string) => {
        if (/<w:color\b/.test(inner)) return `${inner.replace(/<w:color\b[^>]*\/>/, `<w:color w:val="${hex}"/>`)}${end}`
        if (/<\/w:rPr>/.test(inner)) return `${inner.replace(/<\/w:rPr>/, `<w:color w:val="${hex}"/></w:rPr>`)}${end}`
        return whole
      }
    )
  }
  tintStyle('Normal', template.textColor)
  tintStyle('Title', template.headingColor)
  tintStyle('Heading1', template.headingColor)
  tintStyle('Heading2', template.headingColor)
  tintStyle('Heading3', template.headingColor)
  tintStyle('Quote', template.accentColor)
  return output
}

function escapeXmlRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function footerXml(title: string): string {
  const safeTitle = escapeXml(title).slice(0, 180)
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="0"/></w:pPr>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t xml:space="preserve">${safeTitle}  ·  </w:t></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t>1</w:t></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>`
}

function marginsFor(value: DocDocument['page']['margins']): { top: number; right: number; bottom: number; left: number } {
  if (value === 'narrow') return { top: 720, right: 720, bottom: 720, left: 720 }
  if (value === 'wide') return { top: 1440, right: 1800, bottom: 1440, left: 1800 }
  return { top: 1440, right: 1440, bottom: 1440, left: 1440 }
}

export function buildDocxBuffer(document: DocDocument): Buffer {
  const context: WriteContext = { images: [], links: [], nextImage: 0, nextLink: 0, nextDrawing: 0 }
  const template = normalizeDocTemplate(document.template)
  const body: string[] = []
  const listNums: Array<{ numId: number; abstractId: number }> = []
  let nextNumId = 2
  let numberListId = 0

  for (const block of document.blocks) {
    if (block.type !== 'number') numberListId = 0
    switch (block.type) {
      case 'table':
        body.push(tableXml(block, context))
        break
      case 'image':
        if (block.image?.src) {
          body.push(paragraphXml(imageDrawing(block, context), { align: block.align === 'left' ? 'center' : block.align }))
          if (block.image.caption) {
            body.push(paragraphXml(inlineRuns(escapeDocHtml(block.image.caption), context), { style: 'Caption', align: 'center' }))
          }
        }
        break
      case 'page-break':
        body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
        break
      case 'divider':
        body.push(paragraphXml('', { border: true, spaceAfter: 120 }))
        break
      case 'bullet':
        // Real Word list formatting, not a literal bullet character: this
        // keeps bullets as bullets when the exported file is re-imported.
        body.push(
          paragraphXml(inlineRuns(block.html, context), {
            style: 'ListParagraph',
            numbering: { numId: '1' },
            spaceAfter: 60,
            align: block.align,
          })
        )
        break
      case 'number': {
        if (!numberListId) {
          numberListId = nextNumId++
          listNums.push({ numId: numberListId, abstractId: 1 })
        }
        body.push(
          paragraphXml(inlineRuns(block.html, context), {
            style: 'ListParagraph',
            numbering: { numId: String(numberListId) },
            spaceAfter: 60,
            align: block.align,
          })
        )
        break
      }
      default: {
        const style = HEADING_STYLES[block.type]
        body.push(
          paragraphXml(inlineRuns(block.html, context), {
            style,
            align: block.align,
            keepNext: Boolean(style && style.startsWith('Heading')),
            spaceAfter: block.type === 'title' ? 240 : undefined,
          })
        )
        break
      }
    }
  }
  const citations = Array.isArray(document.citations) ? document.citations : []
  if (citations.length > 0) {
    body.push(paragraphXml(runText('References', { bold: true, size: 30 }), { style: 'Heading1', keepNext: true }))
    citations.forEach((citation, index) => {
      body.push(
        paragraphXml(runText(formatDocCitation(citation, index), { size: 22 }), {
          style: 'Bibliography',
          spaceAfter: 120,
        })
      )
    })
  }
  if (body.length === 0) body.push(paragraphXml(''))
  const standardPage = DOC_PAGE_SIZES[document.page.size] || DOC_PAGE_SIZES.letter
  const useRawSize = Boolean(
    template?.pageWidth && template?.pageHeight && (!template.pageSize || template.pageSize === document.page.size)
  )
  const pageWidth = useRawSize ? Math.round(template!.pageWidth!) : standardPage.docxWidth
  const pageHeight = useRawSize ? Math.round(template!.pageHeight!) : standardPage.docxHeight
  const margins =
    template?.margins && (!template.marginPreset || template.marginPreset === document.page.margins)
      ? template.margins
      : marginsFor(document.page.margins)
  const headerXml =
    safeRawHeaderFooter(template?.headerXml, 'hdr') ||
    (template?.headerText ? headerXmlFromText(template.headerText) : undefined)
  let footerXmlContent: string | undefined
  if (template) {
    footerXmlContent = safeRawHeaderFooter(template.footerXml, 'ftr')
    if (!footerXmlContent && (template.footerText || template.hasPageNumbers || template.footerXml)) {
      footerXmlContent = footerXmlFromTemplate(template.footerText || '', template.hasPageNumbers !== false)
    }
  } else {
    footerXmlContent = footerXml(document.title)
  }
  const rawStyles =
    template?.stylesXml && /<w:styles\b/.test(template.stylesXml) ? template.stylesXml : undefined
  const stylesXml = template ? applyTemplateStyles(rawStyles || STYLES_XML, template) : STYLES_XML
  const themeXml = template?.themeXml && /<a:theme\b/.test(template.themeXml) ? template.themeXml : undefined
  const headerRef = headerXml ? '<w:headerReference w:type="default" r:id="rIdHeader"/>' : ''
  const footerRef = footerXmlContent ? '<w:footerReference w:type="default" r:id="rIdFooter"/>' : ''
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${body.join('\n    ')}
    <w:sectPr>
      ${headerRef}
      ${footerRef}
      <w:pgSz w:w="${pageWidth}" w:h="${pageHeight}"/>
      <w:pgMar w:top="${Math.round(margins.top)}" w:right="${Math.round(margins.right)}" w:bottom="${Math.round(margins.bottom)}" w:left="${Math.round(margins.left)}" w:header="720" w:footer="720" w:gutter="0"/>
      <w:cols w:space="720"/>
      <w:docGrid w:linePitch="360"/>
    </w:sectPr>
  </w:body>
</w:document>`

  const mediaEntries: ZipEntry[] = context.images.map((image) => ({
    name: `word/media/${image.name}`,
    data: image.data,
  }))
  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:multiLevelType w:val="singleLevel"/>
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:multiLevelType w:val="singleLevel"/>
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  ${listNums
    .map(
      (entry) =>
        `<w:num w:numId="${entry.numId}"><w:abstractNumId w:val="${entry.abstractId}"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`
    )
    .join('\n  ')}
</w:numbering>`
  const extensions = new Map(context.images.map((image) => [image.extension, image.contentType]))
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${Array.from(extensions.entries())
    .map(([extension, contentType]) => `<Default Extension="${escapeXml(extension)}" ContentType="${escapeXml(contentType)}"/>`)
    .join('\n  ')}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  ${headerXml ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ''}
  ${footerXmlContent ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ''}
  ${themeXml ? '<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' : ''}
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`
  const packageRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`
  const documentRels = [
    '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
    ...(headerXml
      ? [
          '<Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>',
        ]
      : []),
    ...(footerXmlContent
      ? [
          '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>',
        ]
      : []),
    '<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>',
    ...(themeXml
      ? [
          '<Relationship Id="rIdTheme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>',
        ]
      : []),
    ...context.links.map(
      (link) =>
        `<Relationship Id="${link.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXml(
          link.url
        )}" TargetMode="External"/>`
    ),
    ...context.images.map(
      (image) =>
        `<Relationship Id="${image.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${escapeXml(
          image.name
        )}"/>`
    ),
  ].join('\n  ')
  const coreDate = new Date().toISOString()
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(document.title)}</dc:title>
  <dc:creator>Ariadne Documents</dc:creator>
  <cp:lastModifiedBy>Ariadne</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${coreDate}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${coreDate}</dcterms:modified>
</cp:coreProperties>`
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>Ariadne Browser</Application>
  <Company>Ariadne</Company>
  <AppVersion>0.5.0</AppVersion>
  <Words>${document.blocks.reduce((count, block) => count + (block.html.match(/\S+/g)?.length || 0), 0)}</Words>
</Properties>`
  return createZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf-8') },
    { name: '_rels/.rels', data: Buffer.from(packageRels, 'utf-8') },
    { name: 'docProps/core.xml', data: Buffer.from(core, 'utf-8') },
    { name: 'docProps/app.xml', data: Buffer.from(app, 'utf-8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf-8') },
    { name: 'word/styles.xml', data: Buffer.from(stylesXml, 'utf-8') },
    ...(headerXml ? [{ name: 'word/header1.xml', data: Buffer.from(headerXml, 'utf-8') }] : []),
    ...(footerXmlContent ? [{ name: 'word/footer1.xml', data: Buffer.from(footerXmlContent, 'utf-8') }] : []),
    ...(themeXml ? [{ name: 'word/theme/theme1.xml', data: Buffer.from(themeXml, 'utf-8') }] : []),
    { name: 'word/numbering.xml', data: Buffer.from(numberingXml, 'utf-8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${documentRels}
</Relationships>`, 'utf-8') },
    ...mediaEntries,
  ])
}

export function writeDocModel(filePath: string, document: DocDocument): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, buildDocxBuffer(document))
}

/* ------------------------------------------------------------------ Read ---- */

interface ParsedRunStyle {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  code: boolean
  sup: boolean
  sub: boolean
  color: string
}

function runStyle(runXml: string): ParsedRunStyle {
  const rPr = runXml.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/)?.[1] || ''
  const toggle = (tag: string): boolean => {
    const match = rPr.match(new RegExp(`<w:${tag}(?:\\s+w:val="([^"]*)")?\\s*/>`))
    if (!match) return false
    return match[1] === undefined || !/^(0|false|none)$/i.test(match[1])
  }
  const color = rPr.match(/<w:color\s+w:val="([^"]+)"/)?.[1] || ''
  const vertAlign = rPr.match(/<w:vertAlign\s+w:val="([^"]+)"/)?.[1] || ''
  return {
    bold: toggle('b'),
    italic: toggle('i'),
    underline: toggle('u'),
    strike: toggle('strike') || toggle('dstrike'),
    code: /w:ascii="Consolas"|w:ascii="Courier/i.test(rPr),
    sup: /^superscript$/i.test(vertAlign),
    sub: /^subscript$/i.test(vertAlign),
    color: color ? `#${color.replace(/^#/, '')}` : '',
  }
}

function runsToHtml(paragraphXml: string, relationships: Map<string, string>): string {
  const output: string[] = []
  const runPattern = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>|<w:hyperlink\b[^>]*r:id="([^"]+)"[^>]*>([\s\S]*?)<\/w:hyperlink>/g
  let match: RegExpExecArray | null
  const appendRun = (body: string, wrapper?: string): void => {
    const style = runStyle(body)
    const pieces: string[] = []
    const textPattern = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g
    let textMatch: RegExpExecArray | null
    while ((textMatch = textPattern.exec(body))) {
      if (textMatch[1] !== undefined) pieces.push(escapeDocHtml(decodeXml(textMatch[1])))
      else if (/tab/.test(textMatch[0])) pieces.push('\t')
      else pieces.push('<br>')
    }
    if (pieces.length === 0) return
    let html = pieces.join('')
    if (style.code) html = `<code>${html}</code>`
    if (style.sup) html = `<sup>${html}</sup>`
    if (style.sub) html = `<sub>${html}</sub>`
    if (style.strike) html = `<s>${html}</s>`
    if (style.underline) html = `<u>${html}</u>`
    if (style.italic) html = `<em>${html}</em>`
    if (style.bold) html = `<strong>${html}</strong>`
    if (wrapper) html = `<a href="${escapeDocHtml(wrapper)}">${html}</a>`
    output.push(html)
  }
  while ((match = runPattern.exec(paragraphXml))) {
    if (match[1] !== undefined) {
      appendRun(match[1])
    } else {
      const url = relationships.get(match[2] || '') || ''
      const inner = match[3] || ''
      const innerRuns = inner.match(/<w:r\b[^>]*>[\s\S]*?<\/w:r>/g) || []
      for (const run of innerRuns) appendRun(run, /^https?:|^mailto:/i.test(url) ? url : undefined)
    }
  }
  return output.join('')
}

function paragraphType(paragraphXml: string, numbering: Map<string, string>): DocBlockType {
  const style = (paragraphXml.match(/<w:pStyle\s+w:val="([^"]+)"/)?.[1] || '').toLowerCase()
  if (style === 'title') return 'title'
  if (style === 'subtitle') return 'subtitle'
  if (style === 'heading1' || style === 'heading 1') return 'heading1'
  if (style === 'heading2' || style === 'heading 2') return 'heading2'
  if (style === 'heading3' || style === 'heading 3' || style === 'heading4') return 'heading3'
  if (style === 'quote') return 'quote'
  if (style === 'codeblock' || style === 'code') return 'code'
  if (style === 'caption') return 'caption'
  // The writer emits dividers as an empty paragraph with a bottom rule.
  if (/<w:pBdr\b[\s\S]*?<w:bottom\b/i.test(paragraphXml)) return 'divider'
  const numId = paragraphXml.match(/<w:numId\s+w:val="([^"]+)"/)?.[1]
  const level = paragraphXml.match(/<w:ilvl\s+w:val="([^"]+)"/)?.[1] || '0'
  if (numId) {
    const format = numbering.get(`${numId}:${level}`) || numbering.get(`${numId}:0`) || 'bullet'
    return /decimal|lowerLetter|upperLetter|lowerRoman|upperRoman|number/i.test(format) ? 'number' : 'bullet'
  }
  if (/ListParagraph/i.test(style)) return 'bullet'
  return 'paragraph'
}

function cellText(cellXml: string, relationships: Map<string, string>): string {
  const paragraphs = cellXml.match(/<w:p\b[\s\S]*?<\/w:p>/g) || []
  return paragraphs
    .map((paragraph) => runsToHtml(paragraph, relationships).replace(/<br>/g, ' '))
    .filter(Boolean)
    .join('<br>')
}

function tableFromXml(tableXml: string, relationships: Map<string, string>): DocBlock | null {
  const rowsXml = tableXml.match(/<w:tr\b[\s\S]*?<\/w:tr>/g) || []
  if (rowsXml.length === 0) return null
  const rows = rowsXml.map((rowXml) => {
    const cells = rowXml.match(/<w:tc\b[\s\S]*?<\/w:tc>/g) || []
    return cells.map((cell) => cellText(cell, relationships))
  })
  const header =
    /<w:tblHeader\s*\/>|<w:tblHeader\s+w:val="(?:1|true)"/i.test(tableXml) ||
    /w:val="TableHeader"/.test(rowsXml[0] || '')
  return createDocBlock({ type: 'table', table: { rows, header } })
}

function titleFromBlocks(blocks: DocBlock[]): string {
  const title = blocks.find((block) => block.type === 'title')
  if (title) {
    const text = title.html
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) return text.slice(0, 200)
  }
  return 'Imported document'
}

function mimeForExtension(extension: string): string {
  switch (extension.toLowerCase()) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'svg':
      return 'image/svg+xml'
    case 'webp':
      return 'image/webp'
    default:
      return 'application/octet-stream'
  }
}

function imageBlockFromParagraph(
  paragraphXml: string,
  relationships: Map<string, string>,
  entries: Map<string, Buffer>
): DocBlock | null {
  const blip = paragraphXml.match(/<a:blip\b[^>]*r:embed="([^"]+)"/)
  if (!blip) return null
  const target = relationships.get(blip[1])
  if (!target) return null
  const normalized = target.replace(/^\.\//, '').replace(/^word\//, '')
  const entryName = `word/${normalized}`
  const data = entries.get(entryName) || entries.get(normalized)
  if (!data) return null
  const extension = path.extname(entryName).replace('.', '').toLowerCase() || 'png'
  const extent = paragraphXml.match(/<wp:extent\s+cx="(\d+)"\s+cy="(\d+)"/)
  const width = extent ? Math.max(80, Math.round(Number(extent[1]) / 9525)) : 640
  const height = extent ? Math.max(60, Math.round(Number(extent[2]) / 9525)) : 360
  const docPr = paragraphXml.match(/<wp:docPr\b[^>]*>/)?.[0] || ''
  const altText = docPr.match(/\bdescr="([^"]*)"/)?.[1] || docPr.match(/\bname="([^"]*)"/)?.[1] || ''
  return createDocBlock({
    type: 'image',
    image: {
      src: `data:${mimeForExtension(extension)};base64,${data.toString('base64')}`,
      alt: altText === 'Image' ? '' : decodeXml(altText),
      width,
      height,
      caption: '',
    },
  })
}

function xmlTagAttributes(xml: string, tagName: string): Record<string, string> {
  const tag = xml.match(new RegExp(`<w:${tagName}\\b[^>]*>`))?.[0] || ''
  const attributes: Record<string, string> = {}
  for (const match of tag.matchAll(/w:([a-zA-Z]+)="([^"]*)"/g)) attributes[match[1]] = match[2]
  return attributes
}

function firstStyleFont(stylesXml: string, styleId?: string): string | undefined {
  const scope = styleId
    ? stylesXml.match(new RegExp(`<w:style\\b[^>]*w:styleId="${styleId}"[\\s\\S]*?<\\/w:style>`, 'i'))?.[0] || ''
    : ''
  const font = (scope || stylesXml).match(/<w:rFonts\b[^>]*w:ascii="([^"]+)"/i)?.[1]
  return font ? decodeXml(font) : undefined
}

function firstStyleSize(stylesXml: string, styleId?: string): number | undefined {
  const scope = styleId
    ? stylesXml.match(new RegExp(`<w:style\\b[^>]*w:styleId="${styleId}"[\\s\\S]*?<\\/w:style>`, 'i'))?.[0] || ''
    : ''
  const halfPoints = (scope || stylesXml).match(/<w:sz\b[^>]*w:val="(\d+)"/)?.[1]
  const value = Number(halfPoints)
  return Number.isFinite(value) && value > 0 ? value / 2 : undefined
}

function extractTemplateFromParts(
  filePath: string,
  entries: Map<string, Buffer>,
  documentXml: string,
  relsXml: string
): DocTemplate | null {
  const stylesXml = entries.get('word/styles.xml')?.toString('utf-8')
  const hasStyles = Boolean(stylesXml && /<w:styles\b/.test(stylesXml))
  let themeXml: string | undefined
  for (const [name, data] of entries) {
    if (/^word\/theme\/[^/]+\.xml$/i.test(name)) {
      const text = data.toString('utf-8')
      if (/<a:theme\b/.test(text)) {
        themeXml = text
        break
      }
    }
  }
  let headerXml: string | undefined
  let footerXmlRaw: string | undefined
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const tag = match[0]
    const type = tag.match(/Type="([^"]+)"/)?.[1] || ''
    if (!/\/(header|footer)$/i.test(type)) continue
    const target = tag.match(/Target="([^"]+)"/)?.[1]
    if (!target) continue
    const normalized = decodeXml(target).replace(/^\.\//, '').replace(/^\//, '')
    const entryName = /^word\//i.test(normalized) ? normalized : `word/${normalized}`
    const xml = entries.get(entryName)?.toString('utf-8')
    if (!xml) continue
    if (/\/header$/i.test(type) && !headerXml) headerXml = xml
    if (/\/footer$/i.test(type) && !footerXmlRaw) footerXmlRaw = xml
  }
  const headerText = headerXml ? plainXmlText(headerXml).replace(/\s+/g, ' ').trim().slice(0, 1000) : ''
  const footerText = footerXmlRaw ? plainXmlText(footerXmlRaw).replace(/\s+/g, ' ').trim().slice(0, 1000) : ''
  const hasPageNumbers = Boolean(
    footerXmlRaw && (/<w:instrText\b[^>]*>\s*PAGE\b/i.test(footerXmlRaw) || /w:instr="\s*PAGE\b/i.test(footerXmlRaw))
  )
  const safeStyles = hasStyles ? stylesXml : undefined
  const bodyFont = safeStyles
    ? firstStyleFont(safeStyles, 'Normal') || firstStyleFont(safeStyles)
    : undefined
  const headingFont = safeStyles ? firstStyleFont(safeStyles, 'Heading1') || firstStyleFont(safeStyles, 'Title') : undefined
  const fontSizePt = safeStyles ? firstStyleSize(safeStyles) || firstStyleSize(safeStyles, 'Normal') : undefined
  const textColor = safeStyles ? styleColorFromXml(safeStyles, 'Normal') : undefined
  const headingColor = safeStyles
    ? styleColorFromXml(safeStyles, 'Heading1') || styleColorFromXml(safeStyles, 'Title')
    : undefined
  const accentColor = safeStyles
    ? styleColorFromXml(safeStyles, 'Quote') || styleColorFromXml(safeStyles, 'Hyperlink')
    : undefined
  const pgSz = xmlTagAttributes(documentXml, 'pgSz')
  const pageWidth = Number(pgSz.w)
  const pageHeight = Number(pgSz.h)
  const pgMar = xmlTagAttributes(documentXml, 'pgMar')
  const margins = {
    top: Number(pgMar.top),
    right: Number(pgMar.right),
    bottom: Number(pgMar.bottom),
    left: Number(pgMar.left),
  }
  const hasMargins = Object.values(margins).every((value) => Number.isFinite(value) && value >= 0)
  let marginPreset: DocTemplate['marginPreset']
  if (hasMargins) {
    const average = (margins.top + margins.right + margins.bottom + margins.left) / 4
    marginPreset = average <= 950 ? 'narrow' : average >= 1580 ? 'wide' : 'normal'
  }
  let pageSize: DocTemplate['pageSize']
  if (Number.isFinite(pageWidth) && pageWidth > 0) {
    pageSize = Math.abs(pageWidth - 11906) < Math.abs(pageWidth - 12240) ? 'a4' : 'letter'
  }
  const template = normalizeDocTemplate({
    name: path.basename(filePath, path.extname(filePath)) || 'Word template',
    sourcePath: filePath,
    uploadedAt: Date.now(),
    stylesXml: safeStyles,
    themeXml,
    headerXml,
    footerXml: footerXmlRaw,
    fontFamily: bodyFont,
    headingFontFamily: headingFont,
    fontSizePt,
    textColor,
    headingColor,
    accentColor,
    pageWidth: Number.isFinite(pageWidth) && pageWidth > 0 ? pageWidth : undefined,
    pageHeight: Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : undefined,
    margins: hasMargins ? margins : undefined,
    pageSize,
    marginPreset,
    headerText: headerText || undefined,
    footerText: footerText || undefined,
    hasPageNumbers: hasPageNumbers || undefined,
  })
  return template
}

/** Extract formatting (styles, theme, fonts, page setup, header/footer) from a DOCX file. */
export function extractDocxTemplate(filePath: string): DocTemplate {
  const entries = readZip(fs.readFileSync(filePath))
  const documentXml = entries.get('word/document.xml')?.toString('utf-8') || ''
  const relsXml = entries.get('word/_rels/document.xml.rels')?.toString('utf-8') || ''
  return (
    extractTemplateFromParts(filePath, entries, documentXml, relsXml) ||
    normalizeDocTemplate({ name: path.basename(filePath, path.extname(filePath)) || 'Word template', sourcePath: filePath })!
  )
}

export function readDocx(filePath: string): DocDocument {
  return readDocxBuffer(fs.readFileSync(filePath), {
    name: path.basename(filePath),
    filePath,
  })
}

/** Parse a DOCX package from an uploaded buffer (drag & drop / file input). */
export function readDocxBuffer(
  buffer: Buffer,
  options: { name?: string; filePath?: string } = {}
): DocDocument {
  const displayName = options.name || (options.filePath ? path.basename(options.filePath) : 'Untitled document')
  const entries = readZip(buffer)
  const documentXml = entries.get('word/document.xml')?.toString('utf-8')
  if (!documentXml) throw new Error('This .docx file has no word/document.xml part')
  const relationships = new Map<string, string>()
  const relsXml = entries.get('word/_rels/document.xml.rels')?.toString('utf-8') || ''
  // Relationship attributes can appear in any order (Word and generators
  // differ), so read Id and Target independently per tag.
  for (const match of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const tag = match[0]
    const id = tag.match(/\bId="([^"]+)"/)?.[1]
    const target = tag.match(/\bTarget="([^"]+)"/)?.[1]
    if (id && target) relationships.set(id, decodeXml(target))
  }
  const numbering = new Map<string, string>()
  const numberingXml = entries.get('word/numbering.xml')?.toString('utf-8') || ''
  for (const match of numberingXml.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const numId = match[1]
    const abstractId = match[2].match(/<w:abstractNumId\s+w:val="(\d+)"/)?.[1]
    if (!abstractId) continue
    const abstractMatch = numberingXml.match(
      new RegExp(`<w:abstractNum\\b[^>]*w:abstractNumId="${abstractId}"[^>]*>([\\s\\S]*?)</w:abstractNum>`)
    )
    if (!abstractMatch) continue
    for (const level of abstractMatch[1].matchAll(/<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      const format = level[2].match(/<w:numFmt\s+w:val="([^"]+)"/)?.[1] || 'bullet'
      numbering.set(`${numId}:${level[1]}`, format)
    }
  }

  const bodyXml = documentXml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/)?.[1] || documentXml
  const blocks: DocBlock[] = []
  // Self-closing <w:p .../> must be matched separately. Without that branch a
  // paragraph regex starting at an empty paragraph swallowed the entire table
  // that followed it, so imported Word tables arrived as loose cells.
  const bodyPattern = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[^>]*\/>|<w:p\b[\s\S]*?<\/w:p>/g
  let match: RegExpExecArray | null
  while ((match = bodyPattern.exec(bodyXml))) {
    const xml = match[0]
    if (xml.startsWith('<w:tbl')) {
      const table = tableFromXml(xml, relationships)
      if (table) blocks.push(table)
      continue
    }
    if (/^<w:p\b[^>]*\/>$/.test(xml)) continue
    const hasPageBreak = /<w:br\s+w:type="page"\s*\/>/.test(xml)
    const image = imageBlockFromParagraph(xml, relationships, entries)
    if (image) {
      blocks.push(image)
      if (hasPageBreak) blocks.push(createDocBlock({ type: 'page-break', html: '' }))
      continue
    }
    const html = runsToHtml(xml, relationships)
    if (hasPageBreak) blocks.push(createDocBlock({ type: 'page-break', html: '' }))
    const type = paragraphType(xml, numbering)
    if (type === 'divider' && !html.replace(/<[^>]+>/g, '').trim()) {
      blocks.push(createDocBlock({ type: 'divider', html: '' }))
      continue
    }
    if (!html.replace(/<[^>]+>/g, '').trim() && !/<br>/.test(html)) continue
    // The writer stores an image caption as the Caption-styled paragraph right
    // after the drawing. Re-attach it to the image so captions round-trip.
    if (type === 'caption' && blocks.length > 0) {
      const previous = blocks[blocks.length - 1]
      if (previous.type === 'image' && previous.image && !previous.image.caption) {
        previous.image = { ...previous.image, caption: htmlToPlainText(html).trim() }
        continue
      }
    }
    blocks.push(createDocBlock({ type, html }))
  }

  const baseName = path.basename(displayName, path.extname(displayName)) || 'Untitled document'
  if (blocks.length === 0) {
    blocks.push(createDocBlock({ type: 'title', html: escapeDocHtml(baseName) }))
    blocks.push(createDocBlock({ type: 'paragraph', html: '' }))
  }
  const templateSource = options.filePath || displayName
  const template = extractTemplateFromParts(templateSource, entries, documentXml, relsXml)
  const document = createDocDocument(titleFromBlocks(blocks), {
    blocks,
    source: 'docx',
    originalPath: options.filePath,
    template: template || undefined,
  })
  if (template?.pageSize) document.page.size = template.pageSize
  if (template?.marginPreset) document.page.margins = template.marginPreset
  return document
}

export function docxDataUrl(buffer: Buffer): string {
  return `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${buffer.toString('base64')}`
}
