/**
 * Ariadne Studio design model.
 *
 * The canvas is intentionally a plain JSON document so it can be edited by the
 * renderer, written by the agent, persisted in the main process and synced over
 * a live session without a framework-specific schema.
 */

export type DesignNodeType =
  | 'frame'
  | 'rect'
  | 'ellipse'
  | 'text'
  | 'image'
  | 'line'
  | 'pen'
  | 'group'

export interface DesignShadow {
  x: number
  y: number
  blur: number
  spread: number
  color: string
}

export type DesignAnimationType =
  | 'none'
  | 'fade-in'
  | 'slide-up'
  | 'slide-down'
  | 'slide-left'
  | 'slide-right'
  | 'zoom-in'
  | 'pop'
  | 'float'
  | 'pulse'
  | 'spin'
  | 'blink'

export type DesignAnimationTrigger = 'load' | 'hover' | 'click'
export type DesignAnimationEasing = 'ease' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'linear'
export type DesignStrokeStyle = 'solid' | 'dashed' | 'dotted'

export interface DesignAnimation {
  type: DesignAnimationType
  /** Milliseconds, 100–20000. */
  duration: number
  delay: number
  easing: DesignAnimationEasing
  loop: boolean
  trigger: DesignAnimationTrigger
}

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

export function sanitizeDesignAnimation(input: unknown): DesignAnimation | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Record<string, unknown>
  const type = ANIMATION_TYPES.includes(raw.type as DesignAnimationType)
    ? (raw.type as DesignAnimationType)
    : 'fade-in'
  if (type === 'none' && raw.type === 'none') return null
  const easing = ANIMATION_EASINGS.includes(raw.easing as DesignAnimationEasing)
    ? (raw.easing as DesignAnimationEasing)
    : 'ease'
  const trigger = ANIMATION_TRIGGERS.includes(raw.trigger as DesignAnimationTrigger)
    ? (raw.trigger as DesignAnimationTrigger)
    : 'load'
  const loopDefault = type === 'float' || type === 'pulse' || type === 'spin' || type === 'blink'
  return {
    type,
    duration: clamp(Math.round(Number(raw.duration) || 600), 100, 20000),
    delay: clamp(Math.round(Number(raw.delay) || 0), 0, 10000),
    easing,
    loop: raw.loop === undefined ? loopDefault : raw.loop === true,
    trigger,
  }
}

export interface DesignNode {
  id: string
  type: DesignNodeType
  name: string
  x: number
  y: number
  width: number
  height: number
  rotation: number
  opacity: number
  fill: string
  stroke: string
  strokeWidth: number
  strokeStyle?: DesignStrokeStyle
  radius: number
  /** CSS-style layer blur in px. */
  blur?: number
  /** Backdrop blur in px (frosted glass). */
  backdropBlur?: number
  /** Frame nodes clip their descendants to the frame when true (default). */
  clipContent?: boolean
  animation?: DesignAnimation | null
  visible: boolean
  locked: boolean
  parentId: string | null
  /** Text nodes */
  text?: string
  fontFamily?: string
  fontSize?: number
  fontWeight?: number
  lineHeight?: number
  letterSpacing?: number
  textAlign?: 'left' | 'center' | 'right'
  color?: string
  /** Image nodes */
  src?: string
  objectFit?: 'cover' | 'contain' | 'fill'
  shadow?: DesignShadow | null
  updatedAt: number
  /** Pen nodes */
  points?: Array<{ x: number; y: number }>
}

export interface DesignPage {
  id: string
  name: string
  background: string
  nodes: DesignNode[]
}

export interface DesignDocument {
  id: string
  title: string
  width: number
  height: number
  pages: DesignPage[]
  activePageId: string
  createdAt: number
  updatedAt: number
  revision: number
  /** Short human hint about where the document came from. */
  source?: 'blank' | 'template' | 'html' | 'ai' | 'import'
  /** Chat session that created or owns this design (if any). */
  chatSessionId?: string
  /** Research session whose findings/sources fed this design (if any). */
  researchSessionId?: string
}

export interface DesignState {
  documents: DesignDocument[]
  activeDocumentId: string | null
}

export type DesignOperation =
  | { op: 'add'; node: Partial<DesignNode> }
  | { op: 'update'; id: string; patch: Partial<DesignNode> }
  | { op: 'delete'; id: string }
  | { op: 'duplicate'; id: string }
  | { op: 'reorder'; id: string; index: number }
  | { op: 'group'; ids: string[] }
  | { op: 'ungroup'; id: string }
  | { op: 'replace-nodes'; nodes: Array<Partial<DesignNode>> }
  | { op: 'clear' }
  | { op: 'title'; title: string }
  | { op: 'background'; background: string }
  | { op: 'size'; width: number; height: number }
  | { op: 'add-page'; name?: string; background?: string }
  | { op: 'delete-page'; pageId: string }
  | { op: 'set-page'; pageId: string }
  | { op: 'boolean'; targetId: string; operation: 'union' | 'subtract' | 'intersect' | 'divide'; sourceIds: string[] }

export interface DesignRect {
  x: number
  y: number
  width: number
  height: number
}

export function designViewportPoint(
  clientX: number,
  clientY: number,
  viewport: { left: number; top: number },
  pan: { x: number; y: number },
  zoom: number
): { x: number; y: number } {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  return {
    x: (clientX - viewport.left - pan.x) / scale,
    y: (clientY - viewport.top - pan.y) / scale,
  }
}

export interface DesignGuide {
  orientation: 'v' | 'h'
  /** World coordinate of the guide line. */
  position: number
  start: number
  end: number
  /** Which edge/center produced the guide. */
  source?: string
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number.isFinite(value) ? value : min))

export function designUid(prefix = 'n'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export const DEFAULT_DESIGN_WIDTH = 1440
export const DEFAULT_DESIGN_HEIGHT = 900

export function createDesignNode(input: Partial<DesignNode> = {}): DesignNode {
  const now = Date.now()
  const type = (input.type || 'rect') as DesignNodeType
  const width = clamp(Number(input.width) || (type === 'text' ? 320 : type === 'line' ? 240 : 160), 1, 20000)
  const height = clamp(Number(input.height) || (type === 'text' ? 48 : type === 'line' ? 2 : 120), 1, 20000)
  const fallbackFill =
    type === 'text' || type === 'line' || type === 'group'
      ? 'transparent'
      : type === 'frame'
        ? '#ffffff'
        : '#7aa2f7'
  const name =
    input.name ||
    (type === 'text'
      ? (input.text || 'Text').replace(/\s+/g, ' ').slice(0, 40) || 'Text'
      : `${type[0].toUpperCase()}${type.slice(1)}`)
  return {
    id: input.id || designUid(type[0]),
    type,
    name,
    x: Number(input.x) || 0,
    y: Number(input.y) || 0,
    width,
    height,
    rotation: Number(input.rotation) || 0,
    opacity: input.opacity === undefined ? 1 : clamp(Number(input.opacity), 0, 1),
    fill: input.fill === undefined ? fallbackFill : String(input.fill),
    stroke: input.stroke === undefined ? 'transparent' : String(input.stroke),
    strokeWidth: Number(input.strokeWidth) || 0,
    strokeStyle: input.strokeStyle === 'dashed' || input.strokeStyle === 'dotted' ? input.strokeStyle : 'solid',
    radius: clamp(Number(input.radius) || 0, 0, 10000),
    blur: clamp(Number(input.blur) || 0, 0, 200),
    backdropBlur: clamp(Number(input.backdropBlur) || 0, 0, 100),
    clipContent: type === 'frame' ? input.clipContent !== false : false,
    animation:
      input.animation !== undefined
        ? sanitizeDesignAnimation(input.animation)
        : { type: 'none', duration: 0, delay: 0, easing: 'ease', loop: false, trigger: 'load' },
    visible: input.visible !== false,
    locked: input.locked === true,
    parentId: input.parentId || null,
    text: input.text !== undefined ? String(input.text) : type === 'text' ? 'Text' : undefined,
    fontFamily:
      type === 'text'
        ? input.fontFamily || 'Inter, "Segoe UI Variable", "Segoe UI", sans-serif'
        : input.fontFamily,
    fontSize: type === 'text' ? clamp(Number(input.fontSize) || 16, 5, 400) : input.fontSize,
    fontWeight: type === 'text' ? clamp(Number(input.fontWeight) || 400, 100, 900) : input.fontWeight,
    lineHeight: type === 'text' ? clamp(Number(input.lineHeight) || 1.45, 0.8, 4) : input.lineHeight,
    letterSpacing:
      type === 'text' ? Number.isFinite(Number(input.letterSpacing)) ? Number(input.letterSpacing) : 0 : input.letterSpacing,
    textAlign: type === 'text' ? input.textAlign || 'left' : input.textAlign,
    color: type === 'text' ? input.color || '#e6e8eb' : input.color,
    src: input.src !== undefined ? String(input.src) : undefined,
    objectFit: input.objectFit || 'cover',
    shadow: input.shadow === undefined ? null : input.shadow,
    updatedAt: input.updatedAt || now,
  }
}

export function createDesignPage(name = 'Page 1', nodes: Array<Partial<DesignNode>> = []): DesignPage {
  return {
    id: designUid('page'),
    name,
    background: '#101116',
    nodes: nodes.map((node) => createDesignNode(node)),
  }
}

export function createDesignDocument(
  title = 'Untitled design',
  options: {
    width?: number
    height?: number
    nodes?: Array<Partial<DesignNode>>
    background?: string
    source?: DesignDocument['source']
    pages?: DesignPage[]
    chatSessionId?: string
    researchSessionId?: string
  } = {}
): DesignDocument {
  const now = Date.now()
  const page = createDesignPage('Page 1', options.nodes || [])
  if (options.background) page.background = options.background
  return {
    id: designUid('design'),
    title: String(title || 'Untitled design').slice(0, 160),
    width: clamp(Number(options.width) || DEFAULT_DESIGN_WIDTH, 240, 6000),
    height: clamp(Number(options.height) || DEFAULT_DESIGN_HEIGHT, 240, 6000),
    pages: options.pages && options.pages.length > 0 ? options.pages : [page],
    activePageId: options.pages?.[0]?.id || page.id,
    createdAt: now,
    updatedAt: now,
    revision: 1,
    source: options.source || 'blank',
    chatSessionId: typeof options.chatSessionId === 'string' && options.chatSessionId.trim() ? options.chatSessionId.trim().slice(0, 160) : undefined,
    researchSessionId: typeof options.researchSessionId === 'string' && options.researchSessionId.trim() ? options.researchSessionId.trim().slice(0, 160) : undefined,
  }
}

export function activeDesignPage(document: DesignDocument): DesignPage {
  return document.pages.find((page) => page.id === document.activePageId) || document.pages[0]
}

/** Ids of a node plus every descendant (parentId chain), rooted at `id`. */
export function designDescendantIds(nodes: Array<Pick<DesignNode, 'id' | 'parentId'>>, id: string): string[] {
  const result = new Set<string>()
  if (!nodes.some((node) => node.id === id)) return []
  result.add(id)
  let grew = true
  while (grew) {
    grew = false
    for (const node of nodes) {
      if (node.parentId && result.has(node.parentId) && !result.has(node.id)) {
        result.add(node.id)
        grew = true
      }
    }
  }
  return Array.from(result)
}

/** Top-level group ancestor of a node, or the node itself when it is not grouped. */
export function designRootAncestor(nodes: Array<Pick<DesignNode, 'id' | 'parentId' | 'type'>>, id: string): string {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  let current = id
  const guard = new Set<string>()
  while (!guard.has(current)) {
    guard.add(current)
    const node = byId.get(current)
    if (!node?.parentId) break
    const parent = byId.get(node.parentId)
    if (!parent || parent.type !== 'group') break
    current = parent.id
  }
  return current
}

export function designBounds(nodes: Array<Pick<DesignNode, 'x' | 'y' | 'width' | 'height'>>): DesignRect {
  if (nodes.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    minX = Math.min(minX, node.x)
    minY = Math.min(minY, node.y)
    maxX = Math.max(maxX, node.x + node.width)
    maxY = Math.max(maxY, node.y + node.height)
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) }
}

