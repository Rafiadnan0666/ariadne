import * as fs from 'fs'
import * as zlib from 'zlib'

/**
 * Dependency-free DOCX writer and HTML snapshot exporter.
 *
 * A DOCX is an OPC (ZIP) package of XML parts. Writing the handful of parts a
 * manuscript needs keeps the export small and avoids a runtime dependency on a
 * document library. The output opens in Word, LibreOffice and Google Docs.
 */

export interface ExportSection {
  heading: string
  body: string
}

export interface ExportReference {
  text: string
  number?: number
}

export interface DocumentExportInput {
  title: string
  subtitle?: string
  abstract?: string
  sections: ExportSection[]
  references?: ExportReference[]
  author?: string
  date?: string
  footerNote?: string
}

function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/* ------------------------------------------------------------------ ZIP ---- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

export interface ZipEntry {
  name: string
  data: Buffer
}

function dosDateTime(date: Date): { time: number; date: number } {
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    Math.floor(date.getSeconds() / 2)
  const day =
    (((date.getFullYear() - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f)
  return { time, date: day }
}

export function createZip(entries: ZipEntry[]): Buffer {
  const now = new Date()
  const { time, date } = dosDateTime(now)
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf-8')
    const data = entry.data
    const compressed = zlib.deflateRawSync(data, { level: 9 })
    const useDeflate = compressed.length < data.length
    const payload = useDeflate ? compressed : data
    const method = useDeflate ? 8 : 0
    const crc = crc32(data)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(time, 10)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(payload.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, name, payload)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(time, 12)
    central.writeUInt16LE(date, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(payload.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, name)

    offset += local.length + name.length + payload.length
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, end])
}

/* ---------------------------------------------------------- Wordprocessing ---- */

interface RunStyle {
  bold?: boolean
  italic?: boolean
  code?: boolean
  link?: boolean
}

function runXml(text: string, style: RunStyle = {}): string {
  if (!text) return ''
  const props: string[] = []
  if (style.bold) props.push('<w:b/>')
  if (style.italic) props.push('<w:i/>')
  if (style.code) {
    props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>')
    props.push('<w:sz w:val="20"/>')
    props.push('<w:color w:val="C7254E"/>')
  }
  if (style.link) props.push('<w:color w:val="1F5FBF"/><w:u w:val="single"/>')
  const rPr = props.length > 0 ? `<w:rPr>${props.join('')}</w:rPr>` : ''
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`
}

const TOKEN = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\n]+\*|_[^_\n]+_|`[^`\n]+`|\[[^\]]+\]\([^)]+\))/g

function inlineRuns(text: string): string {
  const runs: string[] = []
  let last = 0
  const source = String(text ?? '')
  for (const match of source.matchAll(TOKEN)) {
    if (match.index === undefined) continue
    if (match.index > last) runs.push(runXml(source.slice(last, match.index)))
    const token = match[0]
    if (token.startsWith('**') || token.startsWith('__')) {
      runs.push(runXml(token.slice(2, -2), { bold: true }))
    } else if (token.startsWith('`')) {
      runs.push(runXml(token.slice(1, -1), { code: true }))
    } else if (token.startsWith('[')) {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      if (link) {
        runs.push(runXml(link[1], { link: true }))
        if (link[2] && link[2] !== link[1]) runs.push(runXml(` (${link[2]})`))
      } else {
        runs.push(runXml(token))
      }
    } else {
      runs.push(runXml(token.slice(1, -1), { italic: true }))
    }
    last = match.index + token.length
  }
  if (last < source.length) runs.push(runXml(source.slice(last)))
  return runs.join('')
}

