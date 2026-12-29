// Order and status rules of the sidebar, the projects page and the thread list: one source for the desktop and the phone app.
// mobile/src/lib/sidebarOrder.ts is an exact copy of this file (Metro does not resolve paths outside mobile/);
// tests/mobile-sidebar.test.ts fails if they differ. So: no imports here, only plain values.

export type SortStatus = 'queued' | 'running' | 'needs_you' | 'review' | 'reminder' | 'done' | 'failed' | 'stopped'
export type ProjectSort = 'updated' | 'created' | 'alpha'

/** Rows of the groups in the sidebar; the rest is behind "Show all" and "All projects". */
export const CHAT_ROWS = 10
export const RECENT_ROWS = 12

/** Letters in the project icon, without an own image and without a symbol. */
export function initials(name: string): string {
  // only letters and digits count – "Customer Portal (Copy)" becomes "CP", not "C("
  const parts = name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

/** Pinned projects in the order the user dragged them into; those never moved come after that, by name. */
export function sortPinned<T extends { id: string; name?: string; pinned: boolean; archived: boolean }>(projects: T[], order: readonly string[]): T[] {
  const rank = (id: string) => {
    const i = order.indexOf(id)
    return i === -1 ? Number.MAX_SAFE_INTEGER : i
  }
  return projects.filter((p) => p.pinned && !p.archived).sort((a, b) => rank(a.id) - rank(b.id) || (a.name ?? '').localeCompare(b.name ?? ''))
}

/** Last activity first. */
export const newestFirst = (a: { updatedAt: string }, b: { updatedAt: string }): number => b.updatedAt.localeCompare(a.updatedAt)

/** The projects page: pinned ones are not at the top there, only the chosen sorting counts. */
export function sortProjects<T extends { name: string; updatedAt: string; createdAt?: string }>(projects: T[], sort: ProjectSort, locale?: string): T[] {
  return [...projects].sort((a, b) => (sort === 'alpha' ? a.name.localeCompare(b.name, locale) : sort === 'created' ? (b.createdAt ?? '').localeCompare(a.createdAt ?? '') : newestFirst(a, b)))
}

/** "Recent items": projects by last activity and artifacts by first opening, in one list. */
export function mixRecents<P extends { id: string; at: string }, A extends { key: string; at: string }>(
  projects: P[],
  artifacts: A[],
  limit: number
): ({ kind: 'project'; item: P } | { kind: 'artifact'; item: A })[] {
  const all = [...projects.map((p) => ({ kind: 'project' as const, item: p, at: p.at })), ...artifacts.map((a) => ({ kind: 'artifact' as const, item: a, at: a.at }))]
  all.sort((a, b) => b.at.localeCompare(a.at))
  return all.slice(0, limit).map(({ kind, item }) => ({ kind, item }) as { kind: 'project'; item: P } | { kind: 'artifact'; item: A })
}

/** Entries in `held` keep the order they had in `shown` among themselves; everything else stays where `wanted` puts it. */
export function keepHeldOrder(wanted: string[], shown: string[], held: ReadonlySet<string>): string[] {
  const present = new Set(wanted)
  const queue = shown.filter((k) => held.has(k) && present.has(k))
  const fixed = new Set(queue)
  let i = 0
  return wanted.map((k) => (fixed.has(k) ? queue[i++] : k))
}

// ---------- Groups of a project's threads ----------

export type StatusGroup = 'needs' | 'running' | 'review' | 'reminder' | 'done'
export const GROUP_ORDER: StatusGroup[] = ['needs', 'running', 'review', 'reminder', 'done']
export const STATUS_GROUP: Record<SortStatus, StatusGroup> = {
  needs_you: 'needs',
  failed: 'needs',
  queued: 'running',
  running: 'running',
  stopped: 'running',
  review: 'review',
  reminder: 'reminder',
  done: 'done'
}

// ---------- Status dots ----------

export interface ProjectActivity {
  running: number
  needsYou: number
  /** Time of the latest unread thread; null = everything read */
  unreadAt: string | null
  coordinatorBusy: boolean
}

export type DotKind = 'needs_you' | 'running' | 'elsewhere' | 'unread' | null

/** Time of the latest unread thread (its last activity, not changed by reading). */
export function latestUnread(threads: { unread: boolean; updatedAt: string }[]): string | null {
  return threads.reduce<string | null>((max, th) => (th.unread && (!max || th.updatedAt > max) ? th.updatedAt : max), null)
}

export function summarizeThreads(threads: { status: SortStatus; unread: boolean; updatedAt: string }[], coordinatorBusy: boolean): ProjectActivity {
  return {
    running: threads.filter((th) => th.status === 'running' || th.status === 'queued').length,
    needsYou: threads.filter((th) => th.status === 'needs_you').length,
    unreadAt: latestUnread(threads),
    coordinatorBusy
  }
}

/** Is there something unread that came in after the project was last open? */
export function isNewSince(unreadAt: string | null, seenAt: string | undefined): boolean {
  return !!unreadAt && (!seenAt || unreadAt > seenAt)
}

/** Is something running in the project (threads or the coordinator)? */
export function isWorking(a: ProjectActivity): boolean {
  return a.running > 0 || a.coordinatorBusy
}

/** One dot per project row. Working comes before unread: blue means finished. */
export function projectDot(p: { lockedByDevice: string | null }, a: ProjectActivity, unread: boolean): DotKind {
  if (a.needsYou) return 'needs_you'
  if (isWorking(a)) return 'running'
  if (p.lockedByDevice) return 'elsewhere'
  return unread ? 'unread' : null
}
