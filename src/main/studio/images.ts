import * as dns from 'dns/promises'
import * as net from 'net'
import sharp from 'sharp'
import Store from 'electron-store'
import { randomUUID } from 'crypto'
import { getCredential } from '../ai/credentials'

const MAX_IMAGE_BYTES = 25 * 1024 * 1024
const MAX_IMAGE_PIXELS = 100_000_000
const IMAGE_TIMEOUT_MS = 20_000
const supportedFormats = new Set(['png', 'jpeg', 'jpg', 'webp', 'gif', 'avif', 'tiff'])

type ImageMetadata = {
  width: number
  height: number
  format: string
}

function mimeForFormat(format: string): string {
  return format === 'jpg' || format === 'jpeg' ? 'image/jpeg' : `image/${format}`
}

async function inspectImage(buffer: Buffer): Promise<ImageMetadata> {
  const metadata = await sharp(buffer, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata()
  if (!metadata.width || !metadata.height || !metadata.format || !supportedFormats.has(metadata.format)) {
    throw new Error('The downloaded file is not a supported raster image.')
  }
  return { width: metadata.width, height: metadata.height, format: metadata.format }
}

function toDataUrl(buffer: Buffer, metadata: ImageMetadata): string {
  return `data:${mimeForFormat(metadata.format)};base64,${buffer.toString('base64')}`
}

function decodeDataUrl(value: string): Buffer {
  const match = String(value || '').match(/^data:image\/(?:png|jpeg|jpg|webp|gif|avif|tiff);base64,([A-Za-z0-9+/=\s]+)$/i)
  if (!match) throw new Error('Provide an image as a base64 data URL.')
  const encoded = match[1].replace(/\s/g, '')
  if (encoded.length % 4 !== 0) throw new Error('The image data URL contains invalid base64.')
  const buffer = Buffer.from(encoded, 'base64')
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Images must be between 1 byte and 25 MB.')
  }
  return buffer
}

function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, '')
  if (net.isIPv4(normalized)) {
    const [a, b] = normalized.split('.').map(Number)
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }
  if (net.isIPv6(normalized)) {
    return (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb') ||
      normalized.startsWith('::ffff:127.')
    )
  }
  return true
}

async function validateImageUrl(value: string): Promise<URL> {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('Enter a valid image URL.')
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Image URLs must use HTTP or HTTPS and cannot include credentials.')
  }
  if (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')) {
    throw new Error('Local network image URLs are not supported.')
  }
  if (net.isIP(url.hostname)) {
    if (isPrivateAddress(url.hostname)) throw new Error('Local network image URLs are not supported.')
  } else {
    const addresses = await dns.lookup(url.hostname, { all: true })
    if (addresses.length === 0 || addresses.some((entry) => isPrivateAddress(entry.address))) {
      throw new Error('Local network image URLs are not supported.')
    }
  }
  return url
}

async function readLimitedResponse(response: Response): Promise<Buffer> {
  const declaredLength = Number(response.headers.get('content-length') || 0)
  if (declaredLength > MAX_IMAGE_BYTES) throw new Error('The image is larger than 25 MB.')
  if (!response.body) throw new Error('The image server returned an empty response.')
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel()
        throw new Error('The image is larger than 25 MB.')
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, size)
}

export async function fetchDesignImage(
  input: string,
  name?: string
): Promise<{ dataUrl: string; width: number; height: number; name: string; mime: string; source: string }> {
  let url = await validateImageUrl(input)
  let response: Response | null = null
  let finalTimer: NodeJS.Timeout | null = null

  for (let redirects = 0; redirects <= 4; redirects += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS)
    try {
      response = await fetch(url, { signal: controller.signal, redirect: 'manual' })
      if (response.status < 300 || response.status >= 400) {
        finalTimer = timer
        break
      }
      clearTimeout(timer)
      const location = response.headers.get('location')
      if (!location || redirects === 4) throw new Error('The image URL redirected too many times.')
      url = await validateImageUrl(new URL(location, url).toString())
    } catch (error) {
      clearTimeout(timer)
      throw error
    }
  }
  try {
    if (!response || !response.ok) {
      throw new Error(`The image server returned HTTP ${response?.status || 'no response'}.`)
    }
    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') {
      throw new Error('The URL did not return a supported raster image.')
    }
    const buffer = await readLimitedResponse(response)
    const metadata = await inspectImage(buffer)
    return {
      dataUrl: toDataUrl(buffer, metadata),
      width: metadata.width,
      height: metadata.height,
      name: name || (() => {
        try {
          return decodeURIComponent(url.pathname.split('/').pop() || 'Image')
        } catch {
          return 'Image'
        }
      })(),
      mime: mimeForFormat(metadata.format),
      source: url.hostname,
    }
  } finally {
    if (finalTimer) clearTimeout(finalTimer)
  }
}

