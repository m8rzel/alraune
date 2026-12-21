// Eigene Nachricht löschen („···“ in der Hover-Leiste einer Nachricht). Nur Nachrichten des Nutzers, nicht während sie
// noch geschrieben wird, nicht wenn Projekt oder Chat auf einem anderen Gerät liegen (ginge beim Rückholen verloren).
// Die Nachricht verschwindet aus dem Verlauf; was die Harness bzw. der Koordinator in seiner Sitzung schon gelesen hat,
// bleibt dort. Der Abgleich löscht auf anderen Geräten nichts; deleted_messages verhindert nur, dass er sie hier neu anlegt.
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { assertProjectUnlocked, assertThreadUnlocked } from '../services/locks'

export function deleteUserMessage(messageId: string): void {
  const repo = getRepo()
  const m = repo.getMessage(messageId)
  if (!m) throw new Error('Nachricht nicht gefunden')
  if (m.role !== 'user') throw new Error('Löschen geht nur bei eigenen Nachrichten.')
  if (m.meta.streaming === true) throw new Error('Die Nachricht wird gerade noch geschrieben.')
  assertProjectUnlocked(m.projectId)
  if (m.threadId) assertThreadUnlocked(m.threadId)
  repo.db.transaction(() => {
    repo.db.prepare('DELETE FROM messages WHERE id = ?').run(messageId)
    repo.db.prepare('INSERT OR REPLACE INTO deleted_messages (id, project_id, deleted_at) VALUES (?, ?, ?)').run(messageId, m.projectId, new Date().toISOString())
  })()
  emitUi({ type: 'message.deleted', projectId: m.projectId, threadId: m.threadId, messageId })
  if (m.threadId) emitUi({ type: 'thread.updated', projectId: m.projectId, threadId: m.threadId })
  else emitUi({ type: 'chat.changed', projectId: m.projectId })
}
