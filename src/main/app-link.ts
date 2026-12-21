// Eigenes URL-Schema für Lese-Links: alraune://link/<https|http>/<server>[/pfad]/l/<id>#<schlüssel>
// Die Web-Ansicht (server/web/link.js) baut daraus „In Alraune öffnen“. Die App übernimmt dabei nie selbst:
// Sie öffnet „Mit mir geteilt“ mit vorausgefüllter Adresse, übernommen wird erst nach Klick auf „Übernehmen“.
// Der Schlüssel bleibt wie im Web im Fragment (#…). Alles, was keine gültige http(s)-Link-Adresse ergibt, wird verworfen.
// Registriert wird das Schema nur im Paket (electron-builder `protocols` → CFBundleURLTypes), nie zur Laufzeit.
import { parseLinkUrl } from './sync/link-import'

export const APP_LINK_SCHEME = 'alraune'
const PREFIX = `${APP_LINK_SCHEME}://link/`
/** Mehr braucht eine Link-Adresse nie; längere Eingaben werden gar nicht erst zerlegt */
const MAX_LENGTH = 2048

/**
 * alraune://link/https/example.org/l/<id>#<key> → https://example.org/l/<id>#<key>; null bei allem anderen
 * (fremdes Schema, anderer Befehl, Zugangsdaten in der Adresse, Query, fehlender Schlüssel, …).
 */
export function parseAppLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return null
  const s = raw.trim()
  if (!s.toLowerCase().startsWith(PREFIX)) return null
  const rest = s.slice(PREFIX.length)
  const m = /^(https|http)\/([^/?#]+)(\/[^?#]*)(#[^#]*)$/.exec(rest)
  if (!m) return null
  const [, scheme, host, path, hash] = m
  // Host nur als Name[:Port] bzw. [IPv6][:Port] – kein „user@“, keine Leer- oder Steuerzeichen
  if (!/^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(host)) return null
  const candidate = `${scheme}://${host}${path}${hash}`
  try {
    const parsed = parseLinkUrl(candidate)
    const u = new URL(candidate)
    // Nach dem Zerlegen muss dieselbe Adresse herauskommen (keine Umdeutung durch den URL-Parser)
    if (u.host.toLowerCase() !== host.toLowerCase() || u.search) return null
    return `${parsed.origin}/l/${parsed.id}#${parsed.key}`
  } catch {
    return null
  }
}

/** Gegenstück für Tests und die Web-Ansicht: https://…/l/<id>#<key> → alraune://link/https/… */
export function toAppLink(httpUrl: string): string {
  const u = new URL(httpUrl)
  return `${PREFIX}${u.protocol.replace(':', '')}/${u.host}${u.pathname}${u.hash}`
}

/** alraune://open – nur die App nach vorn holen (Popup der Chrome-Erweiterung, „Alraune öffnen“). Trägt keine Daten. */
export const OPEN_APP_LINK = `${APP_LINK_SCHEME}://open`
export function isOpenAppLink(raw: unknown): boolean {
  return typeof raw === 'string' && /^alraune:\/\/open\/?$/i.test(raw.trim())
}

/** Erste alraune://-Adresse aus einer Befehlszeile (Windows/Linux: zweite Instanz bzw. Start über das Schema); alraune://open als OPEN_APP_LINK */
export function appLinkFromArgv(argv: readonly string[]): string | null {
  for (const a of argv) {
    if (typeof a === 'string' && a.toLowerCase().startsWith(`${APP_LINK_SCHEME}:`)) return isOpenAppLink(a) ? OPEN_APP_LINK : parseAppLink(a)
  }
  return null
}

/**
 * Wartende Adresse bis die Oberfläche sie abholt (Kaltstart über das Schema: Fenster lädt noch). Nur die jüngste zählt.
 * Die Oberfläche holt sie mit share.takeIncomingLink ab, nachdem `notify` (UiEvent link.incoming) sie geweckt hat.
 */
let pending: string | null = null

export function receiveAppLink(raw: unknown, notify: () => void): boolean {
  const url = parseAppLink(raw)
  if (!url) {
    console.warn('[app-link] Adresse verworfen (keine gültige Link-Adresse)')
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
