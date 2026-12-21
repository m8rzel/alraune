// Thread bzw. Chat endgültig löschen (Seitenleiste „···“ → Löschen, Thread-Menü).
//
// Regeln: nur wenn der Thread nicht läuft und auf keinem anderen Gerät liegt; nur bei lokalen Projekten. Ein eigener
// Git-Worktree wird nie still weggeworfen: Threads mit Worktree erst übernehmen oder verwerfen (Änderungen-Tab).
// Weg sind danach: der Thread mit Nachrichten, Checkliste, Karten, Routing, Harness-Sitzungen (per ON DELETE CASCADE),
// seine Ereignisse (Kosten) und Werkzeug-Bilder. Artefakte bleiben in der Bibliothek (thread_id wird NULL).
// Der Chat-Ordner eines Chats ohne Projekt geht in den Papierkorb (wiederherstellbar), nicht per rm.
// Der Abgleich löscht nichts auf anderen Geräten; deleted_threads verhindert nur, dass er den Thread hier neu anlegt.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { worktreeRoot } from '../projects/move-thread'
import { isInbox, scratchDir, scratchEntryCount } from './inbox'
import { discardWarmRuns, isThreadActive } from './manager'
import { closeThreadPty } from './pty'
import { removeToolImages } from './tool-images'
import { t as tr } from '@shared/i18n'

export interface DeleteThreadOptions {
  /** Ordner in den Papierkorb legen (Electron: shell.trashItem). Ohne bleibt der Chat-Ordner liegen. */
  trash?: (path: string) => Promise<void>
}

export interface DeleteThreadResult {
  /** Chat-Ordner mit Dateien lag vor und ist jetzt im Papierkorb (leere Ordner zählen nicht) */
  trashedFolder: string | null
}

/** Grund, warum der Thread gerade nicht gelöscht werden kann; null = löschbar. */
export function deleteBlocker(threadId: string): string | null {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) return tr('Chat not found.')
  const p = repo.getProject(t.projectId)
  if (!p) return tr('Project not found.')
  if (isThreadActive(t.id) || t.status === 'running' || t.status === 'queued') return tr('The chat is working right now. Stop it first, then delete it.')
  if (t.lockedByDevice) return tr('The chat is running on {device} right now. Bring it back first, then delete it.', { device: t.lockedByDevice })
  if (p.lockedByDevice) return tr('The project is running on {device} right now. Bring it back first, then delete it.', { device: p.lockedByDevice })
  if ((p.location ?? 'local') !== 'local') return tr('Deleting only works for local projects so far.')
  if (!isInbox(p.id) && existsSync(join(worktreeRoot(p.id, t.id), '.git')))
    return tr('The thread still has its own worktree. Apply or discard the changes first, then delete it.')
  return null
}

export async function deleteThread(threadId: string, opts: DeleteThreadOptions = {}): Promise<DeleteThreadResult> {
  const repo = getRepo()
  const blocker = deleteBlocker(threadId)
  if (blocker) throw new Error(blocker)
  const t = repo.getThread(threadId)!
  const projectId = t.projectId

  // Alles in der Datenbank ohne Pause dazwischen: so kann zwischen Prüfung und Löschen kein Lauf starten
  repo.db.transaction(() => {
    // events hat keinen Fremdschlüssel; der Rest folgt per ON DELETE CASCADE bzw. SET NULL (artifacts)
    repo.db.prepare('DELETE FROM events WHERE thread_id = ?').run(threadId)
    repo.db.prepare('DELETE FROM threads WHERE id = ?').run(threadId)
    repo.db.prepare('INSERT OR REPLACE INTO deleted_threads (id, project_id, deleted_at) VALUES (?, ?, ?)').run(threadId, projectId, new Date().toISOString())
  })()

  closeThreadPty(threadId)
  void discardWarmRuns(threadId)
  try {
    removeToolImages(getCtx().dataDir, projectId, [threadId])
  } catch (err) {
    console.warn('[threads] Tool images not removed:', err instanceof Error ? err.message : err)
  }

  let trashedFolder: string | null = null
  if (isInbox(projectId) && opts.trash) {
    const dir = scratchDir(threadId)
    const files = scratchEntryCount(threadId)
    if (existsSync(dir)) {
      try {
        await opts.trash(dir)
        if (files) trashedFolder = dir
      } catch (err) {
        console.warn('[threads] Chat folder not moved to the trash:', err instanceof Error ? err.message : err)
      }
    }
  }

  emitUi({ type: 'thread.updated', projectId, threadId })
  emitUi({ type: 'project.updated', projectId })
  emitUi({ type: 'projects.changed' })
  return { trashedFolder }
}
