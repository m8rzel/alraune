// Display of sync progress (sidebar at the project, sync status): combine runs and put them into plain text.
// Only runs above the threshold are reported (src/main/sync/progress.ts) – nothing is filtered here anymore.
import type { SyncProgress } from './api/sync'
import { getLocale, t, tn } from './i18n'

/** Number with a thin space as thousands separator ("1 200"), as in the app's texts */
export function countText(n: number): string {
  return Math.max(0, Math.round(n))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, getLocale() === 'de' ? '\u202f' : ',')
}

export interface ProgressSummary {
  direction: 'up' | 'down' | 'both'
  done: number
  /** null: at least one run without a known total */
  total: number | null
  /** 0…1; null: indeterminate */
  fraction: number | null
}

/** Combine runs (all, or only those of one project); null: nothing is running */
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

/** "Syncing – 1 200 of 3 000 items" */
export function progressText(s: ProgressSummary): string {
  const up = s.direction === 'up'
  if (s.total !== null) {
    const vars = { done: countText(s.done), total: countText(s.total) }
    return up
      ? tn(s.total, 'Uploading – {done} of {total} item', 'Uploading – {done} of {total} items', vars)
      : tn(s.total, 'Syncing – {done} of {total} item', 'Syncing – {done} of {total} items', vars)
  }
  const vars = { done: countText(s.done) }
  return up ? tn(s.done, 'Uploading – {done} item received', 'Uploading – {done} items received', vars) : tn(s.done, 'Syncing – {done} item received', 'Syncing – {done} items received', vars)
}