export async function upscaleDesignImage(input: {
  dataUrl?: string
  src?: string
  scale?: number
  sharpen?: boolean
  denoise?: boolean
}): Promise<{
  dataUrl: string
  width: number
  height: number
  originalWidth: number
  originalHeight: number
  scale: number
  engine: 'local'
  note?: string
}> {
  const source = input.dataUrl
    ? decodeDataUrl(input.dataUrl)
    : input.src
      ? decodeDataUrl(
          input.src.startsWith('data:image/')
            ? input.src
            : (await fetchDesignImage(input.src)).dataUrl
        )
      : null
  if (!source) throw new Error('Provide an image or image URL to upscale.')

  const metadata = await inspectImage(source)
  const scale = Math.min(4, Math.max(1, Math.round(Number(input.scale) || 2)))
  const width = metadata.width * scale
  const height = metadata.height * scale
  if (width > 8192 || height > 8192) {
    throw new Error('The upscaled image would exceed the 8192-pixel dimension limit.')
  }
  let pipeline = sharp(source, { limitInputPixels: MAX_IMAGE_PIXELS }).resize(width, height, {
    fit: 'fill',
    kernel: 'lanczos3',
  })
  if (input.denoise) pipeline = pipeline.median(3)
  if (input.sharpen !== false) pipeline = pipeline.sharpen()
  const output = await pipeline.png().toBuffer()
  return {
    dataUrl: `data:image/png;base64,${output.toString('base64')}`,
    width,
    height,
    originalWidth: metadata.width,
    originalHeight: metadata.height,
    scale,
    engine: 'local',
    note: 'Upscaled locally with Lanczos resampling.',
  }
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (character) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '"': '&quot;',
    "'": '&apos;',
  })[character] || character)
}

async function localImage(prompt: string, width: number, height: number, style?: string): Promise<string> {
  const safePrompt = escapeXml(prompt.slice(0, 160))
  const safeStyle = escapeXml((style || 'Ariadne Studio').slice(0, 80))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#172554"/><stop offset="1" stop-color="#7c3aed"/></linearGradient><radialGradient id="glow"><stop stop-color="#67e8f9" stop-opacity=".85"/><stop offset="1" stop-color="#67e8f9" stop-opacity="0"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#bg)"/><circle cx="${Math.round(width * 0.72)}" cy="${Math.round(height * 0.28)}" r="${Math.round(Math.min(width, height) * 0.32)}" fill="url(#glow)"/><path d="M0 ${Math.round(height * 0.78)} Q${Math.round(width * 0.25)} ${Math.round(height * 0.52)} ${Math.round(width * 0.5)} ${Math.round(height * 0.78)} T${width} ${Math.round(height * 0.68)} V${height} H0Z" fill="#0f172a" fill-opacity=".72"/><text x="8%" y="76%" fill="#fff" font-family="Arial,sans-serif" font-size="${Math.max(18, Math.round(Math.min(width, height) * 0.045))}" font-weight="700">${safePrompt}</text><text x="8%" y="88%" fill="#cbd5e1" font-family="Arial,sans-serif" font-size="${Math.max(12, Math.round(Math.min(width, height) * 0.022))}">${safeStyle} · local vector placeholder</text></svg>`
  const png = await sharp(Buffer.from(svg)).png().toBuffer()
  return `data:image/png;base64,${png.toString('base64')}`
}

interface ImageProviderConfig {
  id: string
  type: string
  name?: string
  baseUrl?: string
  enabled?: boolean
  apiKeyRefs?: string[]
  apiKeyRef?: string
}

function readConfiguredImageProvider(): ImageProviderConfig | null {
  const store = new Store({ name: 'ai-config' }) as unknown as { get: (key: string) => unknown }
  const config = store.get('aiConfig') as { providers?: ImageProviderConfig[] } | undefined
  return config?.providers?.find((provider) => provider.enabled && provider.type === 'openai') || null
}

