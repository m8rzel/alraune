// Hinweis nach Neustart: welche Threads liefen, als Leitstand beendet wurde (oder abstürzte), und stehen jetzt auf „Gestoppt“.
// Ablauf: beim Beenden merkt rememberRunningAtQuit() die laufenden Threads (vor stopAllThreads). Beim Start sammelt
// collectInterruptedAtStartup() diese plus die von recoverCrashedThreads() angehaltenen in einen Hinweis, der bleibt,
// bis der Nutzer ihn ansieht (dismiss) oder fortsetzt. Fortgesetzte/geänderte Threads fallen von selbst heraus.
import type { InterruptedNotice } from '@shared/api/interrupted'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { isThreadActive, recoverCrashedThreads, resumeThread, threadsPausedForHandoff } from './manager'
import { displayTitle } from '@shared/notice-text'

const QUIT_KEY = 'threads.runningAtQuit'
const NOTICE_KEY = 'threads.interruptedNotice'

interface StoredNotice {
  at: string
  ids: string[]
}

/** Beim Beenden (vor dem Anhalten): laufende bzw. auf eine Karte wartende Threads merken. */
export function rememberRunningAtQuit(): void {
  try {
    const repo = getRepo()
    const ids = repo
      .listThreadsByStatus(['running', 'queued', 'needs_you'])
      .filter((t) => isThreadActive(t.id))
      .map((t) => t.id)
    repo.setSetting(QUIT_KEY, ids)
  } catch (err) {
    console.error('[threads] Laufende Threads beim Beenden nicht gemerkt:', err)
  }
}

/**
 * Beim Start: Absturz-Reste anhalten (recoverCrashedThreads) und zusammen mit den beim Beenden gemerkten Threads
 * als Hinweis speichern. Liefert die Zahl der vom Absturz angehaltenen Threads (wie recoverCrashedThreads).
 */
export function collectInterruptedAtStartup(): number {
  const repo = getRepo()
  const before = new Set(repo.listThreadsByStatus(['running', 'needs_you']).map((t) => t.id))
  const n = recoverCrashedThreads()
  const crashed = [...before].filter((id) => repo.getThread(id)?.status === 'stopped')
  const atQuit = repo.getSetting<string[]>(QUIT_KEY, [])
  repo.setSetting(QUIT_KEY, [])
  const old = repo.getSetting<StoredNotice | null>(NOTICE_KEY, null)
  const ids = [...new Set([...(old?.ids ?? []), ...atQuit, ...crashed])]
  const fresh = atQuit.length + crashed.length > 0
  if (ids.length) repo.setSetting(NOTICE_KEY, { at: fresh ? nowIso() : (old?.at ?? nowIso()), ids })
  return n
}

/** Aktueller Hinweis: nur Threads, die noch „Gestoppt“ sind und nicht für einen Gerätewechsel angehalten wurden. */
export function interruptedNotice(): InterruptedNotice | null {
  const repo = getRepo()
  const stored = repo.getSetting<StoredNotice | null>(NOTICE_KEY, null)
  if (!stored?.ids.length) return null
  const handoff = new Set(threadsPausedForHandoff())
  const threads = stored.ids
    .map((id) => repo.getThread(id))
    .filter((t): t is NonNullable<typeof t> => !!t && t.status === 'stopped' && !handoff.has(t.id) && !isThreadActive(t.id))
    .map((t) => ({ threadId: t.id, projectId: t.projectId, projectName: repo.getProject(t.projectId)?.name ?? '', title: displayTitle(t.title) }))
    .filter((t) => !!t.projectName)
  if (!threads.length) {
    repo.setSetting(NOTICE_KEY, null)
    return null
  }
  return { at: stored.at, threads }
}

export function dismissInterrupted(threadIds?: string[]): void {
  const repo = getRepo()
  if (!threadIds?.length) return repo.setSetting(NOTICE_KEY, null)
  const stored = repo.getSetting<StoredNotice | null>(NOTICE_KEY, null)
  if (!stored) return
  const left = stored.ids.filter((id) => !threadIds.includes(id))
  repo.setSetting(NOTICE_KEY, left.length ? { at: stored.at, ids: left } : null)
}

/** Fortsetzen (alle aus dem Hinweis oder die genannten); erfolgreich fortgesetzte verlassen den Hinweis. */
export async function resumeInterrupted(threadIds?: string[]): Promise<{ resumed: number; failed: { threadId: string; message: string }[] }> {
  const notice = interruptedNotice()
  if (!notice) return { resumed: 0, failed: [] }
  const allowed = new Set(notice.threads.map((t) => t.threadId))
  const ids = (threadIds?.length ? threadIds : [...allowed]).filter((id) => allowed.has(id))
  const failed: { threadId: string; message: string }[] = []
  let resumed = 0
  for (const id of ids) {
    try {
      await resumeThread(id)
      resumed++
    } catch (err) {
      failed.push({ threadId: id, message: (err as Error).message })
    }
  }
  const left = notice.threads.map((t) => t.threadId).filter((id) => !ids.includes(id) || failed.some((f) => f.threadId === id))
  getRepo().setSetting(NOTICE_KEY, left.length ? { at: notice.at, ids: left } : null)
  return { resumed, failed }
}
