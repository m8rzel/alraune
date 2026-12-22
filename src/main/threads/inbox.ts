// Chats without a project: built-in, hidden project "Ohne Projekt" (only created with the first chat).
// Each thread in it works in its own folder <data folder>/scratch/<threadId> (no git, no worktree).
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { INBOX_COLOR, INBOX_NAME, INBOX_PROJECT_ID, type Project } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { t } from '@shared/i18n'

export { INBOX_NAME }

/**
 * "Ohne Projekt" – or the shell of an individually shared chat (sync/pieces.ts): such a chat stays a chat without
 * a project (own scratch folder, no git, no worktree), for recipients too.
 */
export function isInbox(projectId: string | null | undefined): boolean {
  if (projectId === INBOX_PROJECT_ID) return true
  if (!projectId) return false
  try {
    const r = getRepo().db.prepare(
      "SELECT 1 FROM share_pieces s JOIN threads t ON t.id = s.item_id AND t.project_id = s.project_id WHERE s.project_id = ? AND s.kind = 'thread'"
    ).get(projectId)
    return !!r
  } catch {
    return false
  }
}

export function scratchRoot(): string {
  return join(getCtx().dataDir, 'scratch')
}

/** Folder of a chat without a project. Only [A-Za-z0-9_-] from the thread ID so the path never leaves the scratch folder. */
export function scratchDirIn(dataDir: string, threadId: string): string {
  const safe = threadId.replace(/[^A-Za-z0-9_-]/g, '')
  if (!safe) throw new Error(t('Invalid thread ID for the chat folder'))
  return join(dataDir, 'scratch', safe)
}

export function scratchDir(threadId: string): string {
  return scratchDirIn(getCtx().dataDir, threadId)
}

/** Returns the inbox project and creates it on first call (always local). */
export function ensureInbox(): Project {
  const repo = getRepo()
  const existing = repo.getProject(INBOX_PROJECT_ID)
  if (existing) return existing
  mkdirSync(scratchRoot(), { recursive: true })
  const p = repo.createProject({ id: INBOX_PROJECT_ID, name: INBOX_NAME, path: scratchRoot(), color: INBOX_COLOR })
  emitUi({ type: 'projects.changed' })
  return p
}

/** Number of entries in a thread's scratch folder (0 if it is missing). */
export function scratchEntryCount(threadId: string): number {
  const dir = scratchDir(threadId)
  if (!existsSync(dir)) return 0
  try {
    return readdirSync(dir).filter((n) => n !== '.DS_Store').length
  } catch {
    return 0
  }
}
