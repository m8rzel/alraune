// Eigene Nachricht an Ort und Stelle bearbeiten (Stift in der Hover-Leiste, wie bei claude.ai). Nur der sichtbare Text
// ändert sich; Aufträge (Pillen) und Anhänge der Nachricht bleiben. Die Sitzung der Harness bzw. des Koordinators lässt sich
// nicht zurückspulen: die Änderung geht deshalb beim nächsten Zug einmal als Hinweis mit (meta.edit.noted, wie Reaktionen).
import { joinAttachments, splitAttachments } from '@shared/attachments'
import { joinTags, splitTags } from '@shared/tags'
import type { Message } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { assertProjectUnlocked, assertThreadUnlocked } from '../services/locks'

const MAX_TEXT = 100_000

interface EditMeta {
  before: string
  at: string
  noted?: boolean
}

/** Sichtbarer Text einer Nutzer-Nachricht (ohne Aufträge und Anhänge) */
export function visibleText(content: string): string {
  return splitTags(splitAttachments(content).text).text
}

export function editUserMessage(messageId: string, text: string): Message {
  const repo = getRepo()
  const m = repo.getMessage(messageId)
  if (!m) throw new Error('Nachricht nicht gefunden')
  if (m.role !== 'user' || m.kind !== 'text') throw new Error('Bearbeiten geht nur bei eigenen Nachrichten.')
  if (m.meta.streaming === true) throw new Error('Die Nachricht wird gerade noch geschrieben.')
  if (typeof text !== 'string' || !text.trim()) throw new Error('Die Nachricht darf nicht leer sein.')
  if (text.length > MAX_TEXT) throw new Error('Die Nachricht ist zu lang.')
  assertProjectUnlocked(m.projectId)
  if (m.threadId) assertThreadUnlocked(m.threadId)
  const withFiles = splitAttachments(m.content)
  const tagged = splitTags(withFiles.text)
  if (tagged.text === text) return m
  const content = joinAttachments(joinTags(text, tagged.tags), withFiles.attachments)
  // Die erste Fassung bleibt der Bezug, solange der Hinweis noch nicht weitergegeben wurde
  const prev = m.meta.edit as EditMeta | undefined
  const before = prev && !prev.noted ? prev.before : tagged.text
  const edit: EditMeta = { before, at: new Date().toISOString(), noted: false }
  repo.updateMessage(m.id, { content, meta: { ...m.meta, edit } })
  const next = repo.getMessage(m.id)!
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: next })
  if (m.threadId) emitUi({ type: 'thread.updated', projectId: m.projectId, threadId: m.threadId })
  return next
}

const cut = (s: string, n = 200) => {
  const t = s.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n)}…` : t
}

/** Noch nicht weitergegebene Bearbeitungen eines Verlaufs als Hinweise; markiert sie als weitergegeben. */
export function takeEditHints(projectId: string, threadId: string | null): string[] {
  const repo = getRepo()
  const out: string[] = []
  for (const m of repo.recentMessages(projectId, threadId, 40)) {
    if (m.role !== 'user' || m.kind !== 'text') continue
    const e = m.meta.edit as EditMeta | undefined
    if (!e || e.noted) continue
    out.push(`Der Nutzer hat seine frühere Nachricht „${cut(e.before)}“ nachträglich geändert in „${cut(visibleText(m.content))}“. Richte dich nach der neuen Fassung.`)
    repo.updateMessage(m.id, { meta: { ...m.meta, edit: { ...e, noted: true } } })
  }
  return out.reverse()
}
