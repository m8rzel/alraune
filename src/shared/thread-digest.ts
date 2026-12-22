// Grouped update in the project chat: several threads in one coordinator message (done, still working, needs you).
// The model only writes the sentences; which thread belongs in which group is decided by the app from the real status.
import { t } from './i18n'
import type { Message } from './types'

export type DigestGroup = 'done' | 'working' | 'needs_you'

export interface DigestItem {
  group: DigestGroup
  title: string
  /** One or two sentences; empty = only the title. */
  text: string
}

/** What the model writes: opening sentence, one text per event (by its number, from 1), recommendation. */
export interface DigestWords {
  intro: string
  updates: Map<number, string>
  recommendation: string
}

const oneLine = (v: unknown, max: number): string => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/** Reads the model's JSON (also inside a code block or with text around it); not usable → null. */
export function parseDigestWords(raw: string): DigestWords | null {
  const from = raw.indexOf('{')
  const to = raw.lastIndexOf('}')
  if (from < 0 || to <= from) return null
  let o: Record<string, unknown>
  try {
    o = JSON.parse(raw.slice(from, to + 1)) as Record<string, unknown>
  } catch {
    return null
  }
  const intro = oneLine(o.intro, 300)
  if (!intro || !Array.isArray(o.updates)) return null
  const updates = new Map<number, string>()
  for (const u of o.updates as Array<Record<string, unknown> | null>) {
    const n = Number(u?.event)
    const text = oneLine(u?.text, 400)
    if (Number.isInteger(n) && text) updates.set(n, text)
  }
  return { intro, updates, recommendation: oneLine(o.recommendation, 300) }
}

/** The message as Markdown. Titles stay plain text; the chat links them (thread-links.ts). */
export function composeDigest(words: Pick<DigestWords, 'intro' | 'recommendation'>, items: DigestItem[]): string {
  const heads: Record<DigestGroup, string> = { done: t('Done', undefined, 'thread update'), working: t('Still working', undefined, 'thread update'), needs_you: t('Needs you', undefined, 'thread update') }
  const parts = [words.intro]
  for (const group of ['done', 'working', 'needs_you'] as const) {
    const list = items.filter((i) => i.group === group)
    if (list.length) parts.push(`**${heads[group]}**`, list.map((i) => `- ${i.title}${i.text ? `: ${i.text}` : ''}`).join('\n'))
  }
  if (words.recommendation) parts.push(words.recommendation)
  return parts.join('\n\n')
}

/**
 * Done/error notices that a grouped update already contains (meta.covers) are not shown a second time. They stay stored:
 * if the grouped update is deleted, they are back.
 */
export function withoutCoveredNotices(messages: Message[]): Message[] {
  const covered = new Set<unknown>()
  for (const m of messages) if (m.role === 'coordinator' && Array.isArray(m.meta.covers)) for (const id of m.meta.covers) covered.add(id)
  return covered.size ? messages.filter((m) => !(m.role === 'thread' && covered.has(m.id))) : messages
}