function paragraph(
  text: string,
  options: { style?: string; align?: string; indent?: number; hanging?: number; spaceAfter?: number; border?: boolean } = {}
): string {
  const pPr: string[] = []
  if (options.style) pPr.push(`<w:pStyle w:val="${options.style}"/>`)
  if (options.align) pPr.push(`<w:jc w:val="${options.align}"/>`)
  if (options.indent !== undefined || options.hanging !== undefined) {
    const attrs: string[] = []
    if (options.indent !== undefined) attrs.push(`w:left="${options.indent}"`)
    if (options.hanging !== undefined) attrs.push(`w:hanging="${options.hanging}"`)
    pPr.push(`<w:ind ${attrs.join(' ')}/>`)
  }
  if (options.spaceAfter !== undefined) pPr.push(`<w:spacing w:after="${options.spaceAfter}"/>`)
  if (options.border) pPr.push('<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="D5D0C7"/></w:pBdr>')
  return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${inlineRuns(text)}</w:p>`
}

function tableXml(rows: string[][]): string {
  const width = 9360
  const cols = Math.max(...rows.map((row) => row.length))
  const colWidth = Math.floor(width / Math.max(1, cols))
  const border =
    '<w:tblBorders>' +
    ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="C9C4BA"/>`)
      .join('') +
    '</w:tblBorders>'
  const parts = [
    `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/>${border}<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>`,
    ...Array.from({ length: cols }, () => `<w:gridCol w:w="${colWidth}"/>`),
    '</w:tblGrid>',
  ]
  rows.forEach((row, rowIndex) => {
    parts.push('<w:tr>')
    for (let column = 0; column < cols; column++) {
      const cell = row[column] || ''
      const shaded = rowIndex === 0 ? '<w:shd w:val="clear" w:color="auto" w:fill="F2EEE5"/>' : ''
      parts.push(
        `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>${shaded}</w:tcPr>${paragraph(
          cell,
          { style: rowIndex === 0 ? 'TableHeader' : 'TableText', spaceAfter: 0 }
        )}</w:tc>`
      )
    }
    parts.push('</w:tr>')
  })
  parts.push('</w:tbl>')
  parts.push(paragraph('', { spaceAfter: 0 }))
  return parts.join('')
}

function markdownBlocks(markdown: string): string {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    const trimmed = line.trim()

    if (!trimmed) {
      index++
      continue
    }

    if (/^```/.test(trimmed)) {
      const language = trimmed.replace(/^```/, '').trim()
      index++
      const code: string[] = []
      while (index < lines.length && !/^```/.test(lines[index].trim())) {
        code.push(lines[index])
        index++
      }
      if (index < lines.length) index++
      if (language) out.push(paragraph(language, { style: 'Caption' }))
      for (const codeLine of code) {
        out.push(paragraph(codeLine || ' ', { style: 'CodeBlock' }))
      }
      continue
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push(paragraph('', { border: true, spaceAfter: 120 }))
      index++
      continue
    }

    const heading = line.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      const level = Math.min(3, heading[1].length)
      out.push(paragraph(heading[2], { style: `Heading${level}` }))
      index++
      continue
    }

    if (/^>\s?/.test(trimmed)) {
      const quote: string[] = []
      while (index < lines.length && /^>\s?/.test(lines[index].trim())) {
        quote.push(lines[index].trim().replace(/^>\s?/, ''))
        index++
      }
      out.push(paragraph(quote.join(' '), { style: 'Quote' }))
      continue
    }

    // Pipe tables. Require a separator row so ordinary prose with pipes is not
    // turned into a table.
    if (trimmed.includes('|') && index + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*\|?\s*$/.test(lines[index + 1])) {
      const header = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
      index += 2
      const rows: string[][] = [header]
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(lines[index].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()))
        index++
      }
      out.push(tableXml(rows))
      continue
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (index < lines.length && /^[-*+]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^[-*+]\s+/, ''))
        index++
      }
      for (const item of items) {
        out.push(paragraph(`•\t${item}`, { indent: 720, hanging: 360, spaceAfter: 60 }))
      }
      continue
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: string[] = []
      while (index < lines.length && /^\d+[.)]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+[.)]\s+/, ''))
        index++
      }
      items.forEach((item, itemIndex) => {
        out.push(paragraph(`${itemIndex + 1}.\t${item}`, { indent: 720, hanging: 360, spaceAfter: 60 }))
      })
      continue
    }

    // Regular paragraph: gather consecutive non-special lines so soft wraps
    // become one paragraph, while explicit blank lines stay as breaks.
    const paragraphLines = [trimmed]
    index++
    while (index < lines.length) {
      const next = lines[index]
      const nextTrimmed = next.trim()
      if (!nextTrimmed) break
      if (/^(#{1,4})\s+|^```|^>\s?|^[-*+]\s+|^\d+[.)]\s+|^(-{3,}|\*{3,}|_{3,})$/.test(nextTrimmed)) break
      if (nextTrimmed.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*\|?\s*$/.test(lines[index + 1] || '')) break
      paragraphLines.push(nextTrimmed)
      index++
    }
    out.push(paragraph(paragraphLines.join(' ')))
  }
  return out.join('')
}