export function designNodeIsVisible(node: DesignNode, page: DesignPage): boolean {
  if (!node.visible || node.opacity <= 0) return false
  const nodeMap = new Map(page.nodes.map((n) => [n.id, n]))
  let parentId = node.parentId
  const guard = new Set<string>()
  while (parentId && !guard.has(parentId)) {
    guard.add(parentId)
    const parent = nodeMap.get(parentId)
    if (!parent) break
    if (!parent.visible) return false
    parentId = parent.parentId
  }
  return true
}

export function designExportBounds(page: DesignPage, frameIds?: string[]): DesignRect {
  const nodeMap = new Map(page.nodes.map((n) => [n.id, n]))
  if (frameIds && frameIds.length > 0) {
    const frames = frameIds.map((id) => {
        const frame = nodeMap.get(id)
        if (!frame || frame.type !== 'frame') throw new Error(`Selected frame ${id} was not found on the active page`)
        return frame
      })
    return designBounds(frames)
  }

  const visibleBounds = page.nodes
    .filter((node) => designNodeIsVisible(node, page))
    .map((node) => {
      let x = node.x
      let y = node.y
      let right = node.x + node.width
      let bottom = node.y + node.height
      let parentId = node.parentId
      const guard = new Set<string>()
      while (parentId && !guard.has(parentId)) {
        guard.add(parentId)
        const parent = nodeMap.get(parentId)
        if (!parent) break
        if (parent.type === 'frame' && parent.clipContent !== false) {
          x = Math.max(x, parent.x)
          y = Math.max(y, parent.y)
          right = Math.min(right, parent.x + parent.width)
          bottom = Math.min(bottom, parent.y + parent.height)
        }
        parentId = parent.parentId
      }
      return { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) }
    })
    .filter((bounds) => bounds.width > 0 && bounds.height > 0)
  return visibleBounds.length > 0 ? designBounds(visibleBounds) : { x: 0, y: 0, width: 1, height: 1 }
}

/**
 * Snap a moving rect to sibling edges/centres. Returns the
 * adjusted top-left plus alignment guides in world coordinates.
 */
export function snapDesignRect(
  rect: DesignRect,
  targets: Array<DesignRect & { id?: string }>,
  threshold = 6
): { x: number; y: number; guides: DesignGuide[] } {
  const xCandidates: Array<{ offset: number; position: number }> = []
  const yCandidates: Array<{ offset: number; position: number }> = []
  for (const target of targets) {
    const movingX = [0, rect.width / 2, rect.width]
    const targetX = [target.x, target.x + target.width / 2, target.x + target.width]
    const movingY = [0, rect.height / 2, rect.height]
    const targetY = [target.y, target.y + target.height / 2, target.y + target.height]
    for (const offset of movingX) {
      for (const position of targetX) xCandidates.push({ offset, position })
    }
    for (const offset of movingY) {
      for (const position of targetY) yCandidates.push({ offset, position })
    }
  }
  let bestX: { delta: number; position: number } | null = null
  for (const candidate of xCandidates) {
    const delta = candidate.position - (rect.x + candidate.offset)
    if (Math.abs(delta) <= threshold && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) {
      bestX = { delta, position: candidate.position }
    }
  }
  let bestY: { delta: number; position: number } | null = null
  for (const candidate of yCandidates) {
    const delta = candidate.position - (rect.y + candidate.offset)
    if (Math.abs(delta) <= threshold && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) {
      bestY = { delta, position: candidate.position }
    }
  }
  const x = rect.x + (bestX?.delta || 0)
  const y = rect.y + (bestY?.delta || 0)
  const guides: DesignGuide[] = []
  if (bestX) {
    const touching = targets.filter(
      (target) =>
        Math.abs(target.x - bestX!.position) < 0.5 ||
        Math.abs(target.x + target.width / 2 - bestX!.position) < 0.5 ||
        Math.abs(target.x + target.width - bestX!.position) < 0.5
    )
    const ys = touching.flatMap((target) => [target.y, target.y + target.height])
    guides.push({
      orientation: 'v',
      position: bestX.position,
      start: ys.length ? Math.min(y, ...ys) : y,
      end: ys.length ? Math.max(y + rect.height, ...ys) : y + rect.height,
      source: 'snap',
    })
  }
  if (bestY) {
    const touching = targets.filter(
      (target) =>
        Math.abs(target.y - bestY!.position) < 0.5 ||
        Math.abs(target.y + target.height / 2 - bestY!.position) < 0.5 ||
        Math.abs(target.y + target.height - bestY!.position) < 0.5
    )
    const xs = touching.flatMap((target) => [target.x, target.x + target.width])
    guides.push({
      orientation: 'h',
      position: bestY.position,
      start: xs.length ? Math.min(x, ...xs) : x,
      end: xs.length ? Math.max(x + rect.width, ...xs) : x + rect.width,
      source: 'snap',
    })
  }
  return { x, y, guides }
}

/**
 * Rotation-aware resize. `dx`/`dy` are world-space pointer deltas from the
 * opposite corner; the returned rect is the node's unrotated box.
 */
export function resizeDesignRect(
  origin: DesignRect & { rotation?: number },
  dir: string,
  dx: number,
  dy: number,
  options: { keepAspect?: boolean; fromCenter?: boolean } = {}
): DesignRect {
  const rotation = ((origin.rotation || 0) * Math.PI) / 180
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  // Project the pointer delta onto the node's local axes.
  const localDx = dx * cos + dy * sin
  const localDy = -dx * sin + dy * cos
  const dirX = dir.includes('e') ? 1 : dir.includes('w') ? -1 : 0
  const dirY = dir.includes('s') ? 1 : dir.includes('n') ? -1 : 0
  let width = origin.width
  let height = origin.height
  let localShiftX = 0
  let localShiftY = 0
  if (dirX !== 0) {
    const nextWidth = options.fromCenter
      ? Math.max(2, origin.width + dirX * localDx * 2)
      : Math.max(2, origin.width + dirX * localDx)
    localShiftX = options.fromCenter ? 0 : (dirX * (nextWidth - origin.width)) / 2
    width = nextWidth
  }
  if (dirY !== 0) {
    const nextHeight = options.fromCenter
      ? Math.max(2, origin.height + dirY * localDy * 2)
      : Math.max(2, origin.height + dirY * localDy)
    localShiftY = options.fromCenter ? 0 : (dirY * (nextHeight - origin.height)) / 2
    height = nextHeight
  }
  if (options.keepAspect && dirX !== 0 && dirY !== 0 && origin.width > 0 && origin.height > 0) {
    const ratio = origin.width / origin.height
    if (Math.abs(width - origin.width) >= Math.abs(height - origin.height)) {
      const nextHeight = Math.max(2, width / ratio)
      if (!options.fromCenter) localShiftY = (dirY * (nextHeight - origin.height)) / 2
      height = nextHeight
    } else {
      const nextWidth = Math.max(2, height * ratio)
      if (!options.fromCenter) localShiftX = (dirX * (nextWidth - origin.width)) / 2
      width = nextWidth
    }
  }
  // Rotate the local centre shift back into world space.
  const worldShiftX = localShiftX * cos - localShiftY * sin
  const worldShiftY = localShiftX * sin + localShiftY * cos
  const centerX = origin.x + origin.width / 2 + worldShiftX
  const centerY = origin.y + origin.height / 2 + worldShiftY
  return {
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
  }
}

