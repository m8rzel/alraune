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

/** A sentence that asks something, or one that announces itself as urgent. */
const ASKS = /\?["”“»)*_]*$/
const URGENT = /^[\s*_#>-]*(?:blockade|blockiert|blocker|blocked|dringend|urgent|achtung|warnung|warning|wichtig|important)\b(?=[^\n]*\s\S)(?!\W*(?:keine?|none|no)\W*$)/i
const HEADING = /^(?:#{1,6}\s.*|\*\*[^*\n]+\*\*:?)$/

const sentences = (text: string): string[] =>
  text
    .replace(/```[\s\S]*?(?:```|$)/g, '\n')
    .split(/(?<=[.!?]["”“»)*_]*)\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s && !HEADING.test(s))

/**
 * Short version of a text whose rest goes behind "More". Unlike briefResult, a question to the user or something urgent
 * further down stays visible. details = the whole text, null if nothing was left out.
 */
export function foldText(text: string): { brief: string; details: string | null } {
  const whole = text.trim()
  // Nothing but a heading or a bold line: that is the message
  let short = briefResult(whole) || whole
  const all = sentences(whole)
  const open = [all.find((s) => URGENT.test(s)), ...all.filter((s) => ASKS.test(s)).slice(-3)].filter((s): s is string => !!s && !short.includes(s))
  // Cut in the middle of such a sentence: show it whole instead of twice
  const cut = short.endsWith(' …') ? open.find((s) => short.includes(s.slice(0, 20))) : undefined
  if (cut) short = short.slice(0, short.indexOf(cut.slice(0, 20))) + cut
  const brief = [short, ...new Set(open.filter((s) => s !== cut))].join('\n\n')
  return { brief, details: brief === whole ? null : whole }
}

/** What stands behind "More" or "Technical details" of a message that only shows its short version (meta.details). */
export const detailsOf = (m: Pick<Message, 'meta'>): string | null => (typeof m.meta.details === 'string' && m.meta.details.trim() ? m.meta.details : null)

/** Everything a message says: short version and details, without saying the same twice. */
export function wholeText(m: Pick<Message, 'content' | 'meta'>): string {
  const details = detailsOf(m)
  return !details ? m.content : details.includes(m.content.trim()) ? details : `${m.content.trim()}\n\n${details}`
}

/** Thread of a message that a thread put into the project chat as text. */
const senderOf = (m: Message): string | null =>
  m.role === 'thread' && m.kind === 'text' && m.threadId === null && typeof m.meta.threadId === 'string' && m.meta.threadId ? m.meta.threadId : null

/** Done and error notices carry the thread's status, what a thread wrote to the coordinator (message_coordinator) does not. */
const threadIdOf = (m: Message): string | null => (typeof m.meta.status === 'string' ? senderOf(m) : null)

/** Written by a thread for the coordinator, not a result for the user. */
export const isThreadNote = (m: Message): boolean => !!senderOf(m) && typeof m.meta.status !== 'string'

/**
 * The user has to see it: marked by the thread, begins as urgent, or asks something (older notes have no mark). An obstacle
 * mentioned further down does not count: the result reported afterwards says what became of it.
 */
const staysOpen = (m: Message): boolean => m.meta.important === true || URGENT.test(m.content) || sentences(m.content).some((s) => ASKS.test(s))

/**
 * Notes to the coordinator move behind the result the thread reported afterwards (key: ID of the message that shows this
 * result, the notice itself or the coordinator message covering it). Notes without a later result, before a failure or
 * with something for the user stay in the chat. Display only, nothing is deleted.
 */
export function foldThreadNotes(messages: Message[]): { messages: Message[]; notes: Map<string, Message[]> } {
  const coveredBy = new Map<unknown, string>()
  for (const m of messages) if (m.role === 'coordinator' && Array.isArray(m.meta.covers)) for (const id of m.meta.covers) coveredBy.set(id, m.id)
  const shownIn = new Map<string, string>()
  const notes = new Map<string, Message[]>()
  const folded = new Set<string>()
  for (const m of [...messages].reverse()) {
    const sender = senderOf(m)
    if (!sender) continue
    if (!isThreadNote(m)) {
      if (m.meta.status === 'failed') shownIn.delete(sender)
      else shownIn.set(sender, coveredBy.get(m.id) ?? m.id)
      continue
    }
    const target = shownIn.get(sender)
    if (!target || staysOpen(m)) continue
    notes.set(target, [m, ...(notes.get(target) ?? [])])
    folded.add(m.id)
  }
  return { messages: folded.size ? messages.filter((m) => !folded.has(m.id)) : messages, notes }
}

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
