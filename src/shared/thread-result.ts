// Done notice of a thread in the project chat: does it ask whether the changes should be applied?
import type { ThreadDiff } from './api/review'
import type { Message, ThreadStatus } from './types'

const BRIEF_MAX = 280

/**
 * A thread's result in brief for the project chat: the first paragraph, cut at a sentence end. Threads write the result
 * there and the details below; whoever wants those opens the thread.
 */
export function briefResult(text: string, max = BRIEF_MAX): string {
  const parts = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^(#{1,6}\s.*|\*\*[^*\n]+\*\*:?|```[\s\S]*|-{3,})$/.test(p))
  let out = parts[0] ?? ''
  // "Done." or "Here is what changed:" alone says nothing yet
  if (parts[1] && (out.length < 40 || out.endsWith(':'))) out += `\n\n${parts[1]}`
  if (out.length <= max) return out
  const cut = out.slice(0, max)
  const ends = [...cut.matchAll(/[.!?](?=\s)/g)].map((m) => m.index + 1)
  const at = ends.at(-1) ?? 0
  if (at >= 60) return cut.slice(0, at)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 60)).trimEnd()} …`
}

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
