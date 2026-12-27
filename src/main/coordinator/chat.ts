// Small helpers for messages in the project chat (without Electron, without Agent SDK – testable).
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

// ---------- Coordinator inbox ----------
// Notes that go along as context with the next coordinator turn (thread done, message from a thread …).

/** A stored note: text plus what it belongs to (for the own reply, see auto-reply.ts). */
export interface CoordinatorNote {
  text: string
  /** Thread it concerns (if any). */
  threadId?: string
  /** Note from thread.finished ("Thread … ist beendet"): replaces the own reply about this thread. */
  finished?: boolean
}

const inbox = new Map<string, CoordinatorNote[]>()
const inboxListeners: Array<(projectId: string, opts: { wake: boolean }) => void> = []

/**
 * Store a note for the next turn.
 * wake: false = pure context that doesn't justify its own turn (e.g. the user wrote directly in a thread).
 * Currently only onCoordinatorNote evaluates this, and no turn hangs on it there: the own reply
 * (auto-reply.ts) listens to thread.finished and new decisions, not to notes. The switch stays so that a
 * later listener that starts a turn on notes doesn't mistake direct thread messages for a wake-up call
 * (tests/thread-routing.test.ts checks that they carry wake: false).
 */
export function pushCoordinatorNote(projectId: string, note: string, opts: { wake?: boolean; threadId?: string; finished?: boolean } = {}): void {
  if (projectId === INBOX_PROJECT_ID) return // "Ohne Projekt" has no coordinator
  const list = inbox.get(projectId) ?? []
  list.push({ text: note, ...(opts.threadId ? { threadId: opts.threadId } : {}), ...(opts.finished ? { finished: true } : {}) })
  // don't let it grow unbounded
  if (list.length > 30) list.splice(0, list.length - 30)
  inbox.set(projectId, list)
  const wake = opts.wake !== false
  inboxListeners.forEach((l) => l(projectId, { wake }))
}

const takenListeners: Array<(projectId: string, taken: CoordinatorNote[]) => void> = []

/** Takes the notes along for a user turn (for the ones taken, the own reply is dropped, see auto-reply.ts). */
export function takeCoordinatorNotes(projectId: string): string[] {
  const list = inbox.get(projectId) ?? []
  inbox.delete(projectId)
  takenListeners.forEach((l) => l(projectId, list))
  return list.map((n) => n.text)
}

/**
 * The coordinator looked these ended threads up itself during a user turn and answers with that knowledge: an own reply
 * afterwards would repeat an older state. Their notes stay stored for the next turn.
 */
export function noteThreadsSeen(projectId: string, threadIds: string[]): void {
  if (threadIds.length) takenListeners.forEach((l) => l(projectId, threadIds.map((threadId) => ({ text: '', threadId, finished: true }))))
}

/** A user turn took these notes along (empty = there were none). */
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
