import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type {
  DesignAnimation,
  DesignAnimationEasing,
  DesignAnimationTrigger,
  DesignAnimationType,
  DesignDocument,
  DesignGuide,
  DesignNode,
  DesignNodeType,
  DesignOperation,
  DesignPage,
  DesignRect,
  DesignState,
  DesignStrokeStyle,
} from '../../../shared/design'
import {
  activeDesignPage,
  buildDesignTemplate,
  designBounds,
  designDescendantIds,
  designExportBounds,
  designNodeIsVisible,
  designRootAncestor,
  designViewportPoint,
  resizeDesignRect,
  snapDesignRect,
} from '../../../shared/design'
import { Icon } from '../Icon'
import { ShareDialog } from './ShareDialog'
import { StudioModal } from './StudioModal'
import { useLiveSession, type LiveCursor } from './useLiveSession'

type Tool = 'select' | 'hand' | 'rect' | 'ellipse' | 'text' | 'line' | 'frame'
type NoticeKind = 'info' | 'success' | 'error' | 'warning'

interface DesignWorkspaceProps {
  active: boolean
  liveInvite?: string
  onPageChange: (page: 'ai' | 'design' | 'docs') => void
  onClose: () => void
  notify: (message: string, kind?: NoticeKind) => void
}

interface Point {
  x: number
  y: number
}

type Interaction =
  | { kind: 'pan'; startX: number; startY: number; panX: number; panY: number }
  | {
      kind: 'draw'
      start: Point
      type: DesignNodeType
      draft: { x: number; y: number; width: number; height: number }
    }
  | {
      kind: 'move'
      start: Point
      origins: Record<string, { x: number; y: number }>
      bounds: DesignRect
      history: DesignDocument
      moved: boolean
    }
  | {
      kind: 'resize'
      start: Point
      node: DesignNode
      dir: string
      rect: DesignRect
      history: DesignDocument
      moved: boolean
      members: Array<{ id: string; rect: DesignRect }>
    }
  | {
      kind: 'rotate'
      node: DesignNode
      center: Point
      startAngle: number
      history: DesignDocument
      moved: boolean
    }
  | {
      kind: 'marquee'
      start: Point
      current: Point
      additive: boolean
      moved: boolean
      base: string[]
    }

const HANDLES: Array<{ dir: string; x: number; y: number; cursor: string }> = [
  { dir: 'nw', x: 0, y: 0, cursor: 'nwse-resize' },
  { dir: 'n', x: 0.5, y: 0, cursor: 'ns-resize' },
  { dir: 'ne', x: 1, y: 0, cursor: 'nesw-resize' },
  { dir: 'e', x: 1, y: 0.5, cursor: 'ew-resize' },
  { dir: 'se', x: 1, y: 1, cursor: 'nwse-resize' },
  { dir: 's', x: 0.5, y: 1, cursor: 'ns-resize' },
  { dir: 'sw', x: 0, y: 1, cursor: 'nesw-resize' },
  { dir: 'w', x: 0, y: 0.5, cursor: 'ew-resize' },
]

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

interface FramePreset {
  id: string
  label: string
  width: number
  height: number
  shape: 'landscape' | 'portrait' | 'square'
}

const FRAME_PRESETS: FramePreset[] = [
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900, shape: 'landscape' },
  { id: 'iphone', label: 'iPhone', width: 390, height: 844, shape: 'portrait' },
  { id: 'tablet', label: 'Tablet', width: 768, height: 1024, shape: 'portrait' },
  { id: 'slide', label: 'Presentation', width: 1280, height: 720, shape: 'landscape' },
  { id: 'square', label: 'Square', width: 1080, height: 1080, shape: 'square' },
  { id: 'laptop', label: 'Laptop', width: 1280, height: 800, shape: 'landscape' },
]

const STARTER_TEMPLATES: Array<{
  title: string
  subtitle: string
  prompt: string
  width: number
  height: number
  accent: string
}> = [
  {
    title: 'SaaS landing',
    subtitle: 'Hero, features, testimonials',
    prompt: 'A polished SaaS landing page for a modern product with hero, features and customer testimonials',
    width: 1440,
    height: 1024,
    accent: '#7aa2f7',
  },
  {
    title: 'Analytics dashboard',
    subtitle: 'KPIs, charts, sidebar',
    prompt: 'A calm analytics dashboard for a climate startup, dark mode, one accent colour',
    width: 1440,
    height: 900,
    accent: '#5fd38d',
  },
  {
    title: 'Mobile app',
    subtitle: '390 × 844 phone screen',
    prompt: 'A polished daily habit tracker mobile app screen',
    width: 390,
    height: 844,
    accent: '#f5a97f',
  },
  {
    title: 'Portfolio',
    subtitle: 'Case studies and contact',
    prompt: 'A minimal design portfolio landing page for a product designer',
    width: 1440,
    height: 1024,
    accent: '#c6a0f6',
  },
]

const GLYPHS: Record<string, React.ReactNode> = {
  select: <path d="M5 3l14 8-6 1.5L10 19z" />,
  hand: (
    <path d="M8 12V6a1.5 1.5 0 013 0v5M11 11V5a1.5 1.5 0 013 0v6M14 11V7a1.5 1.5 0 013 0v7a6 6 0 01-6 6h-1a6 6 0 01-5-3l-2-4a1.6 1.6 0 012.6-1.8L8 14" />
  ),
  rect: <rect x="4" y="6" width="16" height="12" rx="2" />,
  ellipse: <circle cx="12" cy="12" r="8" />,
  text: <path d="M5 5h14M12 5v14M8 19h8" />,
  line: <path d="M4 18L20 6" />,
  frame: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <path d="M4 9h16M9 4v16" />
    </>
  ),
  group: (
    <>
      <rect x="4" y="4" width="10" height="10" rx="2" />
      <rect x="10" y="10" width="10" height="10" rx="2" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9" r="1.5" />
      <path d="M21 16l-5-5-6 6" />
    </>
  ),
  code: <path d="M9 6l-6 6 6 6M15 6l6 6-6 6" />,
  undo: <path d="M9 14L4 9l5-5M4 9h9a7 7 0 010 14h-3" />,
  redo: <path d="M15 14l5-5-5-5M20 9h-9a7 7 0 000 14h3" />,
  zoomIn: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M16 16l5 5M11 8v6M8 11h6" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M16 16l5 5M8 11h6" />
    </>
  ),
  fit: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  sparkle: <path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />,
  share: (
    <>
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <circle cx="18" cy="18" r="2.5" />
      <path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" />
    </>
  ),
  trash: (
    <>
      <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  imageUrl: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M8 12h8M12 8v8" />
    </>
  ),
}

const Glyph: React.FC<{ name: keyof typeof GLYPHS | string; size?: number }> = ({ name, size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.7"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {GLYPHS[name] || GLYPHS.select}
  </svg>
)

const EyeGlyph: React.FC<{ off?: boolean }> = ({ off }) => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" />
    <circle cx="12" cy="12" r="2.6" />
    {off && <path d="M4 4l16 16" />}
  </svg>
)

const LockGlyph: React.FC<{ open?: boolean }> = ({ open }) => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2" />
    {open ? <path d="M8 11V7a4 4 0 017-2" /> : <path d="M8 11V7a4 4 0 018 0v4" />}
  </svg>
)

interface ImageSearchResult {
  id: string
  title: string
  url: string
  thumbnail: string
  width?: number
  height?: number
  creator?: string
  license?: string
  source?: string
  pageUrl?: string
}

interface ReferenceImage {
  id: string
  dataUrl: string
  name: string
}

const FONT_FAMILIES = [
  'Inter, "Segoe UI Variable", "Segoe UI", sans-serif',
  'system-ui, -apple-system, "Segoe UI", sans-serif',
  '"Segoe UI", sans-serif',
  'Georgia, "Times New Roman", serif',
  '"Playfair Display", Georgia, serif',
  '"Times New Roman", serif',
  '"Courier New", ui-monospace, monospace',
  'ui-monospace, "Cascadia Code", Consolas, monospace',
  '"Trebuchet MS", sans-serif',
  'Verdana, sans-serif',
  '"Comic Sans MS", cursive',
]

const ANIMATION_TYPES: DesignAnimationType[] = [
  'none',
  'fade-in',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'zoom-in',
  'pop',
  'float',
  'pulse',
  'spin',
  'blink',
]

const ANIMATION_EASINGS: DesignAnimationEasing[] = ['ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear']
const ANIMATION_TRIGGERS: DesignAnimationTrigger[] = ['load', 'hover', 'click']

const ANIMATION_KEYFRAMES: Record<Exclude<DesignAnimationType, 'none'>, string> = {
  'fade-in': 'design-fade-in',
  'slide-up': 'design-slide-up',
  'slide-down': 'design-slide-down',
  'slide-left': 'design-slide-left',
  'slide-right': 'design-slide-right',
  'zoom-in': 'design-zoom-in',
  pop: 'design-pop',
  float: 'design-float',
  pulse: 'design-pulse',
  spin: 'design-spin',
  blink: 'design-blink',
}

const LOOPING_ANIMATIONS = new Set<DesignAnimationType>(['float', 'pulse', 'spin', 'blink'])

function makeAnimation(type: DesignAnimationType, existing?: DesignAnimation | null): DesignAnimation | null {
  if (type === 'none') return null
  const base = existing || {
    type,
    duration: LOOPING_ANIMATIONS.has(type) ? 2400 : 600,
    delay: 0,
    easing: 'ease' as DesignAnimationEasing,
    loop: LOOPING_ANIMATIONS.has(type),
    trigger: 'load' as DesignAnimationTrigger,
  }
  return { ...base, type, loop: existing ? base.loop : LOOPING_ANIMATIONS.has(type) }
}

function patchAnimation(node: DesignNode, patch: Partial<DesignAnimation>): DesignAnimation | null {
  const base = node.animation || makeAnimation('fade-in')
  if (!base) return null
  const merged = { ...base, ...patch }
  return {
    ...merged,
    duration: clamp(Math.round(merged.duration), 100, 20000),
    delay: clamp(Math.round(merged.delay), 0, 10000),
  }
}

function shadowPresetActive(
  shadow: DesignNode['shadow'] | undefined,
  preset: DesignNode['shadow'] | undefined
): boolean {
  if (!shadow && !preset) return true
  if (!shadow || !preset) return false
  return (
    shadow.x === preset.x &&
    shadow.y === preset.y &&
    shadow.blur === preset.blur &&
    shadow.spread === preset.spread &&
    shadow.color === preset.color
  )
}

const SHADOW_PRESETS: Array<{ label: string; shadow: DesignNode['shadow'] }> = [
  { label: 'None', shadow: null },
  { label: 'Soft', shadow: { x: 0, y: 18, blur: 48, spread: -12, color: 'rgba(0,0,0,0.45)' } },
  { label: 'Lifted', shadow: { x: 0, y: 30, blur: 70, spread: -18, color: 'rgba(0,0,0,0.55)' } },
  { label: 'Crisp', shadow: { x: 0, y: 8, blur: 16, spread: -4, color: 'rgba(0,0,0,0.35)' } },
  { label: 'Glow', shadow: { x: 0, y: 0, blur: 44, spread: 0, color: 'rgba(122,162,247,0.55)' } },
]

const DRAW_INTENT_RE = /\b(draw|paint|illustrate|sketch|doodle)\b/i
const MAKE_IMAGE_INTENT_RE =
  /\b(?:generate|create|make|add|insert|put|render|give me|show me)\s+(?:me\s+)?(?:an?\s+|some\s+|the\s+)?(?:image|picture|photo|photograph|illustration|artwork|drawing|graphic|portrait|poster|wallpaper)\b/i
const IMAGE_OF_INTENT_RE =
  /\b(?:image|picture|photo|photograph|illustration|artwork|drawing|portrait|poster|wallpaper)\s+of\b/i
const SEARCH_IMAGE_INTENT_RE =
  /\b(?:find|search|fetch|look up|get)\b[^.\n]*\b(?:images?|pictures?|photos?|illustrations?)\b/i
const UPSCALE_INTENT_RE = /\b(upscale|upscaler|super[- ]resolution|higher[- ]resolution)\b/i

function isDrawIntent(prompt: string): boolean {
  return DRAW_INTENT_RE.test(prompt) || MAKE_IMAGE_INTENT_RE.test(prompt) || IMAGE_OF_INTENT_RE.test(prompt)
}

function extractImageSubject(prompt: string): string {
  let text = String(prompt || '').trim()
  text = text.replace(/^(?:please\s+)?(?:can you\s+|could you\s+|would you\s+)?/i, '')
  let previous = ''
  while (previous !== text) {
    previous = text
    text = text.replace(
      /^(?:draw|paint|illustrate|sketch|doodle|generate|create|make|add|insert|put|render|give me|show me|find|search for|search|fetch|look up|get)\s+(?:me\s+)?/i,
      ''
    )
    text = text.replace(
      /^(?:an?|some|the)\s+(?:image|picture|photo|photograph|illustration|artwork|drawing|graphic|vector|portrait|poster|wallpaper)\s+(?:of\s+)?/i,
      ''
    )
    text = text.replace(/^(?:image|picture|photo|photograph|illustration|artwork|drawing)\s+of\s+/i, '')
    text = text.replace(/\b(?:on|onto|in|into)\s+(?:this|the|my|current)\s+(?:canvas|page|design)\b/gi, '')
    text = text.replace(/^[\s,:;-]+|[\s,:;-]+$/g, '')
  }
  return text || String(prompt || '').trim()
}

function strokeLineStyle(style?: DesignStrokeStyle): 'solid' | 'dashed' | 'dotted' {
  return style === 'dashed' || style === 'dotted' ? style : 'solid'
}

function clipPathForNode(node: DesignNode, nodeMap: Map<string, DesignNode>): string | undefined {
  let parentId = node.parentId
  const guard = new Set<string>()
  let clip: { x: number; y: number; width: number; height: number; radius: number } | null = null
  while (parentId && !guard.has(parentId)) {
    guard.add(parentId)
    const parent = nodeMap.get(parentId)
    if (!parent) break
    if (parent.type === 'frame' && parent.clipContent !== false) {
      if (!clip) {
        clip = { x: parent.x, y: parent.y, width: parent.width, height: parent.height, radius: Math.max(0, parent.radius) }
      } else {
        const x = Math.max(clip.x, parent.x)
        const y = Math.max(clip.y, parent.y)
        const right = Math.min(clip.x + clip.width, parent.x + parent.width)
        const bottom = Math.min(clip.y + clip.height, parent.y + parent.height)
        clip = {
          x,
          y,
          width: Math.max(1, right - x),
          height: Math.max(1, bottom - y),
          radius: Math.min(clip.radius, Math.max(0, parent.radius)),
        }
      }
    }
    parentId = parent.parentId
  }
  if (!clip) return undefined
  const top = Math.max(0, clip.y - node.y)
  const left = Math.max(0, clip.x - node.x)
  const right = Math.max(0, node.x + node.width - (clip.x + clip.width))
  const bottom = Math.max(0, node.y + node.height - (clip.y + clip.height))
  return `inset(${top}px ${right}px ${bottom}px ${left}px round ${clip.radius}px)`
}

function clippedFrameBounds(
  node: DesignNode,
  nodeMap: Map<string, DesignNode>
): { x: number; y: number; width: number; height: number; radius: number } | null {
  let rect: { x: number; y: number; width: number; height: number; radius: number } | null = null
  let parentId = node.parentId
  const guard = new Set<string>()
  while (parentId && !guard.has(parentId)) {
    guard.add(parentId)
    const parent = nodeMap.get(parentId)
    if (!parent) break
    if (parent.type === 'frame' && parent.clipContent !== false) {
      if (!rect) {
        rect = { x: parent.x, y: parent.y, width: parent.width, height: parent.height, radius: Math.max(0, parent.radius) }
      } else {
        const x1 = Math.max(rect.x, parent.x)
        const y1 = Math.max(rect.y, parent.y)
        const x2 = Math.min(rect.x + rect.width, parent.x + parent.width)
        const y2 = Math.min(rect.y + rect.height, parent.y + parent.height)
        rect = { x: x1, y: y1, width: Math.max(1, x2 - x1), height: Math.max(1, y2 - y1), radius: Math.min(rect.radius, Math.max(0, parent.radius)) }
      }
    }
    parentId = parent.parentId
  }
  return rect
}

function nodeStyle(node: DesignNode): React.CSSProperties {
  const style: React.CSSProperties & Record<string, string | number | undefined> = {
    left: node.x,
    top: node.y,
    width: node.width,
    height: node.height,
    opacity: node.opacity,
    transform: node.rotation ? `rotate(${node.rotation}deg)` : undefined,
    background: node.fill,
    border:
      node.stroke && node.stroke !== 'transparent' && node.strokeWidth > 0
        ? `${node.strokeWidth}px ${strokeLineStyle(node.strokeStyle)} ${node.stroke}`
        : undefined,
    borderRadius: node.type === 'ellipse' ? '50%' : node.radius,
    boxShadow: node.shadow
      ? `${node.shadow.x}px ${node.shadow.y}px ${node.shadow.blur}px ${node.shadow.spread}px ${node.shadow.color}`
      : undefined,
    filter: node.blur && node.blur > 0 ? `blur(${node.blur}px)` : undefined,
    backdropFilter: node.backdropBlur && node.backdropBlur > 0 ? `blur(${node.backdropBlur}px)` : undefined,
    WebkitBackdropFilter: node.backdropBlur && node.backdropBlur > 0 ? `blur(${node.backdropBlur}px)` : undefined,
    display: node.visible ? undefined : 'none',
  }
  if (node.animation && node.animation.type !== 'none') {
    const animation = node.animation
    style['--design-anim-name'] =
      animation.type === 'none' ? 'design-fade-in' : ANIMATION_KEYFRAMES[animation.type] || 'design-fade-in'
    style['--design-anim-duration'] = `${animation.duration}ms`
    style['--design-anim-delay'] = `${animation.delay}ms`
    style['--design-anim-easing'] = animation.easing
    style['--design-anim-iteration'] = animation.loop ? 'infinite' : '1'
  }
  if (node.type === 'line') {
    const color = node.stroke && node.stroke !== 'transparent' ? node.stroke : '#7aa2f7'
    const thickness = Math.max(1, node.strokeWidth || 1)
    style.height = thickness
    style.border = 'none'
    style.borderRadius = 0
    if (node.strokeStyle === 'dashed' || node.strokeStyle === 'dotted') {
      const dash = node.strokeStyle === 'dotted' ? thickness : Math.max(6, thickness * 4)
      const gap = node.strokeStyle === 'dotted' ? thickness * 2 : Math.max(4, thickness * 3)
      style.background = 'transparent'
      style.backgroundImage = `repeating-linear-gradient(90deg, ${color} 0 ${dash}px, transparent ${dash}px ${dash + gap}px)`
    } else {
      style.background = color
    }
  }
  if (node.type === 'text') {
    style.color = node.color || '#e6e8eb'
    style.fontFamily = node.fontFamily
    style.fontSize = node.fontSize
    style.fontWeight = node.fontWeight
    style.lineHeight = node.lineHeight
    style.letterSpacing = node.letterSpacing
    style.textAlign = node.textAlign
    style.background = node.fill === 'transparent' ? 'transparent' : node.fill
    style.whiteSpace = 'pre-wrap'
    style.overflow = 'hidden'
  }
  return style
}

function pathRoundRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  context.beginPath()
  context.moveTo(x + r, y)
  context.lineTo(x + width - r, y)
  context.quadraticCurveTo(x + width, y, x + width, y + r)
  context.lineTo(x + width, y + height - r)
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  context.lineTo(x + r, y + height)
  context.quadraticCurveTo(x, y + height, x, y + height - r)
  context.lineTo(x, y + r)
  context.quadraticCurveTo(x, y, x + r, y)
  context.closePath()
}

function wrapCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const lines: string[] = []
  for (const paragraph of String(text || '').split('\n')) {
    if (!paragraph) {
      lines.push('')
      continue
    }
    const tokens = paragraph.split(/(\s+)/)
    let line = ''
    for (const token of tokens) {
      const candidate = line + token
      if (line.trim() && context.measureText(candidate).width > maxWidth) {
        lines.push(line.trimEnd())
        line = token.trimStart()
      } else {
        line = candidate
      }
    }
    lines.push(line)
  }
  return lines
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg|bmp|avif)$/i.test(file.name || '')
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('Could not read the file'))
    reader.readAsDataURL(file)
  })
}

async function imageDimensionsFromSrc(src: string): Promise<{ width: number; height: number }> {
  return new Promise<{ width: number; height: number }>((resolve) => {
    const image = new Image()
    image.onload = () => resolve({ width: image.naturalWidth || 640, height: image.naturalHeight || 400 })
    image.onerror = () => resolve({ width: 640, height: 400 })
    image.src = src
  })
}

function loadImageForCanvas(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null)
      return
    }
    const image = new Image()
    image.crossOrigin = 'anonymous'
    let settled = false
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    image.onload = () => finish(image)
    image.onerror = () => finish(null)
    window.setTimeout(() => finish(null), 5000)
    image.src = src
  })
}