/** Apply a batch of operations atomically and return the new document. */
export function applyDesignOperations(document: DesignDocument, operations: DesignOperation[]): DesignDocument {
  const next: DesignDocument = {
    ...document,
    pages: document.pages.map((page) => ({ ...page, nodes: page.nodes.map((node) => ({ ...node })) })),
  }
  const page = activeDesignPage(next)
  let pageChanged = false
  let structureChanged = false

  for (const operation of operations) {
    if (!operation || typeof operation !== 'object') continue
    switch (operation.op) {
      case 'add': {
        const node = createDesignNode({ ...operation.node, updatedAt: Date.now() })
        page.nodes.push(node)
        structureChanged = true
        break
      }
      case 'update': {
        const index = page.nodes.findIndex((node) => node.id === operation.id)
        if (index === -1) break
        const patch = operation.patch || {}
        const merged = createDesignNode({ ...page.nodes[index], ...patch, id: page.nodes[index].id })
        // Geometry cannot be pushed outside sane bounds by a rogue agent.
        merged.x = clamp(merged.x, -20000, 20000)
        merged.y = clamp(merged.y, -20000, 20000)
        merged.width = clamp(merged.width, 1, 20000)
        merged.height = clamp(merged.height, 1, 20000)
        page.nodes[index] = merged
        structureChanged = true
        break
      }
      case 'delete': {
        const before = page.nodes.length
        const doomed = new Set(designDescendantIds(page.nodes, operation.id))
        if (doomed.size > 0) {
          page.nodes = page.nodes.filter((node) => !doomed.has(node.id))
        }
        if (page.nodes.length !== before) structureChanged = true
        break
      }
      case 'duplicate': {
        const sourceIds = designDescendantIds(page.nodes, operation.id)
        const source = page.nodes.find((node) => node.id === operation.id)
        if (!source || sourceIds.length === 0) break
        const idMap = new Map<string, string>()
        for (const id of sourceIds) {
          const original = page.nodes.find((node) => node.id === id)!
          idMap.set(id, designUid(original.type[0]))
        }
        const clones = page.nodes
          .filter((node) => idMap.has(node.id))
          .map((node) =>
            createDesignNode({
              ...node,
              id: idMap.get(node.id)!,
              parentId: node.parentId && idMap.has(node.parentId) ? idMap.get(node.parentId)! : node.parentId,
              name: node.id === source.id ? `${node.name} copy` : node.name,
              x: node.x + 24,
              y: node.y + 24,
              updatedAt: Date.now(),
            })
          )
        page.nodes.push(...clones)
        structureChanged = true
        break
      }
      case 'reorder': {
        const index = page.nodes.findIndex((node) => node.id === operation.id)
        if (index === -1) break
        const subtree = new Set(designDescendantIds(page.nodes, operation.id))
        const block = page.nodes.filter((node) => subtree.has(node.id))
        const rest = page.nodes.filter((node) => !subtree.has(node.id))
        const insertAt = clamp(Math.round(Number(operation.index) || 0), 0, rest.length)
        rest.splice(insertAt, 0, ...block)
        page.nodes = rest
        structureChanged = true
        break
      }
      case 'group': {
        const ids = Array.isArray(operation.ids) ? operation.ids : []
        const existing = page.nodes.filter((node) => ids.includes(node.id))
        if (existing.length < 2) break
        const nested = new Set<string>()
        for (const node of existing) {
          let parentId = node.parentId
          const guard = new Set<string>()
          while (parentId && !guard.has(parentId)) {
            guard.add(parentId)
            if (ids.includes(parentId)) {
              nested.add(node.id)
              break
            }
            parentId = page.nodes.find((candidate) => candidate.id === parentId)?.parentId || null
          }
        }
        const roots = existing.filter((node) => !nested.has(node.id))
        if (roots.length < 2) break
        const bounds = designBounds(roots)
        const group = createDesignNode({
          type: 'group',
          name: 'Group',
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          fill: 'transparent',
        })
        for (const root of roots) {
          const at = page.nodes.findIndex((node) => node.id === root.id)
          if (at !== -1) page.nodes[at] = { ...page.nodes[at], parentId: group.id, updatedAt: Date.now() }
        }
        page.nodes.push(group)
        structureChanged = true
        break
      }
      case 'ungroup': {
        const group = page.nodes.find((node) => node.id === operation.id && node.type === 'group')
        if (!group) break
        const nextParent = group.parentId || null
        page.nodes = page.nodes
          .filter((node) => node.id !== group.id)
          .map((node) =>
            node.parentId === group.id ? { ...node, parentId: nextParent, updatedAt: Date.now() } : node
          )
        structureChanged = true
        break
      }
      case 'replace-nodes': {
        page.nodes = (operation.nodes || []).map((node) => createDesignNode(node))
        structureChanged = true
        break
      }
      case 'clear': {
        page.nodes = []
        structureChanged = true
        break
      }
      case 'title': {
        next.title = String(operation.title || 'Untitled design').slice(0, 160)
        break
      }
      case 'background': {
        page.background = String(operation.background || page.background)
        pageChanged = true
        break
      }
      case 'size': {
        next.width = clamp(Number(operation.width) || next.width, 240, 6000)
        next.height = clamp(Number(operation.height) || next.height, 240, 6000)
        break
      }
      case 'boolean': {
        const target = page.nodes.find((node) => node.id === operation.targetId)
        if (!target) break
        const sources = new Set(operation.sourceIds.map((id) => page.nodes.find((node) => node.id === id)?.type).filter(Boolean))
        // Basic boolean: keep target, remove source nodes, apply fill/stroke from first source
        const sourceNodes = operation.sourceIds.map((id) => page.nodes.find((node) => node.id === id)).filter(Boolean)
        // Remove source nodes from the page
        const before = page.nodes.length
        page.nodes = page.nodes.filter((node) => !operation.sourceIds.includes(node.id))
        if (page.nodes.length < before) structureChanged = true
        // If we had exactly 2 nodes (target + 1 source), apply the operation
        if (sourceNodes.length === 1) {
          const source = sourceNodes[0]
          // Merge source's fill/stroke into target
          if (source.fill && source.fill !== 'transparent') target.fill = source.fill
          if (source.stroke && source.stroke !== 'transparent') target.stroke = source.stroke
          target.strokeWidth = Math.max(1, Math.min(target.strokeWidth, source.strokeWidth || 1))
        }
        break
      }
      case 'add-page': {
        const newPage = createDesignPage(operation.name || `Page ${next.pages.length + 1}`)
        if (operation.background) newPage.background = String(operation.background)
        next.pages.push(newPage)
        next.activePageId = newPage.id
        structureChanged = true
        break
      }
      case 'delete-page': {
        if (next.pages.length <= 1) break
        next.pages = next.pages.filter((entry) => entry.id !== operation.pageId)
        if (next.activePageId === operation.pageId) next.activePageId = next.pages[0].id
        structureChanged = true
        break
      }
      case 'set-page': {
        if (next.pages.some((entry) => entry.id === operation.pageId)) {
          next.activePageId = operation.pageId
          pageChanged = true
        }
        break
      }
      default:
        break
    }
  }

  if (structureChanged || pageChanged || next.title !== document.title) {
    next.revision = document.revision + 1
    next.updatedAt = Date.now()
  }
  return next
}

/* ------------------------------------------------------------------ */
/* Image breakdown: vision JSON -> editable canvas nodes               */
/* ------------------------------------------------------------------ */

const clamp01 = (value: unknown, fallback: number): number => {
  const n = Number(value)
  return Number.isFinite(n) ? clamp(n, 0, 1) : fallback
}

const hexColor = (value: unknown, fallback: string): string => {
  const s = String(value || '').trim()
  return /^#[0-9a-f]{3,8}$/i.test(s) || /^transparent$/i.test(s) ? s : fallback
}

/**
 * Turn a vision model's breakdown of an image into canvas nodes placed
 * inside `rect` (the image node's bounds). Coordinates in the payload are
 * normalized 0..1 over the image; fontSize is either a fraction of the
 * image height (<1) or pixels. A background rect is emitted first when
 * the model reports a dominant background colour, so every extracted
 * element stays editable in the layers panel.
 */
export function breakdownToNodes(payload: unknown, rect: DesignRect): Array<Partial<DesignNode>> {
  const root = (payload && typeof payload === 'object' ? payload : {}) as {
    background?: unknown
    elements?: unknown
  }
  const elements = Array.isArray(root.elements) ? root.elements : []
  const nodes: Array<Partial<DesignNode>> = []
  const spansFull = (el: Record<string, unknown>) =>
    clamp01(el.x, 0) <= 0.02 && clamp01(el.y, 0) <= 0.02 && clamp01(el.width, 0) >= 0.95

  const background = hexColor(root.background, '')
  if (background && background.toLowerCase() !== 'transparent') {
    nodes.push({
      type: 'rect',
      name: 'Background',
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      fill: background,
      radius: 0,
    })
  }

  for (const raw of elements.slice(0, 80)) {
    if (!raw || typeof raw !== 'object') continue
    const el = raw as Record<string, unknown>
    const kind = String(el.kind || el.type || 'rect').toLowerCase()
    const x = rect.x + clamp01(el.x, 0) * rect.width
    const y = rect.y + clamp01(el.y, 0) * rect.height
    const w = Math.max(4, clamp01(el.width, 0.2) * rect.width)
    const h = Math.max(4, clamp01(el.height, 0.1) * rect.height)
    if (kind === 'text') {
      const text = String(el.text || '').trim()
      if (!text) continue
      const rawSize = Number(el.fontSize)
      const fontSize = clamp(
        Number.isFinite(rawSize) && rawSize > 0 ? (rawSize < 1 ? rawSize * rect.height : rawSize) : 16,
        6,
        400
      )
      nodes.push({
        type: 'text',
        name: String(el.name || text).slice(0, 60),
        x,
        y,
        width: w,
        height: Math.max(h, fontSize * 1.4),
        text: text.slice(0, 2000),
        fontSize: Math.round(fontSize),
        fontWeight: clamp(Number(el.weight) || 400, 100, 900),
        color: hexColor(el.color, '#e6e8eb'),
        textAlign: el.align === 'center' || el.align === 'right' ? el.align : 'left',
      })
    } else if (kind === 'ellipse' || kind === 'circle') {
      nodes.push({
        type: 'ellipse',
        name: String(el.name || 'Ellipse').slice(0, 60),
        x,
        y,
        width: w,
        height: h,
        fill: hexColor(el.fill, '#7aa2f7'),
        stroke: hexColor(el.stroke, 'transparent'),
        strokeWidth: Number(el.strokeWidth) || 0,
        radius: 0,
        opacity: clamp01(el.opacity, 1),
      })
    } else if (kind === 'line') {
      nodes.push({
        type: 'line',
        name: String(el.name || 'Line').slice(0, 60),
        x,
        y,
        width: w,
        height: Math.max(2, h),
        fill: hexColor(el.fill || el.color, '#e6e8eb'),
        stroke: 'transparent',
        strokeWidth: 0,
        radius: 0,
      })
    } else {
      // rect / shape / card / button / unknown → editable rect
      if (spansFull(el) && background) continue // whole-image rect duplicates the background
      nodes.push({
        type: 'rect',
        name: String(el.name || 'Shape').slice(0, 60),
        x,
        y,
        width: w,
        height: h,
        fill: hexColor(el.fill, '#2a2f3a'),
        stroke: hexColor(el.stroke, 'transparent'),
        strokeWidth: Number(el.strokeWidth) || 0,
        radius: clamp(Number(el.radius) || 0, 0, 1000),
        opacity: clamp01(el.opacity, 1),
      })
    }
  }
  return nodes
}

/** Extract the first JSON object/array from a model reply, tolerating fences and prose. */
export function extractJsonValue(content: string): unknown {
  const text = String(content || '')
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = [fenced?.[1], text]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      return JSON.parse(candidate.trim())
    } catch {
      // fall through to the balanced scan
    }
    // Balanced scan from every bracket, so a `{` inside a `[...]` (or vice
    // versa) doesn't truncate the value the way first/last-index slicing did.
    for (let start = 0; start < candidate.length; start++) {
      const open = candidate[start]
      if (open !== '{' && open !== '[') continue
      let depth = 0
      let inString = false
      let escaped = false
      for (let i = start; i < candidate.length; i++) {
        const ch = candidate[i]
        if (inString) {
          if (escaped) escaped = false
          else if (ch === '\\') escaped = true
          else if (ch === '"') inString = false
          continue
        }
        if (ch === '"') inString = true
        else if (ch === '{' || ch === '[') depth++
        else if (ch === '}' || ch === ']') {
          depth--
          if (depth === 0) {
            try {
              return JSON.parse(candidate.slice(start, i + 1))
            } catch {
              break
            }
          }
          if (depth < 0) break
        }
      }
    }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Starter + local design engine                                       */
/* ------------------------------------------------------------------ */

interface Palette {
  bg: string
  panel: string
  panelAlt: string
  text: string
  muted: string
  accent: string
  accentSoft: string
  line: string
}

const PALETTES: Record<string, Palette> = {
  dark: {
    bg: '#0b0d12',
    panel: '#14171f',
    panelAlt: '#1b1f2a',
    text: '#f4f6fb',
    muted: '#9aa3b5',
    accent: '#7aa2f7',
    accentSoft: '#1e2a46',
    line: '#272c38',
  },
  light: {
    bg: '#f7f4ee',
    panel: '#ffffff',
    panelAlt: '#efeae0',
    text: '#1d1c1a',
    muted: '#6a655c',
    accent: '#c25b32',
    accentSoft: '#f6e3d8',
    line: '#e3ddd2',
  },
  ocean: {
    bg: '#07141c',
    panel: '#0d2230',
    panelAlt: '#123043',
    text: '#eefbff',
    muted: '#8fb4c4',
    accent: '#45c4b0',
    accentSoft: '#103333',
    line: '#1c3b4a',
  },
  violet: {
    bg: '#0e0b18',
    panel: '#181327',
    panelAlt: '#211a35',
    text: '#f5f1ff',
    muted: '#a89bc7',
    accent: '#b18aff',
    accentSoft: '#2a2044',
    line: '#2e2545',
  },
}

