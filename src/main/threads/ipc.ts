// IPC of the thread module: threads.*, pty.*, harness.*
import { shell } from 'electron'
import type { ThreadDetail } from '@shared/ipc'
import { displayTitle } from '@shared/notice-text'
import { HARNESS_IDS, INBOX_PROJECT_ID, type Thread } from '@shared/types'
import { listPieces } from '../sync/pieces'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { listHarnesses, refreshHarnesses } from '../harness/registry'
import { handle } from '../ipc/handle'
import { assertThreadUnlocked } from '../services/locks'
import { deletePreview, deleteThread } from './delete-thread'
import { dismissInterrupted, interruptedNotice, resumeInterrupted } from './interrupted'
import { takeOverApplied } from '../review/arrived'
import { isThreadActive, prewarmNewChat, prewarmThread, resumeThread, sendToThread, startThread, stopThread } from './manager'
import { closePty, openPty, resizePty, writePty } from './pty'
import { t as tr } from '@shared/i18n'

/** Title for display only, without Markdown – older threads still carry it that way in the database, which stays unchanged */
const shown = (t: Thread): Thread => ({ ...t, title: displayTitle(t.title) })

export function registerThreadIpc(): void {
  // "Ohne Projekt" also shows individually shared chats (own shell, sync/pieces.ts; projectId stays the shell)
  handle('threads.list', (projectId) => {
    const repo = getRepo()
    const own = repo.listThreads(projectId)
    if (projectId !== INBOX_PROJECT_ID) return own.map(shown)
    const loose = listPieces(repo).filter((x) => x.kind === 'thread' && x.shownIn === INBOX_PROJECT_ID).flatMap((x) => repo.listThreads(x.projectId).filter((t) => t.id === x.itemId))
    return [...own, ...loose].map(shown)
  })
  handle('threads.get', (threadId): ThreadDetail => {
    const repo = getRepo()
    const thread = repo.getThread(threadId)
    if (!thread) throw new Error(tr('Thread not found'))
    return {
      thread: shown(thread),
      messages: repo.listMessages(thread.projectId, threadId, 5000),
      checklist: repo.getChecklist(threadId),
      decisions: repo.listThreadDecisions(threadId),
      routing: repo.latestRoutingDecision(threadId)
    }
  })
  handle('threads.start', (input) => startThread({ ...input, startedBy: 'user' }))
  handle('threads.send', async (threadId, text, opts) => {
    await sendToThread(threadId, text, { ...opts, from: 'user' })
  })
  handle('threads.stop', (threadId) => stopThread(threadId))
  handle('threads.prewarm', (threadId) => {
    void prewarmThread(threadId)
  })
  handle('threads.prewarmNew', (input) => {
    if (input && typeof input.projectId === 'string' && HARNESS_IDS.includes(input.harness))
      void prewarmNewChat({ projectId: input.projectId, harness: input.harness, model: typeof input.model === 'string' ? input.model : null })
  })
  handle('threads.resume', (threadId) => resumeThread(threadId, undefined, undefined, { by: 'user' }))
  handle('threads.interruptedNotice', () => interruptedNotice())
  handle('threads.dismissInterrupted', (threadIds) => dismissInterrupted(threadIds))
  handle('threads.resumeInterrupted', (threadIds) => resumeInterrupted(threadIds))
  handle('threads.setStatus', (threadId, status) => {
    // Locked chat (runs on another device): the change would be lost when fetching it back
    assertThreadUnlocked(threadId)
    const t = getRepo().updateThread(threadId, { status })
    getRepo().addEvent('thread.status', { status, by: 'user' }, t.projectId, threadId)
    emitUi({ type: 'thread.updated', projectId: t.projectId, threadId })
  })
  handle('threads.setReminder', (threadId, at) => {
    const repo = getRepo()
    const cur = repo.getThread(threadId)
    if (!cur) throw new Error(tr('Thread not found'))
    assertThreadUnlocked(threadId)
    const t = repo.updateThread(threadId, at ? { reminderAt: at, status: 'reminder' } : { reminderAt: null, status: cur.status === 'reminder' ? (cur.branch ? 'review' : 'done') : cur.status })
    emitUi({ type: 'thread.updated', projectId: t.projectId, threadId })
  })
  handle('threads.deletePreview', (threadId) => deletePreview(threadId))
  handle('threads.delete', (threadId, confirmed) =>
    deleteThread(threadId, { stop: confirmed?.stop === true, discardChanges: confirmed?.discardChanges === true, trash: (path) => shell.trashItem(path) })
  )
  handle('threads.markRead', (threadId) => {
    const t = getRepo().updateThread(threadId, { unread: false })
    emitUi({ type: 'thread.updated', projectId: t.projectId, threadId })
  })

  handle('pty.open', async (threadId) => {
    // Pushed by hand from here after merging: same state as in the project folder
    if (!isThreadActive(threadId)) await takeOverApplied(threadId)
    return openPty(threadId)
  })
  handle('pty.write', (ptyId, data) => writePty(ptyId, data))
  handle('pty.resize', (ptyId, cols, rows) => resizePty(ptyId, cols, rows))
  handle('pty.close', (ptyId) => closePty(ptyId))

  handle('harness.list', () => listHarnesses())
  handle('harness.refresh', () => refreshHarnesses())
}