export const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:after="180" w:line="480" w:lineRule="auto"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Subtitle"/><w:pPr><w:jc w:val="center"/><w:spacing w:before="1800" w:after="240" w:line="360" w:lineRule="auto"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="360" w:line="360" w:lineRule="auto"/></w:pPr><w:rPr><w:i/><w:sz w:val="28"/><w:szCs w:val="28"/><w:color w:val="4D4A43"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="260" w:after="100" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="220" w:after="80" w:line="360" w:lineRule="auto"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:i/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:right="720"/><w:spacing w:before="120" w:after="120"/></w:pPr><w:rPr><w:i/><w:color w:val="4D4A43"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="CodeBlock"><w:name w:val="Code Block"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F5F2EC"/><w:spacing w:after="0" w:line="260" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="Caption"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="80" w:line="280" w:lineRule="auto"/></w:pPr><w:rPr><w:i/><w:sz w:val="20"/><w:color w:val="6A655C"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="260" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="TableHeader"><w:name w:val="Table Header"/><w:basedOn w:val="TableText"/><w:pPr><w:spacing w:after="0" w:line="260" w:lineRule="auto"/></w:pPr><w:rPr><w:b/><w:sz w:val="20"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60" w:line="360" w:lineRule="auto"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Bibliography"><w:name w:val="Bibliography"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:hanging="720"/><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="22"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Meta"><w:name w:val="Meta"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:after="80" w:line="300" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="22"/><w:color w:val="6A655C"/></w:rPr></w:style>
</w:styles>`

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
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t xml:space="preserve"> of </w:t></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:t>1</w:t></w:r>
    <w:r><w:rPr><w:sz w:val="18"/><w:color w:val="8A857B"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>`
}

export function buildDocumentXml(input: DocumentExportInput): string {
  const date = input.date || new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  const author = input.author || 'Ariadne Research'
  const body: string[] = []

  body.push(paragraph(input.title || 'Untitled paper', { style: 'Title' }))
  if (input.subtitle) body.push(paragraph(input.subtitle, { style: 'Subtitle' }))
  body.push(paragraph(author, { style: 'Meta' }))
  body.push(paragraph(date, { style: 'Meta' }))
  body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')

  if (input.abstract) {
    body.push(paragraph('Abstract', { style: 'Heading1' }))
    body.push(paragraph(input.abstract, { indent: 0 }))
  }

  for (const section of input.sections) {
    if (!section.heading && !section.body) continue
    if (section.heading) body.push(paragraph(section.heading, { style: 'Heading1' }))
    body.push(markdownBlocks(section.body))
  }

  if (input.references && input.references.length > 0) {
    body.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
    body.push(paragraph('References', { style: 'Heading1' }))
    for (const reference of input.references) {
      const prefix = reference.number ? `[${reference.number}]  ` : ''
      body.push(paragraph(`${prefix}${reference.text}`, { style: 'Bibliography' }))
    }
  }

  if (input.footerNote) {
    body.push(paragraph(input.footerNote, { style: 'Caption' }))
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${body.join('\n    ')}
    <w:sectPr>
      <w:footerReference w:type="default" r:id="rId1"/>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
      <w:cols w:space="720"/>
      <w:docGrid w:linePitch="360"/>
    </w:sectPr>
  </w:body>
</w:document>`
}

export function writeDocx(filePath: string, input: DocumentExportInput): void {
  const coreDate = new Date().toISOString()
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`

  const packageRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`

  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>`

  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${escapeXml(input.title)}</dc:title>
  <dc:creator>${escapeXml(input.author || 'Ariadne Research')}</dc:creator>
  <dc:description>${escapeXml(input.abstract || '')}</dc:description>
  <cp:lastModifiedBy>Ariadne</cp:lastModifiedBy>
  <dcterms:created xsi:type="dcterms:W3CDTF">${coreDate}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${coreDate}</dcterms:modified>
</cp:coreProperties>`

  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>Ariadne Browser</Application>
  <DocSecurity>0</DocSecurity>
  <ScaleCrop>false</ScaleCrop>
  <Company>Ariadne</Company>
  <AppVersion>0.4.0</AppVersion>
</Properties>`

  const zip = createZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf-8') },
    { name: '_rels/.rels', data: Buffer.from(packageRels, 'utf-8') },
    { name: 'docProps/core.xml', data: Buffer.from(core, 'utf-8') },
    { name: 'docProps/app.xml', data: Buffer.from(app, 'utf-8') },
    { name: 'word/document.xml', data: Buffer.from(buildDocumentXml(input), 'utf-8') },
    { name: 'word/styles.xml', data: Buffer.from(STYLES_XML, 'utf-8') },
    { name: 'word/footer1.xml', data: Buffer.from(footerXml(input.title), 'utf-8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(documentRels, 'utf-8') },
  ])
  fs.writeFileSync(filePath, zip)
}

/* ------------------------------------------------------------- HTML share ---- */

function inlineHtml(text: string): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2" rel="noopener">$1</a>')
}

