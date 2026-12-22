// Done notice of a thread in the project chat: does it ask whether the changes should be applied?
import type { ThreadDiff } from './api/review'
import type { Message, ThreadStatus } from './types'

const threadIdOf = (m: Message): string | null =>
  m.role === 'thread' && m.kind === 'text' && m.threadId === null && typeof m.meta.threadId === 'string' && m.meta.threadId ? m.meta.threadId : null

/** Per thread the most recent done/error notice (message IDs); only it may ask. */
export function latestThreadNotices(messages: Message[]): Set<string> {
  const byThread = new Map<string, string>()
  for (const m of messages) {
    const tid = threadIdOf(m)
    if (tid) byThread.set(tid, m.id)
  }
  return new Set(byThread.values())
}

/**
 * 'ask' = there are open changes, 'settled' = applied, discarded or open as a pull request since this notice,
 * null = nothing to ask. A result from before the notice does not count: the thread kept working afterwards.
 */
export function threadResultState(status: ThreadStatus | undefined, d: Pick<ThreadDiff, 'available' | 'files' | 'outcome'> | undefined, noticeAt: string): 'ask' | 'settled' | null {
  if (!d) return null
  if (d.outcome && d.outcome.at >= noticeAt) return 'settled'
  return status === 'review' && d.available && d.files.length > 0 ? 'ask' : null
}