async function renderDesignToPng(design: DesignDocument): Promise<{ dataUrl: string; skipped: number }> {
  const page = activeDesignPage(design)
  const scale = 2
  const bounds = designExportBounds(page)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bounds.width * scale))
  canvas.height = Math.max(1, Math.round(bounds.height * scale))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare the export canvas')
  context.scale(scale, scale)
  context.translate(-bounds.x, -bounds.y)

  const sources = Array.from(
    new Set(page.nodes.filter((node) => node.type === 'image' && node.src).map((node) => node.src as string))
  )
  const loaded = new Map<string, HTMLImageElement | null>()
  await Promise.all(
    sources.map(async (src) => {
      loaded.set(src, await loadImageForCanvas(src))
    })
  )
  let skipped = 0
  const nodeMap = new Map(page.nodes.map((n) => [n.id, n]))

  for (const node of page.nodes) {
    if (!designNodeIsVisible(node, page)) continue
    context.save()
    context.globalAlpha = node.opacity
    const clip = clippedFrameBounds(node, nodeMap)
    if (clip) {
      pathRoundRect(context, clip.x, clip.y, clip.width, clip.height, clip.radius)
      context.clip()
    }
    if (node.blur && node.blur > 0) {
      context.filter = `blur(${Math.min(200, node.blur)}px)`
    }
    const centerX = node.x + node.width / 2
    const centerY = node.y + node.height / 2
    context.translate(centerX, centerY)
    if (node.rotation) context.rotate((node.rotation * Math.PI) / 180)
    context.translate(-centerX, -centerY)

    const setDash = (strokeWidth: number) => {
      if (node.strokeStyle === 'dashed') {
        const dash = Math.max(4, strokeWidth * 3)
        context.setLineDash([dash, dash * 0.7])
      } else if (node.strokeStyle === 'dotted') {
        const dot = Math.max(1, strokeWidth)
        context.setLineDash([dot, Math.max(2, strokeWidth * 2)])
      } else {
        context.setLineDash([])
      }
    }

    if (node.shadow) {
      context.shadowColor = node.shadow.color
      context.shadowBlur = node.shadow.blur
      context.shadowOffsetX = node.shadow.x
      context.shadowOffsetY = node.shadow.y
    }

    if (node.type === 'rect' || node.type === 'frame' || node.type === 'text') {
      if (node.fill && node.fill !== 'transparent') {
        pathRoundRect(context, node.x, node.y, node.width, node.height, node.radius)
        context.fillStyle = node.fill
        context.fill()
      }
      context.shadowColor = 'transparent'
      if (node.stroke && node.stroke !== 'transparent' && node.strokeWidth > 0) {
        pathRoundRect(
          context,
          node.x + node.strokeWidth / 2,
          node.y + node.strokeWidth / 2,
          Math.max(1, node.width - node.strokeWidth),
          Math.max(1, node.height - node.strokeWidth),
          Math.max(0, node.radius - node.strokeWidth / 2)
        )
        context.strokeStyle = node.stroke
        context.lineWidth = node.strokeWidth
        setDash(node.strokeWidth)
        context.stroke()
        context.setLineDash([])
      }
    }

    if (node.type === 'ellipse') {
      context.beginPath()
      context.ellipse(
        node.x + node.width / 2,
        node.y + node.height / 2,
        Math.max(0.5, node.width / 2),
        Math.max(0.5, node.height / 2),
        0,
        0,
        Math.PI * 2
      )
      context.fillStyle = node.fill && node.fill !== 'transparent' ? node.fill : '#7aa2f7'
      context.fill()
      context.shadowColor = 'transparent'
      if (node.stroke && node.stroke !== 'transparent' && node.strokeWidth > 0) {
        context.strokeStyle = node.stroke
        context.lineWidth = node.strokeWidth
        setDash(node.strokeWidth)
        context.stroke()
        context.setLineDash([])
      }
    }

    if (node.type === 'line') {
      const color = node.stroke && node.stroke !== 'transparent' ? node.stroke : '#7aa2f7'
      const thickness = Math.max(1, node.strokeWidth || 1)
      if (node.strokeStyle === 'dashed' || node.strokeStyle === 'dotted') {
        context.beginPath()
        context.moveTo(node.x, node.y + thickness / 2)
        context.lineTo(node.x + node.width, node.y + thickness / 2)
        context.strokeStyle = color
        context.lineWidth = thickness
        setDash(thickness)
        context.stroke()
        context.setLineDash([])
      } else {
        context.fillStyle = color
        context.fillRect(node.x, node.y, node.width, thickness)
      }
    }

    if (node.type === 'pen') {
      const color = node.stroke && node.stroke !== 'transparent' ? node.stroke : '#7aa2f7'
      const thickness = Math.max(1, node.strokeWidth || 1)
      context.beginPath()
      context.moveTo(node.x, node.y)
      for (let i = 1; i < node.points.length; i++) {
        const p = node.points[i]
        context.lineTo(p.x, p.y)
      }
      context.strokeStyle = color
      context.lineWidth = thickness
      context.stroke()
    }

    if (node.type === 'image') {
      const image = node.src ? loaded.get(node.src) : null
      if (image) {
        context.save()
        pathRoundRect(context, node.x, node.y, node.width, node.height, node.radius)
        context.clip()
        const ratio =
          node.objectFit === 'fill'
            ? null
            : node.objectFit === 'contain'
              ? Math.min(node.width / image.width, node.height / image.height)
              : Math.max(node.width / image.width, node.height / image.height)
        if (ratio === null) {
          context.drawImage(image, node.x, node.y, node.width, node.height)
        } else {
          const width = image.width * ratio
          const height = image.height * ratio
          context.drawImage(
            image,
            node.x + (node.width - width) / 2,
            node.y + (node.height - height) / 2,
            width,
            height
          )
        }
        context.restore()
      } else if (node.src) {
        skipped++
      }
    }

    if (node.type === 'text' && node.text) {
      context.shadowColor = 'transparent'
      context.fillStyle = node.color || '#e6e8eb'
      const fontSize = node.fontSize || 16
      const weight = node.fontWeight || 400
      const family = node.fontFamily || 'Inter, "Segoe UI", sans-serif'
      context.font = `${weight} ${fontSize}px ${family}`
      const letterSpacing = node.letterSpacing || 0
      if (letterSpacing) {
        const spaced = context as CanvasRenderingContext2D & { letterSpacing?: string }
        spaced.letterSpacing = `${letterSpacing}px`
      }
      context.textBaseline = 'alphabetic'
      context.textAlign = 'left'
      context.save()
      pathRoundRect(context, node.x, node.y, node.width, node.height, node.radius)
      context.clip()
      const lines = wrapCanvasText(context, node.text, Math.max(8, node.width - 2))
      const lineHeight = fontSize * (node.lineHeight || 1.4)
      const align = node.textAlign || 'left'
      lines.forEach((line, index) => {
        const top = node.y + index * lineHeight
        if (top > node.y + node.height) return
        let x = node.x
        if (align === 'center') x = node.x + node.width / 2
        if (align === 'right') x = node.x + node.width
        context.textAlign = align === 'center' ? 'center' : align === 'right' ? 'right' : 'left'
        context.fillText(line, x, top + fontSize * 0.82 + (lineHeight - fontSize) / 2)
      })
      context.restore()
    }

    context.restore()
  }

  return { dataUrl: canvas.toDataURL('image/png'), skipped }
}

const ColorField: React.FC<{
  label: string
  value: string
  onChange: (value: string) => void
  onCommit: () => void
}> = ({ label, value, onChange, onCommit }) => {
  const safeColor = /^#[0-9a-f]{6}$/i.test(value) ? value : '#ffffff'
  return (
    <label className="studio-field compact">
      <span>{label}</span>
      <div className="studio-color-row">
        <input
          type="color"
          value={safeColor}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onCommit}
          aria-label={`${label} colour`}
        />
        <input
          value={value || ''}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onCommit}
          spellCheck={false}
        />
        <button
          className="studio-mini-btn"
          onClick={() => {
            onChange('transparent')
            onCommit()
          }}
          title="Transparent"
          type="button"
          aria-label={`${label} transparent`}
        >
          ∅
        </button>
      </div>
    </label>
  )
}

const formatFieldNumber = (n: number) =>
  String(Number.isFinite(n) ? Math.round(n * 100) / 100 : 0)

const NumberField: React.FC<{
  label: string
  value: number
  step?: number
  min?: number
  max?: number
  onChange: (value: number) => void
  onCommit: () => void
}> = ({ label, value, step = 1, min, max, onChange, onCommit }) => {
  // A text input with inputMode="decimal" instead of type="number": Chromium
  // renders type=number with the OS locale (e.g. "870,16") and silently drops
  // typed commas. Here the value always displays with a dot and accepts both.
  const [text, setText] = useState(() => formatFieldNumber(value))
  const focusedRef = useRef(false)
  const cancellingRef = useRef(false)
  const initialRef = useRef(value)
  useEffect(() => {
    if (!focusedRef.current) setText(formatFieldNumber(value))
  }, [value])
  const normalize = (raw: string): number | null => {
    const trimmed = raw.trim().replace(',', '.')
    if (trimmed === '') return null
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) return null
    return clamp(parsed, min ?? -Infinity, max ?? Infinity)
  }
  const commit = () => {
    if (cancellingRef.current) {
      cancellingRef.current = false
      focusedRef.current = false
      onCommit()
      return
    }
    const parsed = normalize(text)
    const next = parsed === null ? value : parsed
    if (next !== value) onChange(next)
    setText(formatFieldNumber(next))
    focusedRef.current = false
    onCommit()
  }
  return (
    <label className="studio-field compact">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        autoComplete="off"
        spellCheck={false}
        value={text}
        onFocus={(event) => {
          focusedRef.current = true
          cancellingRef.current = false
          initialRef.current = value
          event.currentTarget.select()
        }}
        onChange={(event) => {
          const raw = event.target.value
          setText(raw)
          const parsed = normalize(raw)
          if (parsed !== null) onChange(parsed)
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur()
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            const initial = initialRef.current
            cancellingRef.current = true
            setText(formatFieldNumber(initial))
            if (initial !== value) onChange(initial)
            event.currentTarget.blur()
            return
          }
          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            const base = normalize(text) ?? value
            const delta = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1)
            const next = clamp(Math.round((base + delta) * 100) / 100, min ?? -Infinity, max ?? Infinity)
            setText(formatFieldNumber(next))
            onChange(next)
          }
        }}
      />
    </label>
  )
}

const LayerNameInput: React.FC<{
  initial: string
  onCommit: (name: string) => void
  onCancel: () => void
}> = ({ initial, onCommit, onCancel }) => {
  const [value, setValue] = useState(initial)
  const committedRef = useRef(false)
  const finish = (save: boolean) => {
    if (committedRef.current) return
    committedRef.current = true
    if (save && value.trim()) onCommit(value.trim())
    else onCancel()
  }
  return (
    <input
      className="studio-layer-name-input"
      value={value}
      autoFocus
      spellCheck={false}
      aria-label="Layer name"
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') finish(true)
        if (event.key === 'Escape') finish(false)
      }}
    />
  )
}

