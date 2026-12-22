// Welche Nutzer-Nachricht hat den laufenden Koordinator-Zug ausgelöst? thread_start und thread_message vermerken an ihr,
// wohin sie ging (meta.routedThreads), damit der Projekt-Chat darunter „Neuer Thread … gestartet“ bzw. „An Thread …
// weitergegeben“ zeigt. Ein Zug ohne Nutzer-Nachricht (z. B. automatisch angestoßen) hat keine Herkunft: dann bleibt es
// bei der Thread-Karte.
import { addRoutedThread, routedThreadsOf, type RoutedThread } from '@shared/thread-routing'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { markRoutedWorking } from '../messages/reactions'

/** Nutzer-Nachrichten, die auf den nächsten Zug warten (je Projekt) */
const queued = new Map<string, string[]>()
/** Nutzer-Nachrichten des gerade laufenden Zugs (je Projekt) */
const current = new Map<string, string[]>()

/** sendChat: diese Nutzer-Nachricht wartet auf den Koordinator. */
export function queueTurnOrigin(projectId: string, messageId: string): void {
  queued.set(projectId, [...(queued.get(projectId) ?? []), messageId])
}

/** Zug beginnt: alle wartenden Nachrichten gehören zu ihm (der Koordinator bekommt sie zusammen). */
export function beginTurnOrigin(projectId: string): string[] {
  const ids = queued.get(projectId) ?? []
  queued.delete(projectId)
  current.set(projectId, ids)
  return ids
}

/** Läuft gerade ein Zug, den eine Nachricht im Projekt-Chat ausgelöst hat? */
export function hasTurnOrigin(projectId: string): boolean {
  return !!current.get(projectId)?.length
}

export function endTurnOrigin(projectId: string): void {
  current.delete(projectId)
}

/** Stopp verwirft wartende Nachrichten – ihre Herkunft auch. */
export function clearQueuedOrigins(projectId: string): void {
  queued.delete(projectId)
}

/**
 * Weitergabe vermerken – an der jüngsten Nutzer-Nachricht des laufenden Zugs (bei mehreren eingereihten Nachrichten
 * steht die Zeile unter der letzten, wie die Antwort des Koordinators auch). false, wenn der Zug keine Herkunft hat.
 */
export function noteRoutedThread(projectId: string, entry: RoutedThread): boolean {
  const ids = current.get(projectId)
  const id = ids?.[ids.length - 1]
  if (!id) return false
  const repo = getRepo()
  const m = repo.getMessage(id)
  if (!m || m.projectId !== projectId || m.threadId !== null || m.role !== 'user') return false
  const meta = { ...m.meta, routedThreads: addRoutedThread(routedThreadsOf(m.meta), entry) }
  repo.updateMessage(m.id, { meta })
  // Wie bei Reaktionen: dieselbe Nachricht noch einmal melden, die Oberfläche ersetzt sie
  emitUi({ type: 'message.created', projectId, threadId: null, message: { ...m, meta } })
  // Wie bei Claude: 👀 an der Nachricht, solange ihre Threads arbeiten (wird zu ✅, siehe messages/reactions)
  try {
    markRoutedWorking(projectId, m.id)
  } catch (err) {
    console.warn('[koordinator] Status reaction not set:', (err as Error).message)
  }
  return true
}
