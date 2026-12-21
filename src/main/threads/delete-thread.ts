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
  if (!t) return 'Chat nicht gefunden.'
  const p = repo.getProject(t.projectId)
  if (!p) return 'Projekt nicht gefunden.'
  if (isThreadActive(t.id) || t.status === 'running' || t.status === 'queued') return 'Der Chat arbeitet gerade. Erst stoppen, dann löschen.'
  if (t.lockedByDevice) return `Der Chat läuft gerade auf ${t.lockedByDevice}. Erst zurückholen, dann löschen.`
  if (p.lockedByDevice) return `Das Projekt läuft gerade auf ${p.lockedByDevice}. Erst zurückholen, dann löschen.`
  if ((p.location ?? 'local') !== 'local') return 'Löschen geht bisher nur bei lokalen Projekten.'
  if (!isInbox(p.id) && existsSync(join(worktreeRoot(p.id, t.id), '.git')))
    return 'Der Thread hat noch einen eigenen Worktree. Erst die Änderungen übernehmen oder verwerfen, dann löschen.'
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
    console.warn('[threads] Werkzeug-Bilder nicht entfernt:', err instanceof Error ? err.message : err)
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
        console.warn('[threads] Chat-Ordner nicht in den Papierkorb gelegt:', err instanceof Error ? err.message : err)
      }
    }
  }

  emitUi({ type: 'thread.updated', projectId, threadId })
  emitUi({ type: 'project.updated', projectId })
  emitUi({ type: 'projects.changed' })
  return { trashedFolder }
}
