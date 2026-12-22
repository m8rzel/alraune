// Own URL scheme for read links: alraune://link/<https|http>/<server>[/path]/l/<id>#<key>
// The web view (server/web/link.js) builds "Open in Alraune" from it. The app never adopts anything by itself:
// it opens "Shared with me" with the address pre-filled; it is only adopted after a click on "Adopt".
// As on the web, the key stays in the fragment (#…). Anything that does not yield a valid http(s) link address is discarded.
// The scheme is only registered in the package (electron-builder `protocols` → CFBundleURLTypes), never at runtime.
import { parseLinkUrl } from './sync/link-import'

export const APP_LINK_SCHEME = 'alraune'
const PREFIX = `${APP_LINK_SCHEME}://link/`
/** A link address never needs more; longer input is not even parsed */
const MAX_LENGTH = 2048

/**
 * alraune://link/https/example.org/l/<id>#<key> → https://example.org/l/<id>#<key>; null for everything else
 * (foreign scheme, other command, credentials in the address, query, missing key, …).
 */
export function parseAppLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return null
  const s = raw.trim()
  if (!s.toLowerCase().startsWith(PREFIX)) return null
  const rest = s.slice(PREFIX.length)
  const m = /^(https|http)\/([^/?#]+)(\/[^?#]*)(#[^#]*)$/.exec(rest)
  if (!m) return null
  const [, scheme, host, path, hash] = m
  // Host only as name[:port] or [IPv6][:port] – no "user@", no whitespace or control characters
  if (!/^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(host)) return null
  const candidate = `${scheme}://${host}${path}${hash}`
  try {
    const parsed = parseLinkUrl(candidate)
    const u = new URL(candidate)
    // After parsing, the same address must come out (no reinterpretation by the URL parser)
    if (u.host.toLowerCase() !== host.toLowerCase() || u.search) return null
    return `${parsed.origin}/l/${parsed.id}#${parsed.key}`
  } catch {
    return null
  }
}

/** Counterpart for tests and the web view: https://…/l/<id>#<key> → alraune://link/https/… */
export function toAppLink(httpUrl: string): string {
  const u = new URL(httpUrl)
  return `${PREFIX}${u.protocol.replace(':', '')}/${u.host}${u.pathname}${u.hash}`
}

/** alraune://open – only bring the app to the front (popup of the Chrome extension, "Open Alraune"). Carries no data. */
export const OPEN_APP_LINK = `${APP_LINK_SCHEME}://open`
export function isOpenAppLink(raw: unknown): boolean {
  return typeof raw === 'string' && /^alraune:\/\/open\/?$/i.test(raw.trim())
}

/** First alraune:// address from a command line (Windows/Linux: second instance or start via the scheme); alraune://open as OPEN_APP_LINK */
export function appLinkFromArgv(argv: readonly string[]): string | null {
  for (const a of argv) {
    if (typeof a === 'string' && a.toLowerCase().startsWith(`${APP_LINK_SCHEME}:`)) return isOpenAppLink(a) ? OPEN_APP_LINK : parseAppLink(a)
  }
  return null
}

/**
 * Pending address until the UI picks it up (cold start via the scheme: window still loading). Only the newest counts.
 * The UI picks it up with share.takeIncomingLink after `notify` (UiEvent link.incoming) has woken it.
 */
let pending: string | null = null

export function receiveAppLink(raw: unknown, notify: () => void): boolean {
  const url = parseAppLink(raw)
  if (!url) {
    console.warn('[app-link] address discarded (not a valid link address)')
    return false
  }
  pending = url
  notify()
  return true
}

export function takeIncomingLink(): string | null {
  const url = pending
  pending = null
  return url
}
