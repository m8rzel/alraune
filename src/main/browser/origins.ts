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

export type AccessState = 'allow' | 'deny' | 'ask'

export interface GrantStore {
  hasGrant(projectId: string, site: string): boolean
  addGrant(projectId: string, site: string, createdBy: string | null): void
}

/**
 * Permissions: persistent per project (GrantStore) and temporary per browser window
 * ("allow once" applies until the window is closed; "deny" likewise – no flood of cards).
 */
export class SiteAccess {
  private session = new Map<string, Map<string, 'allow' | 'deny'>>()

  constructor(private store: GrantStore) {}

  check(projectId: string, windowKey: string, site: string): AccessState {
    const s = this.session.get(windowKey)?.get(site)
    if (s) return s
    return this.store.hasGrant(projectId, site) ? 'allow' : 'ask'
  }

  isAllowed(projectId: string, windowKey: string, site: string): boolean {
    return this.check(projectId, windowKey, site) === 'allow'
  }

  allowOnce(windowKey: string, site: string): void {
    this.sessionMap(windowKey).set(site, 'allow')
  }

  denyForSession(windowKey: string, site: string): void {
    this.sessionMap(windowKey).set(site, 'deny')
  }

  allowAlways(projectId: string, windowKey: string, site: string, createdBy: string | null): void {
    this.store.addGrant(projectId, site, createdBy)
    this.sessionMap(windowKey).set(site, 'allow')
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

/** Answer options of the website card (English source texts); order = option IDs o1..o3 of openDecision. */
export const SITE_OPTIONS = ['Allow once', 'Always allow for this project', 'Deny'] as const
export type SiteChoice = 'once' | 'always' | 'deny'

/** Options of the site card in the app language (call when the card is built, not at module level). */
export function siteOptions(): string[] {
  return SITE_OPTIONS.map((o) => t(o))
}

/** Translates the answer (option ID o1..o3 or free text) into a choice. Free text counts as a denial. */
export function siteChoiceFromAnswer(answer: string): SiteChoice {
  const a = answer.trim()
  if (a === 'o1' || a === SITE_OPTIONS[0] || a === t(SITE_OPTIONS[0])) return 'once'
  if (a === 'o2' || a === SITE_OPTIONS[1] || a === t(SITE_OPTIONS[1])) return 'always'
  return 'deny'
}