export const DesignWorkspace: React.FC<DesignWorkspaceProps> = ({
  active,
  liveInvite,
  onPageChange,
  onClose,
  notify,
}) => {
  const [state, setState] = useState<DesignState | null>(null)
  const [doc, setDoc] = useState<DesignDocument | null>(null)
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<string[]>([])
  const [tool, setTool] = useState<Tool>('select')
  const [zoom, setZoom] = useState(0.65)
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 })
  const [draft, setDraft] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const [marquee, setMarquee] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const [guides, setGuides] = useState<DesignGuide[]>([])
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; nodeId: string | null } | null>(null)
  const [layerDrop, setLayerDrop] = useState<{ id: string; position: 'above' | 'below' } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingText, setEditingText] = useState('')
  const [history, setHistory] = useState<DesignDocument[]>([])
  const [future, setFuture] = useState<DesignDocument[]>([])
  const [inspectorTab, setInspectorTab] = useState<'design' | 'ai'>('design')
  const [titleDraft, setTitleDraft] = useState('')
  const [prompt, setPrompt] = useState('')
  const [aiPreset, setAiPreset] = useState<'desktop' | 'mobile' | 'square'>('desktop')
  // 'edit' revises the selected layers (or this page) in place — the default,
  // so a prompt never mints a new design file. 'page' adds a page to this
  // design; 'new' creates a separate design document.
  const [aiMode, setAiMode] = useState<'edit' | 'page' | 'new'>('edit')
  const [busy, setBusy] = useState<string | null>(null)
  const [htmlOpen, setHtmlOpen] = useState(false)
  const [htmlText, setHtmlText] = useState('')
  const [htmlTitle, setHtmlTitle] = useState('HTML import')
  const [htmlReplace, setHtmlReplace] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [showLeft, setShowLeft] = useState(true)
  const [showRight, setShowRight] = useState(true)
  const [referenceImages, setReferenceImages] = useState<ReferenceImage[]>([])
  const [imagePrompt, setImagePrompt] = useState('')
  const [imagePreset, setImagePreset] = useState<'square' | 'portrait' | 'landscape' | 'canvas'>('square')
  const [imageQuery, setImageQuery] = useState('')
  const [imageResults, setImageResults] = useState<ImageSearchResult[]>([])
  const [imageSearching, setImageSearching] = useState(false)
  const [fetchingImageId, setFetchingImageId] = useState<string | null>(null)
  const [drawingImage, setDrawingImage] = useState(false)
  const [upscaling, setUpscaling] = useState(false)
  const [upscaleScale, setUpscaleScale] = useState(2)
  const [upscaleEnlarge, setUpscaleEnlarge] = useState(false)
  const [playingAnimations, setPlayingAnimations] = useState<Record<string, number>>({})
  const [activeFrameId, setActiveFrameId] = useState<string | null>(null)
  const [framePath, setFramePath] = useState<DesignNode[]>([])
  const [showExportMenu, setShowExportMenu] = useState(false)
  const [showFrameMenu, setShowFrameMenu] = useState(false)
  const [renamingLayerId, setRenamingLayerId] = useState<string | null>(null)

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLInputElement | null>(null)
  const interactionRef = useRef<Interaction | null>(null)
  const spaceDownRef = useRef(false)
  const [spaceDown, setSpaceDown] = useState(false)
  const autoJoinRef = useRef('')
  const docRef = useRef<DesignDocument | null>(null)
  const selectedRef = useRef<string[]>([])
  const toolRef = useRef<Tool>('select')
  const zoomRef = useRef(zoom)
  const panRef = useRef(pan)
  const editingIdRef = useRef<string | null>(null)
  const editingTextRef = useRef('')
  const historyRef = useRef<DesignDocument[]>([])
  const futureRef = useRef<DesignDocument[]>([])
  const inspectorQueueRef = useRef<Map<string, Partial<DesignNode>>>(new Map())
  const inspectorHistoryRef = useRef<DesignDocument | null>(null)
  const inspectorTimerRef = useRef<number | null>(null)
  const lastCursorSentRef = useRef(0)
  const lastCanvasPointRef = useRef<Point | null>(null)
  const clipboardRef = useRef<DesignNode[]>([])
  const pasteCountRef = useRef(0)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const referenceInputRef = useRef<HTMLInputElement | null>(null)
  const animationTimersRef = useRef<Map<string, number>>(new Map())
  const layerDragRef = useRef<string | null>(null)
  const dragDepthRef = useRef(0)

  docRef.current = doc
  selectedRef.current = selected
  toolRef.current = tool
  zoomRef.current = zoom
  panRef.current = pan
  editingIdRef.current = editingId
  editingTextRef.current = editingText
  historyRef.current = history
  futureRef.current = future

  const pointerToCanvas = useCallback((clientX: number, clientY: number): Point => {
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    const point = designViewportPoint(clientX, clientY, rect, panRef.current, zoomRef.current)
    lastCanvasPointRef.current = point
    return point
  }, [])

  const applyState = useCallback((next: DesignState) => {
    setState(next)
    const id = next.activeDocumentId
    const target = next.documents.find((entry) => entry.id === id) || next.documents[0] || null
    setDoc(target)
  }, [])

  const onNotice = useCallback(
    (message: string, kind: NoticeKind = 'info') => notify(message, kind),
    [notify]
  )

  const applyRemote = useCallback(async (payload: unknown) => {
    const next = await window.electronAPI.design.replace(payload as DesignDocument)
    if (next) setDoc(next)
  }, [])

  const live = useLiveSession({
    kind: 'design',
    documentId: doc?.id || null,
    document: doc ? { id: doc.id, revision: doc.revision } : null,
    applyRemote,
    onNotice,
  })

  const page = doc ? activeDesignPage(doc) : null
  const selectedNodes = useMemo(
    () => (page ? page.nodes.filter((node) => selected.includes(node.id)) : []),
    [page, selected]
  )
  const selectedNode = selectedNodes.length === 1 ? selectedNodes[0] : null
  const layerCount = page?.nodes.length || 0
  const layerRows = useMemo(() => {
    if (!page) return [] as Array<{ node: DesignNode; depth: number }>
    const byId = new Map(page.nodes.map((node) => [node.id, node]))
    const childrenByParent = new Map<string | null, DesignNode[]>()
    for (const node of page.nodes) {
      const parentKey = node.parentId && byId.has(node.parentId) ? node.parentId : null
      const list = childrenByParent.get(parentKey) || []
      list.push(node)
      childrenByParent.set(parentKey, list)
    }
    const rows: Array<{ node: DesignNode; depth: number }> = []
    const visited = new Set<string>()
    const visit = (parentKey: string | null, depth: number) => {
      // Later nodes paint on top, so show topmost siblings first like Figma.
      const siblings = [...(childrenByParent.get(parentKey) || [])].reverse()
      for (const node of siblings) {
        if (visited.has(node.id)) continue
        visited.add(node.id)
        rows.push({ node, depth })
        visit(node.id, depth + 1)
      }
    }
    visit(null, 0)
    for (const node of [...page.nodes].reverse()) {
      if (!visited.has(node.id)) rows.push({ node, depth: 0 })
    }
    return rows
  }, [page])

  // With no design open, target "New design" instead of showing a disabled
  // "This page" segment as active.
  useEffect(() => {
    if (!loading && !doc && aiMode !== 'new') setAiMode('new')
  }, [loading, doc, aiMode])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const next = await window.electronAPI.design.state()
        if (!cancelled) applyState(next)
      } catch (error) {
        if (!cancelled) notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    const unsubscribe = window.electronAPI.design.onUpdated((next) => applyState(next))
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [applyState, notify])

  useEffect(() => {
    setTitleDraft(doc?.title || '')
  }, [doc?.id, doc?.title])

  useEffect(() => {
    setHistory([])
    setFuture([])
    setSelected([])
    setEditingId(null)
    setRenamingLayerId(null)
    setShowFrameMenu(false)
  }, [doc?.id])

  useEffect(() => {
    setSelected([])
    setEditingId(null)
    setRenamingLayerId(null)
  }, [doc?.activePageId])

  const fitToScreen = useCallback(() => {
    const viewport = viewportRef.current
    const current = docRef.current
    if (!viewport || !current) return
    const rect = viewport.getBoundingClientRect()
    if (rect.width < 40 || rect.height < 40) return
    const nodes = activeDesignPage(current).nodes.filter((node) => node.visible)
    const bounds = nodes.length > 0
      ? designBounds(nodes)
      : { x: 0, y: 0, width: current.width, height: current.height }
    const nextZoom = clamp(
      Math.min((rect.width - 96) / bounds.width, (rect.height - 96) / bounds.height),
      0.08,
      2
    )
    setZoom(nextZoom)
    setPan({
      x: (rect.width - bounds.width * nextZoom) / 2 - bounds.x * nextZoom,
      y: (rect.height - bounds.height * nextZoom) / 2 - bounds.y * nextZoom,
    })
  }, [])

  useEffect(() => {
    if (!active || !doc) return
    const timer = window.setTimeout(fitToScreen, 90)
    return () => window.clearTimeout(timer)
  }, [active, doc?.id, fitToScreen])

  useEffect(() => {
    if (!active) return
    const element = viewportRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      if (event.ctrlKey || event.metaKey) {
        const current = zoomRef.current
        const next = clamp(current * Math.exp(-event.deltaY * 0.0015), 0.08, 4)
        const mouseX = event.clientX - rect.left
        const mouseY = event.clientY - rect.top
        const worldX = (mouseX - panRef.current.x) / current
        const worldY = (mouseY - panRef.current.y) / current
        setPan({ x: mouseX - worldX * next, y: mouseY - worldY * next })
        setZoom(next)
      } else {
        setPan((current) => ({ x: current.x - event.deltaX, y: current.y - event.deltaY }))
      }
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [active])

  const previewNodes = useCallback(
    (updates: Array<{ id: string; patch: Partial<DesignNode> }>) => {
      setDoc((current) => {
        if (!current) return current
        const patchById = new Map(updates.map((entry) => [entry.id, entry.patch]))
        return {
          ...current,
          pages: current.pages.map((entry) =>
            entry.id !== current.activePageId
              ? entry
              : {
                  ...entry,
                  nodes: entry.nodes.map((node) => {
                    const patch = patchById.get(node.id)
                    return patch ? { ...node, ...patch } : node
                  }),
                }
          ),
        }
      })
    },
    []
  )

  const applyOps = useCallback(
    async (operations: DesignOperation[], previous?: DesignDocument): Promise<DesignDocument | null> => {
      const current = docRef.current
      if (!current || operations.length === 0) return null
      const snapshot = previous || current
      try {
        const next = await window.electronAPI.design.apply(current.id, operations)
        if (next) {
          setDoc(next)
          setHistory((entries) => [...entries.slice(-59), snapshot])
          setFuture([])
        }
        return next
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
        return null
      }
    },
    [notify]
  )

  const flushInspector = useCallback((): Promise<DesignDocument | null> => {
    if (inspectorTimerRef.current) {
      window.clearTimeout(inspectorTimerRef.current)
      inspectorTimerRef.current = null
    }
    const queued = Array.from(inspectorQueueRef.current.entries())
    const snapshot = inspectorHistoryRef.current
    inspectorQueueRef.current = new Map()
    inspectorHistoryRef.current = null
    if (queued.length === 0) return Promise.resolve(null)
    return applyOps(
      queued.map(([id, patch]) => ({ op: 'update' as const, id, patch })),
      snapshot || undefined
    )
  }, [applyOps])

  const queueInspector = useCallback(
    (id: string, patch: Partial<DesignNode>) => {
      if (!inspectorHistoryRef.current) inspectorHistoryRef.current = docRef.current
      // Keyed by node id: editing B within the debounce window no longer
      // silently drops a pending edit to A.
      inspectorQueueRef.current.set(id, { ...inspectorQueueRef.current.get(id), ...patch })
      previewNodes([{ id, patch }])
      if (inspectorTimerRef.current) window.clearTimeout(inspectorTimerRef.current)
      inspectorTimerRef.current = window.setTimeout(() => {
        inspectorTimerRef.current = null
        void flushInspector()
      }, 340)
    },
    [previewNodes, flushInspector]
  )

  // Commit pending inspector edits the moment selection moves away, so the
  // previous node's preview can't snap back when the next doc arrives.
  useEffect(() => {
    if (inspectorQueueRef.current.size > 0) void flushInspector()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected])

  const updateSelected = useCallback(
    (patch: Partial<DesignNode>) => {
      const node = selectedNodes[0]
      if (!node || node.locked) return
      queueInspector(node.id, patch)
    },
    [selectedNodes, queueInspector]
  )

  const undo = useCallback(async () => {
    // Await the pending inspector commit first — otherwise its late response
    // lands after the restore and silently overwrites the undo.
    await flushInspector()
    const previous = historyRef.current[historyRef.current.length - 1]
    const current = docRef.current
    if (!previous || !current) return
    setHistory((entries) => entries.slice(0, -1))
    setFuture((entries) => [current, ...entries].slice(0, 60))
    setDoc(previous)
    setSelected([])
    try {
      const next = await window.electronAPI.design.replace(previous)
      if (next) setDoc(next)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [flushInspector, notify])

  const redo = useCallback(async () => {
    await flushInspector()
    const next = futureRef.current[0]
    const current = docRef.current
    if (!next || !current) return
    setFuture((entries) => entries.slice(1))
    setHistory((entries) => [...entries.slice(-59), current])
    setDoc(next)
    setSelected([])
    try {
      const restored = await window.electronAPI.design.replace(next)
      if (restored) setDoc(restored)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [flushInspector, notify])

  const selectedRootIds = useCallback((nodes: DesignNode[], ids: string[]): string[] => {
    const set = new Set(ids)
    return ids.filter((id) => {
      if (!nodes.some((node) => node.id === id)) return false
      let parentId = nodes.find((node) => node.id === id)?.parentId || null
      const guard = new Set<string>()
      while (parentId && !guard.has(parentId)) {
        guard.add(parentId)
        if (set.has(parentId)) return false
        parentId = nodes.find((node) => node.id === parentId)?.parentId || null
      }
      return true
    })
  }, [])

  const collectSubtreeIds = useCallback((nodes: DesignNode[], ids: string[]): string[] => {
    const result = new Set<string>()
    for (const id of ids) {
      for (const member of designDescendantIds(nodes, id)) result.add(member)
    }
    return Array.from(result)
  }, [])

  const deleteSelected = useCallback(() => {
    const ids = selectedRef.current
    if (ids.length === 0) return
    flushInspector()
    const current = docRef.current
    const roots = current ? selectedRootIds(activeDesignPage(current).nodes, ids) : ids
    setSelected([])
    setEditingId(null)
    setContextMenu(null)
    void applyOps(roots.map((id) => ({ op: 'delete', id }) as DesignOperation))
  }, [applyOps, flushInspector, selectedRootIds])

  const duplicateSelected = useCallback(() => {
    const ids = selectedRef.current
    const current = docRef.current
    if (ids.length === 0 || !current) return
    flushInspector()
    const pageNodes = activeDesignPage(current).nodes
    const before = new Set(pageNodes.map((node) => node.id))
    const roots = selectedRootIds(pageNodes, ids)
    void applyOps(roots.map((id) => ({ op: 'duplicate', id }) as DesignOperation), current).then((next) => {
      if (!next) return
      const nextNodes = activeDesignPage(next).nodes
      const fresh = nextNodes.filter((node) => !before.has(node.id))
      const freshIds = new Set(fresh.map((node) => node.id))
      setSelected(fresh.filter((node) => !node.parentId || !freshIds.has(node.parentId)).map((node) => node.id))
    })
  }, [applyOps, flushInspector, selectedRootIds])

  const copySelected = useCallback(() => {
    const current = docRef.current
    const ids = selectedRef.current
    if (!current || ids.length === 0) return
    const nodes = activeDesignPage(current).nodes
    const roots = selectedRootIds(nodes, ids)
    const subtree = new Set(collectSubtreeIds(nodes, roots))
    clipboardRef.current = nodes.filter((node) => subtree.has(node.id)).map((node) => ({ ...node }))
    pasteCountRef.current = 0
  }, [collectSubtreeIds, selectedRootIds])

  const pasteClipboard = useCallback(() => {
    const clip = clipboardRef.current
    const current = docRef.current
    if (!current || clip.length === 0) return
    flushInspector()
    const offset = 24 * (pasteCountRef.current + 1)
    pasteCountRef.current += 1
    const idMap = new Map<string, string>()
    for (const node of clip) idMap.set(node.id, `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`)
    const clones = clip.map((node) => ({
      ...node,
      id: idMap.get(node.id)!,
      parentId: node.parentId && idMap.has(node.parentId) ? idMap.get(node.parentId)! : null,
      x: node.x + offset,
      y: node.y + offset,
      name: node.name,
    }))
    const roots = clones.filter((clone) => !clone.parentId).map((clone) => clone.id)
    void applyOps(clones.map((clone) => ({ op: 'add', node: clone }) as DesignOperation), current).then((next) => {
      if (next) {
        setSelected(roots)
        setInspectorTab('design')
      }
    })
  }, [applyOps, flushInspector])

  const nudgeSelected = useCallback(
    (dx: number, dy: number) => {
      const ids = selectedRef.current
      if (ids.length === 0) return
      const current = docRef.current
      if (!current) return
      const activePage = activeDesignPage(current)
      const allIds = collectSubtreeIds(activePage.nodes, selectedRootIds(activePage.nodes, ids))
      const updates = allIds
        .map((id) => activePage.nodes.find((node) => node.id === id))
        .filter((node): node is DesignNode => Boolean(node) && !node?.locked)
        .map((node) => ({ id: node.id, patch: { x: node.x + dx, y: node.y + dy } }))
      if (updates.length === 0) return
      previewNodes(updates)
      void applyOps(
        updates.map((entry) => ({ op: 'update', id: entry.id, patch: entry.patch }) as DesignOperation),
        current
      )
    },
    [applyOps, collectSubtreeIds, previewNodes, selectedRootIds]
  )

  const applySelectionOffsets = useCallback(
    (offsets: Record<string, { dx: number; dy: number }>) => {
      const current = docRef.current
      if (!current) return
      const nodes = activeDesignPage(current).nodes
      const updates = new Map<string, { x: number; y: number }>()
      for (const [rootId, delta] of Object.entries(offsets)) {
        if (!delta || (delta.dx === 0 && delta.dy === 0)) continue
        for (const id of designDescendantIds(nodes, rootId)) {
          const node = nodes.find((entry) => entry.id === id)
          if (!node || node.locked) continue
          updates.set(id, { x: node.x + delta.dx, y: node.y + delta.dy })
        }
      }
      if (updates.size === 0) return
      flushInspector()
      void applyOps(
        Array.from(updates.entries()).map(
          ([id, position]) => ({ op: 'update', id, patch: position }) as DesignOperation
        ),
        current
      )
    },
    [applyOps, flushInspector]
  )

  const alignSelected = useCallback(
    (mode: 'left' | 'center-h' | 'right' | 'top' | 'middle-v' | 'bottom') => {
      const current = docRef.current
      const ids = selectedRef.current
      if (!current || ids.length === 0) return
      const nodes = activeDesignPage(current).nodes
      const roots = selectedRootIds(nodes, ids)
        .map((id) => nodes.find((node) => node.id === id))
        .filter((node): node is DesignNode => Boolean(node) && !node?.locked)
      if (roots.length === 0) return
      const bounds = designBounds(roots)
      const offsets: Record<string, { dx: number; dy: number }> = {}
      for (const node of roots) {
        let dx = 0
        let dy = 0
        if (mode === 'left') dx = bounds.x - node.x
        if (mode === 'center-h') dx = bounds.x + bounds.width / 2 - (node.x + node.width / 2)
        if (mode === 'right') dx = bounds.x + bounds.width - (node.x + node.width)
        if (mode === 'top') dy = bounds.y - node.y
        if (mode === 'middle-v') dy = bounds.y + bounds.height / 2 - (node.y + node.height / 2)
        if (mode === 'bottom') dy = bounds.y + bounds.height - (node.y + node.height)
        offsets[node.id] = { dx: Math.round(dx * 100) / 100, dy: Math.round(dy * 100) / 100 }
      }
      applySelectionOffsets(offsets)
    },
    [applySelectionOffsets, selectedRootIds]
  )

  const distributeSelected = useCallback(
    (axis: 'h' | 'v') => {
      const current = docRef.current
      const ids = selectedRef.current
      if (!current || ids.length < 3) return
      const nodes = activeDesignPage(current).nodes
      const roots = selectedRootIds(nodes, ids)
        .map((id) => nodes.find((node) => node.id === id))
        .filter((node): node is DesignNode => Boolean(node) && !node?.locked)
      if (roots.length < 3) return
      const sorted = [...roots].sort((a, b) => (axis === 'h' ? a.x - b.x : a.y - b.y))
      const start = axis === 'h' ? sorted[0].x : sorted[0].y
      const endEdge =
        axis === 'h'
          ? sorted[sorted.length - 1].x + sorted[sorted.length - 1].width
          : sorted[sorted.length - 1].y + sorted[sorted.length - 1].height
      const totalSize = sorted.reduce((sum, node) => sum + (axis === 'h' ? node.width : node.height), 0)
      const gap = Math.max(0, (endEdge - start - totalSize) / (sorted.length - 1))
      let cursor = start
      const offsets: Record<string, { dx: number; dy: number }> = {}
      for (const node of sorted) {
        const size = axis === 'h' ? node.width : node.height
        if (axis === 'h') offsets[node.id] = { dx: cursor - node.x, dy: 0 }
        else offsets[node.id] = { dx: 0, dy: cursor - node.y }
        cursor += size + gap
      }
      applySelectionOffsets(offsets)
    },
    [applySelectionOffsets, selectedRootIds]
  )

  const groupSelected = useCallback(() => {
    const current = docRef.current
    const ids = selectedRef.current
    if (!current || ids.length < 2) return
    const nodes = activeDesignPage(current).nodes
    const before = new Set(nodes.map((node) => node.id))
    const roots = selectedRootIds(nodes, ids)
    if (roots.length < 2) return
    flushInspector()
    void applyOps([{ op: 'group', ids: roots }], current).then((next) => {
      if (!next) return
      const created = activeDesignPage(next).nodes.find((node) => !before.has(node.id) && node.type === 'group')
      if (created) setSelected([created.id])
    })
  }, [applyOps, flushInspector, selectedRootIds])

  const ungroupSelected = useCallback(() => {
    const current = docRef.current
    const ids = selectedRef.current
    if (!current || ids.length === 0) return
    const nodes = activeDesignPage(current).nodes
    const groups = nodes.filter((node) => ids.includes(node.id) && node.type === 'group')
    if (groups.length === 0) return
    flushInspector()
    const childIds = nodes.filter((node) => groups.some((group) => group.id === node.parentId)).map((node) => node.id)
    void applyOps(groups.map((group) => ({ op: 'ungroup', id: group.id }) as DesignOperation), current).then((next) => {
      if (next) setSelected(childIds)
    })
  }, [applyOps, flushInspector])

  const reorderSelection = useCallback(
    (direction: 'front' | 'back' | 'forward' | 'backward') => {
      const current = docRef.current
      const ids = selectedRef.current
      if (!current || ids.length === 0) return
      const nodes = activeDesignPage(current).nodes
      const roots = selectedRootIds(nodes, ids)
      if (roots.length === 0) return
      const byId = new Map(nodes.map((node) => [node.id, node]))
      const rootUnits = nodes.filter((node) => !node.parentId || !byId.has(node.parentId))
      const unitMap = new Map<string, DesignNode[]>()
      for (const root of rootUnits) {
        const subtree = new Set(designDescendantIds(nodes, root.id))
        unitMap.set(
          root.id,
          nodes.filter((node) => subtree.has(node.id))
        )
      }
      const rootIdSet = new Set(roots.map((id) => designRootAncestor(nodes, id)))
      const units = rootUnits.map((root) => ({ rootId: root.id, nodes: unitMap.get(root.id) || [root] }))
      const selected = units.map((unit) => rootIdSet.has(unit.rootId))
      const order = units.map((_, index) => index)
      if (direction === 'front') {
        const keep = order.filter((index) => !selected[index])
        const move = order.filter((index) => selected[index])
        order.splice(0, order.length, ...keep, ...move)
      } else if (direction === 'back') {
        const keep = order.filter((index) => !selected[index])
        const move = order.filter((index) => selected[index])
        order.splice(0, order.length, ...move, ...keep)
      } else if (direction === 'forward') {
        for (let i = order.length - 2; i >= 0; i--) {
          if (selected[order[i]] && !selected[order[i + 1]]) {
            const temp = order[i]
            order[i] = order[i + 1]
            order[i + 1] = temp
          }
        }
      } else {
        for (let i = 1; i < order.length; i++) {
          if (selected[order[i]] && !selected[order[i - 1]]) {
            const temp = order[i]
            order[i] = order[i - 1]
            order[i - 1] = temp
          }
        }
      }
      const nextNodes = order.flatMap((index) => units[index].nodes)
      flushInspector()
      void applyOps([{ op: 'replace-nodes', nodes: nextNodes }], current)
    },
    [applyOps, flushInspector, selectedRootIds]
  )

  const reorderLayerRelative = useCallback(
    (draggedId: string, targetId: string, position: 'above' | 'below') => {
      const current = docRef.current
      if (!current || draggedId === targetId) return
      const nodes = activeDesignPage(current).nodes
      const draggedRoot = designRootAncestor(nodes, draggedId)
      const targetRoot = designRootAncestor(nodes, targetId)
      if (draggedRoot === targetRoot) return
      const draggedSubtree = new Set(designDescendantIds(nodes, draggedRoot))
      if (draggedSubtree.has(targetRoot)) return
      const targetSubtree = new Set(designDescendantIds(nodes, targetRoot))
      const rest = nodes.filter((node) => !draggedSubtree.has(node.id))
      const targetIndex = rest.findIndex((node) => node.id === targetRoot)
      if (targetIndex === -1) return
      let insertIndex = position === 'below' ? targetIndex : targetIndex + targetSubtree.size
      const targetNodesCount = rest.filter((node) => targetSubtree.has(node.id)).length
      if (position === 'above') insertIndex = targetIndex + Math.max(1, targetNodesCount)
      const block = nodes.filter((node) => draggedSubtree.has(node.id))
      insertIndex = clamp(insertIndex, 0, rest.length)
      const beforeCount = rest.slice(0, insertIndex).length
      flushInspector()
      const preview = [...rest.slice(0, insertIndex), ...block, ...rest.slice(insertIndex)]
      if (beforeCount === nodes.findIndex((node) => node.id === draggedRoot) && preview.every((node, i) => node.id === nodes[i]?.id)) {
        return
      }
      void applyOps([{ op: 'replace-nodes', nodes: preview }], current)
    },
    [applyOps, flushInspector]
  )

  const selectDocument = useCallback(
    async (id: string) => {
      flushInspector()
      const found = state?.documents.find((entry) => entry.id === id)
      if (found) {
        setDoc(found)
        setAiMode('edit')
      }
      setSelected([])
      setEditingId(null)
      try {
        await window.electronAPI.design.setActive(id)
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [state, flushInspector, notify]
  )

  const createDocument = useCallback(async () => {
    try {
      setBusy('create')
      const created = await window.electronAPI.design.create({
        title: 'Untitled design',
        width: doc?.width,
        height: doc?.height,
      })
      if (created) {
        setDoc(created)
        setAiMode('edit')
        setSelected([])
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [doc?.width, doc?.height, notify])

  const duplicateDocument = useCallback(
    async (id: string) => {
      try {
        const copy = await window.electronAPI.design.duplicate(id)
        if (copy) notify(`Duplicated "${copy.title}"`, 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [notify]
  )

  const deleteDocument = useCallback(
    async (id: string, title: string) => {
      if (!window.confirm(`Delete the design "${title}"? This cannot be undone.`)) return
      try {
        await window.electronAPI.design.delete(id)
        notify('Design deleted', 'info')
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [notify]
  )

  const renameDocument = useCallback(async () => {
    const current = docRef.current
    if (!current) return
    const title = titleDraft.trim()
    if (!title || title === current.title) return
    try {
      const next = await window.electronAPI.design.rename(current.id, title)
      if (next) setDoc(next)
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [titleDraft, notify])

  const addPage = useCallback(async () => {
    if (!docRef.current) return
    await applyOps([{ op: 'add-page', name: `Page ${(docRef.current.pages.length || 0) + 1}` }])
  }, [applyOps])

  const deletePage = useCallback(
    async (pageId: string) => {
      if (!docRef.current || docRef.current.pages.length <= 1) return
      await applyOps([{ op: 'delete-page', pageId }])
    },
    [applyOps]
  )

  const switchPage = useCallback(
    async (pageId: string) => {
      if (!docRef.current || docRef.current.activePageId === pageId) return
      flushInspector()
      await applyOps([{ op: 'set-page', pageId }])
    },
    [applyOps, flushInspector]
  )

  const toggleNode = useCallback(
    (node: DesignNode, patch: Partial<DesignNode>) => {
      void applyOps([{ op: 'update', id: node.id, patch }])
    },
    [applyOps]
  )

  const renameLayer = useCallback(
    (id: string, name: string) => {
      const clean = name.trim().slice(0, 80)
      setRenamingLayerId(null)
      if (!clean) return
      const current = docRef.current
      const node = current ? activeDesignPage(current).nodes.find((entry) => entry.id === id) : null
      if (!node || node.name === clean) return
      void flushInspector().then(() => applyOps([{ op: 'update', id, patch: { name: clean } }]))
    },
    [applyOps, flushInspector]
  )

  const startEditing = useCallback((node: DesignNode) => {
    setSelected([node.id])
    setEditingText(node.text || '')
    setEditingId(node.id)
    setInspectorTab('design')
  }, [])

  const commitText = useCallback(() => {
    const id = editingIdRef.current
    if (!id) return
    const value = editingTextRef.current
    const current = docRef.current
    const node = current ? activeDesignPage(current).nodes.find((entry) => entry.id === id) : null
    setEditingId(null)
    editingIdRef.current = null
    if (!current || !node || (node.text || '') === value) return
    void applyOps([{ op: 'update', id, patch: { text: value } }])
  }, [applyOps])

  const cancelText = useCallback(() => {
    setEditingId(null)
    editingIdRef.current = null
  }, [])

  const insertImageLayer = useCallback(
    async (input: {
      src: string
      width: number
      height: number
      name?: string
      dropPoint?: Point
      parentId?: string | null
    }) => {
      const current = docRef.current
      if (!current) return null
      const currentPage = activeDesignPage(current)
      const parent = input.parentId
        ? currentPage.nodes.find((node) => node.id === input.parentId) || null
        : null
      const bounds = parent && parent.type === 'frame'
        ? { x: parent.x, y: parent.y, width: parent.width, height: parent.height }
        : null
      const maxWidth = Math.min(bounds ? bounds.width * 0.8 : 720, 720)
      const maxHeight = Math.min(bounds ? bounds.height * 0.8 : 720, 720)
      const fit = Math.min(1, maxWidth / Math.max(1, input.width), maxHeight / Math.max(1, input.height))
      const width = Math.max(24, Math.round(input.width * fit))
      const height = Math.max(24, Math.round(input.height * fit))
      const viewport = viewportRef.current?.getBoundingClientRect()
      const center = input.dropPoint || lastCanvasPointRef.current || (viewport
        ? pointerToCanvas(viewport.left + viewport.width / 2, viewport.top + viewport.height / 2)
        : { x: 0, y: 0 })
      const centerX = center.x - width / 2
      const centerY = center.y - height / 2
      const x = Math.round(bounds ? clamp(centerX, bounds.x, Math.max(bounds.x, bounds.x + bounds.width - width)) : centerX)
      const y = Math.round(bounds ? clamp(centerY, bounds.y, Math.max(bounds.y, bounds.y + bounds.height - height)) : centerY)
      const before = new Set(currentPage.nodes.map((node) => node.id))
      const next = await applyOps([
        {
          op: 'add',
          node: {
            type: 'image',
            name: input.name || 'Image',
            x,
            y,
            width,
            height,
            src: input.src,
            fill: '#14171f',
            objectFit: 'cover',
            parentId: parent && parent.type === 'frame' ? parent.id : null,
          },
        },
      ])
      if (!next) return null
      const created = activeDesignPage(next).nodes.find((node) => !before.has(node.id)) || null
      if (created) {
        setSelected([created.id])
        setInspectorTab('design')
        setTool('select')
      }
      return created
    },
    [applyOps, pointerToCanvas]
  )

  const addImage = useCallback(async () => {
    const src = window.prompt('Image URL (https://… or a data URL)')
    if (!src) return
    const current = docRef.current
    const parentId = current && selectedRef.current.length === 1
      ? activeDesignPage(current).nodes.find((node) => node.id === selectedRef.current[0] && node.type === 'frame')?.id
      : undefined
    await insertImageLayer({ src, width: 1024, height: 768, name: 'Image', parentId })
  }, [insertImageLayer])

  const addImageFile = useCallback(
    async (file: File, dropPoint?: Point) => {
      if (!isImageFile(file)) {
        notify('Choose an image file (PNG, JPEG, WebP, GIF or SVG).', 'warning')
        return
      }
      if (file.size > 20 * 1024 * 1024) {
        notify('Images need to be under 20 MB so designs stay fast to sync.', 'warning')
        return
      }
      const src = await fileToDataUrl(file).catch((error) => {
        notify(error instanceof Error ? error.message : String(error), 'error')
        return ''
      })
      if (!src) return
      const current = docRef.current
      if (!current) return
      const dimensions = await imageDimensionsFromSrc(src)
      const selectedFrame =
        selectedRef.current.length === 1
          ? activeDesignPage(current).nodes.find((node) => node.id === selectedRef.current[0] && node.type === 'frame') || null
          : null
      await insertImageLayer({
        src,
        width: dimensions.width,
        height: dimensions.height,
        name: file.name.replace(/\.[^.]+$/, '') || 'Image',
        dropPoint,
        parentId: selectedFrame?.id || null,
      })
    },
    [insertImageLayer, notify]
  )

  const addImageFiles = useCallback(
    async (files: FileList | File[], dropPoint?: Point) => {
      const images = Array.from(files).filter(isImageFile)
      if (images.length === 0 && files.length > 0) {
        notify('Drop image files onto the canvas to add them as layers.', 'warning')
        return
      }
      for (let index = 0; index < images.length; index++) {
        const offset = index === 0 ? { x: 0, y: 0 } : { x: 28 * index, y: 28 * index }
        await addImageFile(images[index], dropPoint ? { x: dropPoint.x + offset.x, y: dropPoint.y + offset.y } : undefined)
      }
    },
    [addImageFile, notify]
  )

  const addReferenceFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files).filter(isImageFile).slice(0, 6)
      if (list.length === 0) {
        notify('Choose image files to use as references.', 'warning')
        return
      }
      const next: ReferenceImage[] = []
      for (const file of list) {
        if (file.size > 12 * 1024 * 1024) {
          notify(`${file.name} is over 12 MB and was skipped.`, 'warning')
          continue
        }
        try {
          const dataUrl = await fileToDataUrl(file)
          next.push({
            id: `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            dataUrl,
            name: file.name,
          })
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error), 'error')
        }
      }
      if (next.length > 0) {
        setReferenceImages((current) => [...current, ...next].slice(0, 4))
      }
    },
    [notify]
  )

  const pushHistorySnapshot = useCallback((previous: DesignDocument) => {
    setHistory((entries) => [...entries.slice(-59), previous])
    setFuture([])
  }, [])

  const selectedFrameId = useCallback((): string | null => {
    const current = docRef.current
    if (!current || selectedRef.current.length !== 1) return null
    const found = activeDesignPage(current).nodes.find(
      (node) => node.id === selectedRef.current[0] && node.type === 'frame'
    )
    return found ? found.id : null
  }, [])

  const buildFramePath = useCallback((frameId: string | null): DesignNode[] => {
    const current = docRef.current
    if (!current || !frameId) return []
    const page = activeDesignPage(current)
    const path: DesignNode[] = []
    let currentId: string | null = frameId
    while (currentId) {
      const node = page.nodes.find((n) => n.id === currentId)
      if (!node) break
      path.unshift(node)
      currentId = node.parentId || null
    }
    return path
  }, [])

  const enterFrame = useCallback((frameId: string) => {
    setActiveFrameId(frameId)
    const path = buildFramePath(frameId)
    setFramePath(path)
  }, [buildFramePath])

  const exitFrame = useCallback(() => {
    if (!activeFrameId) return
    const current = docRef.current
    if (!current) return
    const page = activeDesignPage(current)
    const frame = page.nodes.find((n) => n.id === activeFrameId)
    if (!frame) {
      setActiveFrameId(null)
      setFramePath([])
      return
    }
    const parentId = frame.parentId || null
    if (parentId) {
      enterFrame(parentId)
    } else {
      setActiveFrameId(null)
      setFramePath([])
    }
  }, [activeFrameId, enterFrame])

  const imageSizeForPreset = useCallback((): { width: number; height: number } => {
    if (imagePreset === 'portrait') return { width: 896, height: 1152 }
    if (imagePreset === 'landscape') return { width: 1280, height: 720 }
    if (imagePreset === 'canvas') {
      const current = docRef.current
      if (current) {
        const longest = Math.max(current.width, current.height, 1)
        const scale = Math.min(1, 1280 / longest)
        return {
          width: Math.max(256, Math.round(current.width * scale)),
          height: Math.max(256, Math.round(current.height * scale)),
        }
      }
    }
    return { width: 1024, height: 1024 }
  }, [imagePreset])

  const drawWithAi = useCallback(
    async (promptOverride?: string): Promise<boolean> => {
      const clean = String(promptOverride ?? imagePrompt).trim()
      if (!clean) {
        notify('Describe the image you want Ariadne to draw.', 'warning')
        return false
      }
      if (drawingImage) return false
      setDrawingImage(true)
      try {
        const size = imageSizeForPreset()
        const result = await window.electronAPI.design.imageGenerate({
          prompt: clean,
          width: size.width,
          height: size.height,
          referenceImages: referenceImages.map((entry) => entry.dataUrl),
          title: clean.slice(0, 60),
        })
        if (!result?.dataUrl) throw new Error('The image generator returned no image.')
        const current = docRef.current
        if (!current) {
          const created = await window.electronAPI.design.create({
            title: clean.slice(0, 60) || 'Untitled design',
            width: size.width,
            height: size.height,
          })
          if (!created) throw new Error('Could not create a canvas for this image.')
          docRef.current = created
          setDoc(created)
        }
        const frameId = selectedFrameId()
        await insertImageLayer({
          src: result.dataUrl,
          width: Number(result.width) || size.width,
          height: Number(result.height) || size.height,
          name: clean.slice(0, 48),
          parentId: frameId,
        })
        notify(
          result.engine === 'ai'
            ? 'Ariadne drew a new image layer on the canvas.'
            : result.note || 'A local vector illustration was added to the canvas.',
          result.engine === 'ai' ? 'success' : 'info'
        )
        return true
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
        return false
      } finally {
        setDrawingImage(false)
      }
    },
    [drawingImage, imagePrompt, imageSizeForPreset, insertImageLayer, notify, referenceImages, selectedFrameId]
  )

  const findImages = useCallback(
    async (queryOverride?: string) => {
      const clean = String(queryOverride ?? imageQuery).trim()
      if (!clean) {
        notify('Describe the image you want to find.', 'warning')
        return
      }
      setImageSearching(true)
      try {
        const result = await window.electronAPI.design.imageSearch({ query: clean, count: 12 })
        const results = Array.isArray(result?.results) ? (result.results as ImageSearchResult[]) : []
        setImageResults(results)
        if (results.length === 0) notify(`No images found for "${clean}".`, 'info')
      } catch (error) {
        setImageResults([])
        notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setImageSearching(false)
      }
    },
    [imageQuery, notify]
  )

  const insertImageResult = useCallback(
    async (result: ImageSearchResult) => {
      if (fetchingImageId) return
      setFetchingImageId(result.id)
      try {
        const fetched = await window.electronAPI.design.imageFetch({ url: result.url, name: result.title })
        if (!fetched?.dataUrl) throw new Error('Could not fetch that image.')
        if (!docRef.current) {
          const created = await window.electronAPI.design.create({
            title: result.title?.slice(0, 60) || 'Untitled design',
            width: 1440,
            height: 1024,
          })
          if (!created) throw new Error('Open a design first.')
          docRef.current = created
          setDoc(created)
        }
        const frameId = selectedFrameId()
        await insertImageLayer({
          src: fetched.dataUrl,
          width: Number(fetched.width) || 1024,
          height: Number(fetched.height) || 1024,
          name: fetched.name || result.title || 'Image',
          parentId: frameId,
        })
        notify(`Added "${fetched.name || result.title || 'image'}" to the canvas.`, 'success')
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setFetchingImageId(null)
      }
    },
    [fetchingImageId, insertImageLayer, notify, selectedFrameId]
  )

  const upscaleImageNode = useCallback(
    async (nodeId: string, scale = 2, enlarge = false): Promise<boolean> => {
      const current = docRef.current
      if (!current) return false
      const node = activeDesignPage(current).nodes.find((entry) => entry.id === nodeId)
      if (!node || node.type !== 'image' || !node.src) {
        notify('Select an image layer first.', 'warning')
        return false
      }
      if (upscaling) return false
      setUpscaling(true)
      try {
        await flushInspector()
        const previous = docRef.current || current
        const result = await window.electronAPI.design.imageUpscale({ src: node.src, scale, sharpen: true })
        if (!result?.dataUrl) throw new Error('Upscaling returned no image.')
        const patch: Partial<DesignNode> = { src: result.dataUrl }
        if (enlarge) {
          const factor = Number(result.scale) || scale
          patch.width = Math.max(1, Math.round(node.width * factor))
          patch.height = Math.max(1, Math.round(node.height * factor))
        }
        pushHistorySnapshot(previous)
        await applyOps([{ op: 'update', id: node.id, patch }], previous)
        notify(result.note || 'Image upscaled.', 'success')
        return true
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
        return false
      } finally {
        setUpscaling(false)
      }
    },
    [applyOps, flushInspector, notify, pushHistorySnapshot, upscaling]
  )

  const addCanvasFrame = useCallback(
    async (presetId: string = 'desktop') => {
      const alias = presetId === 'mobile' ? 'iphone' : presetId
      const preset = FRAME_PRESETS.find((entry) => entry.id === presetId) || FRAME_PRESETS.find((entry) => entry.id === alias) || FRAME_PRESETS[0]
      const current = docRef.current
      if (!current) {
        const created = await window.electronAPI.design.create({
          title: 'Untitled design',
          width: preset.width,
          height: preset.height,
        })
        if (created) {
          setDoc(created)
          docRef.current = created
        } else {
          return
        }
      }
      const active = docRef.current
      if (!active) return
      const activePage = activeDesignPage(active)
      const existingFrames = activePage.nodes.filter((node) => node.type === 'frame')
      const { width, height } = preset
      const gap = 48
      const viewport = viewportRef.current?.getBoundingClientRect()
      const centerX = viewport ? (viewport.width / 2 - panRef.current.x) / zoomRef.current : width / 2
      const centerY = viewport ? (viewport.height / 2 - panRef.current.y) / zoomRef.current : height / 2
      const originX = centerX - width / 2
      const originY = centerY - height / 2
      let slot = 0
      const overlaps = (x: number, y: number) =>
        existingFrames.some(
          (frame) => x < frame.x + frame.width + 16 && x + width + 16 > frame.x && y < frame.y + frame.height + 16 && y + height + 16 > frame.y
        )
      let x = originX
      let y = originY
      while (slot < 50 && overlaps(x, y)) {
        x += width + gap
        if (x > originX + 3 * (width + gap)) {
          x = originX
          y += height + gap
        }
        slot++
      }
      const baseName = preset.label
      const sameNamed = existingFrames.filter(
        (frame) => frame.name === baseName || frame.name.startsWith(`${baseName} `)
      ).length
      const before = new Set(activePage.nodes.map((node) => node.id))
      const next = await applyOps([
        {
          op: 'add',
          node: {
            type: 'frame',
            name: sameNamed === 0 ? baseName : `${baseName} ${sameNamed + 1}`,
            x,
            y,
            width,
            height,
            fill: '#101116',
            stroke: '#2a3040',
            strokeWidth: 1,
            radius: preset.id === 'iphone' ? 28 : preset.id === 'tablet' ? 18 : 12,
            clipContent: true,
          },
        },
      ])
      if (next) {
        const created = activeDesignPage(next).nodes.find((node) => !before.has(node.id))
        if (created) {
          setSelected([created.id])
          setInspectorTab('design')
        }
        window.setTimeout(fitToScreen, 70)
      }
    },
    [applyOps, fitToScreen]
  )

  /** Fill the current empty page with a local, fully editable starter template. */
  const startFromTemplate = useCallback(
    async (template: (typeof STARTER_TEMPLATES)[number]) => {
      const current = docRef.current
      if (!current || busy) return
      setBusy('template')
      try {
        await flushInspector()
        const built = buildDesignTemplate(template.prompt, {
          width: template.width,
          height: template.height,
        })
        const frameIndex = built.nodes.findIndex((node) => node.type === 'frame')
        const frameId = frameIndex >= 0 ? built.nodes[frameIndex].id : undefined
        const operations: DesignOperation[] = [
          { op: 'background', background: '#0b0d12' },
          ...built.nodes.map((node, index) => ({
            op: 'add' as const,
            node: index === frameIndex ? { ...node, name: template.title } : node,
          })),
        ]
        const next = await applyOps(operations)
        if (!next) return
        setSelected(frameId ? [frameId] : [])
        setInspectorTab('design')
        setTool('select')
        notify(`Started ${template.title} — every layer is editable.`, 'success')
        window.setTimeout(fitToScreen, 80)
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setBusy(null)
      }
    },
    [applyOps, busy, fitToScreen, flushInspector, notify]
  )

  const triggerClickAnimation = useCallback((node: DesignNode) => {
    const animation = node.animation
    if (!animation || animation.trigger !== 'click' || animation.type === 'none') return
    const id = node.id
    // Clean up any existing timer for this node
    const existing = animationTimersRef.current.get(id)
    if (existing) {
      window.clearTimeout(existing)
      animationTimersRef.current.delete(id)
    }
    // Immediately remove any playing state so we start fresh
    setPlayingAnimations((current) => {
      const copy = { ...current }
      delete copy[id]
      return copy
    })
    // Start the animation after a small delay
    const start = window.setTimeout(() => {
      setPlayingAnimations((current) => ({ ...current, [id]: Date.now() }))
      const timer = window.setTimeout(() => {
        animationTimersRef.current.delete(id)
        setPlayingAnimations((current) => {
          const copy = { ...current }
          delete copy[id]
          return copy
        })
      }, animation.duration + animation.delay + 80)
      animationTimersRef.current.set(id, timer)
    }, 24)
  }, [])

  useEffect(() => {
    const timers = animationTimersRef.current
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer)
      timers.clear()
    }
  }, [])

  /** AI-revise the selected layers (or this page) in place — same design, same page. */
  const reviseSelected = useCallback(
    async (instruction: string, targetIds?: string[]) => {
      const current = docRef.current
      const clean = instruction.trim()
      if (!current) {
        notify('Open a design first.', 'warning')
        return false
      }
      if (!clean) {
        notify('Describe the change: “make the cards rounder and the accent calmer”…', 'warning')
        return false
      }
      setBusy('ai')
      try {
        await flushInspector()
        const previous = docRef.current || current
        const page = activeDesignPage(current)
        const result = await window.electronAPI.design.revise({
          documentId: current.id,
          instruction: clean,
          targetNodeIds: targetIds && targetIds.length > 0 ? targetIds : [...selectedRef.current],
          pageId: page.id,
          referenceImages: referenceImages.map((entry) => entry.dataUrl),
        })
        if (result.document) {
          pushHistorySnapshot(previous)
          setDoc(result.document)
        }
        notify(`Applied ${result.applied} AI edit${result.applied === 1 ? '' : 's'} to this page — no new design created.`, 'success')
        return true
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
        return false
      } finally {
        setBusy(null)
      }
    },
    [flushInspector, notify, pushHistorySnapshot, referenceImages]
  )

  /** "Break down": replace an image layer with editable background + text/shape layers. */
  const breakdownImage = useCallback(
    async (nodeId: string) => {
      const current = docRef.current
      if (!current || busy === 'breakdown') return
      setBusy('breakdown')
      try {
        await flushInspector()
        const previous = docRef.current || current
        const result = await window.electronAPI.design.breakdown({ documentId: current.id, nodeId })
        if (result.document) {
          pushHistorySnapshot(previous)
          setDoc(result.document)
          setSelected([])
        }
        notify(
          `Image broken down into ${result.created} editable layers — select any of them in the Layers panel to edit text, colours and shapes.`,
          'success'
        )
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), 'error')
      } finally {
        setBusy(null)
      }
    },
    [busy, flushInspector, notify, pushHistorySnapshot]
  )

  const generateDesign = useCallback(async () => {
    const cleanPrompt = prompt.trim()
    if (cleanPrompt) {
      // Natural-language routing: upscale / find pictures / draw an image.
      if (UPSCALE_INTENT_RE.test(cleanPrompt)) {
        const currentDoc = docRef.current
        const pageNodes = currentDoc ? activeDesignPage(currentDoc).nodes : []
        const imageNode =
          pageNodes.find((node) => selectedRef.current.includes(node.id) && node.type === 'image' && node.src) ||
          pageNodes.find((node) => node.type === 'image' && node.src)
        if (!imageNode) {
          notify('Select an image layer to upscale first.', 'warning')
          return
        }
        const scaleMatch = cleanPrompt.match(/\b([234])\s*x\b/i)
        const scale = scaleMatch ? Number(scaleMatch[1]) : upscaleScale
        const enlarge = /\b(enlarge|bigger|larger|resize|scale the layer)\b/i.test(cleanPrompt)
        if (await upscaleImageNode(imageNode.id, scale, enlarge)) setPrompt('')
        return
      }
      if (SEARCH_IMAGE_INTENT_RE.test(cleanPrompt)) {
        const subject = extractImageSubject(cleanPrompt)
        setImageQuery(subject)
        setPrompt('')
        setInspectorTab('ai')
        void findImages(subject)
        return
      }
      if (isDrawIntent(cleanPrompt)) {
        const subject = extractImageSubject(cleanPrompt)
        if (await drawWithAi(subject)) setPrompt('')
        return
      }
    }
    if (aiMode === 'edit') {
      if (!cleanPrompt) {
        notify('Describe the change for the selected layer(s) or this page.', 'warning')
        return
      }
      if (!docRef.current) {
        notify('Open a design first — or switch to “New design”.', 'warning')
        return
      }
      if (await reviseSelected(cleanPrompt)) setPrompt('')
      return
    }
    if (!cleanPrompt) {
      notify('Describe the screen you want Ariadne to design.', 'warning')
      return
    }
    setBusy('ai')
    try {
      const width = aiPreset === 'mobile' ? 390 : aiPreset === 'square' ? 1080 : 1440
      const height = aiPreset === 'mobile' ? 844 : aiPreset === 'square' ? 1080 : 1024
      const refs = referenceImages.map((entry) => entry.dataUrl)
      if (aiMode === 'page') {
        const current = docRef.current
        if (!current) {
          notify('Open a design first — or switch to “New design”.', 'warning')
          return
        }
        await flushInspector()
        const previous = docRef.current || current
        const result = await window.electronAPI.design.generatePage({
          documentId: current.id,
          prompt: cleanPrompt,
          width,
          height,
          pageName: cleanPrompt.slice(0, 60),
          referenceImages: refs,
        })
        if (result.document) {
          pushHistorySnapshot(previous)
          setDoc(result.document)
        }
        notify(
          result.engine === 'ai' ? 'New page added to this design.' : 'New page added with the local layout engine.',
          result.engine === 'ai' ? 'success' : 'info'
        )
        setSelected([])
        setPrompt('')
        return
      }
      const result = await window.electronAPI.design.generate(cleanPrompt, {
        title: cleanPrompt.slice(0, 70),
        width,
        height,
        referenceImages: refs,
      })
      if (result.document) setDoc(result.document)
      notify(
        result.engine === 'ai'
          ? 'Ariadne designed a new editable canvas.'
          : result.note || 'A local layout was created.',
        result.engine === 'ai' ? 'success' : 'info'
      )
      setSelected([])
      // Next prompt edits the fresh canvas instead of minting another design.
      setPrompt('')
      setAiMode('edit')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [aiMode, aiPreset, drawWithAi, findImages, flushInspector, notify, prompt, pushHistorySnapshot, referenceImages, reviseSelected, upscaleImageNode, upscaleScale])

  const importHtml = useCallback(async () => {
    if (!htmlText.trim()) return
    setBusy('html')
    try {
      const imported = await window.electronAPI.design.fromHtml({
        html: htmlText,
        title: htmlTitle.trim() || 'HTML import',
        width: doc?.width,
        replaceId: htmlReplace ? doc?.id : undefined,
      })
      if (imported) {
        setDoc(imported)
        setSelected([])
        setHtmlOpen(false)
        setHtmlText('')
        notify(`Imported ${activeDesignPage(imported).nodes.length} editable layers.`, 'success')
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [htmlText, htmlTitle, htmlReplace, doc?.id, doc?.width, notify])

  const exportPng = useCallback(async () => {
    const current = docRef.current
    if (!current) return
    setBusy('png')
    try {
      const result = await renderDesignToPng(current)
      const saved = await window.electronAPI.design.saveImage({ dataUrl: result.dataUrl, title: current.title })
      if (!saved.canceled) {
        notify(
          result.skipped > 0
            ? `PNG saved. ${result.skipped} remote image${result.skipped === 1 ? '' : 's'} could not be embedded without CORS.`
            : 'PNG exported.',
          result.skipped > 0 ? 'warning' : 'success'
        )
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [notify])

  const exportDesign = useCallback(async (format: 'png' | 'jpg' | 'pdf', selectedFrameIds?: string[]) => {
    const current = docRef.current
    if (!current) return
    setBusy('png')
    try {
      const result = await window.electronAPI.design.exportDesign({
        documentId: current.id,
        format,
        scale: 2,
        selectedFrameIds,
      })
      if (!result.canceled) {
        notify(`${format.toUpperCase()} exported to ${result.path}`, 'success')
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [notify])

  const exportPptx = useCallback(async () => {
    const current = docRef.current
    if (!current) return
    setBusy('pptx')
    try {
      const result = await window.electronAPI.design.exportDesign({
        documentId: current.id,
        format: 'png',
        selectedFrameIds: undefined,
        scale: 2,
      })
      // Convert the PNG result to PPTX using the main-process helper
      const pptxResult = await window.electronAPI.docs.exportPptx(current.id)
      if (pptxResult && pptxResult.path) {
        notify(`PPTX exported to ${pptxResult.path}`, 'success')
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [notify])

  const performBoolean = useCallback((operation: 'union' | 'subtract' | 'intersect' | 'divide') => {
    if (!active || !doc) return
    const selectedIds = selectedRef.current
    if (selectedIds.length < 2) {
      notify('Select at least 2 nodes for a boolean operation.', 'warning')
      return
    }
    // Find the target (first selected) and sources (rest)
    const targetId = selectedIds[0]
    const sourceIds = selectedIds.slice(1)
    setBusy('ai')
    try {
      window.electronAPI.design.apply(String(doc.id), [
        { op: 'boolean', targetId, operation, sourceIds }
      ])
      notify(`Boolean ${operation} applied.`, 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [active, doc])
    if (!active || !doc) return
    if (!active || !doc) return
    const selectedIds = selectedRef.current
    if (selectedIds.length < 2) {
      notify('Select at least 2 nodes for a boolean operation.', 'warning')
      return
    }
    // Find the target (first selected) and sources (rest)
    const targetId = selectedIds[0]
    const sourceIds = selectedIds.slice(1)
    setBusy('ai')
    try {
      window.electronAPI.design.applyOperations(String(doc.id), [
        { op: 'boolean', targetId, operation, sourceIds }
      ])
      notify(`Boolean ${operation} applied.`, 'success')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
  }, [active, doc])

  const exportSelectedFrames = useCallback(async (format: 'png' | 'jpg' | 'pdf' = 'png') => {
    const current = docRef.current
    if (!current || selectedRef.current.length === 0) {
      notify('Select one or more frames to export.', 'warning')
      return
    }
    const frameIds = selectedRef.current.filter((id) => {
      const node = activeDesignPage(current).nodes.find((n) => n.id === id)
      return node && node.type === 'frame'
    })
    if (frameIds.length === 0) {
      notify('No frames selected. Select frame layers to export.', 'warning')
      return
    }
    setBusy('png')
    try {
      const result = await window.electronAPI.design.exportDesign({
        documentId: current.id,
        format,
        scale: 2,
        selectedFrameIds: frameIds,
      })
      if (!result.canceled) {
        notify(
          result.paths && result.paths.length > 1
            ? `Exported ${result.paths.length} separate frame files as ${format.toUpperCase()} to Downloads.`
            : `Exported frame as ${format.toUpperCase()} to ${result.path}`,
          'success'
        )
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(null)
    }
    setShowExportMenu(false)
  }, [notify])

  // Auto-join an invite routed through ariadne://live.
  useEffect(() => {
    if (!active || !liveInvite || autoJoinRef.current === liveInvite) return
    autoJoinRef.current = liveInvite
    const inviteLink = `ariadne://live?${liveInvite}`
    void live.join(inviteLink)
  }, [active, liveInvite, live])

  const startPan = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      interactionRef.current = {
        kind: 'pan',
        startX: event.clientX,
        startY: event.clientY,
        panX: panRef.current.x,
        panY: panRef.current.y,
      }
    },
    []
  )

  const onViewportPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const activeTool = toolRef.current
      setContextMenu(null)
      if (event.button === 1 || (event.button === 0 && (spaceDownRef.current || activeTool === 'hand'))) {
        event.preventDefault()
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
        startPan(event)
        return
      }
      if (event.button !== 0) return
      const target = event.target as HTMLElement
      if (target.closest('[data-handle]')) return
      const current = docRef.current
      if (!current) return
      if (activeTool === 'select') {
        if (target.closest('[data-node-id]')) return
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
        const point = pointerToCanvas(event.clientX, event.clientY)
        interactionRef.current = {
          kind: 'marquee',
          start: point,
          current: point,
          additive: event.shiftKey,
          moved: false,
          base: event.shiftKey ? [...selectedRef.current] : [],
        }
        setMarquee({ x: point.x, y: point.y, width: 0, height: 0 })
        return
      }
      try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
      const point = pointerToCanvas(event.clientX, event.clientY)
      const type = activeTool as DesignNodeType
      const nextDraft = { x: point.x, y: point.y, width: 0, height: 0 }
      interactionRef.current = { kind: 'draw', start: point, type, draft: nextDraft }
      setDraft(nextDraft)
      setEditingId(null)
    },
    [pointerToCanvas, startPan]
  )

  const onNodePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>, node: DesignNode) => {
      if (event.button !== 0) return
      if (spaceDownRef.current || toolRef.current === 'hand' || toolRef.current !== 'select') return
      event.stopPropagation()
      setContextMenu(null)
      const current = docRef.current
      if (!current) return
      const currentPage = activeDesignPage(current)
      const isFrame = node.type === 'frame'
      // Enter frame on double-click (no modifier keys)
      if (event.detail === 2 && isFrame && !event.altKey && !event.shiftKey && toolRef.current === 'select') {
        if (!activeFrameId || node.id !== activeFrameId) {
          enterFrame(node.id)
          return
        }
        // Double-click root frame -> exit
        if (activeFrameId && !node.parentId) {
          exitFrame()
          return
        }
      }
      const targetId = event.altKey ? node.id : designRootAncestor(currentPage.nodes, node.id)
      const target = currentPage.nodes.find((entry) => entry.id === targetId) || node
      let nextSelection = selectedRef.current
      if (event.shiftKey) {
        nextSelection = nextSelection.includes(target.id)
          ? nextSelection.filter((id) => id !== target.id)
          : [...nextSelection, target.id]
      } else if (!nextSelection.includes(target.id)) {
        nextSelection = [target.id]
      }
      setSelected(nextSelection)
      setInspectorTab('design')
      triggerClickAnimation(target)
      if (node.id !== target.id) triggerClickAnimation(node)
      if (target.locked) return
      const roots = selectedRootIds(currentPage.nodes, nextSelection)
      const allIds = collectSubtreeIds(currentPage.nodes, roots)
      const origins: Record<string, { x: number; y: number }> = {}
      const boundsNodes: DesignNode[] = []
      for (const id of allIds) {
        const found = currentPage.nodes.find((entry) => entry.id === id)
        if (found && !found.locked) {
          origins[id] = { x: found.x, y: found.y }
          boundsNodes.push(found)
        }
      }
      if (Object.keys(origins).length === 0) return
      const point = pointerToCanvas(event.clientX, event.clientY)
      interactionRef.current = {
        kind: 'move',
        start: point,
        origins,
        bounds: designBounds(boundsNodes),
        history: current,
        moved: false,
      }
    },
    [collectSubtreeIds, enterFrame, exitFrame, pointerToCanvas, selectedRootIds, triggerClickAnimation, activeFrameId]
  )

  const startResize = useCallback(
    (event: React.PointerEvent<HTMLSpanElement>, node: DesignNode, dir: string) => {
      event.preventDefault()
      event.stopPropagation()
      const point = pointerToCanvas(event.clientX, event.clientY)
      const current = docRef.current
      if (!point || !current) return
      const nodes = activeDesignPage(current).nodes
      const members = designDescendantIds(nodes, node.id)
        .map((id) => nodes.find((entry) => entry.id === id))
        .filter((entry): entry is DesignNode => Boolean(entry))
        .map((entry) => ({ id: entry.id, rect: { x: entry.x, y: entry.y, width: entry.width, height: entry.height } }))
      interactionRef.current = {
        kind: 'resize',
        start: point,
        node: { ...node },
        dir,
        rect: { x: node.x, y: node.y, width: node.width, height: node.height },
        history: current,
        moved: false,
        members,
      }
    },
    [pointerToCanvas]
  )

  const startRotate = useCallback(
    (event: React.PointerEvent<HTMLSpanElement>, node: DesignNode) => {
      event.preventDefault()
      event.stopPropagation()
      const point = pointerToCanvas(event.clientX, event.clientY)
      const current = docRef.current
      if (!point || !current) return
      const center = { x: node.x + node.width / 2, y: node.y + node.height / 2 }
      interactionRef.current = {
        kind: 'rotate',
        node: { ...node },
        center,
        startAngle: Math.atan2(point.y - center.y, point.x - center.x),
        history: current,
        moved: false,
      }
    },
    [pointerToCanvas]
  )

  useEffect(() => {
    // A hidden canvas must never keep a half-finished drag alive: the pointer
    // can be released over another workspace and the stale interaction would
    // otherwise replay on the next visit.
    if (!active) {
      interactionRef.current = null
      setDraft(null)
      setMarquee(null)
      setGuides([])
      return
    }
    const onPointerMove = (event: PointerEvent) => {
      const interaction = interactionRef.current
      if (!interaction) return
      if (interaction.kind === 'pan') {
        setPan({
          x: interaction.panX + (event.clientX - interaction.startX),
          y: interaction.panY + (event.clientY - interaction.startY),
        })
        return
      }
      const point = pointerToCanvas(event.clientX, event.clientY)
      if (interaction.kind === 'draw') {
        let x = Math.min(interaction.start.x, point.x)
        let y = Math.min(interaction.start.y, point.y)
        let width = Math.abs(point.x - interaction.start.x)
        let height = Math.abs(point.y - interaction.start.y)
        if (event.shiftKey && (interaction.type === 'rect' || interaction.type === 'frame' || interaction.type === 'ellipse')) {
          const side = Math.max(width, height)
          width = side
          height = side
          if (point.x < interaction.start.x) x = interaction.start.x - side
          if (point.y < interaction.start.y) y = interaction.start.y - side
        }
        interaction.draft = { x, y, width, height }
        setDraft(interaction.draft)
        return
      }
      if (interaction.kind === 'marquee') {
        interaction.current = point
        const dx = Math.abs(point.x - interaction.start.x)
        const dy = Math.abs(point.y - interaction.start.y)
        if (dx + dy > 2 / Math.max(0.1, zoomRef.current)) interaction.moved = true
        setMarquee({
          x: Math.min(interaction.start.x, point.x),
          y: Math.min(interaction.start.y, point.y),
          width: dx,
          height: dy,
        })
        return
      }
      if (interaction.kind === 'move') {
        const rawDx = point.x - interaction.start.x
        const rawDy = point.y - interaction.start.y
        if (Math.abs(rawDx) + Math.abs(rawDy) > 0.5) interaction.moved = true
        let dx = rawDx
        let dy = rawDy
        const current = docRef.current
        if (!event.altKey && current) {
          const currentPage = activeDesignPage(current)
          const targets = currentPage.nodes
            .filter((node) => node.visible && !interaction.origins[node.id])
            .map((node) => ({ id: node.id, x: node.x, y: node.y, width: node.width, height: node.height }))
          const threshold = clamp(7 / (zoomRef.current || 1), 2, 24)
          const snapped = snapDesignRect(
            { ...interaction.bounds, x: interaction.bounds.x + rawDx, y: interaction.bounds.y + rawDy },
            targets,
            threshold
          )
          dx = snapped.x - interaction.bounds.x
          dy = snapped.y - interaction.bounds.y
          setGuides(snapped.guides)
        } else {
          setGuides([])
        }
        const updates = Object.entries(interaction.origins).map(([id, origin]) => ({
          id,
          patch: { x: origin.x + dx, y: origin.y + dy },
        }))
        previewNodes(updates)
        return
      }
      if (interaction.kind === 'resize') {
        const dx = point.x - interaction.start.x
        const dy = point.y - interaction.start.y
        const origin = interaction.node
        const rect = resizeDesignRect(origin, interaction.dir, dx, dy, {
          keepAspect: event.shiftKey,
          fromCenter: event.altKey,
        })
        interaction.rect = rect
        interaction.moved = true
        const originRect = { x: origin.x, y: origin.y, width: origin.width, height: origin.height }
        const scaleX = rect.width / Math.max(1, originRect.width)
        const scaleY = rect.height / Math.max(1, originRect.height)
        const updates = interaction.members.map((member) => {
          if (member.id === origin.id) {
            return { id: member.id, patch: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }
          }
          return {
            id: member.id,
            patch: {
              x: rect.x + (member.rect.x - originRect.x) * scaleX,
              y: rect.y + (member.rect.y - originRect.y) * scaleY,
              width: Math.max(1, member.rect.width * scaleX),
              height: Math.max(1, member.rect.height * scaleY),
            },
          }
        })
        previewNodes(updates)
        return
      }
      if (interaction.kind === 'rotate') {
        const angle = Math.atan2(point.y - interaction.center.y, point.x - interaction.center.x)
        let degrees = interaction.node.rotation + ((angle - interaction.startAngle) * 180) / Math.PI
        if (event.shiftKey) degrees = Math.round(degrees / 15) * 15
        degrees = ((degrees + 180) % 360 + 360) % 360 - 180
        degrees = Math.round(degrees * 10) / 10
        interaction.moved = true
        previewNodes([{ id: interaction.node.id, patch: { rotation: degrees } }])
      }
    }

    const onPointerUp = (event: PointerEvent) => {
      const interaction = interactionRef.current
      interactionRef.current = null
      setDraft(null)
      setMarquee(null)
      setGuides([])
      if (!interaction) return
      if (interaction.kind === 'pan') return
      if (interaction.kind === 'marquee') {
        if (!interaction.moved) {
          if (!interaction.additive) setSelected([])
          return
        }
        const current = docRef.current
        if (!current || !event) return
        const currentPage = activeDesignPage(current)
        const x1 = Math.min(interaction.start.x, interaction.current.x)
        const y1 = Math.min(interaction.start.y, interaction.current.y)
        const x2 = Math.max(interaction.start.x, interaction.current.x)
        const y2 = Math.max(interaction.start.y, interaction.current.y)
        const found = new Set<string>()
        for (const node of currentPage.nodes) {
          if (!node.visible || node.locked) continue
          if (node.x < x2 && node.x + node.width > x1 && node.y < y2 && node.y + node.height > y1) {
            found.add(event.altKey ? node.id : designRootAncestor(currentPage.nodes, node.id))
          }
        }
        const merged = interaction.additive ? Array.from(new Set([...interaction.base, ...found])) : Array.from(found)
        setSelected(merged)
        if (merged.length > 0) setInspectorTab('design')
        return
      }
      if (interaction.kind === 'draw') {
        const current = docRef.current
        if (!current) return
        const drawn = interaction.draft
        const isClick = drawn.width < 6 && drawn.height < 6
        const defaults: Record<string, { width: number; height: number }> = {
          rect: { width: 240, height: 160 },
          frame: { width: 320, height: 220 },
          ellipse: { width: 160, height: 160 },
          text: { width: 320, height: 60 },
          line: { width: 240, height: 2 },
        }
        const fallback = defaults[interaction.type] || { width: 200, height: 120 }
        let width = isClick ? fallback.width : drawn.width
        let height = isClick ? fallback.height : drawn.height
        if (interaction.type === 'line') {
          width = Math.max(40, width)
          height = 2
        }
        if (interaction.type === 'text') {
          width = Math.max(80, width)
          height = Math.max(32, height)
        }
        const clickCentersShape = isClick && interaction.type !== 'text' && interaction.type !== 'line'
        const x = clickCentersShape ? interaction.start.x - width / 2 : isClick ? interaction.start.x : drawn.x
        const y = clickCentersShape ? interaction.start.y - height / 2 : isClick ? interaction.start.y : drawn.y
        const node: Partial<DesignNode> = {
          type: interaction.type,
          x,
          y,
          width,
          height,
          name: interaction.type === 'text' ? 'Text' : undefined,
        }
        const pageNodes = activeDesignPage(current).nodes
        const frameNodes = pageNodes.filter((entry) => entry.type === 'frame')
        const selectedFrame =
          selectedRef.current.length === 1
            ? frameNodes.find((entry) => entry.id === selectedRef.current[0]) || null
            : null
        const pointInsideFrame = (frame: DesignNode) =>
          interaction.start.x >= frame.x &&
          interaction.start.x <= frame.x + frame.width &&
          interaction.start.y >= frame.y &&
          interaction.start.y <= frame.y + frame.height
        if (interaction.type !== 'frame') {
          if (selectedFrame && pointInsideFrame(selectedFrame)) {
            node.parentId = selectedFrame.id
          } else {
            // Like Figma, a layer drawn over a frame belongs to the smallest
            // frame under the start point — no need to pre-select it.
            let bestFrame: DesignNode | null = null
            let bestArea = Infinity
            for (const frame of frameNodes) {
              if (!pointInsideFrame(frame)) continue
              const area = frame.width * frame.height
              if (area < bestArea) {
                bestArea = area
                bestFrame = frame
              }
            }
            if (bestFrame) node.parentId = bestFrame.id
          }
        }
        if (interaction.type === 'text') {
          node.text = 'Double-click to edit'
          node.fontSize = 24
          node.fontWeight = 600
          node.color = '#e6e8eb'
          node.fill = 'transparent'
          node.lineHeight = 1.35
        }
        if (interaction.type === 'line') {
          node.stroke = '#7aa2f7'
          node.strokeWidth = 2
          node.fill = 'transparent'
        }
        if (interaction.type === 'frame') {
          node.fill = '#ffffff'
          node.radius = 16
        }
        void applyOps([{ op: 'add', node }]).then((next) => {
          setDraft(null)
          if (!next) return
          setTool('select')
          const nodes = activeDesignPage(next).nodes
          const last = nodes[nodes.length - 1]
          if (last) {
            setSelected([last.id])
            if (last.type === 'text') {
              setEditingText(last.text || '')
              setEditingId(last.id)
            }
          }
        })
        return
      }
      if (interaction.kind === 'move' && interaction.moved) {
        const current = docRef.current
        if (!current) return
        const currentPage = activeDesignPage(current)
        const frameNodes = currentPage.nodes.filter((n) => n.type === 'frame')
        const operations: DesignOperation[] = []
        const reparentOps: DesignOperation[] = []
        for (const [id, origin] of Object.entries(interaction.origins)) {
          const node = currentPage.nodes.find((entry) => entry.id === id)
          if (!node || node.locked) continue
          // Position already updated by previewNodes during drag
          if (node.x !== origin.x || node.y !== origin.y) {
            operations.push({ op: 'update', id, patch: { x: node.x, y: node.y } })
          }
          // Keep frame membership while the whole layer remains inside its parent.
          if (node.parentId) {
            const parent = currentPage.nodes.find((n) => n.id === node.parentId)
            if (parent && parent.type === 'frame') {
              const parentContains =
                node.x >= parent.x && node.x + node.width <= parent.x + parent.width &&
                node.y >= parent.y && node.y + node.height <= parent.y + parent.height
              if (!parentContains) {
                reparentOps.push({ op: 'update', id, patch: { parentId: null } })
                continue
              }
            }
          }
          // If not inside a parent frame, find the smallest enclosing frame
          if (!node.parentId) {
            let bestFrame: DesignNode | null = null
            let bestArea = Infinity
            for (const frame of frameNodes) {
              if (frame.id === node.id) continue // a frame cannot contain itself
              if (node.x >= frame.x && node.x + node.width <= frame.x + frame.width &&
                  node.y >= frame.y && node.y + node.height <= frame.y + frame.height) {
                const area = frame.width * frame.height
                if (area < bestArea) {
                  bestArea = area
                  bestFrame = frame
                }
              }
            }
            if (bestFrame) {
              reparentOps.push({ op: 'update', id, patch: { parentId: bestFrame.id } })
            }
          }
        }
        const allOps = [...operations, ...reparentOps]
        if (allOps.length > 0) void applyOps(allOps, interaction.history)
        return
      }
      if (interaction.kind === 'resize' && interaction.moved) {
        const current = docRef.current
        if (!current) return
        const page = activeDesignPage(current)
        const operations: DesignOperation[] = []
        for (const member of interaction.members) {
          const node = page.nodes.find((entry) => entry.id === member.id)
          if (!node) continue
          if (
            node.x !== member.rect.x ||
            node.y !== member.rect.y ||
            node.width !== member.rect.width ||
            node.height !== member.rect.height
          ) {
            operations.push({
              op: 'update',
              id: member.id,
              patch: { x: node.x, y: node.y, width: node.width, height: node.height },
            })
          }
        }
        if (operations.length > 0) void applyOps(operations, interaction.history)
        return
      }
      if (interaction.kind === 'rotate' && interaction.moved) {
        const current = docRef.current
        if (!current) return
        const node = activeDesignPage(current).nodes.find((entry) => entry.id === interaction.node.id)
        if (node && node.rotation !== interaction.node.rotation) {
          void applyOps([{ op: 'update', id: node.id, patch: { rotation: node.rotation } }], interaction.history)
        }
      }
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [active, applyOps, pointerToCanvas, previewNodes])

  // Close transient Studio overlays when the rail switches away and release
  // any focused hidden input so the next workspace receives keystrokes cleanly.
  useEffect(() => {
    if (active) return
    interactionRef.current = null
    spaceDownRef.current = false
    setSpaceDown(false)
    setDraft(null)
    setMarquee(null)
    setGuides([])
    setContextMenu(null)
    setShowFrameMenu(false)
    setShowExportMenu(false)
    setRenamingLayerId(null)
    const activeElement = document.activeElement as HTMLElement | null
    if (activeElement?.closest?.('.design-workspace')) activeElement.blur()
    if (editingIdRef.current) {
      setEditingId(null)
      editingIdRef.current = null
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (event.code === 'Space' && !typing) {
        spaceDownRef.current = true
        setSpaceDown(true)
        event.preventDefault()
      }
      if (typing) return
      const meta = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      if (meta && key === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (meta && key === 'y') {
        event.preventDefault()
        redo()
        return
      }
      if (meta && key === 'd') {
        event.preventDefault()
        duplicateSelected()
        return
      }
      if (meta && key === 'c') {
        event.preventDefault()
        copySelected()
        return
      }
      if (meta && key === 'x') {
        event.preventDefault()
        copySelected()
        deleteSelected()
        return
      }
      if (meta && key === 'v') {
        if (clipboardRef.current.length > 0) {
          event.preventDefault()
          pasteClipboard()
        }
        return
      }
      if (meta && key === 'a') {
        event.preventDefault()
        const current = docRef.current
        if (!current) return
        const nodes = activeDesignPage(current).nodes
        setSelected(
          nodes
            .filter((node) => node.type !== 'group' && node.visible)
            .map((node) => designRootAncestor(nodes, node.id))
            .filter((id, index, list) => list.indexOf(id) === index)
        )
        return
      }
      if (meta && key === 'g') {
        event.preventDefault()
        if (event.shiftKey) ungroupSelected()
        else groupSelected()
        return
      }
      if (meta && (key === ']' || key === '[')) {
        event.preventDefault()
        const forward = key === ']'
        reorderSelection(event.shiftKey ? (forward ? 'front' : 'back') : forward ? 'forward' : 'backward')
        return
      }
      if (meta && key === '0') {
        event.preventDefault()
        fitToScreen()
        return
      }
      if (meta && (key === '=' || key === '+')) {
        event.preventDefault()
        zoomBy(1.1)
        return
      }
      if (meta && key === '-') {
        event.preventDefault()
        zoomBy(1 / 1.1)
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault()
        deleteSelected()
        return
      }
      if (event.key === 'Escape') {
        setContextMenu(null)
        setShowFrameMenu(false)
        setShowExportMenu(false)
        if (editingIdRef.current) cancelText()
        else if (activeFrameId) {
          exitFrame()
        } else {
          setSelected([])
          setMarquee(null)
          setGuides([])
        }
        return
      }
      if (event.key === 'Enter') {
        const current = docRef.current
        const ids = selectedRef.current
        if (current && ids.length === 1) {
          const node = activeDesignPage(current).nodes.find((entry) => entry.id === ids[0])
          if (node?.type === 'text') {
            event.preventDefault()
            startEditing(node)
          }
        }
        return
      }
      if (event.key.startsWith('Arrow')) {
        const step = event.shiftKey ? 10 : 1
        if (event.key === 'ArrowLeft') nudgeSelected(-step, 0)
        if (event.key === 'ArrowRight') nudgeSelected(step, 0)
        if (event.key === 'ArrowUp') nudgeSelected(0, -step)
        if (event.key === 'ArrowDown') nudgeSelected(0, step)
        event.preventDefault()
        return
      }
      if (meta || event.altKey) return
      if (key === 'v') setTool('select')
      if (key === 'h') setTool('hand')
      if (key === 'r') setTool('rect')
      if (key === 'o') setTool('ellipse')
      if (key === 't') setTool('text')
      if (key === 'l') setTool('line')
      if (key === 'f') setTool('frame')
      if (key === 'g') groupSelected()
      if (key === 'u') ungroupSelected()
    }
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      const files = event.clipboardData?.files
      if (files && files.length > 0) {
        const images = Array.from(files).filter((file) => file.type.startsWith('image/'))
        if (images.length > 0) {
          event.preventDefault()
          void addImageFiles(images)
        }
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        spaceDownRef.current = false
        setSpaceDown(false)
      }
    }
    const onBlur = () => {
      spaceDownRef.current = false
      setSpaceDown(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    window.addEventListener('paste', onPaste)
    const onPointerDownGlobal = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest?.('[data-frame-menu-toggle], .studio-frame-menu')) setShowFrameMenu(false)
      if (!target?.closest?.('.studio-export-menu')) setShowExportMenu(false)
      if (target?.closest?.('input, textarea, select, [contenteditable="true"], .design-context-menu')) return
      setContextMenu(null)
    }
    window.addEventListener('pointerdown', onPointerDownGlobal, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('pointerdown', onPointerDownGlobal, true)
    }
  }, [
    active,
    redo,
    undo,
    duplicateSelected,
    copySelected,
    pasteClipboard,
    groupSelected,
    ungroupSelected,
    reorderSelection,
    startEditing,
    addImageFiles,
    fitToScreen,
    deleteSelected,
    cancelText,
    nudgeSelected,
  ])

  const onCanvasPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const point = pointerToCanvas(event.clientX, event.clientY)
      if (!live.session || interactionRef.current) return
      const now = Date.now()
      if (now - lastCursorSentRef.current < 70) return
      lastCursorSentRef.current = now
      live.sendCursor(point.x, point.y)
    },
    [live, pointerToCanvas]
  )

  const cursorList = useMemo(() => {
    const map = new Map<string, LiveCursor>()
    for (const cursor of Object.values(live.cursors)) map.set(cursor.clientId, cursor)
    for (const participant of live.participants) {
      if (participant.cursor && !map.has(participant.clientId)) {
        map.set(participant.clientId, {
          clientId: participant.clientId,
          name: participant.name,
          color: participant.color,
          x: participant.cursor.x,
          y: participant.cursor.y,
        })
      }
    }
    return Array.from(map.values())
  }, [live.cursors, live.participants])

  const editingNode = editingId && page ? page.nodes.find((node) => node.id === editingId) : null

  const zoomBy = (factor: number) => {
    const viewport = viewportRef.current
    const current = zoomRef.current
    const next = clamp(current * factor, 0.08, 4)
    if (viewport) {
      const rect = viewport.getBoundingClientRect()
      const mouseX = rect.width / 2
      const mouseY = rect.height / 2
      const worldX = (mouseX - panRef.current.x) / current
      const worldY = (mouseY - panRef.current.y) / current
      setPan({ x: mouseX - worldX * next, y: mouseY - worldY * next })
    }
    setZoom(next)
  }

  const onCanvasDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer?.types || [])
    if (types.includes('Files') || types.includes('text/uri-list')) {
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
    }
  }, [])

  const onCanvasDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const files = event.dataTransfer?.files
      if (!files || files.length === 0) return
      event.preventDefault()
      const point = pointerToCanvas(event.clientX, event.clientY)
      void addImageFiles(files, point)
    },
    [addImageFiles, pointerToCanvas]
  )

  const toolButtons: Array<{ id: Tool; label: string; hint: string }> = [
    { id: 'select', label: 'Select', hint: 'V' },
    { id: 'hand', label: 'Pan', hint: 'H · or hold Space' },
    { id: 'rect', label: 'Rectangle', hint: 'R' },
    { id: 'ellipse', label: 'Ellipse', hint: 'O' },
    { id: 'frame', label: 'Frame', hint: 'F' },
    { id: 'text', label: 'Text', hint: 'T' },
    { id: 'line', label: 'Line', hint: 'L' },
  ]

  return (
    <div className={`design-workspace ${active ? 'is-active' : ''}`}>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.svg,.bmp,.avif"
        multiple
        hidden
        onChange={(event) => {
          const files = event.target.files
          if (files && files.length > 0) void addImageFiles(files)
          event.target.value = ''
        }}
      />
      <input
        ref={referenceInputRef}
        type="file"
        accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.svg,.bmp,.avif"
        multiple
        hidden
        onChange={(event) => {
          const files = event.target.files
          if (files && files.length > 0) void addReferenceFiles(files)
          event.target.value = ''
        }}
      />
      <div className="studio-toolbar">
        <div className="studio-toolbar-group">
          {toolButtons.map((entry) => (
            <button
              key={entry.id}
              className={`studio-tool ${tool === entry.id ? 'active' : ''}`}
              onClick={() => setTool(entry.id)}
              title={`${entry.label} (${entry.hint})`}
              aria-label={entry.label}
              aria-pressed={tool === entry.id}
            >
              <Glyph name={entry.id} />
            </button>
          ))}
          <span className="studio-toolbar-divider" />
          <button className="studio-tool" onClick={undo} disabled={history.length === 0} title="Undo (Ctrl+Z)" aria-label="Undo">
            <Glyph name="undo" />
          </button>
          <button className="studio-tool" onClick={redo} disabled={future.length === 0} title="Redo (Ctrl+Shift+Z)" aria-label="Redo">
            <Glyph name="redo" />
          </button>
        </div>

        <div className="studio-title-wrap">
          <input
            ref={titleRef}
            className="studio-title-input"
            value={titleDraft}
            onChange={(event) => setTitleDraft(event.target.value)}
            onBlur={() => void renameDocument()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
            }}
            placeholder="Untitled design"
            spellCheck={false}
            aria-label="Design title"
            title={titleDraft || 'Untitled design'}
          />
          <span className="studio-title-meta">{doc ? page?.name || 'Canvas' : 'No design'}</span>
          {activeFrameId && framePath.length > 0 && (
            <div className="studio-frame-breadcrumb" role="navigation" aria-label="Frame hierarchy">
              {framePath.map((frame, index) => (
                <React.Fragment key={frame.id}>
                  <button
                    className="studio-breadcrumb-item"
                    onClick={() => index === framePath.length - 1 ? exitFrame() : enterFrame(frame.id)}
                    title={index === framePath.length - 1 ? 'Exit frame (Esc)' : `Enter ${frame.name}`}
                    aria-label={index === framePath.length - 1 ? 'Exit frame' : `Enter ${frame.name}`}
                  >
                    {frame.name}
                  </button>
                  {index < framePath.length - 1 && <span className="studio-breadcrumb-sep">/</span>}
                </React.Fragment>
              ))}
              <button
                className="studio-breadcrumb-item studio-breadcrumb-root"
                onClick={() => { setActiveFrameId(null); setFramePath([]); }}
                title="Exit to page root"
                aria-label="Exit to page root"
              >
                <Glyph name="frame" size={11} /> Page
              </button>
            </div>
          )}
        </div>

        <div className="studio-toolbar-group">
          <button className="studio-tool" onClick={() => zoomBy(0.9)} title="Zoom out (Ctrl+-)" aria-label="Zoom out">
            <Glyph name="zoomOut" />
          </button>
          <button className="studio-zoom-label" onClick={fitToScreen} title="Fit to screen (Ctrl+0)" aria-label="Current zoom, click to fit view">
            {Math.round(zoom * 100)}%
          </button>
          <button className="studio-tool" onClick={() => zoomBy(1.1)} title="Zoom in (Ctrl+=)" aria-label="Zoom in">
            <Glyph name="zoomIn" />
          </button>
          <button className="studio-tool" onClick={fitToScreen} title="Fit to screen (Ctrl+0)" aria-label="Fit to screen">
            <Glyph name="fit" />
          </button>
          <span className="studio-toolbar-divider" />
          <button
            className="studio-tool"
            onClick={(event) => {
              if (event.shiftKey) void addImage()
              else imageInputRef.current?.click()
            }}
            title="Add image (click to upload, Shift+click for URL)"
            aria-label="Add image"
          >
            <Glyph name="image" />
          </button>
          <div className="studio-menu-anchor">
            <button
              className={`studio-tool ${showFrameMenu ? 'active' : ''}`}
              data-frame-menu-toggle
              onClick={() => setShowFrameMenu((value) => !value)}
              title="New frame — choose a preset"
              aria-label="New frame"
              aria-haspopup="menu"
              aria-expanded={showFrameMenu}
            >
              <Glyph name="frame" />
              <span className="studio-tool-plus">+</span>
            </button>
            {showFrameMenu && (
              <div className="studio-frame-menu" role="menu" aria-label="Frame presets">
                <div className="studio-frame-menu-title">Frame presets</div>
                <div className="studio-frame-preset-grid">
                  {FRAME_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      role="menuitem"
                      className="studio-frame-preset"
                      onClick={() => {
                        setShowFrameMenu(false)
                        void addCanvasFrame(preset.id)
                      }}
                    >
                      <span className={`studio-frame-preset-icon is-${preset.shape}`} />
                      <span className="studio-frame-preset-copy">
                        <strong>{preset.label}</strong>
                        <small>
                          {preset.width} × {preset.height}
                        </small>
                      </span>
                    </button>
                  ))}
                </div>
                <div className="studio-frame-menu-sep" />
                <button
                  role="menuitem"
                  className="studio-frame-menu-draw"
                  onClick={() => {
                    setShowFrameMenu(false)
                    setTool('frame')
                  }}
                >
                  <Glyph name="frame" size={13} /> Draw custom frame <kbd>F</kbd>
                </button>
              </div>
            )}
          </div>
          <button
            className="studio-tool"
            onClick={() => setHtmlOpen(true)}
            title="Convert HTML into editable layers"
            aria-label="Import HTML"
          >
            <Glyph name="code" />
          </button>
          <button
            className={`studio-tool ${live.session ? 'live' : ''}`}
            onClick={() => setShareOpen(true)}
            title="Share or join a live session"
            aria-label="Share or join live session"
          >
            <Glyph name="share" />
          </button>
          <button
            className="studio-tool"
            onClick={(event) => {
              if (event.shiftKey) void exportSelectedFrames()
              else setShowExportMenu((value) => !value)
            }}
            title="Export (click: menu, Shift+click: export selected frames)"
            aria-label="Export"
            aria-expanded={showExportMenu}
            disabled={busy === 'png' || !doc}
          >
            <Icon name="download" size={15} />
          </button>
          {showExportMenu && doc && (
            <div className="studio-export-menu">
              <button onClick={() => { setShowExportMenu(false); void exportPng(); }}>Export canvas PNG</button>
              <button onClick={() => { setShowExportMenu(false); void exportSelectedFrames(); }} disabled={selectedRef.current.length === 0}>
                Export selected frames PNG
              </button>
              <button onClick={() => { setShowExportMenu(false); void exportSelectedFrames('jpg'); }} disabled={selectedRef.current.length === 0}>
                Export selected frames JPG
              </button>
              <button onClick={() => { setShowExportMenu(false); void exportSelectedFrames('pdf'); }} disabled={selectedRef.current.length === 0}>
                Export selected frames PDF
              </button>
              <button onClick={() => { setShowExportMenu(false); void exportDesign('jpg'); }}>Export canvas JPG</button>
              <button onClick={() => { setShowExportMenu(false); void exportDesign('pdf'); }}>Export canvas PDF</button>
              <button onClick={() => { setShowExportMenu(false); void exportPptx(); }}>Export as PPTX</button>
            </div>
          )}
          <button
            className={`studio-tool ${showLeft ? 'active' : ''}`}
            onClick={() => setShowLeft((value) => !value)}
            title="Toggle left panel"
            aria-label="Toggle left panel"
            aria-pressed={showLeft}
          >
            <Icon name="panel" size={15} />
          </button>
          <button
            className={`studio-tool ${showRight ? 'active' : ''}`}
            onClick={() => setShowRight((value) => !value)}
            title="Toggle inspector"
            aria-label="Toggle inspector"
            aria-pressed={showRight}
          >
            <Icon name="layout" size={15} />
          </button>
        </div>
      </div>

      <div className="studio-layout">
        {showLeft && (
          <aside className="studio-sidebar design-sidebar">
            <div className="studio-panel-section">
              <div className="studio-panel-head">
                <span>Designs</span>
                <button className="icon-btn" onClick={() => void createDocument()} title="New design" disabled={busy === 'create'}>
                  <Icon name="plus" size={13} />
                </button>
              </div>
              <div className="studio-doc-list">
                {(state?.documents || []).map((entry) => (
                  <div
                    key={entry.id}
                    className={`studio-doc-row ${entry.id === doc?.id ? 'active' : ''}`}
                    onClick={() => void selectDocument(entry.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void selectDocument(entry.id)
                    }}
                  >
                    <span
                      className="studio-doc-thumb"
                      style={{
                        background: entry.pages[0]?.background || '#15171d',
                      }}
                    >
                      <span className="studio-doc-thumb-bar" />
                      <span className="studio-doc-thumb-block" />
                    </span>
                    <span className="studio-doc-copy">
                      <strong>{entry.title}</strong>
                      <small>
                        {entry.width}×{entry.height} · {entry.pages.reduce((sum, item) => sum + item.nodes.length, 0)} layers
                      </small>
                    </span>
                    <span className="studio-row-actions">
                      <button
                        className="studio-mini-btn"
                        onClick={(event) => {
                          event.stopPropagation()
                          void duplicateDocument(entry.id)
                        }}
                        title="Duplicate design"
                      >
                        <Glyph name="copy" size={12} />
                      </button>
                      <button
                        className="studio-mini-btn danger"
                        onClick={(event) => {
                          event.stopPropagation()
                          void deleteDocument(entry.id, entry.title)
                        }}
                        title="Delete design"
                      >
                        <Glyph name="trash" size={12} />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {doc && (
              <div className="studio-panel-section">
                <div className="studio-panel-head">
                  <span>Pages</span>
                  <button className="icon-btn" onClick={() => void addPage()} title="Add page">
                    <Icon name="plus" size={13} />
                  </button>
                </div>
                <div className="studio-page-list">
                  {doc.pages.map((entry, index) => (
                    <button
                      key={entry.id}
                      className={`studio-page-row ${entry.id === doc.activePageId ? 'active' : ''}`}
                      onClick={() => void switchPage(entry.id)}
                    >
                      <span className="studio-page-num">{index + 1}</span>
                      <span className="studio-page-name">{entry.name}</span>
                      {doc.pages.length > 1 && (
                        <span
                          className="studio-mini-btn"
                          role="button"
                          tabIndex={-1}
                          onClick={(event) => {
                            event.stopPropagation()
                            void deletePage(entry.id)
                          }}
                          title="Delete page"
                        >
                          <Glyph name="close" size={11} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="studio-panel-section studio-layers-section">
              <div className="studio-panel-head">
                <span>Layers</span>
                <small>{layerCount}</small>
              </div>
              <div className="studio-layer-list">
                {layerRows.map(({ node, depth }) => {
                    return (
                    <div
                      key={node.id}
                      draggable
                      className={`studio-layer-row ${selected.includes(node.id) ? 'active' : ''} ${
                        node.visible ? '' : 'is-hidden'
                      } ${node.type === 'group' ? 'is-group' : ''} ${
                        depth > 0 ? 'is-child' : ''
                      } ${layerDrop?.id === node.id ? `drop-${layerDrop.position}` : ''}`}
                      style={{ marginLeft: Math.min(48, depth * 14) }}
                      onDragStart={(event) => {
                        layerDragRef.current = node.id
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', node.id)
                      }}
                      onDragEnd={() => {
                        layerDragRef.current = null
                        setLayerDrop(null)
                      }}
                      onDragOver={(event) => {
                        if (!layerDragRef.current) return
                        event.preventDefault()
                        event.dataTransfer.dropEffect = 'move'
                        const rect = event.currentTarget.getBoundingClientRect()
                        const position: 'above' | 'below' =
                          event.clientY < rect.top + rect.height / 2 ? 'above' : 'below'
                        if (layerDrop?.id !== node.id || layerDrop.position !== position) {
                          setLayerDrop({ id: node.id, position })
                        }
                      }}
                      onDrop={(event) => {
                        event.preventDefault()
                        const dragged = layerDragRef.current || event.dataTransfer.getData('text/plain')
                        const position =
                          layerDrop?.id === node.id ? layerDrop.position : event.clientY < event.currentTarget.getBoundingClientRect().top + event.currentTarget.getBoundingClientRect().height / 2 ? 'above' : 'below'
                        if (dragged && dragged !== node.id) reorderLayerRelative(dragged, node.id, position)
                        layerDragRef.current = null
                        setLayerDrop(null)
                      }}
                      onClick={(event) => {
                        if (event.shiftKey) {
                          setSelected((current) =>
                            current.includes(node.id)
                              ? current.filter((id) => id !== node.id)
                              : [...current, node.id]
                          )
                        } else {
                          setSelected([node.id])
                        }
                        setInspectorTab('design')
                      }}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') setSelected([node.id])
                      }}
                    >
                      {depth > 0 && <span className="studio-layer-branch" aria-hidden="true" />}
                      <span className="studio-layer-type">
                        <Glyph name={node.type} size={12} />
                      </span>
                      {renamingLayerId === node.id ? (
                        <LayerNameInput
                          initial={node.name}
                          onCommit={(name) => renameLayer(node.id, name)}
                          onCancel={() => setRenamingLayerId(null)}
                        />
                      ) : (
                        <span
                          className="studio-layer-name"
                          title={`${node.name} — double-click to rename`}
                          onDoubleClick={(event) => {
                            event.stopPropagation()
                            setSelected([node.id])
                            setInspectorTab('design')
                            setRenamingLayerId(node.id)
                          }}
                        >
                          {node.name}
                        </span>
                      )}
                      <button
                        className="studio-mini-btn"
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleNode(node, { visible: !node.visible })
                        }}
                        title={node.visible ? 'Hide layer' : 'Show layer'}
                      >
                        <EyeGlyph off={!node.visible} />
                      </button>
                      <button
                        className="studio-mini-btn"
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleNode(node, { locked: !node.locked })
                        }}
                        title={node.locked ? 'Unlock layer' : 'Lock layer'}
                      >
                        <LockGlyph open={!node.locked} />
                      </button>
                    </div>
                  )
                })}
                {page && page.nodes.length === 0 && (
                  <div className="studio-layer-empty">
                    <span className="studio-layer-empty-mark">
                      <Glyph name="frame" size={16} />
                    </span>
                    <strong>No layers yet</strong>
                    <p>
                      Pick a frame preset on the canvas, or draw with a tool — <kbd>F</kbd> frame, <kbd>R</kbd>{' '}
                      rectangle, <kbd>T</kbd> text.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </aside>
        )}

        <div className="design-canvas-wrap">
          <div
            className={`design-canvas ${tool === 'hand' || spaceDown ? 'is-panning' : ''}`}
            ref={viewportRef}
            onPointerDown={onViewportPointerDown}
            onPointerMove={onCanvasPointerMove}
            onDragOver={onCanvasDragOver}
            onDrop={onCanvasDrop}
            onContextMenu={(event) => {
              const target = event.target as HTMLElement
              if (target.closest('[data-node-id]')) return
              event.preventDefault()
              setContextMenu({ x: event.clientX, y: event.clientY, nodeId: null })
            }}
            style={{ touchAction: 'none' }}
          >
            {doc && page ? (
              <div
                className="design-world"
                style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
              >
                <div
                  className="design-node-layer"
                  style={{ position: 'absolute', left: 0, top: 0 }}
                >
                  {(() => {
                    // Show all nodes always (like Figma - all frames visible simultaneously)
                    // Frame navigation is handled via breadcrumb and Escape key
                    const visibleNodes = page.nodes
                    // Precompute node map for O(1) parent lookups (avoids O(n²) in render loop)
                    const nodeMap = new Map(page.nodes.map((n) => [n.id, n]))
                    return (
                      <>
                                    {visibleNodes.map((node) => {
                                // Visibility/lock cascade from ancestors: hiding or locking
                                // a group affects everything inside it.
                                let effectiveVisible = node.visible
                                let effectiveLocked = node.locked
                                {
                                  let parentId = node.parentId
                                  const guard = new Set<string>()
                                  while (parentId && !guard.has(parentId)) {
                                    guard.add(parentId)
                                    const parent = nodeMap.get(parentId)
                                    if (!parent) break
                                    if (!parent.visible) effectiveVisible = false
                                    if (parent.locked) effectiveLocked = true
                                    parentId = parent.parentId
                                  }
                                }
                                const baseStyle = nodeStyle(node)
                                const clipPath = clipPathForNode(node, nodeMap)
                                const animation = node.animation && node.animation.type !== 'none' ? node.animation : null
                                const animationClass = animation
                                  ? `design-anim design-anim-trigger-${animation.trigger}${
                                      playingAnimations[node.id] ? ' is-anim-playing' : ''
                                    }`
                                  : ''
                                const style: React.CSSProperties = {
                                  ...baseStyle,
                                  ...(clipPath ? { clipPath } : {}),
                                  display: effectiveVisible ? baseStyle.display : 'none',
                                }
                                // Frames define export bounds and clip their nested content.
                                const isFrame = node.type === 'frame'
                                const frameStyle: React.CSSProperties = isFrame
                                  ? {
                                      overflow: 'hidden',
                                      borderRadius: node.radius,
                                      background: node.fill === 'transparent' ? undefined : node.fill,
                                      border: node.stroke && node.stroke !== 'transparent' && node.strokeWidth > 0
                                        ? `${node.strokeWidth}px ${strokeLineStyle(node.strokeStyle)} ${node.stroke}`
                                        : undefined,
                                      boxShadow: node.shadow
                                        ? `${node.shadow.x}px ${node.shadow.y}px ${node.shadow.blur}px ${node.shadow.spread}px ${node.shadow.color}`
                                        : undefined,
                                    }
                                  : {}
                                const frameSelected = isFrame && selected.includes(node.id)
                                const frameFocused = isFrame && activeFrameId === node.id
                                return (
                                  <React.Fragment key={node.id}>
                                    {isFrame && effectiveVisible && zoom >= 0.22 && (
                                      <div
                                        className={`design-frame-label ${frameSelected ? 'is-selected' : ''} ${
                                          frameFocused ? 'is-active-frame' : ''
                                        }`}
                                        style={{
                                          left: node.x,
                                          top: node.y - 6 / zoom,
                                          fontSize: 11 / zoom,
                                        }}
                                      >
                                        {node.name}
                                        {(frameSelected || frameFocused) && (
                                          <span className="design-frame-label-size">
                                            {Math.round(node.width)} × {Math.round(node.height)}
                                          </span>
                                        )}
                                      </div>
                                    )}
                                    <div
                                      data-node-id={node.id}
                                      className={`design-node design-node-${node.type} ${effectiveLocked ? 'is-locked' : ''} ${
                                        node.type === 'group' ? 'is-group' : ''
                                      }${isFrame ? ' design-frame' : ''} ${animationClass}`}
                                      style={{ ...style, ...frameStyle }}
                                      onPointerDown={(event) => onNodePointerDown(event, node)}
                                      onContextMenu={(event) => {
                                        event.preventDefault()
                                        event.stopPropagation()
                                        const current = docRef.current
                                        if (!current) return
                                        const currentPage = activeDesignPage(current)
                                        const targetId = designRootAncestor(currentPage.nodes, node.id)
                                        if (!selectedRef.current.includes(targetId)) {
                                          setSelected([targetId])
                                          setInspectorTab('design')
                                        }
                                        setContextMenu({ x: event.clientX, y: event.clientY, nodeId: targetId })
                                      }}
                                      onDoubleClick={(event) => {
                                        if (node.type !== 'text') return
                                        event.stopPropagation()
                                        startEditing(node)
                                      }}
                                    >
                                      {node.type === 'image' ? (
                                        node.src ? (
                                          <img
                                            src={node.src}
                                            alt={node.name}
                                            draggable={false}
                                            style={{
                                              width: '100%',
                                              height: '100%',
                                              objectFit: node.objectFit || 'cover',
                                              display: 'block',
                                              borderRadius: 'inherit',
                                              pointerEvents: node.locked ? 'none' : 'auto',
                                              userSelect: 'none',
                                            }}
                                          />
                                        ) : (
                                          <span className="design-image-placeholder">
                                            <Icon name="layout" size={18} /> Image
                                          </span>
                                        )
                                      ) : (
                                        node.text
                                      )}
                                    </div>
                                  </React.Fragment>
                                )
                              })}

                        {selectedNodes.map((node) => (
                          <div
                            key={`selection-${node.id}`}
                            className="design-selection"
                            style={{
                              left: node.x,
                              top: node.y,
                              width: node.width,
                              height: node.height,
                              transform: node.rotation ? `rotate(${node.rotation}deg)` : undefined,
                              borderWidth: Math.max(0.6, 1.2 / zoom),
                            }}
                          >
                            {selectedNodes.length === 1 &&
                              !node.locked &&
                              HANDLES.map((handle) => (
                                <span
                                  key={handle.dir}
                                  data-handle={handle.dir}
                                  className="design-handle"
                                  style={{
                                    left: `${handle.x * 100}%`,
                                    top: `${handle.y * 100}%`,
                                    width: Math.max(5, 9 / zoom),
                                    height: Math.max(5, 9 / zoom),
                                    cursor: handle.cursor,
                                  }}
                                  onPointerDown={(event) => startResize(event, node, handle.dir)}
                                />
                              ))}
                            {selectedNodes.length === 1 && !node.locked && (
                              <>
                                <span
                                  className="design-rotate-stem"
                                  style={{
                                    height: Math.max(10, 20 / zoom),
                                    width: Math.max(0.6, 1 / zoom),
                                    top: -Math.max(10, 20 / zoom),
                                  }}
                                />
                                <span
                                  data-handle="rotate"
                                  className="design-rotate-handle"
                                  title="Drag to rotate (Shift snaps to 15°)"
                                  style={{
                                    left: '50%',
                                    top: -Math.max(14, 28 / zoom),
                                    width: Math.max(6, 10 / zoom),
                                    height: Math.max(6, 10 / zoom),
                                  }}
                                  onPointerDown={(event) => startRotate(event, node)}
                                />
                              </>
                            )}
                          </div>
                        ))}

                        {guides.map((guide, index) =>
                          guide.orientation === 'v' ? (
                            <div
                              key={`guide-v-${index}`}
                              className="design-guide design-guide-v"
                              style={{
                                left: guide.position,
                                top: guide.start,
                                height: Math.max(1, guide.end - guide.start),
                                width: Math.max(0.5, 1 / zoom),
                              }}
                            />
                          ) : (
                            <div
                              key={`guide-h-${index}`}
                              className="design-guide design-guide-h"
                              style={{
                                top: guide.position,
                                left: guide.start,
                                width: Math.max(1, guide.end - guide.start),
                                height: Math.max(0.5, 1 / zoom),
                              }}
                            />
                          )
                        )}

                        {draft && (
                          <div
                            className="design-draft"
                            style={{
                              left: draft.x,
                              top: draft.y,
                              width: draft.width,
                              height: draft.height,
                              borderWidth: Math.max(0.5, 1 / zoom),
                            }}
                          />
                        )}

                        {editingNode && (
                          <textarea
                            className="design-text-editor"
                            style={{
                              left: editingNode.x,
                              top: editingNode.y,
                              width: Math.max(60, editingNode.width),
                              height: Math.max(32, editingNode.height),
                              fontFamily: editingNode.fontFamily,
                              fontSize: editingNode.fontSize,
                              fontWeight: editingNode.fontWeight,
                              lineHeight: editingNode.lineHeight,
                              letterSpacing: editingNode.letterSpacing,
                              color: editingNode.color,
                              textAlign: editingNode.textAlign,
                              transform: editingNode.rotation ? `rotate(${editingNode.rotation}deg)` : undefined,
                            }}
                            value={editingText}
                            onChange={(event) => {
                              setEditingText(event.target.value)
                              editingTextRef.current = event.target.value
                            }}
                            onBlur={() => commitText()}
                            onKeyDown={(event) => {
                              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                                event.preventDefault()
                                commitText()
                              }
                              if (event.key === 'Escape') {
                                event.preventDefault()
                                cancelText()
                              }
                              event.stopPropagation()
                            }}
                            autoFocus
                            spellCheck={false}
                          />
                        )}
                      </>
                    )
                  })()}
                  {marquee && (
                    <div
                      className="design-marquee"
                      style={{
                        left: marquee.x,
                        top: marquee.y,
                        width: marquee.width,
                        height: marquee.height,
                        borderWidth: Math.max(0.5, 1 / zoom),
                      }}
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="studio-canvas-empty">
                <span className="studio-canvas-empty-mark">
                  <Glyph name="frame" size={28} />
                </span>
                <strong>{loading ? 'Opening Studio…' : 'No design open'}</strong>
                <p>Design anywhere on the canvas, then add frames to define export boundaries.</p>
                <button className="primary-btn small" onClick={() => void createDocument()}>
                  <Icon name="plus" size={13} /> New design
                </button>
              </div>
            )}

            {doc && page && page.nodes.length === 0 && tool === 'select' && !editingNode && (
              <div
                className="design-start"
                onPointerDown={(event) => event.stopPropagation()}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
              >
                <div className="design-start-card">
                  <div className="design-start-head">
                    <span className="design-start-mark">
                      <Glyph name="frame" size={18} />
                    </span>
                    <div>
                      <strong>Start your design</strong>
                      <p>Pick a frame preset or let Ariadne generate an editable layout.</p>
                    </div>
                  </div>

                  <div className="design-start-label">Blank frames</div>
                  <div className="design-start-presets">
                    {FRAME_PRESETS.slice(0, 5).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        className="design-start-preset"
                        disabled={Boolean(busy)}
                        title={`Add ${preset.label} frame — ${preset.width} × ${preset.height}`}
                        onClick={() => void addCanvasFrame(preset.id)}
                      >
                        <span className={`design-start-preset-shape is-${preset.shape}`}>
                          <span />
                        </span>
                        <span className="design-start-preset-name">{preset.label}</span>
                        <small>
                          {preset.width} × {preset.height}
                        </small>
                      </button>
                    ))}
                  </div>

                  <div className="design-start-divider">
                    <span>or start from a template</span>
                  </div>

                  <div className="design-start-templates">
                    {STARTER_TEMPLATES.map((template) => (
                      <button
                        key={template.title}
                        type="button"
                        className="design-start-template"
                        disabled={Boolean(busy)}
                        onClick={() => void startFromTemplate(template)}
                      >
                        <span
                          className="design-start-template-thumb"
                          style={{ '--tpl-accent': template.accent } as React.CSSProperties}
                        >
                          <span className="tpl-bar" />
                          <span className="tpl-hero" />
                          <span className="tpl-cards">
                            <i />
                            <i />
                            <i />
                          </span>
                        </span>
                        <span className="design-start-template-copy">
                          <strong>{template.title}</strong>
                          <small>{template.subtitle}</small>
                        </span>
                        <Glyph name="sparkle" size={12} />
                      </button>
                    ))}
                  </div>

                  <div className="design-start-foot">
                    Tip: press <kbd>F</kbd> for the Frame tool, or drop an image anywhere on the canvas.
                  </div>
                </div>
              </div>
            )}

            <div className="design-cursors">
              {cursorList.map((cursor) => (
                <div
                  key={cursor.clientId}
                  className="design-cursor"
                  style={{
                    left: pan.x + cursor.x * zoom,
                    top: pan.y + cursor.y * zoom,
                    color: cursor.color,
                  }}
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M4 2l16 9-7 1.5L9 21z" />
                  </svg>
                  <span style={{ background: cursor.color }}>{cursor.name}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="design-status">
            <span>
              {doc ? `${layerCount} ${layerCount === 1 ? 'layer' : 'layers'}` : loading ? 'Loading…' : 'No design'}
            </span>
            {selected.length > 0 && (
              <span>
                {selected.length} selected · X {Math.round(selectedNodes[0]?.x || 0)} Y {Math.round(selectedNodes[0]?.y || 0)}
              </span>
            )}
            <span className="studio-status-spacer" />
            {live.session && (
              <button className="studio-live-chip" onClick={() => setShareOpen(true)}>
                <span className="studio-live-pulse" />
                {live.hosting ? 'Hosting' : 'Live'} · {live.participants.length}
              </button>
            )}
            {busy && <span className="studio-status-busy">{busy === 'ai' ? 'Designing…' : busy === 'png' ? 'Exporting…' : 'Working…'}</span>}
            <span>{Math.round(zoom * 100)}%</span>
          </div>
        </div>

        {showRight && (
          <aside className="studio-inspector">
            <div className="studio-tabs">
              <button className={inspectorTab === 'design' ? 'active' : ''} onClick={() => setInspectorTab('design')}>
                Properties
              </button>
              <button className={inspectorTab === 'ai' ? 'active' : ''} onClick={() => setInspectorTab('ai')}>
                <Glyph name="sparkle" size={12} /> AI
              </button>
            </div>

            {inspectorTab === 'design' ? (
              <div className="studio-inspector-body">
                {selectedNodes.length > 1 ? (
                  <>
                    <div className="studio-panel-head">
                      <span>{selectedNodes.length} layers selected</span>
                      <small>Multi-select</small>
                    </div>
                    <div className="studio-align-grid" role="group" aria-label="Align selection">
                      <button className="secondary-btn small" onClick={() => alignSelected('left')} title="Align left">⇤ Left</button>
                      <button className="secondary-btn small" onClick={() => alignSelected('center-h')} title="Align horizontal centres">↔ Centre</button>
                      <button className="secondary-btn small" onClick={() => alignSelected('right')} title="Align right">Right ⇥</button>
                      <button className="secondary-btn small" onClick={() => alignSelected('top')} title="Align top">⇧ Top</button>
                      <button className="secondary-btn small" onClick={() => alignSelected('middle-v')} title="Align vertical centres">↕ Middle</button>
                      <button className="secondary-btn small" onClick={() => alignSelected('bottom')} title="Align bottom">Bottom ⇩</button>
                      <button className="secondary-btn small" onClick={() => distributeSelected('h')} title="Distribute horizontally">Distribute H</button>
                      <button className="secondary-btn small" onClick={() => distributeSelected('v')} title="Distribute vertically">Distribute V</button>
                    </div>
                    <div className="studio-inspector-actions">
                      <button className="secondary-btn small" onClick={groupSelected} title="Group (Ctrl+G)">
                        Group
                      </button>
                      <button className="secondary-btn small" onClick={duplicateSelected} title="Duplicate (Ctrl+D)">
                        <Glyph name="copy" size={12} /> Duplicate
                      </button>
                      <button className="secondary-btn small danger" onClick={deleteSelected}>
                        <Glyph name="trash" size={12} /> Delete
                      </button>
                    </div>
                    <div className="studio-panel-head" style={{ marginTop: 8 }}>
                      <span>Arrange</span>
                    </div>
                    <div className="studio-align-grid">
                      <button className="secondary-btn small" onClick={() => reorderSelection('front')} title="Bring to front (Ctrl+Shift+])">Front</button>
                      <button className="secondary-btn small" onClick={() => reorderSelection('forward')} title="Bring forward (Ctrl+])">Forward</button>
                      <button className="secondary-btn small" onClick={() => reorderSelection('backward')} title="Send backward (Ctrl+[)">Backward</button>
                      <button className="secondary-btn small" onClick={() => reorderSelection('back')} title="Send to back (Ctrl+Shift+[)">Back</button>
                    </div>
                  </>
                ) : selectedNode ? (
                  <>
                    <div className="studio-inspector-title">
                      <span className="studio-layer-type">
                        <Glyph name={selectedNode.type} size={13} />
                      </span>
                      <input
                        value={selectedNode.name}
                        onChange={(event) => updateSelected({ name: event.target.value })}
                        onBlur={flushInspector}
                        aria-label="Layer name"
                      />
                      <button
                        className="studio-mini-btn"
                        onClick={() => toggleNode(selectedNode, { locked: !selectedNode.locked })}
                        title={selectedNode.locked ? 'Unlock' : 'Lock'}
                      >
                        <LockGlyph open={!selectedNode.locked} />
                      </button>
                      <button
                        className="studio-mini-btn"
                        onClick={() => toggleNode(selectedNode, { visible: !selectedNode.visible })}
                        title={selectedNode.visible ? 'Hide' : 'Show'}
                      >
                        <EyeGlyph off={!selectedNode.visible} />
                      </button>
                    </div>

                    <div className="studio-field-grid">
                      <NumberField
                        label="X"
                        value={selectedNode.x}
                        onChange={(value) => updateSelected({ x: value })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="Y"
                        value={selectedNode.y}
                        onChange={(value) => updateSelected({ y: value })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="W"
                        value={selectedNode.width}
                        min={1}
                        onChange={(value) => updateSelected({ width: Math.max(1, value) })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="H"
                        value={selectedNode.height}
                        min={1}
                        onChange={(value) => updateSelected({ height: Math.max(1, value) })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="Rotate"
                        value={selectedNode.rotation}
                        onChange={(value) => updateSelected({ rotation: value })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="Radius"
                        value={selectedNode.radius}
                        min={0}
                        onChange={(value) => updateSelected({ radius: value })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="Blur"
                        value={selectedNode.blur || 0}
                        min={0}
                        max={200}
                        onChange={(value) => updateSelected({ blur: value })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="Backdrop"
                        value={selectedNode.backdropBlur || 0}
                        min={0}
                        max={100}
                        onChange={(value) => updateSelected({ backdropBlur: value })}
                        onCommit={flushInspector}
                      />
                    </div>

                    <ColorField
                      label="Fill"
                      value={selectedNode.fill}
                      onChange={(value) => updateSelected({ fill: value })}
                      onCommit={flushInspector}
                    />
                    <ColorField
                      label="Stroke"
                      value={selectedNode.stroke}
                      onChange={(value) => updateSelected({ stroke: value })}
                      onCommit={flushInspector}
                    />
                    <div className="studio-field-grid">
                      <NumberField
                        label="Stroke W"
                        value={selectedNode.strokeWidth}
                        min={0}
                        onChange={(value) => updateSelected({ strokeWidth: value })}
                        onCommit={flushInspector}
                      />
                      <NumberField
                        label="Opacity"
                        value={Math.round(selectedNode.opacity * 100)}
                        min={0}
                        max={100}
                        onChange={(value) => updateSelected({ opacity: clamp(value / 100, 0, 1) })}
                        onCommit={flushInspector}
                      />
                      <label className="studio-field compact">
                        <span>Stroke style</span>
                        <select
                          value={strokeLineStyle(selectedNode.strokeStyle)}
                          onChange={(event) =>
                            updateSelected({ strokeStyle: event.target.value as DesignStrokeStyle })
                          }
                          onBlur={flushInspector}
                        >
                          <option value="solid">Solid</option>
                          <option value="dashed">Dashed</option>
                          <option value="dotted">Dotted</option>
                        </select>
                      </label>
                    </div>

                    {selectedNode.type === 'text' && (
                      <>
                        <label className="studio-field">
                          <span>Text</span>
                          <textarea
                            rows={4}
                            value={selectedNode.text || ''}
                            onChange={(event) => updateSelected({ text: event.target.value })}
                            onBlur={flushInspector}
                          />
                        </label>
                        <label className="studio-field">
                          <span>Font family</span>
                          <input
                            list="design-font-families"
                            value={selectedNode.fontFamily || ''}
                            onChange={(event) => updateSelected({ fontFamily: event.target.value })}
                            onBlur={flushInspector}
                            placeholder="Inter, Segoe UI, sans-serif"
                            spellCheck={false}
                          />
                        </label>
                        <datalist id="design-font-families">
                          {FONT_FAMILIES.map((font) => (
                            <option key={font} value={font} />
                          ))}
                        </datalist>
                        <div className="studio-field-grid">
                          <NumberField
                            label="Size"
                            value={selectedNode.fontSize || 16}
                            min={5}
                            onChange={(value) => updateSelected({ fontSize: value })}
                            onCommit={flushInspector}
                          />
                          <NumberField
                            label="Line"
                            value={selectedNode.lineHeight || 1.4}
                            step={0.05}
                            onChange={(value) => updateSelected({ lineHeight: value })}
                            onCommit={flushInspector}
                          />
                          <NumberField
                            label="Weight"
                            value={selectedNode.fontWeight || 400}
                            step={50}
                            min={100}
                            max={900}
                            onChange={(value) => updateSelected({ fontWeight: value })}
                            onCommit={flushInspector}
                          />
                          <NumberField
                            label="Tracking"
                            value={selectedNode.letterSpacing || 0}
                            step={0.2}
                            onChange={(value) => updateSelected({ letterSpacing: value })}
                            onCommit={flushInspector}
                          />
                        </div>
                        <div className="studio-segmented">
                          {(['left', 'center', 'right'] as const).map((value) => (
                            <button
                              key={value}
                              className={selectedNode.textAlign === value ? 'active' : ''}
                              onClick={() => updateSelected({ textAlign: value })}
                            >
                              {value === 'left' ? 'Left' : value === 'center' ? 'Center' : 'Right'}
                            </button>
                          ))}
                        </div>
                        <ColorField
                          label="Text colour"
                          value={selectedNode.color || '#e6e8eb'}
                          onChange={(value) => updateSelected({ color: value })}
                          onCommit={flushInspector}
                        />
                      </>
                    )}

                    {selectedNode.type === 'image' && (
                      <>
                        <label className="studio-field">
                          <span>Image URL</span>
                          <input
                            value={selectedNode.src || ''}
                            onChange={(event) => updateSelected({ src: event.target.value })}
                            onBlur={flushInspector}
                            spellCheck={false}
                          />
                        </label>
                        <div className="studio-segmented">
                          {(['cover', 'contain', 'fill'] as const).map((value) => (
                            <button
                              key={value}
                              className={selectedNode.objectFit === value ? 'active' : ''}
                              aria-pressed={selectedNode.objectFit === value}
                              onClick={() => updateSelected({ objectFit: value })}
                            >
                              {value}
                            </button>
                          ))}
                        </div>
                        <button
                          className="secondary-btn small studio-wide-btn"
                          disabled={busy === 'breakdown'}
                          onClick={() => void breakdownImage(selectedNode.id)}
                          title="AI separates this image into a background fill plus editable text and shape layers"
                        >
                          <Glyph name="sparkle" size={13} />{' '}
                          {busy === 'breakdown' ? 'Breaking down…' : 'Break down into layers'}
                        </button>
                        <p className="studio-hint">
                          Replaces the photo with editable layers (background, text, shapes) in place. Undo restores
                          the image. Needs a vision-capable model.
                        </p>
                        <div className="studio-inspector-divider" />
                        <div className="studio-panel-head">
                          <span>AI upscale</span>
                          <small>
                            {Math.round(selectedNode.width)}×{Math.round(selectedNode.height)}
                          </small>
                        </div>
                        <div className="studio-segmented" role="group" aria-label="Upscale factor">
                          {[2, 3, 4].map((factor) => (
                            <button
                              key={factor}
                              className={upscaleScale === factor ? 'active' : ''}
                              aria-pressed={upscaleScale === factor}
                              onClick={() => setUpscaleScale(factor)}
                            >
                              {factor}×
                            </button>
                          ))}
                        </div>
                        <label className="studio-check-row">
                          <input
                            type="checkbox"
                            checked={upscaleEnlarge}
                            onChange={(event) => setUpscaleEnlarge(event.target.checked)}
                          />
                          <span>Also enlarge the layer to match</span>
                        </label>
                        <button
                          className="secondary-btn small studio-wide-btn"
                          disabled={upscaling || !selectedNode.src}
                          onClick={() => void upscaleImageNode(selectedNode.id, upscaleScale, upscaleEnlarge)}
                          title="Upscale this image with Lanczos resampling and sharpening"
                        >
                          <Glyph name="sparkle" size={13} />{' '}
                          {upscaling ? 'Upscaling…' : `Upscale image ${upscaleScale}×`}
                        </button>
                      </>
                    )}

                    {selectedNode.type === 'frame' && (
                      <label className="studio-check-row">
                        <input
                          type="checkbox"
                          checked={selectedNode.clipContent !== false}
                          onChange={(event) => updateSelected({ clipContent: event.target.checked })}
                          onBlur={flushInspector}
                        />
                        <span>Clip content to frame</span>
                      </label>
                    )}

                    <label className="studio-field">
                      <span>Shadow preset</span>
                      <div className="design-shadow-presets" role="group" aria-label="Shadow presets">
                        {SHADOW_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            className={shadowPresetActive(selectedNode.shadow, preset.shadow) ? 'active' : ''}
                            aria-pressed={shadowPresetActive(selectedNode.shadow, preset.shadow)}
                            onClick={() => {
                              updateSelected({ shadow: preset.shadow })
                              flushInspector()
                            }}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </label>

                    <div className="studio-inspector-divider" />
                    <div className="studio-panel-head">
                      <span>Animation</span>
                      <small>{selectedNode.animation ? selectedNode.animation.trigger : 'Off'}</small>
                    </div>
                    <div className="studio-field-grid">
                      <label className="studio-field compact">
                        <span>Effect</span>
                        <select
                          value={selectedNode.animation?.type || 'none'}
                          onChange={(event) => {
                            const type = event.target.value as DesignAnimationType
                            updateSelected({ animation: makeAnimation(type, selectedNode.animation) })
                          }}
                          onBlur={flushInspector}
                        >
                          {ANIMATION_TYPES.map((type) => (
                            <option key={type} value={type}>
                              {type === 'none' ? 'None' : type.replace(/-/g, ' ')}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="studio-field compact">
                        <span>Trigger</span>
                        <select
                          value={selectedNode.animation?.trigger || 'load'}
                          disabled={!selectedNode.animation}
                          onChange={(event) => {
                            updateSelected({
                              animation: patchAnimation(selectedNode, {
                                trigger: event.target.value as DesignAnimationTrigger,
                              }),
                            })
                          }}
                          onBlur={flushInspector}
                        >
                          {ANIMATION_TRIGGERS.map((trigger) => (
                            <option key={trigger} value={trigger}>
                              {trigger}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    {selectedNode.animation && (
                      <>
                        <div className="studio-field-grid">
                          <NumberField
                            label="Duration (ms)"
                            value={selectedNode.animation.duration}
                            min={100}
                            max={20000}
                            step={50}
                            onChange={(value) =>
                              updateSelected({ animation: patchAnimation(selectedNode, { duration: value }) })
                            }
                            onCommit={flushInspector}
                          />
                          <NumberField
                            label="Delay (ms)"
                            value={selectedNode.animation.delay}
                            min={0}
                            max={10000}
                            step={50}
                            onChange={(value) =>
                              updateSelected({ animation: patchAnimation(selectedNode, { delay: value }) })
                            }
                            onCommit={flushInspector}
                          />
                        </div>
                        <div className="studio-field-grid">
                          <label className="studio-field compact">
                            <span>Easing</span>
                            <select
                              value={selectedNode.animation.easing}
                              onChange={(event) =>
                                updateSelected({
                                  animation: patchAnimation(selectedNode, {
                                    easing: event.target.value as DesignAnimationEasing,
                                  }),
                                })
                              }
                              onBlur={flushInspector}
                            >
                              {ANIMATION_EASINGS.map((easing) => (
                                <option key={easing} value={easing}>
                                  {easing}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="studio-check-row design-loop-row">
                            <input
                              type="checkbox"
                              checked={selectedNode.animation.loop}
                              onChange={(event) =>
                                updateSelected({
                                  animation: patchAnimation(selectedNode, { loop: event.target.checked }),
                                })
                              }
                              onBlur={flushInspector}
                            />
                            <span>Loop forever</span>
                          </label>
                        </div>
                      </>
                    )}

                    <div className="studio-inspector-actions">
                      <button
                        className="secondary-btn small"
                        onClick={duplicateSelected}
                        title="Duplicate (Ctrl+D)"
                      >
                        <Glyph name="copy" size={12} /> Duplicate
                      </button>
                      <button className="secondary-btn small danger" onClick={deleteSelected}>
                        <Glyph name="trash" size={12} /> Delete
                      </button>
                    </div>
                    <div className="studio-align-grid" style={{ marginTop: 6 }}>
                      <button className="secondary-btn small" onClick={() => reorderSelection('front')} title="Bring to front (Ctrl+Shift+])">
                        Front
                      </button>
                      <button className="secondary-btn small" onClick={() => reorderSelection('forward')} title="Bring forward (Ctrl+])">
                        Forward
                      </button>
                      <button className="secondary-btn small" onClick={() => reorderSelection('backward')} title="Send backward (Ctrl+[)">
                        Backward
                      </button>
                      <button className="secondary-btn small" onClick={() => reorderSelection('back')} title="Send to back (Ctrl+Shift+[)">
                        Back
                      </button>
                      {selectedNode.type === 'group' && (
                        <button className="secondary-btn small" onClick={ungroupSelected} title="Ungroup (Ctrl+Shift+G)">
                          Ungroup
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="studio-panel-head">
                      <span>Canvas</span>
                      <small>{page?.name}</small>
                    </div>
                    <div className="studio-empty-note">
                      Frames group and clip layers, and define export areas. Hold <kbd>Space</kbd> to pan; use{' '}
                      <kbd>Ctrl</kbd> + wheel to zoom.
                    </div>
                    <div className="studio-panel-head" style={{ marginTop: 4 }}>
                      <span>Frame presets</span>
                      <small>Click to add</small>
                    </div>
                    <div className="studio-preset-grid">
                      {FRAME_PRESETS.slice(0, 4).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className="studio-preset-btn"
                          disabled={Boolean(busy)}
                          onClick={() => void addCanvasFrame(preset.id)}
                          title={`Add ${preset.label} — ${preset.width} × ${preset.height}`}
                        >
                          <span className={`studio-preset-shape is-${preset.shape}`} />
                          <span className="studio-preset-copy">
                            <strong>{preset.label}</strong>
                            <small>
                              {preset.width} × {preset.height}
                            </small>
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="studio-inspector-actions">
                      <button className="secondary-btn small" onClick={() => void addCanvasFrame('desktop')}>
                        <Glyph name="frame" size={12} /> New frame
                      </button>
                      <button className="secondary-btn small" onClick={() => void addPage()}>
                        <Icon name="plus" size={12} /> Add page
                      </button>
                      <button className="secondary-btn small" onClick={fitToScreen}>
                        <Glyph name="fit" size={12} /> Fit view
                      </button>
                      <button className="secondary-btn small" onClick={() => void performBoolean('union')}>
                        <Glyph name="plus" size={12} /> Union
                      </button>
                      <button className="secondary-btn small" onClick={() => void performBoolean('subtract')}>
                        <Glyph name="minus" size={12} /> Subtract
                      </button>
                      <button className="secondary-btn small" onClick={() => void performBoolean('intersect')}>
                        <Glyph name="intersect" size={12} /> Intersect
                      </button>
                      <button className="secondary-btn small" onClick={() => void performBoolean('divide')}>
                        <Glyph name="divide" size={12} /> Divide
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="studio-inspector-body">
                <div className="studio-ai-head">
                  <span className="studio-ai-orb">
                    <Glyph name="sparkle" size={16} />
                  </span>
                  <div>
                    <strong>Design with AI</strong>
                    <span>Edits land where you point them — no new file per prompt.</span>
                  </div>
                </div>
                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Reference images</span>
                  <small>{referenceImages.length}/4</small>
                </div>
                <div className="design-reference-row">
                  {referenceImages.map((entry) => (
                    <div key={entry.id} className="design-reference-thumb" title={entry.name}>
                      <img src={entry.dataUrl} alt={entry.name} draggable={false} />
                      <button
                        type="button"
                        className="studio-mini-btn"
                        onClick={() =>
                          setReferenceImages((current) => current.filter((item) => item.id !== entry.id))
                        }
                        title={`Remove ${entry.name}`}
                        aria-label={`Remove reference ${entry.name}`}
                      >
                        <Glyph name="close" size={10} />
                      </button>
                    </div>
                  ))}
                  {referenceImages.length < 4 && (
                    <button
                      type="button"
                      className="design-reference-add"
                      onClick={() => referenceInputRef.current?.click()}
                      title="Upload reference images"
                    >
                      <Icon name="plus" size={14} />
                      <span>Add</span>
                    </button>
                  )}
                </div>
                <p className="studio-hint">
                  Reference images guide canvas generation, edits and AI drawing when your model supports vision.
                </p>
                <div className="studio-inspector-divider" />
                <div className="studio-segmented design-ai-mode" role="group" aria-label="Where AI applies changes">
                  <button
                    className={aiMode === 'edit' ? 'active' : ''}
                    aria-pressed={aiMode === 'edit'}
                    disabled={!doc}
                    onClick={() => setAiMode('edit')}
                    title="Change the selected layers, or this page, in place"
                  >
                    This page
                  </button>
                  <button
                    className={aiMode === 'page' ? 'active' : ''}
                    aria-pressed={aiMode === 'page'}
                    disabled={!doc}
                    onClick={() => setAiMode('page')}
                    title="Generate a new page inside this design"
                  >
                    New page
                  </button>
                  <button
                    className={aiMode === 'new' ? 'active' : ''}
                    aria-pressed={aiMode === 'new'}
                    onClick={() => setAiMode('new')}
                    title="Create a separate design document"
                  >
                    New design
                  </button>
                </div>
                {aiMode === 'edit' && (
                  <>
                    {selectedNodes.length > 0 ? (
                      <div className="design-ai-target">
                        <span>
                          Editing: {selectedNodes.map((node) => node.name).slice(0, 3).join(', ')}
                          {selectedNodes.length > 3 ? ` +${selectedNodes.length - 3} more` : ''}
                        </span>
                        <button className="studio-mini-btn" onClick={() => setSelected([])} title="Clear selection — edit the whole page" aria-label="Clear target selection">
                          <Glyph name="close" size={11} />
                        </button>
                      </div>
                    ) : (
                      <p className="studio-hint">No layer selected — AI will restyle this whole page. Select layers above to target them.</p>
                    )}
                    <div className="design-ai-chips">
                      {[
                        'Improve layout, spacing and hierarchy',
                        'Recolour with a calmer, more polished palette',
                        'Restyle: softer corners and gentler shadows',
                        'Make the text larger, bolder and more readable',
                      ].map((chip) => (
                        <button key={chip} disabled={busy === 'ai' || !doc} onClick={() => void reviseSelected(chip)}>
                          {chip}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                {aiMode !== 'edit' && (
                  <div className="studio-segmented">
                    <button className={aiPreset === 'desktop' ? 'active' : ''} aria-pressed={aiPreset === 'desktop'} onClick={() => setAiPreset('desktop')}>
                      Desktop
                    </button>
                    <button className={aiPreset === 'mobile' ? 'active' : ''} aria-pressed={aiPreset === 'mobile'} onClick={() => setAiPreset('mobile')}>
                      Mobile
                    </button>
                    <button className={aiPreset === 'square' ? 'active' : ''} aria-pressed={aiPreset === 'square'} onClick={() => setAiPreset('square')}>
                      Square
                    </button>
                  </div>
                )}
                <label className="studio-field">
                  <span>{aiMode === 'edit' ? 'What should AI change?' : 'Prompt'}</span>
                  <textarea
                    rows={5}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder={
                      aiMode === 'edit'
                        ? 'e.g. Make the hero card rounder with a calmer blue…'
                        : 'A calm analytics dashboard for a climate startup, dark mode, one accent colour…'
                    }
                  />
                </label>
                <button className="primary-btn small studio-wide-btn" onClick={() => void generateDesign()} disabled={busy === 'ai'}>
                  <Glyph name="sparkle" size={13} />{' '}
                  {busy === 'ai'
                    ? 'Working…'
                    : aiMode === 'edit'
                      ? 'Improve this page'
                      : aiMode === 'page'
                        ? 'Generate new page'
                        : 'Generate canvas'}
                </button>
                <p className="studio-hint">
                  {aiMode === 'edit'
                    ? 'Same design, same page — only the layers you described change. Undo restores them.'
                    : aiMode === 'page'
                      ? 'Adds a freshly designed page to this design; your existing pages are untouched.'
                      : 'Creates a separate design in the list. The model returns HTML and Ariadne converts it into frames, text and shapes; with no provider configured, the local layout engine takes over.'}
                </p>
                <p className="studio-hint">
                  Shortcuts: “draw a girl like Columbina on this canvas”, “find pictures of misty mountains”, or
                  “upscale this image 2×” work right from the prompt box.
                </p>

                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Draw with AI</span>
                  <small>Adds an image layer</small>
                </div>
                <label className="studio-field">
                  <span>Describe the image</span>
                  <textarea
                    rows={3}
                    value={imagePrompt}
                    onChange={(event) => setImagePrompt(event.target.value)}
                    placeholder="e.g. A serene girl with braided hair like Columbina from Genshin Impact, moonlit, ethereal, detailed vector illustration"
                  />
                </label>
                <div className="studio-segmented" role="group" aria-label="Image shape">
                  {(['square', 'portrait', 'landscape', 'canvas'] as const).map((preset) => (
                    <button
                      key={preset}
                      className={imagePreset === preset ? 'active' : ''}
                      aria-pressed={imagePreset === preset}
                      onClick={() => setImagePreset(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <label className="studio-check-row">
                  <input
                    type="checkbox"
                    checked={Boolean(selectedFrameId())}
                    disabled
                    readOnly
                  />
                  <span>
                    {selectedRef.current.length === 1 ? 'Places inside the selected frame' : 'Places on this page'}
                  </span>
                </label>
                <button
                  className="primary-btn small studio-wide-btn"
                  disabled={drawingImage || !imagePrompt.trim()}
                  onClick={() => void drawWithAi()}
                >
                  <Glyph name="sparkle" size={13} /> {drawingImage ? 'Drawing…' : 'Draw image'}
                </button>
                <p className="studio-hint">
                  Ariadne returns an editable PNG/SVG image layer. With no AI provider configured, a themed vector
                  illustration is generated locally.
                </p>

                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Find pictures</span>
                  <small>Openverse · Wikimedia</small>
                </div>
                <div className="design-image-search-row">
                  <input
                    value={imageQuery}
                    onChange={(event) => setImageQuery(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        void findImages()
                      }
                    }}
                    placeholder="Search free images…"
                    aria-label="Search images"
                  />
                  <button
                    type="button"
                    className="secondary-btn small"
                    disabled={imageSearching || !imageQuery.trim()}
                    onClick={() => void findImages()}
                  >
                    {imageSearching ? 'Searching…' : 'Search'}
                  </button>
                </div>
                {imageResults.length > 0 ? (
                  <div className="design-image-grid">
                    {imageResults.map((result) => (
                      <button
                        key={result.id}
                        type="button"
                        className="design-image-result"
                        disabled={fetchingImageId === result.id}
                        onClick={() => void insertImageResult(result)}
                        title={[result.title, result.creator, result.license].filter(Boolean).join(' · ')}
                      >
                        <img src={result.thumbnail || result.url} alt={result.title || 'Image result'} loading="lazy" />
                        <span>{fetchingImageId === result.id ? 'Adding…' : 'Add to canvas'}</span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="studio-hint">Search results appear here — click any image to embed it in the design.</p>
                )}

                <div className="studio-inspector-divider" />
                <div className="studio-panel-head">
                  <span>Bring your own design</span>
                </div>
                <button className="secondary-btn small studio-wide-btn" onClick={() => setHtmlOpen(true)}>
                  <Glyph name="code" size={13} /> Import HTML as layers
                </button>
                <p className="studio-hint">Paste a landing page or component. CSS is mapped to fills, type and layout.</p>

                <div className="studio-inspector-divider" />
                <button className="secondary-btn small studio-wide-btn" onClick={() => onPageChange('ai')}>
                  <Icon name="sparkle" size={13} /> Ask the agent in Research
                </button>
                <p className="studio-hint">
                  Agent tools such as <code>design_create</code> and <code>design_apply</code> change this canvas live.
                </p>
              </div>
            )}
          </aside>
        )}
      </div>

      {htmlOpen && (
        <StudioModal
          title="Import HTML"
          subtitle="Ariadne converts markup and CSS into real layers."
          onClose={() => setHtmlOpen(false)}
          wide
          footer={
            <>
              <button className="text-btn" onClick={() => setHtmlOpen(false)}>
                Cancel
              </button>
              <button
                className="primary-btn small"
                onClick={() => void importHtml()}
                disabled={!htmlText.trim() || busy === 'html'}
              >
                {busy === 'html' ? 'Converting…' : 'Convert to layers'}
              </button>
            </>
          }
        >
          <label className="studio-field">
            <span>Name</span>
            <input value={htmlTitle} onChange={(event) => setHtmlTitle(event.target.value)} />
          </label>
          <label className="studio-field">
            <span>HTML</span>
            <textarea
              className="studio-code-area"
              rows={14}
              value={htmlText}
              onChange={(event) => setHtmlText(event.target.value)}
              placeholder={'<section style="padding:80px;background:#0b0d12">…</section>'}
              spellCheck={false}
            />
          </label>
          <label className="studio-check-row">
            <input type="checkbox" checked={htmlReplace} onChange={(event) => setHtmlReplace(event.target.checked)} />
            <span>Replace the current design instead of creating a new one</span>
          </label>
        </StudioModal>
      )}

      {contextMenu && (
        <div
          className="design-context-menu"
          role="menu"
          style={{
            left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 224)),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 340)),
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {(() => {
            const menuNode = contextMenu.nodeId && page ? page.nodes.find((node) => node.id === contextMenu.nodeId) : null
            if (menuNode) {
              return (
                <>
                  <button role="menuitem" onClick={() => { setContextMenu(null); duplicateSelected() }}>
                    Duplicate <kbd>Ctrl D</kbd>
                  </button>
                  <button role="menuitem" onClick={() => { setContextMenu(null); copySelected() }}>
                    Copy <kbd>Ctrl C</kbd>
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      if (clipboardRef.current.length > 0) pasteClipboard()
                    }}
                    disabled={clipboardRef.current.length === 0}
                  >
                    Paste <kbd>Ctrl V</kbd>
                  </button>
                  {selectedNodes.length > 1 && (
                    <button role="menuitem" onClick={() => { setContextMenu(null); groupSelected() }}>
                      Group selection <kbd>Ctrl G</kbd>
                    </button>
                  )}
                  {menuNode.type === 'group' && (
                    <button role="menuitem" onClick={() => { setContextMenu(null); ungroupSelected() }}>
                      Ungroup <kbd>Ctrl ⇧ G</kbd>
                    </button>
                  )}
                  <span className="design-context-sep" />
                  <button role="menuitem" onClick={() => { setContextMenu(null); reorderSelection('front') }}>
                    Bring to front
                  </button>
                  <button role="menuitem" onClick={() => { setContextMenu(null); reorderSelection('forward') }}>
                    Bring forward <kbd>Ctrl ]</kbd>
                  </button>
                  <button role="menuitem" onClick={() => { setContextMenu(null); reorderSelection('backward') }}>
                    Send backward <kbd>Ctrl [</kbd>
                  </button>
                  <button role="menuitem" onClick={() => { setContextMenu(null); reorderSelection('back') }}>
                    Send to back
                  </button>
                  <span className="design-context-sep" />
                  <button
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      toggleNode(menuNode, { locked: !menuNode.locked })
                    }}
                  >
                    {menuNode.locked ? 'Unlock layer' : 'Lock layer'}
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      toggleNode(menuNode, { visible: !menuNode.visible })
                    }}
                  >
                    {menuNode.visible ? 'Hide layer' : 'Show layer'}
                  </button>
                  {menuNode.type === 'text' && (
                    <button role="menuitem" onClick={() => { setContextMenu(null); startEditing(menuNode) }}>
                      Edit text <kbd>Enter</kbd>
                    </button>
                  )}
                  <button
                    role="menuitem"
                    onClick={() => {
                      setContextMenu(null)
                      setInspectorTab('ai')
                      setAiMode('edit')
                    }}
                  >
                    ✦ Improve with AI…
                  </button>
                  {menuNode.type === 'image' && (
                    <button
                      role="menuitem"
                      disabled={busy === 'breakdown'}
                      onClick={() => {
                        setContextMenu(null)
                        void breakdownImage(menuNode.id)
                      }}
                    >
                      ✦ Break down into layers…
                    </button>
                  )}
                  <span className="design-context-sep" />
                  <button role="menuitem" className="danger" onClick={() => { setContextMenu(null); deleteSelected() }}>
                    Delete <kbd>Del</kbd>
                  </button>
                </>
              )
            }
            return (
              <>
                <button
                  role="menuitem"
                  disabled={clipboardRef.current.length === 0}
                  onClick={() => { setContextMenu(null); pasteClipboard() }}
                >
                  Paste <kbd>Ctrl V</kbd>
                </button>
                <button role="menuitem" onClick={() => { setContextMenu(null); imageInputRef.current?.click() }}>
                  Upload image…
                </button>
                <button role="menuitem" onClick={() => { setContextMenu(null); void addImage() }}>
                  Add image from URL…
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null)
                    const current = docRef.current
                    if (!current) return
                    const nodes = activeDesignPage(current).nodes
                    setSelected(
                      nodes
                        .filter((node) => node.type !== 'group' && node.visible)
                        .map((node) => designRootAncestor(nodes, node.id))
                        .filter((id, index, list) => list.indexOf(id) === index)
                    )
                  }}
                >
                  Select all <kbd>Ctrl A</kbd>
                </button>
                <span className="design-context-sep" />
                <button role="menuitem" onClick={() => { setContextMenu(null); void addCanvasFrame('desktop') }}>
                  New frame
                </button>
                <button role="menuitem" onClick={() => { setContextMenu(null); fitToScreen() }}>
                  Fit to screen <kbd>Ctrl 0</kbd>
                </button>
                <button role="menuitem" onClick={() => { setContextMenu(null); void addPage() }}>
                  Add page
                </button>
              </>
            )
          })()}
        </div>
      )}

      {shareOpen && (
        <ShareDialog controller={live} kind="design" onClose={() => setShareOpen(false)} notify={notify} />
      )}
    </div>
  )
}
