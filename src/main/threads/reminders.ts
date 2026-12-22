// Reminders: threads with status "Erinnerung gesetzt" become "Braucht dich" again at the set time.
import type { Thread } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'

/** Fire due reminders; returns the fired threads. */
export function fireDueReminders(now = new Date()): Thread[] {
  const repo = getRepo()
  const due = repo.listThreadsByStatus(['reminder']).filter((t) => t.reminderAt && new Date(t.reminderAt) <= now)
  return due.map((t) => {
    const u = repo.updateThread(t.id, { status: 'needs_you', reminderAt: null, unread: true })
    repo.addEvent('thread.reminder_fired', { reminderAt: t.reminderAt }, t.projectId, t.id)
    emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
    return u
  })
}