export function markdownToHtml(markdown: string): string {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let index = 0
  let list: 'ul' | 'ol' | null = null
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`)
      list = null
    }
  }
  while (index < lines.length) {
    const line = lines[index]
    const trimmed = line.trim()
    if (!trimmed) {
      closeList()
      index++
      continue
    }
    if (/^```/.test(trimmed)) {
      closeList()
      index++
      const code: string[] = []
      while (index < lines.length && !/^```/.test(lines[index].trim())) {
        code.push(lines[index])
        index++
      }
      if (index < lines.length) index++
      out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`)
      continue
    }
    const heading = line.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      closeList()
      out.push(`<h${heading[1].length}>${inlineHtml(heading[2])}</h${heading[1].length}>`)
      index++
      continue
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      closeList()
      out.push('<hr/>')
      index++
      continue
    }
    if (/^>\s?/.test(trimmed)) {
      closeList()
      const quote: string[] = []
      while (index < lines.length && /^>\s?/.test(lines[index].trim())) {
        quote.push(lines[index].trim().replace(/^>\s?/, ''))
        index++
      }
      out.push(`<blockquote>${inlineHtml(quote.join(' '))}</blockquote>`)
      continue
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      if (list !== 'ul') {
        closeList()
        out.push('<ul>')
        list = 'ul'
      }
      out.push(`<li>${inlineHtml(trimmed.replace(/^[-*+]\s+/, ''))}</li>`)
      index++
      continue
    }
    if (/^\d+[.)]\s+/.test(trimmed)) {
      if (list !== 'ol') {
        closeList()
        out.push('<ol>')
        list = 'ol'
      }
      out.push(`<li>${inlineHtml(trimmed.replace(/^\d+[.)]\s+/, ''))}</li>`)
      index++
      continue
    }
    if (trimmed.includes('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*\|?\s*$/.test(lines[index + 1] || '')) {
      closeList()
      const header = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
      index += 2
      const rows: string[][] = []
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(lines[index].trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim()))
        index++
      }
      out.push('<table><thead><tr>' + header.map((cell) => `<th>${inlineHtml(cell)}</th>`).join('') + '</tr></thead><tbody>')
      for (const row of rows) out.push('<tr>' + row.map((cell) => `<td>${inlineHtml(cell)}</td>`).join('') + '</tr>')
      out.push('</tbody></table>')
      continue
    }
    closeList()
    const paragraphLines = [trimmed]
    index++
    while (index < lines.length) {
      const next = lines[index].trim()
      if (!next) break
      if (/^(#{1,4})\s+|^```|^>\s?|^[-*+]\s+|^\d+[.)]\s+|^(-{3,}|\*{3,}|_{3,})$/.test(next)) break
      paragraphLines.push(next)
      index++
    }
    out.push(`<p>${inlineHtml(paragraphLines.join(' '))}</p>`)
  }
  closeList()
  return out.join('\n')
}

