// IPC für Block 4: Änderungen, Übernehmen/Verwerfen, Pull Request, Kosten. Pfade kommen nur aus der DB.
import { handle } from '../ipc/handle'
import { projectCosts, threadCosts } from './costs'
import { threadDiff, threadFileDiff } from './diff'
import { createPr, prStatus } from './gh'
import { discardThread, mergePreview, mergeThread } from './merge'

export function registerReviewIpc(): void {
  handle('threads.diff', (threadId) => threadDiff(threadId))
  handle('threads.diffFile', (threadId, path, maxLines) => threadFileDiff(threadId, path, maxLines))
  handle('threads.mergePreview', (threadId) => mergePreview(threadId))
  handle('threads.merge', (threadId, mode, message) => mergeThread(threadId, mode, message))
  handle('threads.discard', (threadId) => discardThread(threadId))
  handle('threads.prStatus', (threadId) => prStatus(threadId))
  handle('threads.createPr', (threadId, input) => createPr(threadId, input))
  handle('threads.costs', (threadId) => threadCosts(threadId))
  handle('projects.costs', (projectId) => projectCosts(projectId))
}
