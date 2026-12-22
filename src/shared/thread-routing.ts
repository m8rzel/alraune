// Where did the coordinator pass a message of the user to? (as on claude.ai: a line below the message in the
// project chat). Stored in meta.routedThreads of the triggering user message – stays local (does not go into
// sync, see sync/records META_KEYS), just like the thread cards in the project chat.
// Plus: the user's words on a coordinator message in the thread (meta.userWords) and the summary the
// coordinator gets when the user writes directly in a thread.
import { plainTitle } from './notice-text'
import { t } from './i18n'

export type RoutedAction = 'started' | 'messaged'

export interface RoutedThread {
  threadId: string
  /** Title at the time of handing over (the UI shows the current one if it knows it) */
  title: string
  action: RoutedAction
}

const MAX_ROUTED = 12

/** Valid entries from meta.routedThreads (foreign or broken values are dropped). */
export function routedThreadsOf(meta: Record<string, unknown> | null | undefined): RoutedThread[] {
  const raw = meta?.routedThreads
  if (!Array.isArray(raw)) return []
  const out: RoutedThread[] = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    if (typeof o.threadId !== 'string' || !o.threadId) continue
    if (o.action !== 'started' && o.action !== 'messaged') continue
    out.push({ threadId: o.threadId, title: typeof o.title === 'string' ? o.title : '', action: o.action })
  }
  return out.slice(0, MAX_ROUTED)
}

/**
 * Add an entry: only one line per thread. "Started" stays "started", even if the same turn afterwards sends another
 * message to the new thread.
 */
export function addRoutedThread(list: RoutedThread[], entry: RoutedThread): RoutedThread[] {
  const i = list.findIndex((x) => x.threadId === entry.threadId)
  if (i < 0) return [...list, entry].slice(0, MAX_ROUTED)
  const cur = list[i]
  const next = { ...cur, title: entry.title || cur.title, action: cur.action === 'started' ? 'started' : entry.action } satisfies RoutedThread
  return list.map((x, k) => (k === i ? next : x))
}

/**
 * Thread cards in the project chat that already appear as a line below a user message ("New thread … started")
 * are dropped – as on claude.ai, the reference exists only once. Cards without such a line (started directly, older
 * histories) stay.
 */
export function withoutRoutedThreadCards<M extends { kind: string; meta: Record<string, unknown> | null | undefined }>(messages: M[]): M[] {
  const routed = new Set<string>()
  // Only "started": a thread that was merely handed a message has its card at the place where it began
  for (const m of messages) for (const r of routedThreadsOf(m.meta)) if (r.action === 'started') routed.add(r.threadId)
  if (!routed.size) return messages
  return messages.filter((m) => !(m.kind === 'thread_card' && typeof m.meta?.threadId === 'string' && routed.has(m.meta.threadId)))
}

/** Text of the line below the user message. */
export function routedLabel(entry: Pick<RoutedThread, 'action' | 'title'>): string {
  const title = plainTitle(entry.title)
  return entry.action === 'started' ? t('Started new thread “{title}”', { title }) : t('Passed on to thread “{title}”', { title })
}

/** The user's words on a coordinator message in the thread (meta.userWords), otherwise null. */
export function userWordsOf(meta: Record<string, unknown> | null | undefined): string | null {
  const w = meta?.userWords
  return typeof w === 'string' && w.trim() ? w : null
}

/** The user's words for meta.userWords: trimmed and limited (they are there for display only). */
export function cleanUserWords(words: string | null | undefined, max = 4000): string | undefined {
  const w = words?.trim()
  if (!w) return undefined
  return w.length > max ? w.slice(0, max - 1) + '…' : w
}

/** One sentence from a text: up to the first sentence end or line break, at most max characters. */
export function firstSentence(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const m = /^(.+?[.!?])(\s|$)/.exec(flat)
  const s = m ? m[1] : flat
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/**
 * Note to the coordinator when the user writes directly in a thread (or starts one there): who, which
 * thread, one sentence – never the whole thread history.
 */
export function directThreadNote(input: { title: string; threadId: string; text: string; started?: boolean }): string {
  const what = input.started ? 'started a thread directly' : 'wrote directly in the thread'
  const sentence = firstSentence(input.text)
  return `The user ${what}: “${plainTitle(input.title)}” (${input.threadId})${sentence ? ` – ${sentence}` : ''}`
}
