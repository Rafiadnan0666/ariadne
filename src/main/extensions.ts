import { app, nativeImage, session } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'
import Store from 'electron-store'
import { log } from './safe-logger'

/**
 * Extensions are loaded into the same persistent partition the browser tabs
 * use. Loading them into `session.defaultSession` (as earlier versions did)
 * meant content scripts never ran inside Ariadne's WebContentsViews.
 */
export const EXTENSION_PARTITION = 'persist:ariadne'

export interface InstalledExtension {
  id: string
  name: string
  version: string
  path: string
  enabled: boolean
  icon?: string
  error?: string
  description?: string
  popup?: string
  optionsPage?: string
}

interface StoredExtension {
  path: string
  addedAt: number
}

interface ExtensionsStoreShape {
  installed: StoredExtension[]
}

const store = new Store({
  name: 'extensions',
  defaults: { installed: [] },
}) as unknown as {
  get(key: 'installed'): StoredExtension[]
  set(key: 'installed', value: StoredExtension[]): void
}

const loadErrors = new Map<string, string>()
const installing = new Set<string>()

function extensionSession(): Electron.Session {
  return session.fromPartition(EXTENSION_PARTITION)
}

function readInstalled(): StoredExtension[] {
  const value = store.get('installed')
  if (!Array.isArray(value)) return []
  return value.filter(
    (entry) =>
      entry &&
      typeof entry === 'object' &&
      typeof (entry as StoredExtension).path === 'string' &&
      (entry as StoredExtension).path.length > 0
  )
}

function writeInstalled(entries: StoredExtension[]): void {
  // De-duplicate by normalised path while keeping insertion order.
  const seen = new Set<string>()
  const cleaned: StoredExtension[] = []
  for (const entry of entries) {
    const key = path.resolve(entry.path).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    cleaned.push({ path: path.resolve(entry.path), addedAt: entry.addedAt || Date.now() })
  }
  store.set('installed', cleaned)
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function readManifest(folderPath: string): {
  name: string
  version: string
  icon?: string
  description?: string
  popup?: string
  optionsPage?: string
} {
  const manifestPath = path.join(folderPath, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error('That folder does not contain a manifest.json file.')
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    name?: string
    version?: string
    description?: string
    icons?: Record<string, string>
    action?: { default_popup?: string }
    browser_action?: { default_popup?: string }
    page_action?: { default_popup?: string }
    options_page?: string
    options_ui?: { page?: string; open_in_tab?: boolean }
  }
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('manifest.json is not a valid extension manifest.')
  }

  let icon: string | undefined
  const icons = manifest.icons && typeof manifest.icons === 'object' ? manifest.icons : undefined
  if (icons) {
    const sizes = Object.keys(icons)
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0)
      .sort((a, b) => b - a)
    for (const size of sizes) {
      const iconPath = path.resolve(folderPath, icons[String(size)])
      if (!isInside(folderPath, iconPath) || !fs.existsSync(iconPath)) continue
      try {
        icon = nativeImage.createFromPath(iconPath).toDataURL()
        if (icon) break
      } catch {
        // A corrupt icon must not stop the extension from loading.
      }
    }
  }

  return {
    name: typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : path.basename(folderPath),
    version: typeof manifest.version === 'string' ? manifest.version : '0.0.0',
    icon,
    description: stringValue(manifest.description),
    popup: stringValue(
      manifest.action?.default_popup ||
        manifest.browser_action?.default_popup ||
        manifest.page_action?.default_popup
    ),
    optionsPage: stringValue(manifest.options_ui?.page || manifest.options_page),
  }
}

function extensionPageUrl(extensionId: string, page: string | undefined): string | undefined {
  if (!page) return undefined
  if (/^chrome-extension:\/\//i.test(page)) return page
  return `chrome-extension://${extensionId}/${page.replace(/^\/+/, '')}`
}

async function loadPath(folderPath: string): Promise<Electron.Extension> {
  const resolved = path.resolve(folderPath)
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error('Choose an unpacked extension folder, not a file.')
  }
  // Throws a helpful Chromium message when the manifest is malformed.
  readManifest(resolved)
  const exts = extensionSession().extensions
  const alreadyLoaded = exts.getAllExtensions().find(
    (extension) => path.resolve(extension.path).toLowerCase() === resolved.toLowerCase()
  )
  if (alreadyLoaded) {
    loadErrors.delete(resolved)
    return alreadyLoaded
  }
  const extension = await exts.loadExtension(resolved, { allowFileAccess: true })
  loadErrors.delete(resolved)
  log.log(`[Extensions] Loaded ${extension.name} ${extension.version} (${extension.id})`)
  return extension
}

const execFileAsync = promisify(execFile)

