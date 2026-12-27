// Delete a thread or chat permanently (sidebar "···" → Delete, thread menu).
//
// Rules: not if the chat or project is on another device; only for local projects. A running thread is stopped and changes in
// its own git worktree that aren't in the project yet are thrown away only if the user confirmed exactly that: the
// confirmation is based on deletePreview, and deleteThread refuses if more would be lost by now.
// Gone afterwards: the thread with messages, checklist, cards, routing, harness sessions (via ON DELETE CASCADE),
// its events (costs) and tool images. Artifacts stay in the library (thread_id becomes NULL).
// The chat folder of a chat without a project goes to the trash (restorable), not via rm.
// Sync deletes nothing on other devices; deleted_threads only prevents it from recreating the thread here.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { removeThreadWorktree, unappliedFiles } from '../review/merge'
import { worktreeRoot } from '../projects/move-thread'
import { isInbox, scratchDir, scratchEntryCount } from './inbox'
import { discardWarmRuns, isThreadActive, setThreadMoving, stopThread } from './manager'
import { closeThreadPty } from './pty'
import { removeToolImages } from './tool-images'
import { t as tr } from '@shared/i18n'
import type { ThreadDeleteConfirmed, ThreadDeletePreview } from '@shared/ipc'
import type { Thread } from '@shared/types'

export interface DeleteThreadOptions extends ThreadDeleteConfirmed {
  /** Move a folder to the trash (Electron: shell.trashItem). Without it, the chat folder stays. */
  trash?: (path: string) => Promise<void>
}

export interface DeleteThreadResult {
  /** Chat folder with files existed and is now in the trash (empty folders don't count) */
  trashedFolder: string | null
}

/** Reason why the thread can't be deleted at all, whatever the user confirms; null = deletable. */
export function deleteBlocker(threadId: string): string | null {
  const repo = getRepo()
  const t = repo.getThread(threadId)
  if (!t) return tr('Chat not found.')
  const p = repo.getProject(t.projectId)
  if (!p) return tr('Project not found.')
  if (t.lockedByDevice) return tr('The chat is running on {device} right now. Bring it back first, then delete it.', { device: t.lockedByDevice })
  if (p.lockedByDevice) return tr('The project is running on {device} right now. Bring it back first, then delete it.', { device: p.lockedByDevice })
  if ((p.location ?? 'local') !== 'local') return tr('Deleting only works for local projects so far.')
  return null
}

const isRunning = (t: Thread): boolean => isThreadActive(t.id) || t.status === 'running' || t.status === 'queued'
const hasWorktree = (t: Thread): boolean => !isInbox(t.projectId) && existsSync(join(worktreeRoot(t.projectId, t.id), '.git'))

/** For the confirmation: what deleting would end or lose. */
export async function deletePreview(threadId: string): Promise<ThreadDeletePreview> {
  const blocker = deleteBlocker(threadId)
  if (blocker) throw new Error(blocker)
  const t = getRepo().getThread(threadId)!
  return { running: isRunning(t), unappliedFiles: hasWorktree(t) ? await unappliedFiles(threadId) : 0 }
}

export async function deleteThread(threadId: string, opts: DeleteThreadOptions = {}): Promise<DeleteThreadResult> {
  const repo = getRepo()
  const check = (): Thread => {
    const blocker = deleteBlocker(threadId)
    if (blocker) throw new Error(blocker)
    return repo.getThread(threadId)!
  }
  if (isRunning(check()) && !opts.stop) throw new Error(tr('The chat is working right now. Stop it first, then delete it.'))
  const projectId = check().projectId

  // No run may start while the thread is being stopped and its worktree removed
  setThreadMoving(threadId, true)
  try {
    if (isRunning(check())) await stopThread(threadId)
    if (hasWorktree(check())) {
      if (!opts.discardChanges && (await unappliedFiles(threadId)) !== 0)
        throw new Error(tr('The thread has changes that aren’t in the project yet. Please try deleting it again.'))
      await removeThreadWorktree(repo.getProject(projectId)!, check())
    }
    check()
    // Everything in the database without a pause in between
    repo.db.transaction(() => {
      // events has no foreign key; the rest follows via ON DELETE CASCADE or SET NULL (artifacts)
      repo.db.prepare('DELETE FROM events WHERE thread_id = ?').run(threadId)
      repo.db.prepare('DELETE FROM threads WHERE id = ?').run(threadId)
      repo.db.prepare('INSERT OR REPLACE INTO deleted_threads (id, project_id, deleted_at) VALUES (?, ?, ?)').run(threadId, projectId, new Date().toISOString())
    })()
  } finally {
    setThreadMoving(threadId, false)
  }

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
