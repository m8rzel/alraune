// Where the coordinator passed a user message to (meta.routedThreads), as on the Mac (src/shared/thread-routing.ts):
// a line below the user message instead of a separate thread card in the project chat.
import { plainText } from './format'
import { t } from '@/i18n'

export interface RoutedThread {
  threadId: string
  title: string
  action: 'started' | 'messaged'
}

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
  return out.slice(0, 12)
}

/**
 * Thread cards whose thread already shows as a line below a user message are dropped, as on the Mac. On the iPhone
 * also those whose thread is named above a coordinator message (done, question) – on the small screen the
 * reference should appear only once (Marcel: the card should go from the main chat).
 */
export function withoutRoutedThreadCards<M extends { kind: string; meta: Record<string, unknown> | null | undefined }>(messages: M[]): M[] {
  const shown = new Set<string>()
  for (const m of messages) {
    for (const r of routedThreadsOf(m.meta)) if (r.action === 'started') shown.add(r.threadId)
    // Only single references with a tappable title (not a grouped "3 threads" line)
    const ids = (m as { role?: string }).role === 'coordinator' && m.meta?.digest !== true ? m.meta?.threadIds : null
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') shown.add(id)
  }
  if (!shown.size) return messages
  return messages.filter((m) => !(m.kind === 'thread_card' && typeof m.meta?.threadId === 'string' && shown.has(m.meta.threadId)))
}

/** Thread title as plain text without quotation marks at the edges. */
export function plainTitle(title: string): string {
  const s = plainText(title).replace(/^[„"“'‚‘»«]+|[“"”'‘’«»]+$/g, '').trim()
  return s || 'Thread'
}

export function routedLabel(r: Pick<RoutedThread, 'action' | 'title'>): string {
  const title = plainTitle(r.title)
  return r.action === 'started' ? t('Started new thread “{title}”', { title }) : t('Passed on to thread “{title}”', { title })
}