function paletteFor(prompt: string): Palette {
  const text = prompt.toLowerCase()
  if (/\b(light|paper|warm|editorial|cream|minimal)\b/.test(text)) return PALETTES.light
  if (/\b(ocean|sea|nature|green|teal|health|finance|calm)\b/.test(text)) return PALETTES.ocean
  if (/\b(violet|purple|ai|cosmic|creative|music|game)\b/.test(text)) return PALETTES.violet
  return PALETTES.dark
}

type TemplateKind = 'dashboard' | 'pricing' | 'portfolio' | 'mobile' | 'landing'

function templateKind(prompt: string): TemplateKind {
  const text = prompt.toLowerCase()
  if (/\b(dashboard|analytics|admin|saas app|metrics)\b/.test(text)) return 'dashboard'
  if (/\b(pricing|plans|subscription)\b/.test(text)) return 'pricing'
  if (/\b(portfolio|photographer|designer|agency|studio)\b/.test(text)) return 'portfolio'
  if (/\b(mobile|app screen|ios|android|phone)\b/.test(text)) return 'mobile'
  return 'landing'
}

function node(
  type: DesignNodeType,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<DesignNode> = {}
): Partial<DesignNode> {
  return { type, x, y, width, height, ...extra }
}

function templateFrameNodes(
  nodes: Array<Partial<DesignNode>>,
  width: number,
  height: number
): Array<Partial<DesignNode>> {
  const frameId = designUid('frame')
  const background = nodes[0]?.fill || '#ffffff'
  return [
    node('frame', 0, 0, width, height, {
      id: frameId,
      name: 'Frame',
      fill: background,
      clipContent: true,
    }),
    ...nodes.slice(1).map((child) => ({ ...child, parentId: frameId })),
  ]
}

function textNode(
  x: number,
  y: number,
  width: number,
  height: number,
  text: string,
  size: number,
  color: string,
  extra: Partial<DesignNode> = {}
): Partial<DesignNode> {
  return node('text', x, y, width, height, {
    text,
    fontSize: size,
    color,
    fill: 'transparent',
    lineHeight: 1.25,
    ...extra,
  })
}

/**
 * Derive a believable brand label from the prompt instead of always printing
 * "Northstar" on every generated canvas. Quoted names win, then an explicit
 * "called/named X", then a capitalised proper noun, then the noun after "for";
 * otherwise fall back to a neutral template name.
 */
function brandName(prompt: string): string {
  const FALLBACK = 'Your Brand'
  const clean = (value: string) => {
    const trimmed = value.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._-]+$/g, '').slice(0, 18)
    if (!trimmed) return FALLBACK
    return /^[a-z]/.test(trimmed) ? trimmed.replace(/^./, (letter) => letter.toUpperCase()) : trimmed
  }
  const text = String(prompt || '')
  const quoted = text.match(/["“”‘’']([^"“”‘’']{2,28})["“”‘’']/)
  if (quoted) return clean(quoted[1])
  const labeled = text.match(/\b(?:called|named)\s+([A-Za-z0-9][A-Za-z0-9._-]{1,27})/i)
  if (labeled) return clean(labeled[1])
  const stop = new Set([
    'a', 'an', 'the', 'for', 'with', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'by',
    'calm', 'polished', 'modern', 'clean', 'minimal', 'dark', 'light', 'warm', 'editorial',
    'page', 'landing', 'website', 'site', 'app', 'screen', 'design', 'create', 'make',
    'generate', 'build', 'dashboard', 'analytics', 'admin', 'saas', 'product', 'pricing',
    'portfolio', 'studio', 'agency', 'mobile', 'ios', 'android', 'phone', 'one', 'accent',
    'colour', 'color', 'mode', 'startup', 'company', 'brand', 'business', 'local', 'canvas',
    'tool', 'called', 'named', 'simple', 'beautiful', 'responsive', 'fresh', 'bold', 'new',
    'your', 'their', 'our', 'my', 'this', 'that', 'it', 'is', 'are', 'like', 'using',
    'local', 'daily', 'habit', 'habits', 'banking', 'bank', 'independent', 'climate', 'finance',
    'fitness', 'health', 'travel', 'music', 'coffee', 'food', 'shop', 'store', 'online', 'web',
    'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'plans', 'plan',
    'features', 'feature', 'reviews', 'testimonials', 'faq', 'contact', 'home', 'about', 'footer',
    'header', 'hero', 'section', 'sections', 'menu', 'buttons', 'cards',
  ])
  const words = text.replace(/[^A-Za-z0-9\s-]/g, ' ').split(/\s+/).filter(Boolean)
  const proper = words.find(
    (word, index) => index > 0 && /^[A-Z]/.test(word) && word.length >= 2 && !stop.has(word.toLowerCase())
  )
  if (proper) return clean(proper)
  const forIndex = words.findIndex((word) => word.toLowerCase() === 'for')
  const pool = forIndex >= 0 ? words.slice(forIndex + 1) : words
  const candidate = pool.find((word) => word.length >= 2 && !stop.has(word.toLowerCase()))
  if (!candidate) return FALLBACK
  return clean(candidate)
}

/**
 * A deterministic local design engine used when no model is configured (and as
 * a reliable fallback when a model returns unusable output). The output is a
 * real editable canvas, not a screenshot. Layouts are computed from the
 * requested width/height so the Desktop, Square and Mobile presets all fit.
 */
