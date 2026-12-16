import * as fs from 'fs'
import { createZip, type ZipEntry } from '../research/docx'
import type { DocDocument } from '../../shared/docs'
import type { DesignDocument, DesignNode } from '../../shared/design'

/**
 * Minimal dependency-free PPTX (OOXML) writer built on `createZip`.
 * ponytail: produces clean text/shape slides; upgrade to pptxgenjs if charts,
 * embedded images or master animations are ever needed.
 */

export interface PptxSlide {
  title: string
  bullets: string[]
  background?: string
  accent?: string
}

const SLIDE_W = 12192000 // 13.333 in (16:9 widescreen, EMUs)
const SLIDE_H = 6858000  // 7.5 in
const EMU_PER_IN = 914400

function escapeXml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function stripHtml(value: string): string {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeHex(color: string | undefined, fallback: string): string {
  const match = String(color ?? '').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!match) return fallback
  const hex = match[1].toUpperCase()
  return hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex
}

function isDarkHex(hex: string): boolean {
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  return (r * 299 + g * 587 + b * 114) / 1000 < 140
}

function xmlPart(name: string, xml: string): ZipEntry {
  return { name, data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`, 'utf-8') }
}

function slideXml(slide: PptxSlide, isTitleSlide: boolean): string {
  const bg = normalizeHex(slide.background, isTitleSlide ? '0F172A' : 'FFFFFF')
  const dark = isDarkHex(bg)
  const fg = dark ? 'F8FAFC' : '0F172A'
  const muted = dark ? 'CBD5E1' : '475569'
  const accent = normalizeHex(slide.accent, '7AA2F7')

  const bulletParagraphs = slide.bullets
    .filter(Boolean)
    .slice(0, 12)
    .map(
      (line) => `<a:p>
        <a:pPr marL="228600" indent="-171450" algn="l"><a:spcAft><a:spcPts val="800"/></a:spcAft></a:pPr>
        <a:r><a:rPr lang="en-US" sz="${isTitleSlide ? 2000 : 1800}" dirty="0"><a:solidFill><a:srgbClr val="${muted}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${isTitleSlide ? '' : '• '}${escapeXml(line)}</a:t></a:r>
      </a:p>`
    )
    .join('')

  const titleTop = isTitleSlide ? 2100000 : 457200
  const titleHeight = isTitleSlide ? 1600000 : 914400
  const bodyTop = isTitleSlide ? 3850000 : 1550000
  const bodyHeight = isTitleSlide ? 1600000 : 4700000

  return `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Accent"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="${isTitleSlide ? 1900000 : 1380000}"/><a:ext cx="1371600" cy="54000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="${accent}"/></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="${titleTop}"/><a:ext cx="${SLIDE_W - 1371600}" cy="${titleHeight}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr wrap="square" anchor="${isTitleSlide ? 'b' : 'ctr'}"/><a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="${isTitleSlide ? 4000 : 2800}" b="1" dirty="0"><a:solidFill><a:srgbClr val="${fg}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${escapeXml(slide.title)}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      ${
        bulletParagraphs
          ? `<p:sp>
        <p:nvSpPr><p:cNvPr id="4" name="Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="685800" y="${bodyTop}"/><a:ext cx="${SLIDE_W - 1371600}" cy="${bodyHeight}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr wrap="square" anchor="t"/><a:lstStyle/>${bulletParagraphs}</p:txBody>
      </p:sp>`
          : ''
      }
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`
}

function designNodeShapeXml(node: DesignNode, shapeId: number, scaleX: number, scaleY: number): string {
  if (!node.visible || node.opacity <= 0) return ''
  const x = Math.max(0, Math.round(node.x * scaleX))
  const y = Math.max(0, Math.round(node.y * scaleY))
  const w = Math.max(10000, Math.round(node.width * scaleX))
  const h = Math.max(10000, Math.round(node.height * scaleY))
  const rot = node.rotation ? ` rot="${Math.round(node.rotation * 60000)}"` : ''

  if (node.type === 'text') {
    const fg = normalizeHex(node.color, 'FFFFFF')
    const sz = Math.max(800, Math.min(9600, Math.round((node.fontSize || 16) * 75)))
    const algn = node.textAlign === 'center' ? 'ctr' : node.textAlign === 'right' ? 'r' : 'l'
    const bold = (node.fontWeight || 400) >= 600 ? ' b="1"' : ''
    const fill = node.fill && node.fill !== 'transparent' ? `<a:solidFill><a:srgbClr val="${normalizeHex(node.fill, '000000')}"/></a:solidFill>` : '<a:noFill/>'
    return `<p:sp>
      <p:nvSpPr><p:cNvPr id="${shapeId}" name="${escapeXml(node.name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm${rot}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill}</p:spPr>
      <p:txBody><a:bodyPr wrap="square" anchor="t"/><a:lstStyle/>
        <a:p><a:pPr algn="${algn}"/><a:r><a:rPr lang="en-US" sz="${sz}"${bold} dirty="0"><a:solidFill><a:srgbClr val="${fg}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${escapeXml(node.text || '')}</a:t></a:r></a:p>
      </p:txBody>
    </p:sp>`
  }

  if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse' || node.type === 'line') {
    const prst = node.type === 'ellipse' ? 'ellipse' : node.radius > 4 ? 'roundRect' : 'rect'
    const fillColor = node.type === 'line' ? node.stroke : node.fill
    const fill =
      fillColor && fillColor !== 'transparent'
        ? `<a:solidFill><a:srgbClr val="${normalizeHex(fillColor, '7AA2F7')}"/></a:solidFill>`
        : '<a:noFill/>'
    const stroke =
      node.type !== 'line' && node.stroke && node.stroke !== 'transparent' && node.strokeWidth > 0
        ? `<a:ln w="${Math.round(node.strokeWidth * 9525)}"><a:solidFill><a:srgbClr val="${normalizeHex(node.stroke, '334155')}"/></a:solidFill></a:ln>`
        : '<a:ln><a:noFill/></a:ln>'
    return `<p:sp>
      <p:nvSpPr><p:cNvPr id="${shapeId}" name="${escapeXml(node.name)}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
      <p:spPr><a:xfrm${rot}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${node.type === 'line' ? Math.max(9525, Math.round((node.strokeWidth || 1) * 9525)) : h}"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${fill}${stroke}</p:spPr>
    </p:sp>`
  }
  return ''
}

function buildPptxBuffer(title: string, slideXmls: string[], slideW = SLIDE_W, slideH = SLIDE_H): Buffer {
  const count = Math.max(1, slideXmls.length)
  const slideRels = slideXmls
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`
    )
    .join('')
  const slideIdLst = slideXmls.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('')
  const slideOverrides = slideXmls
    .map(
      (_, i) =>
        `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`
    )
    .join('')

  const entries: ZipEntry[] = [
    xmlPart(
      '[Content_Types].xml',
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  ${slideOverrides}
</Types>`
    ),
    xmlPart(
      '_rels/.rels',
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`
    ),
    xmlPart(
      'docProps/core.xml',
      `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>${escapeXml(title)}</dc:title>
  <dc:creator>Ariadne Browser</dc:creator>
</cp:coreProperties>`
    ),
    xmlPart(
      'ppt/presentation.xml',
      `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slideIdLst}</p:sldIdLst>
  <p:sldSz cx="${slideW}" cy="${slideH}" type="screen16x9"/>
  <p:notesSz cx="${SLIDE_H}" cy="${SLIDE_W}"/>
</p:presentation>`
    ),
    xmlPart(
      'ppt/_rels/presentation.xml.rels',
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId${count + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  ${slideRels}
</Relationships>`
    ),
    xmlPart(
      'ppt/slideMasters/slideMaster1.xml',
      `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`
    ),
    xmlPart(
      'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`
    ),
    xmlPart(
      'ppt/slideLayouts/slideLayout1.xml',
      `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`
    ),
    xmlPart(
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`
    ),
    xmlPart(
      'ppt/theme/theme1.xml',
      `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Ariadne">
  <a:themeElements>
    <a:clrScheme name="Ariadne">
      <a:dk1><a:srgbClr val="0F172A"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1E293B"/></a:dk2><a:lt2><a:srgbClr val="F1F5F9"/></a:lt2>
      <a:accent1><a:srgbClr val="7AA2F7"/></a:accent1><a:accent2><a:srgbClr val="2AC3DE"/></a:accent2>
      <a:accent3><a:srgbClr val="9ECE6A"/></a:accent3><a:accent4><a:srgbClr val="E0AF68"/></a:accent4>
      <a:accent5><a:srgbClr val="F7768E"/></a:accent5><a:accent6><a:srgbClr val="BB9AF7"/></a:accent6>
      <a:hlink><a:srgbClr val="7AA2F7"/></a:hlink><a:folHlink><a:srgbClr val="BB9AF7"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Ariadne">
      <a:majorFont><a:latin typeface="Calibri"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Ariadne">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`
    ),
  ]

  slideXmls.forEach((xml, i) => {
    entries.push(xmlPart(`ppt/slides/slide${i + 1}.xml`, xml))
    entries.push(
      xmlPart(
        `ppt/slides/_rels/slide${i + 1}.xml.rels`,
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`
      )
    )
  })

  return createZip(entries)
}

export function writePptxFromSlides(filePath: string, title: string, slides: PptxSlide[]): void {
  const list = slides.length > 0 ? slides : [{ title, bullets: [] }]
  const xmls = list.map((slide, idx) => slideXml(slide, idx === 0))
  fs.writeFileSync(filePath, buildPptxBuffer(title, xmls))
}

export function docToSlides(document: DocDocument): PptxSlide[] {
  const slides: PptxSlide[] = []
  let current: PptxSlide = { title: document.title || 'Untitled presentation', bullets: [] }
  let hasContent = false
  let awaitingTitle = false

  for (const block of document.blocks) {
    const text = stripHtml(block.html)
    if (block.type === 'title') {
      current.title = text || current.title
      continue
    }
    if (block.type === 'subtitle') {
      if (text) current.bullets.push(text)
      continue
    }
    if (block.type === 'page-break') {
      if (hasContent || current.bullets.length > 0) slides.push(current)
      current = { title: '', bullets: [] }
      hasContent = false
      awaitingTitle = true
      continue
    }
    if (block.type === 'heading1' || block.type === 'heading2') {
      if (awaitingTitle && text) {
        current.title = text
        awaitingTitle = false
      } else if (text) {
        current.bullets.push(text)
      }
      hasContent = true
      continue
    }
    if (!text) continue
    hasContent = true
    current.bullets.push(text)
    if (current.bullets.length >= 8) {
      slides.push(current)
      current = { title: `${current.title} (cont.)`, bullets: [] }
      hasContent = false
    }
  }
  if (awaitingTitle && !current.title) current.title = document.title || 'Slide'
  if (hasContent || current.bullets.length > 0 || slides.length === 0) slides.push(current)
  return slides
}

export function writePptxFromDoc(filePath: string, document: DocDocument): number {
  const slides = docToSlides(document)
  writePptxFromSlides(filePath, document.title || 'Presentation', slides)
  return slides.length
}

export function writePptxFromDesign(filePath: string, design: DesignDocument): number {
  const w = Math.max(320, design.width || 1440)
  const h = Math.max(200, design.height || 900)
  const slideW = Math.round((w / 144) * EMU_PER_IN)
  const slideH = Math.round((h / 144) * EMU_PER_IN)
  const scaleX = slideW / w
  const scaleY = slideH / h

  const slideXmls = design.pages.map((page) => {
    const bg = normalizeHex(page.background, '0B0D12')
    const shapes = page.nodes
      .map((node, i) => designNodeShapeXml(node, i + 2, scaleX, scaleY))
      .filter(Boolean)
      .join('')
    return `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${shapes}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`
  })
  fs.writeFileSync(filePath, buildPptxBuffer(design.title || 'Design', slideXmls, slideW, slideH))
  return slideXmls.length
}
