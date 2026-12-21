// Chat bzw. Thread löschen mit Rückfrage (Seitenleiste „···“, Rechtsklick, Thread-Menü). Der Hauptprozess prüft selbst,
// ob es geht (läuft, anderes Gerät, eigener Worktree) und meldet den Grund als Fehler-Toast.
import type { Thread } from '@shared/types'
import { t } from '@shared/i18n'
import { act } from '../lib/api'
import { isLooseChat, type useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { confirmDialog } from './controls'

type Store = ReturnType<typeof useStore>

export async function confirmDeleteThread(thread: Pick<Thread, 'id' | 'title' | 'projectId'>, s: Store): Promise<boolean> {
  const inbox = isLooseChat(s, thread.projectId)
  const ok = await confirmDialog(t('“{title}” will be deleted with all its messages. This can’t be undone.', { title: thread.title }), {
    title: inbox ? t('Delete chat?') : t('Delete thread?'),
    confirmLabel: t('Delete'),
    danger: true
  })
  if (!ok) return false
  // Offenen Chat vorher verlassen, sonst lädt die Ansicht einen Thread nach, den es nicht mehr gibt
  const wasOpen = s.view === 'project' && s.projectId === thread.projectId && s.threadId === thread.id
  if (wasOpen) {
    if (inbox) s.go('home')
    else s.closeThread()
  }
  const res = await act('threads.delete', thread.id)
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
