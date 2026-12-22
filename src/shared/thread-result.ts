// Fertig-Meldung eines Threads im Projekt-Chat: Fragt sie, ob die Änderungen übernommen werden sollen?
import type { ThreadDiff } from './api/review'
import type { Message, ThreadStatus } from './types'

const threadIdOf = (m: Message): string | null =>
  m.role === 'thread' && m.kind === 'text' && m.threadId === null && typeof m.meta.threadId === 'string' && m.meta.threadId ? m.meta.threadId : null

/** Je Thread die jüngste Fertig-/Fehler-Meldung (Nachrichten-IDs); nur sie darf fragen. */
export function latestThreadNotices(messages: Message[]): Set<string> {
  const byThread = new Map<string, string>()
  for (const m of messages) {
    const tid = threadIdOf(m)
    if (tid) byThread.set(tid, m.id)
  }
  return new Set(byThread.values())
}

/**
 * 'ask' = es gibt offene Änderungen, 'settled' = seit dieser Meldung übernommen, verworfen oder als Pull Request offen,
 * null = nichts zu fragen. Ein Ergebnis von vor der Meldung zählt nicht: der Thread hat danach weitergearbeitet.
 */
export function threadResultState(status: ThreadStatus | undefined, d: Pick<ThreadDiff, 'available' | 'files' | 'outcome'> | undefined, noticeAt: string): 'ask' | 'settled' | null {
  if (!d) return null
  if (d.outcome && d.outcome.at >= noticeAt) return 'settled'
  return status === 'review' && d.available && d.files.length > 0 ? 'ask' : null
}
