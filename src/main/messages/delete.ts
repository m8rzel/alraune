// Delete your own message ("···" in a message's hover bar). Only the user's messages, not while it is
// still being written, not if the project or chat is on another device (would be lost when fetching back).
// The message disappears from the history; what the harness or coordinator has already read in its session
// stays there. Sync deletes nothing on other devices; deleted_messages only prevents it from recreating them here.
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { assertProjectUnlocked, assertThreadUnlocked } from '../services/locks'
import { t } from '@shared/i18n'

export function deleteUserMessage(messageId: string): void {
  const repo = getRepo()
  const m = repo.getMessage(messageId)
  if (!m) throw new Error(t('Message not found'))
  if (m.role !== 'user') throw new Error(t('You can only delete your own messages.'))
  if (m.meta.streaming === true) throw new Error(t('The message is still being written.'))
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
