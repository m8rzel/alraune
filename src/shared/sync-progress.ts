// Anzeige des Abgleich-Fortschritts (Seitenleiste am Projekt, Sync-Status): Läufe zusammenfassen und in Klartext fassen.
// Gemeldet werden nur Läufe über der Schwelle (src/main/sync/progress.ts) – hier wird nichts mehr gefiltert.
import type { SyncProgress } from './api/sync'

/** Zahl mit schmalem Leerzeichen als Tausender-Trenner („1 200“), wie in Texten der App */
export function countText(n: number): string {
  return Math.max(0, Math.round(n))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f')
}

export interface ProgressSummary {
  direction: 'up' | 'down' | 'both'
  done: number
  /** null: mindestens ein Lauf ohne bekannte Gesamtzahl */
  total: number | null
  /** 0…1; null: unbestimmt */
  fraction: number | null
}

/** Läufe zusammenfassen (alle bzw. nur die eines Projekts); null: nichts läuft */
export function summarize(items: readonly SyncProgress[], projectId?: string): ProgressSummary | null {
  const list = projectId === undefined ? items : items.filter((i) => i.projectId === projectId)
  if (!list.length) return null
  let done = 0
  let total: number | null = 0
  for (const i of list) {
    done += i.done
    total = total === null || i.total === null ? null : total + i.total
  }
  const ups = list.some((i) => i.direction === 'up')
  const downs = list.some((i) => i.direction === 'down')
  const direction = ups && downs ? 'both' : ups ? 'up' : 'down'
  return { direction, done, total, fraction: total ? Math.min(1, done / total) : null }
}

/** „Wird abgeglichen – 1 200 von 3 000 Einträgen“ */
export function progressText(s: ProgressSummary): string {
  const verb = s.direction === 'up' ? 'Wird hochgeladen' : 'Wird abgeglichen'
  if (s.total !== null) return `${verb} – ${countText(s.done)} von ${countText(s.total)} ${s.total === 1 ? 'Eintrag' : 'Einträgen'}`
  return `${verb} – ${countText(s.done)} ${s.done === 1 ? 'Eintrag' : 'Einträge'} übernommen`
}