async function generateWithOpenAi(
  provider: ImageProviderConfig,
  prompt: string,
  width: number,
  height: number,
  style?: string
): Promise<string | null> {
  const keyRef = provider.apiKeyRefs?.[0] || provider.apiKeyRef
  if (!keyRef) return null
  const apiKey = await getCredential(provider.id, keyRef)
  if (!apiKey) return null

  const endpoint = `${(provider.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/images/generations`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90_000)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-image-1',
        prompt: `${prompt}${style ? `; style: ${style}` : ''}`,
        size: width > height ? '1536x1024' : height > width ? '1024x1536' : '1024x1024',
        n: 1,
        output_format: 'png',
      }),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`Image provider returned HTTP ${response.status}.`)
    const body = await response.json() as { data?: Array<{ b64_json?: string; url?: string }> }
    const item = body.data?.[0]
    if (item?.b64_json) return `data:image/png;base64,${item.b64_json}`
    if (item?.url) return (await fetchDesignImage(item.url)).dataUrl
    throw new Error('Image provider returned no image data.')
  } finally {
    clearTimeout(timer)
  }
}

export async function generateDesignImage(
  prompt: string,
  options: { width?: number; height?: number; style?: string; referenceImages?: string[]; title?: string } = {}
): Promise<{ dataUrl: string; width: number; height: number; engine: 'ai' | 'local'; prompt: string; note?: string }> {
  const description = String(prompt || '').trim()
  if (!description) throw new Error('Describe the image you want to create.')
  const width = Math.min(2048, Math.max(64, Math.round(Number(options.width) || 1024)))
  const height = Math.min(2048, Math.max(64, Math.round(Number(options.height) || 1024)))

  try {
    const provider = readConfiguredImageProvider()
    if (provider) {
      const dataUrl = await generateWithOpenAi(provider, description, width, height, options.style)
      if (dataUrl) {
        const buffer = decodeDataUrl(dataUrl)
        const metadata = await inspectImage(buffer)
        return {
          dataUrl: toDataUrl(buffer, metadata),
          width: metadata.width,
          height: metadata.height,
          engine: 'ai',
          prompt: description,
        }
      }
    }
  } catch {
    return {
      dataUrl: await localImage(description, width, height, options.style),
      width,
      height,
      engine: 'local',
      prompt: description,
      note: 'AI image generation was unavailable; a local vector placeholder was created instead.',
    }
  }

  return {
    dataUrl: await localImage(description, width, height, options.style),
    width,
    height,
    engine: 'local',
    prompt: description,
    note: options.referenceImages?.length
      ? 'No compatible image-generation provider is configured; references were not used in the local vector placeholder.'
      : 'No compatible image-generation provider is configured; a local vector placeholder was created.',
  }
}

export async function searchDesignImages(
  query: string,
  options: { count?: number } = {}
): Promise<{ query: string; results: Array<{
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
}> }> {
  const search = String(query || '').trim()
  if (!search) return { query: search, results: [] }
  const count = Math.min(20, Math.max(1, Math.round(Number(options.count) || 8)))
  const endpoint = new URL('https://commons.wikimedia.org/w/api.php')
  endpoint.search = new URLSearchParams({
    action: 'query',
    generator: 'search',
    gsrsearch: `${search} filetype:bitmap`,
    gsrnamespace: '6',
    gsrlimit: String(count),
    prop: 'imageinfo',
    iiprop: 'url|size|extmetadata',
    iiurlwidth: '480',
    format: 'json',
    origin: '*',
  }).toString()
  const response = await fetch(endpoint, {
    headers: { 'User-Agent': 'AriadneBrowser/1.0 (design image search)' },
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`Image search returned HTTP ${response.status}.`)
  const body = await response.json() as {
    query?: { pages?: Record<string, { pageid: number; title: string; imageinfo?: Array<{
      url?: string; thumburl?: string; width?: number; height?: number; extmetadata?: Record<string, { value?: string }>
    }> }> }
  }
  return {
    query: search,
    results: Object.values(body.query?.pages || {})
      .map((page) => {
        const image = page.imageinfo?.[0]
        if (!image?.url || !image.thumburl) return null
        const metadata = image.extmetadata || {}
        return {
          id: String(page.pageid || randomUUID()),
          title: page.title.replace(/^File:/, ''),
          url: image.url,
          thumbnail: image.thumburl,
          width: image.width,
          height: image.height,
          creator: metadata.Artist?.value?.replace(/<[^>]*>/g, ''),
          license: metadata.LicenseShortName?.value || metadata.UsageTerms?.value,
          source: 'Wikimedia Commons',
          pageUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`,
        }
      })
      .filter((result): result is NonNullable<typeof result> => result !== null),
  }
}
