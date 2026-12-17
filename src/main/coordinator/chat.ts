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
const inbox = new Map<string, string[]>()
const inboxListeners: Array<(projectId: string) => void> = []

export function pushCoordinatorNote(projectId: string, note: string): void {
  if (projectId === INBOX_PROJECT_ID) return // „Ohne Projekt“ hat keinen Koordinator
  const list = inbox.get(projectId) ?? []
  list.push(note)
  // nicht unbegrenzt wachsen lassen
  if (list.length > 30) list.splice(0, list.length - 30)
  inbox.set(projectId, list)
  inboxListeners.forEach((l) => l(projectId))
}

export function takeCoordinatorNotes(projectId: string): string[] {
  const list = inbox.get(projectId) ?? []
  inbox.delete(projectId)
  return list
}

export function peekCoordinatorNotes(projectId: string): string[] {
  return [...(inbox.get(projectId) ?? [])]
}

export function onCoordinatorNote(fn: (projectId: string) => void): void {
  inboxListeners.push(fn)
}