/** Convert a CRX2/CRX3 container into the ZIP payload Electron can unpack. */
function readCrxPayload(filePath: string): Buffer {
  const data = fs.readFileSync(filePath)
  if (data.length < 16 || data.subarray(0, 4).toString('ascii') !== 'Cr24') {
    throw new Error('That file is not a valid Chrome extension package.')
  }
  const version = data.readUInt32LE(4)
  let offset: number
  if (version === 3) {
    offset = 12 + data.readUInt32LE(8)
  } else if (version === 2) {
    offset = 16 + data.readUInt32LE(8) + data.readUInt32LE(12)
  } else {
    throw new Error(`Unsupported CRX version (${version}).`)
  }
  if (offset <= 0 || offset >= data.length - 4) {
    throw new Error('The CRX header points outside the package.')
  }
  const payload = data.subarray(offset)
  if (payload[0] !== 0x50 || payload[1] !== 0x4b) {
    throw new Error('The CRX package does not contain a ZIP payload.')
  }
  return payload
}

async function extractArchive(archivePath: string, destination: string): Promise<void> {
  fs.mkdirSync(destination, { recursive: true })
  if (process.platform === 'win32') {
    const quote = (value: string) => `'${value.replace(/'/g, "''")}'`
    await execFileAsync(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Expand-Archive -LiteralPath ${quote(archivePath)} -DestinationPath ${quote(destination)} -Force`,
      ],
      { timeout: 120_000, windowsHide: true }
    )
  } else {
    await execFileAsync('unzip', ['-o', archivePath, '-d', destination], { timeout: 120_000 })
  }
}

function findExtensionRoot(directory: string): string {
  if (fs.existsSync(path.join(directory, 'manifest.json'))) return directory
  const children = fs
    .readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith('__MACOSX') &&
        !entry.name.startsWith('.')
    )
  if (children.length === 1) {
    const nested = path.join(directory, children[0].name)
    if (fs.existsSync(path.join(nested, 'manifest.json'))) return nested
  }
  return directory
}

/**
 * Install a packed extension. `unzip` is not part of Node, so Windows uses
 * PowerShell's Expand-Archive; CRX containers are stripped to their ZIP
 * payload first. Everything stays local and is never uploaded.
 */
export async function installExtensionPackage(
  filePath: string
): Promise<{ success: boolean; extension?: InstalledExtension; error?: string }> {
  const resolved = path.resolve(filePath)
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return { success: false, error: 'Choose a .crx or .zip extension package.' }
  }
  const extension = path.extname(resolved).toLowerCase()
  if (extension !== '.crx' && extension !== '.zip') {
    return { success: false, error: 'Only .crx and .zip packages are supported. Unpack other formats and use “Load unpacked”.' }
  }
  if (fs.statSync(resolved).size > 250 * 1024 * 1024) {
    return { success: false, error: 'That extension package is larger than 250 MB.' }
  }

  const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'ariadne-extension-'))
  const destination = path.join(
    app.getPath('userData'),
    'extensions',
    `pkg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`
  )

  try {
    let zipPath = resolved
    if (extension === '.crx') {
      zipPath = path.join(tempRoot, 'extension.zip')
      fs.writeFileSync(zipPath, readCrxPayload(resolved))
    }
    await extractArchive(zipPath, destination)
    const root = findExtensionRoot(destination)
    const result = await installExtension(root)
    if (!result.success) {
      try {
        fs.rmSync(destination, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
    return result
  } catch (error) {
    try {
      fs.rmSync(destination, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }
  } finally {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      /* best effort */
    }
  }
}

/** Resolve a manifest page (popup/options) to a chrome-extension URL. */
export function extensionPage(
  id: string,
  kind: 'popup' | 'options'
): { url: string; name: string } | null {
  const exts = extensionSession().extensions
  const extension = exts.getExtension(id) ?? exts.getAllExtensions().find((entry) => entry.id === id)
  if (!extension) return null
  let manifest
  try {
    manifest = readManifest(extension.path)
  } catch {
    return null
  }
  const url = extensionPageUrl(extension.id, kind === 'popup' ? manifest.popup : manifest.optionsPage)
  return url ? { url, name: extension.name } : null
}

/** Load every extension the user installed on a previous run. */
export async function initExtensions(): Promise<void> {
  for (const entry of readInstalled()) {
    try {
      await loadPath(entry.path)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      loadErrors.set(path.resolve(entry.path), message)
      log.warn(`[Extensions] Could not restore ${entry.path}: ${message}`)
    }
  }
}

export async function installExtension(
  folderPath: string
): Promise<{ success: boolean; extension?: InstalledExtension; error?: string }> {
  const resolved = path.resolve(folderPath)
  if (installing.has(resolved.toLowerCase())) {
    return { success: false, error: 'That extension is already being installed.' }
  }
  installing.add(resolved.toLowerCase())
  try {
    const extension = await loadPath(resolved)
    const meta = readManifest(resolved)
    const stored = readInstalled()
    if (!stored.some((entry) => path.resolve(entry.path).toLowerCase() === resolved.toLowerCase())) {
      stored.push({ path: resolved, addedAt: Date.now() })
      writeInstalled(stored)
    }
    return {
      success: true,
      extension: {
        id: extension.id,
        name: extension.name,
        version: extension.version,
        path: extension.path,
        enabled: true,
        icon: meta.icon,
        description: meta.description,
        popup: extensionPageUrl(extension.id, meta.popup),
        optionsPage: extensionPageUrl(extension.id, meta.optionsPage),
      },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    loadErrors.set(resolved, message)
    log.error('[Extensions] Install failed:', message)
    return { success: false, error: message }
  } finally {
    installing.delete(resolved.toLowerCase())
  }
}

export function listExtensions(): InstalledExtension[] {
  const exts = extensionSession().extensions.getAllExtensions()
  const loadedByPath = new Map(
    exts.map((extension) => [path.resolve(extension.path).toLowerCase(), extension])
  )
  const result: InstalledExtension[] = []
  const seen = new Set<string>()

  for (const entry of readInstalled()) {
    const key = path.resolve(entry.path).toLowerCase()
    seen.add(key)
    const loaded = loadedByPath.get(key)
    if (loaded) {
      const meta = safeMeta(loaded.path)
      result.push({
        id: loaded.id,
        name: loaded.name,
        version: loaded.version,
        path: loaded.path,
        enabled: true,
        icon: meta?.icon,
        description: meta?.description,
        popup: extensionPageUrl(loaded.id, meta?.popup),
        optionsPage: extensionPageUrl(loaded.id, meta?.optionsPage),
      })
    } else {
      result.push({
        id: `missing:${key}`,
        name: path.basename(entry.path),
        version: '',
        path: entry.path,
        enabled: false,
        error: loadErrors.get(entry.path) || 'Extension is not loaded. Reload it to try again.',
      })
    }
  }

  // Extensions loaded by other code paths still show up, even if they were
  // not installed through Ariadne's UI.
  for (const extension of exts) {
    const key = path.resolve(extension.path).toLowerCase()
    if (seen.has(key)) continue
    const meta = safeMeta(extension.path)
    result.push({
      id: extension.id,
      name: extension.name,
      version: extension.version,
      path: extension.path,
      enabled: true,
      icon: meta?.icon,
      description: meta?.description,
      popup: extensionPageUrl(extension.id, meta?.popup),
      optionsPage: extensionPageUrl(extension.id, meta?.optionsPage),
    })
  }

  return result.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name))
}

function safeMeta(folderPath: string): ReturnType<typeof readManifest> | null {
  try {
    return readManifest(folderPath)
  } catch {
    return null
  }
}

export async function reloadExtension(
  id: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const exts = extensionSession().extensions
    const extension = exts.getExtension(id) ?? exts.getAllExtensions().find((entry) => entry.id === id)
    let folderPath = extension?.path
    if (!folderPath) {
      const match = readInstalled().find((entry) => entry.path.endsWith(id))
      folderPath = match?.path
    }
    if (!folderPath) return { success: false, error: 'Extension folder not found.' }
    if (extension) exts.removeExtension(extension.id)
    await loadPath(folderPath)
    return { success: true }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function uninstallExtension(
  id: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const exts = extensionSession().extensions
    const extension = exts.getExtension(id) ?? exts.getAllExtensions().find((entry) => entry.id === id)
    if (extension) {
      exts.removeExtension(extension.id)
      const key = path.resolve(extension.path).toLowerCase()
      writeInstalled(readInstalled().filter((entry) => path.resolve(entry.path).toLowerCase() !== key))
      loadErrors.delete(extension.path)
      return { success: true }
    }

    // Missing/broken entries use a synthetic `missing:<path>` id.
    const stored = readInstalled()
    const match = stored.find((entry) => id === `missing:${path.resolve(entry.path).toLowerCase()}`)
    if (match) {
      writeInstalled(stored.filter((entry) => entry.path !== match.path))
      loadErrors.delete(match.path)
      return { success: true }
    }
    return { success: false, error: 'Extension not found.' }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function extensionCount(): number {
  return listExtensions().filter((extension) => extension.enabled).length
}

// --- Chrome Web Store search/install ------------------------------------------

const CWS_SEARCH_API = 'https://chrome.google.com/webstore/ajax/item'
const CWS_DETAIL_API = 'https://chrome.google.com/webstore/ajax/detail'
const CWS_CRX_API = 'https://clients2.google.com/service/update2/crx'

export interface CwsSearchResult {
  id: string
  name: string
  description: string
  icon: string
  rating: number
  userCount: number
  category: string
}

export interface CwsExtensionDetail {
  id: string
  name: string
  version: string
  description: string
  detailedDescription: string
  icon: string
  images: string[]
  rating: number
  userCount: number
  category: string
  developerName: string
  website?: string
  homepage?: string
  manifestVersion: number
  size: number
  crxUrl: string
  permissions: string[]
}

async function cwsRequest<T>(url: string, body?: object): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Ariadne/0.4 (+https://github.com/ariadne-browser)',
        ...(body ? {} : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }
    return (await response.json()) as T
  } finally {
    clearTimeout(timer)
  }
}

export async function searchCws(query: string, maxResults: number = 20): Promise<CwsSearchResult[]> {
  // The Chrome Web Store does not expose a public search API.
  // Users can install extensions by ID via the "Install from Chrome Web Store" button
  // or by downloading .crx/.zip packages.
  return []
}

export async function getCwsDetail(extensionId: string): Promise<CwsExtensionDetail | null> {
  try {
    const response = await cwsRequest<any>(CWS_DETAIL_API, {
      hl: 'en-US',
      gl: 'US',
      pv: '20231016',
      mce: 'atf,pii,rtr,rlb,gtc,hcn,svp,wtd,hap,nma,dpb,utb,hbh,ebo,hqb,ifm,loe,ulm,uje,ulo,uma,ume,uml,emh,c3d,ncr,oib,cra',
      count: 1,
      options: '',
      item_ids: extensionId,
      requestId: Date.now().toString(),
    })

    const detail = response?.[0]?.[1]?.[0]
    if (!detail) return null

    return {
      id: extensionId,
      name: detail[1]?.[0] || extensionId,
      version: detail[2]?.[0] || '0.0.0',
      description: detail[3]?.[0] || '',
      detailedDescription: detail[4]?.[0] || '',
      icon: detail[5]?.[0] || '',
      images: detail[6]?.map((img: any) => img[0]) || [],
      rating: detail[7]?.[0] || 0,
      userCount: detail[8]?.[0] || 0,
      category: detail[9]?.[0] || 'uncategorized',
      developerName: detail[10]?.[0] || '',
      website: detail[11]?.[0] || undefined,
      homepage: detail[12]?.[0] || undefined,
      manifestVersion: detail[13]?.[0] || 2,
      size: detail[14]?.[0] || 0,
      crxUrl: detail[15]?.[0] || '',
      permissions: detail[16]?.map((p: any) => p[0]) || [],
    }
  } catch (error) {
    log.warn('[Extensions] CWS detail failed:', error)
    return null
  }
}

export async function downloadCwsCrx(extensionId: string): Promise<Buffer> {
  try {
    const response = await fetch(
      `${CWS_CRX_API}?response=redirect&prodversion=120.0&x=id%3D${extensionId}%26uc&nacl_arch=x86-64`,
      {
        headers: {
          'User-Agent': 'Ariadne/0.4 (+https://github.com/ariadne-browser)',
        },
        redirect: 'manual',
      }
    )
    
    // Follow redirects manually to get the actual CRX
    let crxUrl = response.headers.get('location')
    if (!crxUrl) {
      throw new Error('No CRX download URL found')
    }

    const crxResponse = await fetch(crxUrl, {
      headers: { 'User-Agent': 'Ariadne/0.4 (+https://github.com/ariadne-browser)' },
    })
    
    if (!crxResponse.ok) {
      throw new Error(`CRX download failed: ${crxResponse.status}`)
    }
    
    return Buffer.from(await crxResponse.arrayBuffer())
  } catch (error) {
    log.error('[Extensions] CRX download failed:', error)
    throw error
  }
}

export async function installFromCws(
  extensionId: string
): Promise<{ success: boolean; extension?: InstalledExtension; error?: string }> {
  try {
    const detail = await getCwsDetail(extensionId)
    if (!detail) {
      return { success: false, error: 'Could not fetch extension details from Chrome Web Store.' }
    }

    log.log(`[Extensions] Downloading ${detail.name} (${extensionId}) from CWS...`)
    const crxBuffer = await downloadCwsCrx(extensionId)
    
    const tempRoot = fs.mkdtempSync(path.join(app.getPath('temp'), 'ariadne-cws-'))
    const crxPath = path.join(tempRoot, `${extensionId}.crx`)
    fs.writeFileSync(crxPath, crxBuffer)

    const result = await installExtensionPackage(crxPath)
    
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true })
    } catch {
      /* best effort */
    }

    return result
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
