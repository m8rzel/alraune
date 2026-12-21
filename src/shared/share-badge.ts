// Kleines Teilen-Symbol an Projektzeilen (Seitenleiste, Projektliste, „Letzte Elemente“): welche Art Freigabe und der
// Tooltip-Text dazu. Die Daten baut der Hauptprozess (src/main/sync/share-badges.ts), hier steht nur die Textbildung.
import type { ShareBadge } from './api/share'
import { t, tn } from './i18n'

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
  if (!list.length) return tn(all, 'one person', '{count} people')
  const shown = list.slice(0, all > SHOWN + 1 ? SHOWN : SHOWN + 1)
  const rest = all - shown.length
  if (rest > 0) return tn(rest, '{names} and {count} other person', '{names} and {count} others', { names: shown.join(', ') })
  if (shown.length === 1) return shown[0]
  return t('{names} and {last}', { names: shown.slice(0, -1).join(', '), last: shown.at(-1) })
}

/** Tooltip des Teilen-Symbols */
export function shareBadgeText(b: ShareBadge): string {
  if (b.kind === 'org') {
    const where = b.orgName ? t('Organization “{name}”', { name: b.orgName }) : t('Organization')
    return b.total > 0 ? `${where} · ${tn(b.total, '{count} member', '{count} members')}` : where
  }
  if (b.kind === 'from') {
    const by = b.from?.trim() ? t('Shared by {name}', { name: b.from.trim() }) : t('Shared with you')
    return b.total > 0 ? `${by} · ${t('also with {names}', { names: nameList(b.names, b.total) })}` : by
  }
  return t('Shared with {names}', { names: nameList(b.names, b.total) })
}
