import { nativeImage, session } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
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

function readManifest(folderPath: string): { name: string; version: string; icon?: string } {
  const manifestPath = path.join(folderPath, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    throw new Error('That folder does not contain a manifest.json file.')
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    name?: string
    version?: string
    icons?: Record<string, string>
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
  }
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
        icon: readManifest(resolved).icon,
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
      result.push({
        id: loaded.id,
        name: loaded.name,
        version: loaded.version,
        path: loaded.path,
        enabled: true,
        icon: safeIcon(loaded.path),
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
    result.push({
      id: extension.id,
      name: extension.name,
      version: extension.version,
      path: extension.path,
      enabled: true,
      icon: safeIcon(extension.path),
    })
  }

  return result.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name))
}

function safeIcon(folderPath: string): string | undefined {
  try {
    return readManifest(folderPath).icon
  } catch {
    return undefined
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
