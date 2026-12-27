// Delete a chat or thread with confirmation (thread list, sidebar "···", right-click, thread menu). The main process says
// beforehand what would be lost (running work, changes that aren't in the project yet) or why it isn't possible (error toast).
import type { Thread } from '@shared/types'
import { t, tn } from '@shared/i18n'
import { act } from '../lib/api'
import { isLooseChat, type useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { confirmDialog } from './controls'

type Store = ReturnType<typeof useStore>

export async function confirmDeleteThread(thread: Pick<Thread, 'id' | 'title' | 'projectId'>, s: Store): Promise<boolean> {
  const inbox = isLooseChat(s, thread.projectId)
  const lost = await act('threads.deletePreview', thread.id)
  if (!lost) return false
  const text = [
    lost.running && (inbox ? t('This chat is still working and will be stopped.') : t('This thread is still working and will be stopped.')),
    lost.unappliedFiles === null
      ? t('Its changes may not be in the project yet and will be lost.')
      : lost.unappliedFiles > 0 && tn(lost.unappliedFiles, '{count} changed file isn’t in the project yet and will be lost.', '{count} changed files aren’t in the project yet and will be lost.'),
    t('“{title}” will be deleted with all its messages. This can’t be undone.', { title: thread.title })
  ]
  const ok = await confirmDialog(text.filter(Boolean).join(' '), {
    title: inbox ? t('Delete chat?') : t('Delete thread?'),
    confirmLabel: t('Delete'),
    danger: true
  })
  if (!ok) return false
  // Leave the open chat first, otherwise the view reloads a thread that no longer exists
  const wasOpen = s.view === 'project' && s.projectId === thread.projectId && s.threadId === thread.id
  if (wasOpen) {
    if (inbox) s.go('home')
    else s.closeThread()
  }
  const res = await act('threads.delete', thread.id, { stop: lost.running, discardChanges: lost.running || lost.unappliedFiles !== 0 })
  if (!res) {
    if (wasOpen) s.openThread(thread.projectId, thread.id, thread.title)
    return false
  }
  toast.success(
    inbox
      ? res.trashedFolder
        ? t('Chat deleted. Its files are in the trash.')
        : t('Chat deleted')
      : res.trashedFolder
        ? t('Thread deleted. Its files are in the trash.')
        : t('Thread deleted')
  )
  return true
}
