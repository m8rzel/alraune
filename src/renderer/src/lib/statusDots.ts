// Status dots of the sidebar, like in Claude: gray and pulsing = working, blue = something new you have not opened yet,
// amber = needs you. Blue goes away as soon as the project or chat has been open in the focused window.
// The rules for projects are shared with the phone app (shared/sidebar-order.ts).
import type { Thread } from '@shared/types'
import type { DotKind } from '@shared/sidebar-order'

export { isNewSince, isWorking, latestUnread, projectDot, summarizeThreads, type DotKind, type ProjectActivity } from '@shared/sidebar-order'

/** One dot per chat row (chats without a project). */
export function chatDot(th: Pick<Thread, 'status' | 'unread' | 'lockedByDevice'>): DotKind {
  if (th.status === 'needs_you') return 'needs_you'
  if (th.status === 'running' || th.status === 'queued') return 'running'
  if (th.lockedByDevice) return 'elsewhere'
  return th.unread ? 'unread' : null
}
