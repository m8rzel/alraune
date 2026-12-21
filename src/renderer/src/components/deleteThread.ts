// Chat bzw. Thread löschen mit Rückfrage (Seitenleiste „···“, Rechtsklick, Thread-Menü). Der Hauptprozess prüft selbst,
// ob es geht (läuft, anderes Gerät, eigener Worktree) und meldet den Grund als Fehler-Toast.
import { INBOX_PROJECT_ID, type Thread } from '@shared/types'
import { act } from '../lib/api'
import type { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { confirmDialog } from './controls'

type Store = ReturnType<typeof useStore>

export async function confirmDeleteThread(t: Pick<Thread, 'id' | 'title' | 'projectId'>, s: Store): Promise<boolean> {
  const inbox = t.projectId === INBOX_PROJECT_ID
  const what = inbox ? 'Chat' : 'Thread'
  const ok = await confirmDialog(`„${t.title}“ wird mit allen Nachrichten gelöscht. Das lässt sich nicht rückgängig machen.`, {
    title: `${what} löschen?`,
    confirmLabel: 'Löschen',
    danger: true
  })
  if (!ok) return false
  // Offenen Chat vorher verlassen, sonst lädt die Ansicht einen Thread nach, den es nicht mehr gibt
  const wasOpen = s.view === 'project' && s.projectId === t.projectId && s.threadId === t.id
  if (wasOpen) {
    if (inbox) s.go('home')
    else s.closeThread()
  }
  const res = await act('threads.delete', t.id)
  if (!res) {
    if (wasOpen) s.openThread(t.projectId, t.id, t.title)
    return false
  }
  toast.success(res.trashedFolder ? `${what} gelöscht. Seine Dateien liegen im Papierkorb.` : `${what} gelöscht`)
  return true
}
