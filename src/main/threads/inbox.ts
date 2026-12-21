// Chats ohne Projekt: eingebautes, verstecktes Projekt „Ohne Projekt“ (wird erst beim ersten Chat angelegt).
// Jeder Thread darin arbeitet in einem eigenen Ordner <Datenordner>/scratch/<threadId> (kein Git, kein Worktree).
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { INBOX_COLOR, INBOX_NAME, INBOX_PROJECT_ID, type Project } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { t } from '@shared/i18n'

export { INBOX_NAME }

/**
 * „Ohne Projekt“ – oder die Hülle eines einzeln geteilten Chats (sync/pieces.ts): ein solcher Chat bleibt ein Chat ohne
 * Projekt (eigener Scratch-Ordner, kein Git, kein Worktree), auch bei Empfängern.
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

/** Ordner eines Chats ohne Projekt. Nur [A-Za-z0-9_-] aus der Thread-ID, damit der Pfad den Scratch-Ordner nie verlässt. */
export function scratchDirIn(dataDir: string, threadId: string): string {
  const safe = threadId.replace(/[^A-Za-z0-9_-]/g, '')
  if (!safe) throw new Error(t('Invalid thread ID for the chat folder'))
  return join(dataDir, 'scratch', safe)
}

export function scratchDir(threadId: string): string {
  return scratchDirIn(getCtx().dataDir, threadId)
}

/** Liefert das Inbox-Projekt und legt es beim ersten Aufruf an (immer lokal). */
export function ensureInbox(): Project {
  const repo = getRepo()
  const existing = repo.getProject(INBOX_PROJECT_ID)
  if (existing) return existing
  mkdirSync(scratchRoot(), { recursive: true })
  const p = repo.createProject({ id: INBOX_PROJECT_ID, name: INBOX_NAME, path: scratchRoot(), color: INBOX_COLOR })
  emitUi({ type: 'projects.changed' })
  return p
}

/** Anzahl Einträge im Scratch-Ordner eines Threads (0, wenn er fehlt). */
export function scratchEntryCount(threadId: string): number {
  const dir = scratchDir(threadId)
  if (!existsSync(dir)) return 0
  try {
    return readdirSync(dir).filter((n) => n !== '.DS_Store').length
  } catch {
    return 0
  }
}