export function writeShareHtml(filePath: string, input: DocumentExportInput, sessionTitle: string): void {
  const date = input.date || new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  const sections = input.sections
    .map((section) => `${section.heading ? `<h2>${escapeHtml(section.heading)}</h2>` : ''}${markdownToHtml(section.body)}`)
    .join('\n')
  const references = (input.references || [])
    .map((reference) => `<li>${reference.number ? `<span class="ref-number">[${reference.number}]</span> ` : ''}${inlineHtml(reference.text)}</li>`)
    .join('\n')
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(input.title)} · Ariadne</title>
<style>
  :root { color-scheme: light; --ink:#23211d; --muted:#6d675d; --line:#ddd7cb; --paper:#fbf9f4; --accent:#8a5a2b; }
  * { box-sizing: border-box; }
  body { margin:0; background:#efeae0; color:var(--ink); font: 17px/1.65 "Iowan Old Style", "Palatino Linotype", Georgia, serif; }
  main { max-width: 820px; margin: 48px auto; background: var(--paper); padding: 64px 72px 80px; box-shadow: 0 18px 60px rgba(34,28,18,.14); border: 1px solid var(--line); }
  header { border-bottom: 1px solid var(--line); margin-bottom: 32px; padding-bottom: 22px; }
  .eyebrow { font: 600 11px/1.2 ui-sans-serif, system-ui, sans-serif; letter-spacing:.14em; text-transform:uppercase; color:var(--accent); }
  h1 { font-size: 38px; line-height:1.12; margin: 12px 0 8px; letter-spacing:-.015em; }
  .subtitle { font-size: 20px; color:var(--muted); font-style: italic; margin: 0 0 14px; }
  .meta { font: 13px/1.5 ui-sans-serif, system-ui, sans-serif; color:var(--muted); }
  h2 { font-size: 23px; margin: 36px 0 10px; letter-spacing:-.01em; border-left: 3px solid var(--accent); padding-left: 12px; }
  h3 { font-size: 18px; margin: 26px 0 8px; }
  p { margin: 0 0 14px; }
  ul, ol { margin: 0 0 16px; padding-left: 26px; }
  li { margin: 4px 0; }
  blockquote { margin: 16px 0; padding: 8px 18px; border-left: 2px solid var(--line); color: var(--muted); font-style: italic; }
  code { font: .88em/1.4 "Cascadia Code", Consolas, monospace; background: #f1ece2; padding: 1px 5px; border-radius: 4px; }
  pre { background:#2b2823; color:#f5f0e7; padding:16px 18px; overflow:auto; border-radius:6px; }
  pre code { background:none; color:inherit; padding:0; }
  table { width:100%; border-collapse: collapse; margin: 18px 0 22px; font-size: 15px; }
  th, td { border: 1px solid var(--line); padding: 8px 10px; text-align:left; vertical-align: top; }
  th { background:#f2ede3; font-family: ui-sans-serif, system-ui, sans-serif; font-size: 13px; }
  .abstract { background:#f4efe5; border:1px solid var(--line); padding: 18px 22px; margin: 24px 0 8px; }
  .abstract h2 { border:0; padding:0; margin:0 0 8px; font-size: 16px; text-transform:uppercase; letter-spacing:.12em; font-family: ui-sans-serif, system-ui, sans-serif; color:var(--accent); }
  .references { margin-top: 44px; border-top: 1px solid var(--line); padding-top: 24px; }
  .references ol { list-style:none; padding:0; }
  .references li { padding-left: 42px; text-indent: -42px; margin: 0 0 14px; font-size: 15px; line-height:1.5; }
  .ref-number { color:var(--accent); font-weight:700; }
  footer { margin-top: 44px; color:var(--muted); font: 12px/1.5 ui-sans-serif, system-ui, sans-serif; border-top:1px solid var(--line); padding-top:16px; }
  @media print { body { background:white; } main { box-shadow:none; border:0; margin:0; max-width:none; padding: 36px 48px; } }
</style>
</head>
<body>
<main>
  <header>
    <div class="eyebrow">Ariadne · ${escapeHtml(sessionTitle)}</div>
    <h1>${escapeHtml(input.title)}</h1>
    ${input.subtitle ? `<p class="subtitle">${escapeHtml(input.subtitle)}</p>` : ''}
    <div class="meta">${escapeHtml(input.author || 'Ariadne Research')} · ${escapeHtml(date)}</div>
  </header>
  ${input.abstract ? `<section class="abstract"><h2>Abstract</h2>${markdownToHtml(input.abstract)}</section>` : ''}
  ${sections}
  ${references ? `<section class="references"><h2>References</h2><ol>${references}</ol></section>` : ''}
  <footer>${escapeHtml(input.footerNote || 'Generated locally by Ariadne Browser. Citations follow the selected CSL-style format.')}</footer>
</main>
</body>
</html>`
  fs.writeFileSync(filePath, html, 'utf-8')
}
