// Website permissions for the built-in browser: check addresses, build website keys, look up permissions.
// Without Electron, testable.
import { t } from '@shared/i18n'

export class BrowserToolError extends Error {}

export interface BrowserTarget {
  /** Normalisierte, ladbare Adresse. */
  url: string
  /** Website key for permissions, e.g. "example.com" or "localhost:5173". */
  site: string
}

/**
 * Website key: hostname lowercase, without a leading "www.", with port only if non-default.
 * http and https of the same website share the permission, so that the usual redirect
 * http → https or example.com → www.example.com doesn't trigger a second card.
 */
export function siteKey(url: URL): string {
  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  return url.port ? `${host}:${url.port}` : host
}

/** Checks and normalizes an address. Only http(s); "example.com" becomes https://example.com/. */
export function parseTarget(raw: string): BrowserTarget {
  const input = String(raw ?? '').trim()
  if (!input) throw new BrowserToolError('No address given.')
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(input) && !/^[^/:]+:\d+(\/|$)/.test(input) ? input : `https://${input}`
  let url: URL
  try {
    url = new URL(withScheme)
  } catch {
    throw new BrowserToolError(`"${input}" is not a valid address.`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new BrowserToolError(`Only http and https addresses are allowed, not "${url.protocol}".`)
  if (!url.hostname) throw new BrowserToolError(`"${input}" has no host.`)
  if (url.username || url.password) throw new BrowserToolError('Addresses with credentials (user:pass@…) are not allowed.')
  return { url: url.toString(), site: siteKey(url) }
}

/** Website key of any address, or null (about:blank, data:, …). */
export function siteOf(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' || u.protocol === 'https:' ? siteKey(u) : null
  } catch {
    return null
  }
}

/**
 * Local addresses of this machine (localhost, *.localhost, 127.x, ::1): no network access to the outside, therefore
 * allowed even with "Network: deny" (own dev server). What a local page loads itself (images, scripts, fetch,
 * XHR, WebSocket, subframes) is checked with "deny" by isOfflineRequestAllowed via session.webRequest (window.ts);
 * WebRTC (STUN/TURN) is blocked there by the "disable_non_proxied_udp" policy.
 * Known limit: DNS prefetching (dns-prefetch) and preconnect bypass webRequest – a page can thus
 * have names resolved or open connections (without loading content); so DNS queries as a channel to the
 * outside are not ruled out.
 */
export function isLocalSite(site: string): boolean {
  const host = (site.startsWith('[') ? site.slice(1, site.indexOf(']')) : site.replace(/:\d+$/, '')).toLowerCase()
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

export type AccessState = 'allow' | 'deny' | 'ask'

export interface GrantStore {
  hasGrant(projectId: string, site: string): boolean
  addGrant(projectId: string, site: string, createdBy: string | null): void
  /** All websites allowed in this project (setting or level)? */
  allowsAll(projectId: string): boolean
  /** Websites the user denied, per window key (thread); outlives the window and a restart. */
  isDenied(windowKey: string, site: string): boolean
  setDenied(windowKey: string, site: string, denied: boolean): void
}

/**
 * Permissions: persistent per project (GrantStore) and temporary per browser window
 * ("allow once" applies until the window is closed; "deny" likewise – no flood of cards).
 * "All websites allowed" never covers a website the user denied in this thread: it stays denied in that window and is
 * asked about again afterwards, so an agent cannot get around a denial by closing the window.
 */
export class SiteAccess {
  private session = new Map<string, Map<string, 'allow' | 'deny'>>()

  constructor(private store: GrantStore) {}

  check(projectId: string, windowKey: string, site: string): AccessState {
    const s = this.session.get(windowKey)?.get(site)
    if (s) return s
    if (this.store.hasGrant(projectId, site)) return 'allow'
    return !this.wasDenied(windowKey, site) && this.store.allowsAll(projectId) ? 'allow' : 'ask'
  }

  wasDenied(windowKey: string, site: string): boolean {
    return this.store.isDenied(windowKey, site)
  }

  isAllowed(projectId: string, windowKey: string, site: string): boolean {
    return this.check(projectId, windowKey, site) === 'allow'
  }

  allowOnce(windowKey: string, site: string): void {
    this.store.setDenied(windowKey, site, false)
    this.sessionMap(windowKey).set(site, 'allow')
  }

  denyForSession(windowKey: string, site: string): void {
    this.sessionMap(windowKey).set(site, 'deny')
    this.store.setDenied(windowKey, site, true)
  }

  allowAlways(projectId: string, windowKey: string, site: string, createdBy: string | null): void {
    this.store.addGrant(projectId, site, createdBy)
    this.allowOnce(windowKey, site)
  }

  /** Window closed: temporary permissions and denials expire. */
  endSession(windowKey: string): void {
    this.session.delete(windowKey)
  }

  private sessionMap(windowKey: string): Map<string, 'allow' | 'deny'> {
    let m = this.session.get(windowKey)
    if (!m) this.session.set(windowKey, (m = new Map()))
    return m
  }
}

/** Answer options of the website card (English source texts); order = option IDs o1..o4 of openDecision. Deny stays last (permission-card.ts). */
export const SITE_OPTIONS = ['Allow once', 'Always allow for this project', 'Always allow all websites', 'Deny'] as const
export type SiteChoice = 'once' | 'always' | 'all' | 'deny'

/** Options of the site card in the app language (call when the card is built, not at module level). */
export function siteOptions(): { label: string; description?: string }[] {
  return SITE_OPTIONS.map((o) => ({
    label: t(o),
    ...(o === SITE_OPTIONS[2] ? { description: t('Opening and viewing, not forms. For all projects without their own choice, can be changed under Settings → Permissions.') } : {})
  }))
}

/** Translates the answer (option ID o1..o4 or free text) into a choice. Free text counts as a denial. */
export function siteChoiceFromAnswer(answer: string): SiteChoice {
  const a = answer.trim()
  if (a === 'o1' || a === SITE_OPTIONS[0] || a === t(SITE_OPTIONS[0])) return 'once'
  if (a === 'o2' || a === SITE_OPTIONS[1] || a === t(SITE_OPTIONS[1])) return 'always'
  if (a === 'o3' || a === SITE_OPTIONS[2] || a === t(SITE_OPTIONS[2])) return 'all'
  return 'deny'
}
