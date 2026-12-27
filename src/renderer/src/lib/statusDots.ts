// Status dots of the sidebar, like in Claude: gray and pulsing = working, blue = something new you have not opened yet,
// amber = needs you. Blue goes away as soon as the project or chat has been open in the focused window.
import type { Project, Thread } from '@shared/types'

export interface ProjectActivity {
  running: number
  needsYou: number
  /** Time of the latest unread thread; null = everything read */
  unreadAt: string | null
  coordinatorBusy: boolean
}

export type DotKind = 'needs_you' | 'running' | 'elsewhere' | 'unread' | null

/** Time of the latest unread thread (its last activity, not changed by reading). */
export function latestUnread(threads: Pick<Thread, 'unread' | 'updatedAt'>[]): string | null {
  return threads.reduce<string | null>((max, th) => (th.unread && (!max || th.updatedAt > max) ? th.updatedAt : max), null)
}

export function summarizeThreads(threads: Pick<Thread, 'status' | 'unread' | 'updatedAt'>[], coordinatorBusy: boolean): ProjectActivity {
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
export function projectDot(p: Pick<Project, 'lockedByDevice'>, a: ProjectActivity, unread: boolean): DotKind {
  if (a.needsYou) return 'needs_you'
  if (isWorking(a)) return 'running'
  if (p.lockedByDevice) return 'elsewhere'
  return unread ? 'unread' : null
}

/** One dot per chat row (chats without a project). */
export function chatDot(th: Pick<Thread, 'status' | 'unread' | 'lockedByDevice'>): DotKind {
  if (th.status === 'needs_you') return 'needs_you'
  if (th.status === 'running' || th.status === 'queued') return 'running'
  if (th.lockedByDevice) return 'elsewhere'
  return th.unread ? 'unread' : null
}
