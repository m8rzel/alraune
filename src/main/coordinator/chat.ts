// Kleine Helfer für Nachrichten im Projekt-Chat (ohne Electron, ohne Agent SDK – testbar).
import type { Message, MessageKind, MessageRole } from '@shared/types'
import { INBOX_PROJECT_ID } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'

export function postMessage(input: {
  projectId: string
  threadId?: string | null
  role: MessageRole
  kind?: MessageKind
  content: string
  meta?: Record<string, unknown>
}): Message {
  const m = getRepo().addMessage(input)
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
  return m
}

// ---------- Eingang des Koordinators ----------
// Hinweise, die beim nächsten Koordinator-Zug als Kontext mitgehen (Thread fertig, Nachricht eines Threads …).

/** Ein abgelegter Hinweis: Text plus, wozu er gehört (für die eigene Rückmeldung, siehe auto-reply.ts). */
export interface CoordinatorNote {
  text: string
  /** Thread, um den es geht (falls einer). */
  threadId?: string
  /** Hinweis aus thread.finished („Thread … ist beendet“): ersetzt die eigene Rückmeldung zu diesem Thread. */
  finished?: boolean
}

const inbox = new Map<string, CoordinatorNote[]>()
const inboxListeners: Array<(projectId: string, opts: { wake: boolean }) => void> = []

/**
 * Hinweis für den nächsten Zug ablegen.
 * wake: false = reiner Kontext, der keinen eigenen Zug rechtfertigt (z. B. der Nutzer hat direkt in einem Thread
 * geschrieben). Zurzeit wertet das nur onCoordinatorNote aus, und dort hängt kein Zug daran: die eigene Rückmeldung
 * (auto-reply.ts) hört auf thread.finished und neue Entscheidungen, nicht auf Hinweise. Der Schalter bleibt, damit ein
 * späterer Zuhörer, der bei Hinweisen einen Zug anstößt, direkte Thread-Nachrichten nicht als Weckruf missversteht
 * (tests/thread-routing.test.ts prüft, dass sie wake: false tragen).
 */
export function pushCoordinatorNote(projectId: string, note: string, opts: { wake?: boolean; threadId?: string; finished?: boolean } = {}): void {
  if (projectId === INBOX_PROJECT_ID) return // „Ohne Projekt“ hat keinen Koordinator
  const list = inbox.get(projectId) ?? []
  list.push({ text: note, ...(opts.threadId ? { threadId: opts.threadId } : {}), ...(opts.finished ? { finished: true } : {}) })
  // nicht unbegrenzt wachsen lassen
  if (list.length > 30) list.splice(0, list.length - 30)
  inbox.set(projectId, list)
  const wake = opts.wake !== false
  inboxListeners.forEach((l) => l(projectId, { wake }))
}

const takenListeners: Array<(projectId: string, taken: CoordinatorNote[]) => void> = []

/** Nimmt die Hinweise für einen Zug des Nutzers mit (für die mitgenommenen entfällt die eigene Rückmeldung, siehe auto-reply.ts). */
export function takeCoordinatorNotes(projectId: string): string[] {
  const list = inbox.get(projectId) ?? []
  inbox.delete(projectId)
  takenListeners.forEach((l) => l(projectId, list))
  return list.map((n) => n.text)
}

/** Ein Zug des Nutzers hat diese Hinweise mitgenommen (leer = es lag keiner an). */
export function onCoordinatorNotesTaken(fn: (projectId: string, taken: CoordinatorNote[]) => void): () => void {
  takenListeners.push(fn)
  return () => {
    const i = takenListeners.indexOf(fn)
    if (i >= 0) takenListeners.splice(i, 1)
  }
}

export function peekCoordinatorNotes(projectId: string): string[] {
  return (inbox.get(projectId) ?? []).map((n) => n.text)
}

export function onCoordinatorNote(fn: (projectId: string, opts: { wake: boolean }) => void): void {
  inboxListeners.push(fn)
}