export function buildDesignTemplate(
  prompt = 'A polished product landing page',
  options: { width?: number; height?: number; kind?: TemplateKind } = {}
): { nodes: Array<Partial<DesignNode>>; width: number; height: number; text: string; kind: TemplateKind } {
  const palette = paletteFor(prompt)
  const requestedKind = options.kind || templateKind(prompt)
  const width = Math.max(240, Math.round(options.width || (requestedKind === 'mobile' ? 390 : 1440)))
  const height = Math.max(240, Math.round(options.height || (requestedKind === 'mobile' ? 844 : 1024)))
  // Any screen narrower than a tablet is laid out as a phone screen, even when
  // the prompt mentions a dashboard or landing page.
  const kind: TemplateKind = requestedKind === 'mobile' || width < 600 ? 'mobile' : requestedKind
  const brand = brandName(prompt)
  const nodes: Array<Partial<DesignNode>> = []

  if (kind === 'mobile') {
    // Lay out a 390×844 phone screen, then scale/centre it on the requested
    // canvas. That keeps Mobile crisp and also puts a proper phone mock-up on
    // a larger canvas when the prompt asks for an app screen.
    const baseW = 390
    const baseH = 844
    const scale = Math.min(1, width / baseW, height / baseH)
    const offsetX = Math.round((width - baseW * scale) / 2)
    const offsetY = Math.round((height - baseH * scale) / 2)
    const mNode = (
      type: DesignNodeType,
      x: number,
      y: number,
      w: number,
      h: number,
      extra: Partial<DesignNode> = {}
    ): Partial<DesignNode> => {
      const scaled: Partial<DesignNode> = { ...extra }
      if (typeof scaled.fontSize === 'number') scaled.fontSize = Math.max(7, scaled.fontSize * scale)
      if (typeof scaled.radius === 'number') scaled.radius = scaled.radius * scale
      if (typeof scaled.strokeWidth === 'number') scaled.strokeWidth = Math.max(1, scaled.strokeWidth * scale)
      return node(type, offsetX + x * scale, offsetY + y * scale, w * scale, h * scale, scaled)
    }
    const mText = (
      x: number,
      y: number,
      w: number,
      h: number,
      text: string,
      size: number,
      color: string,
      extra: Partial<DesignNode> = {}
    ): Partial<DesignNode> =>
      mNode('text', x, y, w, h, { fill: 'transparent', lineHeight: 1.25, ...extra, text, fontSize: size, color })
    const pad = 24
    nodes.push(
      node('rect', 0, 0, width, height, { name: 'Frame background', fill: palette.bg }),
      mNode('rect', 0, 0, baseW, baseH, { name: 'Phone background', fill: palette.bg }),
      mNode('rect', 18, 16, baseW - 36, baseH - 32, {
        name: 'Screen',
        fill: palette.panel,
        radius: 38,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      mText(pad, 52, baseW - pad * 2, 18, '9:41', 12, palette.muted, { textAlign: 'center' }),
      mText(pad, 96, baseW - pad * 2, 42, 'Good morning, Alex', 26, palette.text, { fontWeight: 700 }),
      mText(pad, 136, baseW - pad * 2, 24, 'Here is what changed overnight.', 14, palette.muted),
      mNode('rect', pad, 184, baseW - pad * 2, 186, {
        name: 'Hero card',
        fill: palette.accentSoft,
        radius: 26,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      mText(pad + 22, 210, 220, 20, 'Weekly focus', 13, palette.accent, { fontWeight: 600 }),
      mText(pad + 22, 238, 250, 70, '84%', 46, palette.text, { fontWeight: 700, lineHeight: 1 }),
      mText(pad + 22, 302, 260, 48, 'Deep work is up 12% from last week.', 13, palette.muted),
      mText(pad, 394, baseW - pad * 2, 22, 'Today', 17, palette.text, { fontWeight: 650 }),
      ...[
        ['Design review', '10:30', palette.accentSoft],
        ['Write launch note', '13:00', palette.panelAlt],
        ['Customer interview', '16:15', palette.panelAlt],
      ].flatMap(([label, time, fill], index) => [
        mNode('rect', pad, 428 + index * 78, baseW - pad * 2, 64, {
          name: label,
          fill,
          radius: 18,
          stroke: palette.line,
          strokeWidth: 1,
        }),
        mNode('ellipse', pad + 16, 444 + index * 78, 30, 30, {
          name: 'Task dot',
          fill: index === 0 ? palette.accent : palette.line,
        }),
        mText(pad + 58, 446 + index * 78, baseW - pad * 2 - 110, 20, label, 14, palette.text, { fontWeight: 600 }),
        mText(pad + 58, 466 + index * 78, baseW - pad * 2 - 110, 16, time, 11, palette.muted),
      ]),
      mNode('rect', pad, baseH - 92, baseW - pad * 2, 58, {
        name: 'Bottom navigation',
        fill: palette.panelAlt,
        radius: 22,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      ...[0, 1, 2, 3].map((index) =>
        mNode('ellipse', pad + 36 + index * 76, baseH - 71, 16, 16, {
          name: `Nav ${index + 1}`,
          fill: index === 0 ? palette.accent : palette.muted,
          opacity: index === 0 ? 1 : 0.35,
        })
      )
    )
    return { nodes: templateFrameNodes(nodes, width, height), width, height, text: 'mobile app screen', kind }
  }

  const pad = width >= 1200 ? 80 : Math.max(40, Math.round(width * 0.052))
  const navHeight = 84
  nodes.push(
    node('rect', 0, 0, width, height, { name: 'Frame background', fill: palette.bg }),
    node('rect', 0, 0, width, navHeight, { name: 'Navigation', fill: palette.bg, opacity: 0.9 })
  )

  if (kind === 'dashboard') {
    const sidebarW = Math.max(196, Math.min(250, Math.round(width * 0.19)))
    const contentX = sidebarW + 32
    const right = width - pad
    const contentW = Math.max(320, right - contentX)
    const headerY = 120
    const kpiY = 222
    const kpiH = 116
    const kpiGap = 18
    const cardW = Math.round((contentW - kpiGap * 2) / 3)
    const chartY = kpiY + kpiH + 24
    const chartH = Math.max(280, height - chartY - Math.max(52, Math.round(height * 0.07)))
    const sideW = Math.max(250, Math.min(340, Math.round(contentW * 0.32)))
    const chartW = Math.max(300, contentW - sideW - 20)
    const eventsX = contentX + chartW + 20
    const searchX = Math.round(width * 0.34)
    const searchW = Math.round(Math.min(260, width * 0.26))

    // Dashboard top bar: search + account rather than marketing links.
    nodes.push(
      node('ellipse', pad, 26, 26, 26, { name: 'Mark', fill: palette.accent }),
      textNode(pad + 38, 28, 180, 24, brand, 16, palette.text, { fontWeight: 700 }),
      node('rect', searchX, 24, searchW, 36, {
        name: 'Search field',
        fill: palette.panel,
        radius: 10,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      textNode(searchX + 14, 33, Math.max(60, searchW - 28), 18, 'Search metrics…', 11, palette.muted),
      node('ellipse', right - 34, 25, 34, 34, { name: 'Avatar', fill: palette.accentSoft }),
      textNode(right - 34, 34, 34, 16, brand.slice(0, 1).toUpperCase(), 12, palette.accent, {
        textAlign: 'center',
        fontWeight: 650,
      }),
      node('rect', 0, navHeight, sidebarW, height - navHeight, {
        name: 'Sidebar',
        fill: palette.panel,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      textNode(28, navHeight + 24, sidebarW - 56, 20, 'OVERVIEW', 10, palette.muted, {
        letterSpacing: 1.4,
        fontWeight: 700,
      }),
      ...['Overview', 'Reach', 'Activation', 'Revenue', 'Retention'].flatMap((label, index) => [
        node('rect', 18, navHeight + 54 + index * 44, sidebarW - 36, 36, {
          name: `${label} nav item`,
          fill: index === 0 ? palette.accentSoft : 'transparent',
          radius: 8,
        }),
        textNode(34, navHeight + 63 + index * 44, sidebarW - 60, 18, label, 13, index === 0 ? palette.accent : palette.muted, {
          fontWeight: index === 0 ? 600 : 500,
        }),
      ]),
      textNode(contentX, headerY, Math.min(640, contentW), 46, 'Product analytics', 34, palette.text, {
        fontWeight: 700,
      }),
      textNode(contentX, headerY + 48, Math.min(560, contentW), 24, 'A calmer view of how the product is doing.', 14, palette.muted),
      node('rect', right - 132, headerY + 4, 132, 36, {
        name: 'Date range',
        fill: palette.panel,
        radius: 10,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      textNode(right - 132, headerY + 14, 132, 16, 'Last 30 days', 11, palette.muted, {
        textAlign: 'center',
      }),
      ...[
        ['Active users', '24,892', '+18.2%'],
        ['Conversion', '4.8%', '+0.6%'],
        ['Monthly revenue', '$86.4k', '+12.1%'],
      ].flatMap(([label, value, delta], index) => {
        const x = contentX + index * (cardW + kpiGap)
        return [
          node('rect', x, kpiY, cardW, kpiH, {
            name: `${label} card`,
            fill: palette.panel,
            radius: 16,
            stroke: palette.line,
            strokeWidth: 1,
          }),
          textNode(x + 20, kpiY + 18, cardW - 40, 18, label, 12, palette.muted),
          textNode(x + 20, kpiY + 42, cardW - 40, 32, value, 26, palette.text, { fontWeight: 700, lineHeight: 1.1 }),
          textNode(x + 20, kpiY + 84, cardW - 40, 16, delta, 11, palette.accent, { fontWeight: 600 }),
        ]
      }),
      node('rect', contentX, chartY, chartW, chartH, {
        name: 'Chart card',
        fill: palette.panel,
        radius: 18,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      textNode(contentX + 22, chartY + 22, chartW - 44, 20, 'Weekly active users', 14, palette.text, {
        fontWeight: 650,
      }),
      textNode(contentX + 22, chartY + 46, chartW - 44, 16, 'Last 12 weeks', 10.5, palette.muted),
      node('line', contentX + 22, chartY + chartH - 42, chartW - 44, 2, {
        name: 'Chart baseline',
        stroke: palette.line,
        strokeWidth: 2,
        fill: 'transparent',
      }),
      ...Array.from({ length: 13 }, (_, index) => {
        const maxBar = Math.max(60, chartH - 170)
        const barHeight = Math.round(maxBar * (0.3 + Math.abs(Math.sin(index * 1.7)) * 0.7))
        const innerX = contentX + 22
        const innerW = chartW - 44
        const slot = innerW / 13
        const barW = Math.round(Math.max(10, slot * 0.55))
        const x = Math.round(innerX + index * slot + (slot - barW) / 2)
        return node('rect', x, chartY + chartH - 42 - barHeight, barW, barHeight, {
          name: `Bar ${index + 1}`,
          fill: index === 8 ? palette.accent : palette.panelAlt,
          radius: 6,
        })
      }),
      node('rect', eventsX, chartY, sideW, chartH, {
        name: 'Events card',
        fill: palette.panel,
        radius: 18,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      textNode(eventsX + 22, chartY + 22, sideW - 44, 20, 'Latest events', 14, palette.text, {
        fontWeight: 650,
      }),
      ...['New workspace created', 'Trial converted', 'Plan upgraded', 'Invite accepted', 'Report exported'].flatMap(
        (label, index) => {
          const rowGap = Math.min(54, Math.max(38, Math.floor((chartH - 70) / 5)))
          const rowY = chartY + 66 + index * rowGap
          return [
            node('ellipse', eventsX + 22, rowY + 5, 8, 8, { name: 'Event dot', fill: palette.accent }),
            textNode(eventsX + 40, rowY, sideW - 62, 18, label, 12, palette.text),
            textNode(eventsX + 40, rowY + 18, sideW - 62, 14, `${index + 2} min ago`, 10, palette.muted),
          ]
        }
      )
    )
    return { nodes: templateFrameNodes(nodes, width, height), width, height, text: 'analytics dashboard', kind }
  }

  // Marketing navigation shared by pricing, portfolio and landing templates.
  const navCtaW = 104
  const navCtaX = width - pad - navCtaW
  const navLinksW = 300
  const navLinksX = navCtaX - 24 - navLinksW
  nodes.push(
    node('ellipse', pad, 26, 26, 26, { name: 'Mark', fill: palette.accent }),
    textNode(pad + 38, 28, 160, 24, brand, 16, palette.text, { fontWeight: 700 }),
    node('rect', navCtaX, 24, navCtaW, 36, { name: 'Nav CTA', fill: palette.panelAlt, radius: 10 }),
    textNode(navCtaX, 33, navCtaW, 18, 'Get started', 12, palette.text, { textAlign: 'center', fontWeight: 600 })
  )
  if (navLinksX > pad + 38 + 180) {
    nodes.push(
      textNode(navLinksX, 32, navLinksW, 20, 'Product     Pricing     Company', 13, palette.muted, {
        textAlign: 'right',
      })
    )
  }

  if (kind === 'pricing') {
    nodes.push(
      textNode(0, 140, width, 54, 'Simple pricing for serious teams', 42, palette.text, {
        textAlign: 'center',
        fontWeight: 700,
      }),
      textNode(pad + 120, 202, width - pad * 2 - 240, 40, 'Start free. Upgrade when the work grows. No hidden tiers.', 16, palette.muted, {
        textAlign: 'center',
        lineHeight: 1.5,
      })
    )
    const plans = [
      ['Starter', '$0', 'For one person finding the flow.', 'Start free'],
      ['Studio', '$24', 'For small teams shipping every week.', 'Choose Studio'],
      ['Scale', '$64', 'For organizations that need control.', 'Talk to us'],
    ]
    plans.forEach(([name, price, blurb, cta], index) => {
      const x = pad + index * ((width - pad * 2 - 48) / 3 + 24)
      const w = (width - pad * 2 - 48) / 3
      const featured = index === 1
      nodes.push(
        node('rect', x, 290, w, 474, {
          name: `${name} plan`,
          fill: featured ? palette.panelAlt : palette.panel,
          radius: 22,
          stroke: featured ? palette.accent : palette.line,
          strokeWidth: featured ? 2 : 1,
          shadow: featured ? { x: 0, y: 24, blur: 60, spread: -20, color: 'rgba(0,0,0,0.45)' } : null,
        }),
        textNode(x + 32, 326, w - 64, 24, name, 15, featured ? palette.accent : palette.text, { fontWeight: 650 }),
        textNode(x + 32, 370, w - 64, 70, price, 46, palette.text, { fontWeight: 700, lineHeight: 1 }),
        textNode(x + 32, 444, w - 64, 16, 'per person / month', 11, palette.muted),
        textNode(x + 32, 486, w - 64, 40, blurb, 13, palette.muted, { lineHeight: 1.5 }),
        node('rect', x + 32, 550, w - 64, 1, { name: 'Divider', fill: palette.line }),
        ...['Unlimited projects', featured ? 'Live collaboration' : '3 collaborators', 'Version history', featured ? 'AI design assistant' : 'Basic exports'].flatMap(
          (label, row) => [
            node('ellipse', x + 34, 580 + row * 32, 7, 7, { name: 'Check', fill: palette.accent }),
            textNode(x + 52, 572 + row * 32, w - 90, 18, label, 12, palette.text)
          ]
        ),
        node('rect', x + 32, 700, w - 64, 42, {
          name: `${name} CTA`,
          fill: featured ? palette.accent : palette.panelAlt,
          radius: 10,
        }),
        textNode(x + 32, 713, w - 64, 18, cta, 12, featured ? '#0b0d12' : palette.text, {
          textAlign: 'center',
          fontWeight: 650,
        })
      )
    })
    return { nodes: templateFrameNodes(nodes, width, height), width, height, text: 'pricing page', kind }
  }

  if (kind === 'portfolio') {
    const compact = width < 1200
    const imageW = Math.round(Math.max(290, Math.min(420, width * 0.3)))
    const imageX = width - pad - imageW
    const imageY = 168
    const imageH = 420
    const leftW = imageX - pad - 40
    const heroSize = compact ? 44 : 58
    const heroH = compact ? 110 : 128
    const subY = imageY + heroH + 12
    const cardGap = 24
    const cardW = Math.round((width - pad * 2 - cardGap) / 2)
    const cardY = 640
    const cardH = Math.max(280, Math.min(340, height - cardY - 78))
    const imageInset = 24
    const innerH = cardH - 90
    nodes.push(
      textNode(pad, imageY, Math.max(300, leftW), heroH, 'Stories that make a brand feel inevitable.', heroSize, palette.text, {
        fontWeight: 700,
        lineHeight: 1.04,
      }),
      textNode(pad, subY, Math.max(300, leftW), 78, 'Independent studio for identity, digital products and art direction. Selected work 2024—2026.', 16, palette.muted, {
        lineHeight: 1.55,
      }),
      node('rect', imageX, imageY, imageW, imageH, {
        name: 'Featured image',
        fill: palette.panelAlt,
        radius: 6,
        stroke: palette.line,
        strokeWidth: 1,
      }),
      ...Array.from({ length: 8 }, (_, index) =>
        node('line', imageX + 20, 194 + index * 48, imageW - 40, 2, {
          name: 'Editorial rule',
          stroke: palette.line,
          strokeWidth: 1,
          opacity: 0.5,
        })
      ),
      textNode(imageX + 24, 480, imageW - 48, 22, 'Featured project', 12, palette.accent, { fontWeight: 650 }),
      textNode(imageX + 24, 508, imageW - 48, 44, 'Aster House', 30, palette.text, { fontWeight: 650 })
    )
    const projects: Array<[string, string, string]> = [
      ['Project 01', 'Field Notes — identity and packaging', palette.accentSoft],
      ['Project 02', 'Mono — product design system', palette.panelAlt],
    ]
    projects.forEach(([name, label, fill], index) => {
      const x = pad + index * (cardW + cardGap)
      nodes.push(
        node('rect', x, cardY, cardW, cardH, {
          name,
          fill: palette.panel,
          radius: 8,
          stroke: palette.line,
          strokeWidth: 1,
        }),
        node('rect', x + imageInset, cardY + imageInset, cardW - imageInset * 2, innerH, {
          name: 'Project image',
          fill,
          radius: 4,
        }),
        textNode(x + imageInset, cardY + cardH - 56, cardW - imageInset * 2, 22, label, 13, palette.text, {
          fontWeight: 600,
        })
      )
    })
    return { nodes: templateFrameNodes(nodes, width, height), width, height, text: 'portfolio page', kind }
  }

  // Default: editorial product landing page.
  const compact = width < 1200
  const previewW = compact ? Math.max(340, Math.round(width * 0.4)) : 580
  const previewX = width - pad - previewW
  const previewY = 146
  const leftW = Math.max(320, previewX - pad - 40)
  const heroSize = compact ? 48 : 70
  const heroH = compact ? 132 : 176
  const heroY = 208
  const subY = heroY + heroH + 14
  const ctaY = subY + 88
  const trustY = ctaY + 72
  const featureY = height > 1024 ? Math.min(700, height - 86 - 208 - 80) : 646
  const featureGap = 24
  const featureW = Math.round((width - pad * 2 - featureGap * 2) / 3)
  const pvScale = previewW / 580
  const pvNode = (
    type: DesignNodeType,
    x: number,
    y: number,
    w: number,
    h: number,
    extra: Partial<DesignNode> = {}
  ): Partial<DesignNode> => {
    const scaled: Partial<DesignNode> = { ...extra }
    const fit = Math.min(1, pvScale)
    if (typeof scaled.fontSize === 'number') scaled.fontSize = Math.max(7, scaled.fontSize * fit)
    if (typeof scaled.radius === 'number') scaled.radius = scaled.radius * fit
    if (typeof scaled.strokeWidth === 'number') scaled.strokeWidth = Math.max(1, scaled.strokeWidth * fit)
    return node(type, previewX + x * pvScale, previewY + y, w * pvScale, h, scaled)
  }
  const pvText = (
    x: number,
    y: number,
    w: number,
    h: number,
    text: string,
    size: number,
    color: string,
    extra: Partial<DesignNode> = {}
  ): Partial<DesignNode> =>
    pvNode('text', x, y, w, h, {
      fill: 'transparent',
      lineHeight: 1.25,
      ...extra,
      text,
      fontSize: size,
      color,
    })

  nodes.push(
    node('rect', pad, 152, 232, 28, { name: 'Eyebrow badge', fill: palette.accentSoft, radius: 999 }),
    node('ellipse', pad + 16, 162, 8, 8, { name: 'Badge dot', fill: palette.accent }),
    textNode(pad + 32, 159, 190, 16, 'NEW  ·  LIVE CANVAS', 9, palette.accent, {
      fontWeight: 700,
      letterSpacing: 1.2,
    }),
    textNode(pad, heroY, leftW, heroH, 'Design at the speed of thought.', heroSize, palette.text, {
      fontWeight: 700,
      lineHeight: 1.02,
      letterSpacing: compact ? -0.8 : -1.6,
    }),
    textNode(pad, subY, leftW, 66, 'A shared canvas where the agent and your team build interfaces together. Every layer stays editable.', compact ? 16 : 17, palette.muted, {
      lineHeight: 1.55,
    }),
    node('rect', pad, ctaY, 150, 46, { name: 'Primary CTA', fill: palette.accent, radius: 12 }),
    textNode(pad, ctaY + 15, 150, 20, 'Start designing', 13, '#0b0d12', { textAlign: 'center', fontWeight: 650 }),
    node('rect', pad + 166, ctaY, 132, 46, {
      name: 'Secondary CTA',
      fill: 'transparent',
      radius: 12,
      stroke: palette.line,
      strokeWidth: 1,
    }),
    textNode(pad + 166, ctaY + 15, 132, 20, 'See it live', 13, palette.text, { textAlign: 'center', fontWeight: 600 }),
    textNode(pad, trustY, 420, 18, 'No credit card  ·  Local-first  ·  Works offline', 11, palette.muted),
    pvNode('rect', 0, 0, 580, 420, {
      name: 'Product preview',
      fill: palette.panel,
      radius: 20,
      stroke: palette.line,
      strokeWidth: 1,
      shadow: { x: 0, y: 30, blur: 80, spread: -20, color: 'rgba(0,0,0,0.55)' },
    }),
    pvNode('rect', 0, 0, 580, 46, { name: 'Preview toolbar', fill: palette.panelAlt, radius: 20 }),
    pvNode('rect', 0, 28, 580, 18, { name: 'Toolbar blend', fill: palette.panelAlt, radius: 0 }),
    ...[0, 1, 2].map((index) =>
      pvNode('ellipse', 20 + index * 18, 19, 9, 9, {
        name: 'Window dot',
        fill: index === 0 ? '#e06c75' : index === 1 ? '#d7a86e' : '#8fbf8f',
        opacity: 0.8,
      })
    ),
    pvNode('rect', 20, 70, 150, 330, { name: 'Preview sidebar', fill: palette.panelAlt, radius: 10 }),
    ...['Layers', 'Frames', 'Text', 'Components', 'Tokens'].map((label, index) =>
      pvText(38, 90 + index * 34, 112, 18, label, 11, index === 0 ? palette.accent : palette.muted)
    ),
    pvNode('rect', 188, 70, 372, 330, { name: 'Preview canvas', fill: palette.bg, radius: 10 }),
    pvNode('rect', 220, 102, 308, 40, { name: 'Mock nav', fill: palette.panel, radius: 8 }),
    pvText(236, 114, 110, 16, brand, 10, palette.text, { fontWeight: 650 }),
    pvText(392, 115, 120, 14, 'Product   Pricing', 8, palette.muted),
    pvText(220, 172, 158, 84, 'Make room for what matters.', 20, palette.text, {
      fontWeight: 650,
      lineHeight: 1.15,
    }),
    pvText(220, 258, 152, 42, 'A calm home for your team and its ideas.', 9.5, palette.muted, { lineHeight: 1.5 }),
    pvNode('rect', 220, 310, 88, 28, { name: 'Mock CTA', fill: palette.accent, radius: 7 }),
    pvText(220, 318, 88, 14, 'Get started', 8, '#0b0d12', { textAlign: 'center', fontWeight: 650 }),
    pvNode('rect', 392, 172, 148, 200, { name: 'Mock image', fill: palette.accentSoft, radius: 10 }),
    ...[
      ['Built for flow', 'A canvas that responds instantly, even with a thousand layers.'],
      ['AI that edits', 'Describe a screen; get real frames, text and components.'],
      ['Yours forever', 'Local-first documents. Export to DOCX, HTML or PNG any time.'],
    ].flatMap(([title, body], index) => {
      const x = pad + index * (featureW + featureGap)
      return [
        node('rect', x, featureY, featureW, 208, {
          name: `${title} card`,
          fill: palette.panel,
          radius: 16,
          stroke: palette.line,
          strokeWidth: 1,
        }),
        node('rect', x + 24, featureY + 24, 34, 34, { name: 'Icon tile', fill: palette.accentSoft, radius: 9 }),
        node('ellipse', x + 34, featureY + 34, 14, 14, { name: 'Icon', fill: palette.accent }),
        textNode(x + 24, featureY + 78, featureW - 48, 24, title, 17, palette.text, { fontWeight: 650 }),
        textNode(x + 24, featureY + 110, featureW - 48, 74, body, 12.5, palette.muted, { lineHeight: 1.55 }),
      ]
    }),
    node('rect', 0, height - 86, width, 86, { name: 'Footer', fill: palette.panel }),
    textNode(pad, height - 54, 360, 20, `${brand} Studio`, 12, palette.muted),
    textNode(width - pad - 320, height - 54, 320, 20, 'Made with Ariadne', 12, palette.muted, { textAlign: 'right' })
  )
  return { nodes: templateFrameNodes(nodes, width, height), width, height, text: 'product landing page', kind }
}

/* ------------------------------------------------------------------ */
/* HTML -> design                                                      */
/* ------------------------------------------------------------------ */

interface HtmlElement {
  tag: string
  attrs: Record<string, string>
  children: Array<HtmlElement | { text: string }>
}

interface CssRule {
  tag: string
  classes: string[]
  id: string
  declarations: Record<string, string>
  specificity: number
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const NAMED_COLORS: Record<string, string> = {
  white: '#ffffff',
  black: '#000000',
  red: '#e5484d',
  green: '#30a46c',
  blue: '#0091ff',
  gray: '#8b8d98',
  grey: '#8b8d98',
  transparent: 'transparent',
  currentcolor: 'currentColor',
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCharCode(parseInt(code, 10)))
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(raw))) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? 'true')
  }
  return attrs
}

function parseHtml(html: string): HtmlElement {
  // Captured CSS is handled separately; scripts never become canvas content.
  const styleBlocks: string[] = []
  let source = String(html || '')
  source = source.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_match, css: string) => {
    styleBlocks.push(css)
    return ''
  })
  source = source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  source = source.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
  source = source.replace(/<!--[\s\S]*?-->/g, '')

  const root: HtmlElement = { tag: 'root', attrs: { __css: styleBlocks.join('\n') }, children: [] }
  const stack: HtmlElement[] = [root]
  const tokenPattern = /<\/?([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>|[^<]+/g
  let match: RegExpExecArray | null
  while ((match = tokenPattern.exec(source))) {
    const token = match[0]
    if (!token.startsWith('<')) {
      const text = decodeEntities(token).replace(/\s+/g, ' ')
      if (text.trim()) stack[stack.length - 1].children.push({ text })
      continue
    }
    const tag = (match[1] || '').toLowerCase()
    if (!tag) continue
    if (token.startsWith('</')) {
      for (let index = stack.length - 1; index > 0; index--) {
        if (stack[index].tag === tag) {
          stack.length = index
          break
        }
      }
      continue
    }
    const attrs = parseAttributes(match[2] || '')
    const element: HtmlElement = { tag, attrs, children: [] }
    stack[stack.length - 1].children.push(element)
    if (!VOID_TAGS.has(tag) && !token.endsWith('/>')) stack.push(element)
  }
  return root
}

function splitSelector(selector: string): Array<{ tag: string; classes: string[]; id: string; specificity: number }> {
  return selector
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      // Use the right-most compound selector. It captures the common
      // `.card`, `h1` and `#hero` patterns without a full CSS engine.
      const last = part.split(/\s+/).pop() || part
      const clean = last.replace(/::?[a-z-]+(\([^)]*\))?/gi, '')
      const id = (clean.match(/#([\w-]+)/) || [])[1] || ''
      const classes = Array.from(clean.matchAll(/\.([\w-]+)/g)).map((entry) => entry[1])
      const tag = (clean.match(/^([a-zA-Z][\w-]*)/) || [])[1]?.toLowerCase() || ''
      return { tag, classes, id, specificity: (id ? 100 : 0) + classes.length * 10 + (tag ? 1 : 0) }
    })
}

function parseCss(css: string): { rules: CssRule[]; variables: Record<string, string> } {
  const variables: Record<string, string> = {}
  const rules: CssRule[] = []
  const withoutComments = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '')
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = rulePattern.exec(withoutComments))) {
    const selectorText = match[1].trim()
    const declarations: Record<string, string> = {}
    for (const entry of match[2].split(';')) {
      const colon = entry.indexOf(':')
      if (colon === -1) continue
      const key = entry.slice(0, colon).trim().toLowerCase()
      const value = entry.slice(colon + 1).trim()
      if (!key || !value) continue
      declarations[key] = value
      if (key.startsWith('--')) variables[key] = value
    }
    if (selectorText.startsWith(':root') || selectorText === 'html') {
      Object.assign(variables, declarations)
      continue
    }
    for (const selector of splitSelector(selectorText)) {
      rules.push({ ...selector, declarations })
    }
  }
  return { rules, variables }
}

function resolveVariable(value: string, variables: Record<string, string>, depth = 0): string {
  if (!value.includes('var(') || depth > 4) return value
  return value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/g, (_match, name: string, fallback: string) => {
    return resolveVariable(variables[name] || fallback || '', variables, depth + 1)
  })
}

function styleFor(element: HtmlElement, rules: CssRule[], variables: Record<string, string>): Record<string, string> {
  const matched = rules
    .filter((rule) => {
      if (rule.id && rule.id !== element.attrs.id) return false
      if (rule.tag && rule.tag !== element.tag) return false
      if (rule.classes.some((name) => !(element.attrs.class || '').split(/\s+/).includes(name))) return false
      return Boolean(rule.id || rule.tag || rule.classes.length)
    })
    .sort((a, b) => a.specificity - b.specificity)
  const style: Record<string, string> = {}
  for (const rule of matched) Object.assign(style, rule.declarations)
  for (const entry of (element.attrs.style || '').split(';')) {
    const colon = entry.indexOf(':')
    if (colon === -1) continue
    const key = entry.slice(0, colon).trim().toLowerCase()
    const value = entry.slice(colon + 1).trim()
    if (key) style[key] = value
  }
  for (const key of Object.keys(style)) style[key] = resolveVariable(style[key], variables)
  return style
}

function px(value: string | undefined, fallback = 0, reference = 0): number {
  if (!value) return fallback
  const trimmed = String(value).trim()
  if (trimmed.endsWith('%')) {
    const percent = parseFloat(trimmed)
    return Number.isFinite(percent) ? (percent / 100) * reference : fallback
  }
  if (trimmed.endsWith('rem')) return (parseFloat(trimmed) || 0) * 16
  if (trimmed.endsWith('em')) return (parseFloat(trimmed) || 0) * 16
  const number = parseFloat(trimmed)
  return Number.isFinite(number) ? number : fallback
}

function paddingFor(style: Record<string, string>, reference: number): { top: number; right: number; bottom: number; left: number } {
  const shorthand = String(style.padding || '').trim()
  if (shorthand) {
    const parts = shorthand.split(/\s+/).map((part) => px(part, 0, reference))
    if (parts.length === 1) return { top: parts[0], right: parts[0], bottom: parts[0], left: parts[0] }
    if (parts.length === 2) return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] }
    if (parts.length === 3) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] }
    return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] }
  }
  return {
    top: px(style['padding-top'], 0, reference),
    right: px(style['padding-right'], 0, reference),
    bottom: px(style['padding-bottom'], 0, reference),
    left: px(style['padding-left'], 0, reference),
  }
}

function marginFor(style: Record<string, string>, reference: number): { top: number; bottom: number; left: number; right: number } {
  const shorthand = String(style.margin || '').trim()
  if (shorthand) {
    const parts = shorthand.split(/\s+/).map((part) => px(part, 0, reference))
    if (parts.length === 1) return { top: parts[0], right: parts[0], bottom: parts[0], left: parts[0] }
    if (parts.length === 2) return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] }
    if (parts.length === 3) return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] }
    return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] }
  }
  return {
    top: px(style['margin-top'], 0, reference),
    right: px(style['margin-right'], 0, reference),
    bottom: px(style['margin-bottom'], 0, reference),
    left: px(style['margin-left'], 0, reference),
  }
}

