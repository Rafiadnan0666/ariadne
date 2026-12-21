import { app } from 'electron'

/**
 * Chromium builds on Electron normally advertise `Electron/x` and the app
 * product name. Many sign-in providers (Google Identity Services, OAuth
 * consent screens, bank SSO portals) reject or degrade those clients, which
 * leaves popups stuck on a blank page. Every browser surface — tabs, popups,
 * hidden extractors and auxiliary windows — should present the same clean
 * Chrome-compatible UA.
 */
const EMBEDDED_TOKEN = /\s(?:Electron|Ariadne Browser|ariadne-browser)\/[^\s]+/gi

function defaultChromeUserAgent(): string {
  const platform =
    process.platform === 'darwin'
      ? 'Macintosh; Intel Mac OS X 10_15_7'
      : process.platform === 'win32'
        ? 'Windows NT 10.0; Win64; x64'
        : 'X11; Linux x86_64'
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36`
}

/** Strip Electron/app tokens from a user agent string. Pure and testable. */
export function cleanUserAgent(raw: string): string {
  let value = String(raw || '').replace(EMBEDDED_TOKEN, '').replace(/\s{2,}/g, ' ').trim()
  if (!value) return defaultChromeUserAgent()
  if (!/\bChrome\/\d+/i.test(value)) {
    value = value.replace(/\sSafari\/[\d.]+$/i, '').trim()
    value = `${value} Chrome/146.0.0.0 Safari/537.36`.trim()
  }
  return value
}

/** Clean UA shared by every session, WebContents, popup and hidden window. */
export function getBrowserUserAgent(): string {
  try {
    const fallback = typeof app?.userAgentFallback === 'string' ? app.userAgentFallback : ''
    if (fallback) return cleanUserAgent(fallback)
  } catch {
    // Electron may be unavailable in unit tests.
  }
  return defaultChromeUserAgent()
}
