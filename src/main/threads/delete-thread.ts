// Delete a thread or chat permanently (sidebar "···" → Delete, thread menu).
//
// Rules: only if the thread isn't running and isn't on another device; only for local projects. An own
// git worktree is never silently thrown away: threads with a worktree must first be applied or discarded (Changes tab).
// Gone afterwards: the thread with messages, checklist, cards, routing, harness sessions (via ON DELETE CASCADE),
// its events (costs) and tool images. Artifacts stay in the library (thread_id becomes NULL).
// The chat folder of a chat without a project goes to the trash (restorable), not via rm.
// Sync deletes nothing on other devices; deleted_threads only prevents it from recreating the thread here.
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
  /** Move a folder to the trash (Electron: shell.trashItem). Without it, the chat folder stays. */
  trash?: (path: string) => Promise<void>
}

export interface DeleteThreadResult {
  /** Chat folder with files existed and is now in the trash (empty folders don't count) */
  trashedFolder: string | null
}

/** Reason why the thread can't be deleted right now; null = deletable. */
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

  // Everything in the database without a pause in between: so no run can start between check and deletion
  repo.db.transaction(() => {
    // events has no foreign key; the rest follows via ON DELETE CASCADE or SET NULL (artifacts)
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
