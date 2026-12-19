// Kleines Teilen-Symbol an Projektzeilen (Seitenleiste, Projektliste, „Letzte Elemente“): welche Art Freigabe und der
// Tooltip-Text dazu. Die Daten baut der Hauptprozess (src/main/sync/share-badges.ts), hier steht nur die Textbildung.
import type { ShareBadge } from './api/share'

/** Wie viele Namen der Tooltip ausschreibt, bevor „und N weiteren“ folgt */
const SHOWN = 2

/** Anzeigename einer Person: E-Mail-Adresse wie sie ist, leere Einträge fallen weg */
function clean(names: readonly string[]): string[] {
  return names.map((n) => n.trim()).filter(Boolean)
}

/** „Bert“, „Bert und Carol“, „Bert, Carol und 2 weiteren“ (total = alle Personen, auch die ohne Namen) */
export function nameList(names: readonly string[], total = names.length): string {
  const list = clean(names)
  const all = Math.max(total, list.length)
  if (!list.length) return all === 1 ? 'einer Person' : `${all} Personen`
  const shown = list.slice(0, all > SHOWN + 1 ? SHOWN : SHOWN + 1)
  const rest = all - shown.length
  if (rest > 0) return `${shown.join(', ')} und ${rest} ${rest === 1 ? 'weiteren Person' : 'weiteren'}`
  if (shown.length === 1) return shown[0]
  return `${shown.slice(0, -1).join(', ')} und ${shown.at(-1)}`
}

/** Tooltip des Teilen-Symbols */
export function shareBadgeText(b: ShareBadge): string {
  if (b.kind === 'org') {
    const where = b.orgName ? `Organisation „${b.orgName}“` : 'Organisation'
    return b.total > 0 ? `${where} · ${b.total === 1 ? '1 Mitglied' : `${b.total} Mitglieder`}` : where
  }
  if (b.kind === 'from') {
    const by = b.from?.trim() ? `Geteilt von ${b.from.trim()}` : 'Mit dir geteilt'
    return b.total > 0 ? `${by} · auch mit ${nameList(b.names, b.total)}` : by
  }
  return `Geteilt mit ${nameList(b.names, b.total)}`
}