function colorValue(raw: string | undefined, fallback = ''): string {
  if (!raw) return fallback
  const text = String(raw).trim()
  const named = NAMED_COLORS[text.toLowerCase()]
  return named || text
}

function isVisibleColor(color: string): boolean {
  const value = color.trim().toLowerCase()
  return Boolean(value) && value !== 'transparent' && value !== 'none' && value !== 'rgba(0,0,0,0)' && value !== 'rgba(0, 0, 0, 0)'
}

function luminance(color: string): number {
  const match = color.match(/^#?([0-9a-f]{3,8})$/i)
  if (!match) return 0.5
  let hex = match[1]
  if (hex.length === 3) hex = hex.split('').map((char) => char + char).join('')
  const r = parseInt(hex.slice(0, 2), 16) / 255
  const g = parseInt(hex.slice(2, 4), 16) / 255
  const b = parseInt(hex.slice(4, 6), 16) / 255
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function textContent(element: HtmlElement): string {
  return decodeEntities(
    element.children
      .map((child) => ('text' in child ? child.text : child.tag === 'br' ? '\n' : textContent(child)))
      .join(' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function fontDefaults(tag: string): { size: number; weight: number } {
  switch (tag) {
    case 'h1':
      return { size: 56, weight: 700 }
    case 'h2':
      return { size: 38, weight: 700 }
    case 'h3':
      return { size: 28, weight: 650 }
    case 'h4':
      return { size: 22, weight: 650 }
    case 'h5':
      return { size: 18, weight: 600 }
    case 'h6':
      return { size: 15, weight: 600 }
    case 'button':
    case 'a':
      return { size: 14, weight: 600 }
    case 'small':
      return { size: 12, weight: 400 }
    case 'code':
    case 'pre':
      return { size: 13, weight: 400 }
    default:
      return { size: 16, weight: 400 }
  }
}

function estimateHeight(text: string, width: number, fontSize: number, lineHeight: number): number {
  if (!text) return fontSize * lineHeight
  const charsPerLine = Math.max(8, Math.floor(width / Math.max(4, fontSize * 0.53)))
  const explicitLines = text.split('\n')
  const lines = explicitLines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0)
  return Math.max(fontSize * lineHeight, lines * fontSize * lineHeight)
}

/**
 * Convert HTML/CSS into real, editable design nodes. Layout covers the common
 * marketing/UI patterns: flow blocks, flex rows/columns, gaps, padding,
 * backgrounds, borders, type styles and images. It is deliberately tolerant:
 * unknown markup becomes text or a frame rather than failing the import.
 */
export function htmlToDesign(
  html: string,
  options: { width?: number; height?: number; title?: string } = {}
): { document: DesignDocument; nodeCount: number; warnings: string[] } {
  const width = clamp(Number(options.width) || DEFAULT_DESIGN_WIDTH, 240, 6000)
  const requestedHeight = clamp(Number(options.height) || 0, 0, 6000)
  const root = parseHtml(html)
  const rootStyle = styleFor(root, [], {})
  const { rules, variables } = parseCss(String(root.attrs.__css || ''))
  const bodyElement =
    root.children.find((child): child is HtmlElement => !('text' in child) && child.tag === 'body') || root
  const bodyStyle = root === bodyElement ? rootStyle : styleFor(bodyElement, rules, variables)
  const pageBackground = colorValue(bodyStyle.background || bodyStyle['background-color'], '#101116')
  const defaultColor = colorValue(bodyStyle.color, '#e6e8eb')
  const defaultFont = bodyStyle['font-family'] || 'Inter, "Segoe UI", sans-serif'
  const nodes: Array<Partial<DesignNode>> = []
  const warnings: string[] = []
  let maxY = 0
  let aborted = false

  const push = (node: Partial<DesignNode>): string => {
    if (nodes.length >= 320) {
      aborted = true
      return ''
    }
    const created = createDesignNode(node)
    nodes.push(created)
    maxY = Math.max(maxY, created.y + created.height)
    return created.id
  }

  type LayoutResult = { height: number; nodeId: string | null }

  const layoutText = (
    element: HtmlElement,
    style: Record<string, string>,
    x: number,
    y: number,
    availableWidth: number,
    parentId: string | null
  ): LayoutResult => {
    const tag = element.tag
    const defaults = fontDefaults(tag)
    const fontSize = px(style['font-size'], defaults.size, availableWidth) || defaults.size
    const weight = Number(style['font-weight']) || defaults.weight
    const lineHeightValue = style['line-height'] || '1.35'
    const lineHeight = lineHeightValue.endsWith('px')
      ? px(lineHeightValue, fontSize * 1.35, fontSize) / fontSize
      : parseFloat(lineHeightValue) || 1.35
    const text = textContent(element)
    if (!text) return { height: 0, nodeId: null }
    const ownWidth = style.width ? px(style.width, availableWidth, availableWidth) : availableWidth
    const padding = paddingFor(style, ownWidth)
    const contentWidth = Math.max(24, ownWidth - padding.left - padding.right)
    const height = style.height
      ? px(style.height, fontSize * lineHeight, requestedHeight || width)
      : estimateHeight(text, contentWidth, fontSize, lineHeight) + padding.top + padding.bottom
    const background = colorValue(style.background || style['background-color'], 'transparent')
    const borderWidth = px(style['border-width'] || style.border, 0)
    const borderColor = colorValue(style['border-color'], 'transparent')
    const radius = px(style['border-radius'], 0, ownWidth)
    const alignRaw = String(style['text-align'] || (tag === 'button' ? 'center' : 'left')).toLowerCase()
    const textAlign = alignRaw === 'center' || alignRaw === 'right' ? (alignRaw as 'center' | 'right') : 'left'
    const opacity = Number(style.opacity)
    const color = colorValue(style.color, defaultColor)

    let nodeId: string | null = null
    if (isVisibleColor(background) || borderWidth > 0) {
      nodeId = push({
        type: 'rect',
        name: `${tag} background`,
        x: x + padding.left * 0 + marginFor(style, availableWidth).left,
        y,
        width: ownWidth,
        height,
        fill: background,
        stroke: borderColor,
        strokeWidth: borderWidth,
        radius,
        opacity: Number.isFinite(opacity) ? opacity : 1,
        parentId,
      })
    }
    push({
      type: 'text',
      name: text.replace(/\s+/g, ' ').slice(0, 42),
      x: x + marginFor(style, availableWidth).left + padding.left,
      y: y + padding.top,
      width: contentWidth,
      height: Math.max(fontSize * lineHeight, height - padding.top - padding.bottom),
      text,
      fontFamily: defaultFont,
      fontSize,
      fontWeight: weight,
      lineHeight,
      letterSpacing: px(style['letter-spacing'], 0, fontSize),
      textAlign,
      color,
      fill: 'transparent',
      opacity: Number.isFinite(opacity) ? opacity : 1,
      parentId: nodeId || parentId,
    })
    return { height: height + marginFor(style, availableWidth).top + marginFor(style, availableWidth).bottom, nodeId }
  }

  const layoutElement = (
    element: HtmlElement,
    x: number,
    y: number,
    availableWidth: number,
    parentId: string | null,
    depth: number
  ): LayoutResult => {
    if (aborted || depth > 18) return { height: 0, nodeId: null }
    const style = styleFor(element, rules, variables)
    if (String(style.display || '').toLowerCase() === 'none') return { height: 0, nodeId: null }
    const margin = marginFor(style, availableWidth)
    const padding = paddingFor(style, availableWidth)
    const tag = element.tag

    if (tag === 'br' || tag === 'hr') {
      if (tag === 'hr') {
        push({
          type: 'line',
          name: 'Divider',
          x,
          y,
          width: availableWidth,
          height: 1,
          stroke: colorValue(style['border-color'] || style.color, '#272c38'),
          strokeWidth: 1,
          fill: 'transparent',
          parentId,
        })
        return { height: 1, nodeId: null }
      }
      return { height: 0, nodeId: null }
    }

    if (tag === 'img') {
      const imgWidth = px(style.width, availableWidth, availableWidth) || availableWidth
      const imgHeight = px(style.height, Math.min(420, imgWidth * 0.56), requestedHeight || width)
      const id = push({
        type: 'image',
        name: element.attrs.alt || 'Image',
        x: x + margin.left,
        y: y + margin.top,
        width: imgWidth,
        height: imgHeight,
        src: element.attrs.src || '',
        fill: '#14171f',
        radius: px(style['border-radius'], 0, imgWidth),
        parentId,
      })
      return { height: imgHeight + margin.top + margin.bottom, nodeId: id || null }
    }

    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const inputWidth = px(style.width, availableWidth, availableWidth) || availableWidth
      const inputHeight = tag === 'textarea' ? 120 : 44
      const id = push({
        type: 'rect',
        name: element.attrs.placeholder || `${tag} field`,
        x: x + margin.left,
        y: y + margin.top,
        width: inputWidth,
        height: inputHeight,
        fill: colorValue(style.background || style['background-color'], 'rgba(255,255,255,0.05)'),
        stroke: colorValue(style['border-color'], 'rgba(255,255,255,0.14)'),
        strokeWidth: Math.max(1, px(style['border-width'], 1)),
        radius: px(style['border-radius'], 8, inputWidth),
        parentId,
      })
      push({
        type: 'text',
        name: 'Field placeholder',
        x: x + margin.left + 14,
        y: y + margin.top + (inputHeight - 18) / 2,
        width: Math.max(20, inputWidth - 28),
        height: 18,
        text: element.attrs.placeholder || element.attrs.value || 'Placeholder',
        fontFamily: defaultFont,
        fontSize: 13,
        fontWeight: 400,
        lineHeight: 1.4,
        color: '#7d8492',
        fill: 'transparent',
        parentId: id || parentId,
      })
      return { height: inputHeight + margin.top + margin.bottom, nodeId: id || null }
    }

    // Inline-only containers are rendered as one text node.
    const blockChildren = element.children.filter(
      (child): child is HtmlElement =>
        !('text' in child) &&
        !['br', 'span', 'b', 'strong', 'i', 'em', 'u', 'a', 'small', 'code'].includes(child.tag)
    )
    const textishTags = new Set([
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'blockquote', 'figcaption', 'label', 'button',
      'td', 'th', 'dt', 'dd', 'summary', 'legend', 'pre', 'code', 'a', 'caption',
    ])
    if (textishTags.has(tag) || (blockChildren.length === 0 && textContent(element))) {
      const result = layoutText(element, style, x, y, availableWidth, parentId)
      return { height: result.height, nodeId: result.nodeId }
    }

    const display = String(style.display || '').toLowerCase()
    const flex = display.includes('flex') || display.includes('grid')
    const direction = String(style['flex-direction'] || 'column').toLowerCase()
    const row = flex && direction.startsWith('row')
    const gap = px(style.gap || style['column-gap'], flex ? 16 : 0, availableWidth)
    const background = colorValue(style.background || style['background-color'], 'transparent')
    const borderWidth = px(style['border-width'] || style.border, 0)
    const borderColor = colorValue(style['border-color'], 'transparent')
    const radius = px(style['border-radius'], 0, availableWidth)
    const ownWidthRaw = style.width ? px(style.width, availableWidth, availableWidth) : availableWidth
    const ownWidth = clamp(ownWidthRaw, 1, availableWidth)
    const contentWidth = Math.max(16, ownWidth - padding.left - padding.right)
    const containerNodeId = push({
      type: 'frame',
      name:
        element.attrs['aria-label'] ||
        (element.attrs.class || '').split(/\s+/).filter(Boolean).slice(0, 2).join('.') ||
        tag,
      x: x + margin.left,
      y: y + margin.top,
      width: ownWidth,
      height: 10,
      fill: background,
      stroke: borderColor,
      strokeWidth: borderWidth,
      radius,
      opacity: Number.isFinite(Number(style.opacity)) ? Number(style.opacity) : 1,
      parentId,
    })

    const childNodes = element.children.filter(
      (child): child is HtmlElement => !('text' in child) && !['br'].includes(child.tag)
    )
    let cursorX = x + margin.left + padding.left
    let cursorY = y + margin.top + padding.top
    let contentHeight = 0
    const layoutChild = (child: HtmlElement, childX: number, childY: number, childWidth: number): LayoutResult =>
      layoutElement(child, childX, childY, childWidth, containerNodeId || parentId, depth + 1)

    if (row) {
      const visible = childNodes.filter((child) => {
        const childStyle = styleFor(child, rules, variables)
        return String(childStyle.display || '').toLowerCase() !== 'none'
      })
      const share = Math.max(24, (contentWidth - gap * Math.max(0, visible.length - 1)) / Math.max(1, visible.length))
      visible.forEach((child) => {
        const childStyle = styleFor(child, rules, variables)
        const widthValue = childStyle.width ? px(childStyle.width, share, contentWidth) : share
        const flexGrow = Number(childStyle['flex-grow'])
        const childWidth = Number.isFinite(flexGrow) && flexGrow > 0 ? share : clamp(widthValue, 1, contentWidth)
        const result = layoutChild(child, cursorX, cursorY, childWidth)
        contentHeight = Math.max(contentHeight, result.height)
        cursorX += childWidth + gap
      })
    } else {
      for (const child of childNodes) {
        const result = layoutChild(child, cursorX, cursorY, contentWidth)
        cursorY += result.height + (flex ? gap : 0)
      }
      contentHeight = cursorY - (y + margin.top + padding.top) - (flex ? gap : 0)
    }

    const declaredHeight = style.height ? px(style.height, 0, requestedHeight || width) : 0
    const totalHeight = Math.max(
      1,
      declaredHeight || contentHeight + padding.top + padding.bottom,
      padding.top + padding.bottom + 1
    )
    if (containerNodeId) {
      const target = nodes.find((entry) => entry.id === containerNodeId)
      if (target) target.height = totalHeight
    }
    return { height: totalHeight + margin.top + margin.bottom, nodeId: containerNodeId || null }
  }

  const startY = 0
  let cursorY = startY
  const topChildren = bodyElement.children.filter(
    (child): child is HtmlElement => !('text' in child) && !['style', 'script', 'link', 'meta'].includes(child.tag)
  )
  for (const child of topChildren) {
    const result = layoutElement(child, 0, cursorY, width, null, 0)
    cursorY += result.height
  }
  if (aborted) warnings.push('The page was large; the canvas kept the first 320 layers.')
  const height = clamp(requestedHeight || Math.max(720, Math.ceil(maxY + 48)), 240, 20000)
  const document = createDesignDocument(options.title || 'HTML import', {
    width,
    height,
    nodes,
    background: pageBackground,
    source: 'html',
  })
  // Keep text readable when the source page had no usable colour.
  if (nodeCountOfType(nodes, 'text') > 0 && !defaultColor) {
    warnings.push('No text colour was declared; inherited the canvas palette.')
  }
  return { document, nodeCount: nodes.length, warnings }
}

function nodeCountOfType(nodes: Array<Partial<DesignNode>>, type: DesignNodeType): number {
  return nodes.filter((node) => node.type === type).length
}

/** A tiny, safe HTML snapshot for AI prompts and previews. */
export function designOutline(document: DesignDocument, limit = 80): string {
  const page = activeDesignPage(document)
  const lines = page.nodes.slice(0, limit).map((node) => {
    const label = node.type === 'text' ? `"${(node.text || '').slice(0, 40)}"` : node.name
    return `- ${node.id} · ${node.type} · ${label} @ ${Math.round(node.x)},${Math.round(node.y)} ${Math.round(node.width)}x${Math.round(node.height)}`
  })
  return `# ${document.title} (${document.width}x${document.height})\n${lines.join('\n')}${
    page.nodes.length > limit ? `\n… ${page.nodes.length - limit} more layers` : ''
  }`
}

export function sanitizeDesignDocument(input: unknown): DesignDocument | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<DesignDocument>
  if (!raw.title || !Array.isArray(raw.pages)) return null
  const pages = raw.pages.slice(0, 24).map((page, index) => ({
    id: String(page?.id || designUid('page')),
    name: String(page?.name || `Page ${index + 1}`).slice(0, 80),
    background: String(page?.background || '#101116'),
    nodes: Array.isArray(page?.nodes)
      ? page.nodes.slice(0, 1200).map((node) => createDesignNode(node as Partial<DesignNode>))
      : [],
  }))
  if (pages.length === 0) pages.push(createDesignPage())
  const activePageId = pages.some((page) => page.id === raw.activePageId) ? String(raw.activePageId) : pages[0].id
  return {
    id: String(raw.id || designUid('design')),
    title: String(raw.title || 'Untitled design').slice(0, 160),
    width: clamp(Number(raw.width) || DEFAULT_DESIGN_WIDTH, 240, 6000),
    height: clamp(Number(raw.height) || DEFAULT_DESIGN_HEIGHT, 240, 6000),
    pages,
    activePageId,
    createdAt: Number(raw.createdAt) || Date.now(),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    revision: Number(raw.revision) || 1,
    source: raw.source || 'import',
    chatSessionId: typeof raw.chatSessionId === 'string' && raw.chatSessionId.trim() ? raw.chatSessionId.trim().slice(0, 160) : undefined,
    researchSessionId:
      typeof raw.researchSessionId === 'string' && raw.researchSessionId.trim()
        ? raw.researchSessionId.trim().slice(0, 160)
        : undefined,
  }
}
