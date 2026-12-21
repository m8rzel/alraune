// Website-Rechte für den eingebauten Browser: Adressen prüfen, Website-Schlüssel bilden, Erlaubnisse nachsehen.
// Ohne Electron, testbar.
import { t } from '@shared/i18n'

export class BrowserToolError extends Error {}

export interface BrowserTarget {
  /** Normalisierte, ladbare Adresse. */
  url: string
  /** Website-Schlüssel für die Rechte, z. B. "example.com" oder "localhost:5173". */
  site: string
}

/**
 * Website-Schlüssel: Hostname klein, ohne führendes "www.", mit Port nur wenn nicht Standard.
 * http und https derselben Website teilen sich die Erlaubnis, damit die übliche Weiterleitung
 * http → https bzw. example.com → www.example.com keine zweite Karte auslöst.
 */
export function siteKey(url: URL): string {
  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  return url.port ? `${host}:${url.port}` : host
}

/** Prüft und normalisiert eine Adresse. Nur http(s); "example.com" wird zu https://example.com/. */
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

/** Website-Schlüssel einer beliebigen Adresse oder null (about:blank, data:, …). */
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
 * Erlaubnisse: dauerhaft je Projekt (GrantStore) und vorübergehend je Browser-Fenster
 * ("einmal erlauben" gilt, bis das Fenster geschlossen wird; "ablehnen" ebenso – keine Kartenflut).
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

  /** Fenster zu: vorübergehende Erlaubnisse und Ablehnungen verfallen. */
  endSession(windowKey: string): void {
    this.session.delete(windowKey)
  }

  private sessionMap(windowKey: string): Map<string, 'allow' | 'deny'> {
    let m = this.session.get(windowKey)
    if (!m) this.session.set(windowKey, (m = new Map()))
    return m
  }
}

/** Antwortmöglichkeiten der Website-Karte (englische Quelltexte); Reihenfolge = Options-IDs o1..o3 von openDecision. */
export const SITE_OPTIONS = ['Allow once', 'Always allow for this project', 'Deny'] as const
export type SiteChoice = 'once' | 'always' | 'deny'

/** Options of the site card in the app language (call when the card is built, not at module level). */
export function siteOptions(): string[] {
  return SITE_OPTIONS.map((o) => t(o))
}

/** Übersetzt die Antwort (Options-ID o1..o3 oder Freitext) in eine Wahl. Freitext gilt als Ablehnung. */
export function siteChoiceFromAnswer(answer: string): SiteChoice {
  const a = answer.trim()
  if (a === 'o1' || a === SITE_OPTIONS[0] || a === t(SITE_OPTIONS[0])) return 'once'
  if (a === 'o2' || a === SITE_OPTIONS[1] || a === t(SITE_OPTIONS[1])) return 'always'
  return 'deny'
}
