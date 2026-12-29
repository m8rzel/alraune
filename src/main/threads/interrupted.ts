// After a restart: threads that were running when Leitstand was quit (or crashed) continue by themselves.
// Flow: on quit, rememberRunningAtQuit() remembers the running threads (before stopAllThreads). On startup,
// collectInterruptedAtStartup() gathers these, the ones paused by recoverCrashedThreads() and the ones whose process was
// ended from outside shortly before. autoResumeInterrupted() then continues them one after another. What must not
// continue by itself (several crashes in a row, old process perhaps still alive, remote location, never got a work
// folder) or fails to start stays in a notice with a button until the user looks at it (dismiss) or resumes.
// Threads the user stopped are in none of these lists.
import type { InterruptedNotice } from '@shared/api/interrupted'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { isThreadActive, isThreadStopping, onRunInterrupted, recoverCrashedThreads, resumeThread, threadsPausedForHandoff } from './manager'
import { NOTICE_KEY, autoResumeList, dropAutoResume, dropFromNotice, endLeftovers, forgetRun, leftoverGone, mayResumeAfterCrash, noteCrashResume, readLocal, setAutoResumeList, takeRunRecords, writeLocal, type StoredNotice } from './run-record'
import { isWaitingForConnection } from './reconnect'
import { displayTitle } from '@shared/notice-text'

const QUIT_KEY = 'threads.runningAtQuit'

/** Ended from outside, but the app lives on for longer than this: then it had nothing to do with the app ending. */
const OUTSIDE_KILL_MS = 5 * 60_000
export const resumeTiming = { startMs: 3000, gapMs: 1500 }

let quitting = false
/** Threads that are about to continue by themselves: not in the notice meanwhile. */
const pendingAuto = new Set<string>()

function addToNotice(ids: string[]): void {
  const repo = getRepo()
  const old = repo.getSetting<StoredNotice | null>(NOTICE_KEY, null)
  repo.setSetting(NOTICE_KEY, { at: nowIso(), ids: [...new Set([...(old?.ids ?? []), ...ids])] })
}

onRunInterrupted((id, remote) => {
  addToNotice([id])
  if (remote) return // only the connection ended here, the CLI at the target may still work
  setAutoResumeList({ ...autoResumeList(), [id]: { crash: true } })
  setTimeout(() => {
    try {
      if (!quitting) dropAutoResume(id)
    } catch {
      /* context gone (tests) */
    }
  }, OUTSIDE_KILL_MS).unref?.()
})

/** On quit (before pausing): remember threads that are running or waiting on a card. */
export function rememberRunningAtQuit(): void {
  quitting = true
  try {
    const repo = getRepo()
    const ids = repo
      .listThreadsByStatus(['running', 'queued', 'needs_you'])
      .filter((t) => (isThreadActive(t.id) && !isThreadStopping(t.id)) || isWaitingForConnection(t.id))
      .map((t) => t.id)
    writeLocal(QUIT_KEY, ids)
    // Waiting for the internet: its process has already ended, nothing to check at the next start
    for (const id of ids) if (isWaitingForConnection(id)) forgetRun(id)
  } catch (err) {
    console.error('[threads] Running threads not recorded on quit:', err)
  }
}

/**
 * On startup: pause crash leftovers (recoverCrashedThreads) and store them together with the threads remembered on quit
 * as a notice. Those that may continue by themselves wait for autoResumeInterrupted(). Returns the number of threads
 * paused due to the crash (like recoverCrashedThreads).
 */
export function collectInterruptedAtStartup(): number {
  const repo = getRepo()
  const before = new Set(repo.listThreadsByStatus(['running', 'queued', 'needs_you']).map((t) => t.id))
  const records = takeRunRecords()
  endLeftovers(records)
  const stored = repo.getSetting<string[] | object>(QUIT_KEY, [])
  const atQuit = Array.isArray(stored) ? stored : readLocal<string[]>(QUIT_KEY, []) // list without folder: written by an older version
  writeLocal(QUIT_KEY, [])
  // Crash leftovers only if this app process really ran them (not e.g. a state synced from another device)
  const candidates = new Map<string, { crash: boolean }>(Object.entries(autoResumeList()))
  for (const [id, r] of Object.entries(records)) if (before.has(id) && !r.remote) candidates.set(id, { crash: true })
  for (const id of atQuit) candidates.set(id, { crash: false })
  const handoff = new Set(threadsPausedForHandoff())
  const auto = Object.fromEntries([...candidates].filter(([id, c]) => !!repo.getThread(id)?.worktreePath && !handoff.has(id) && (!c.crash || mayResumeAfterCrash(id))))
  setAutoResumeList(auto)
  quitting = false
  pendingAuto.clear()
  for (const id of Object.keys(auto)) pendingAuto.add(id)
  const n = recoverCrashedThreads(pendingAuto)
  const crashed = [...before].filter((id) => repo.getThread(id)?.status === 'stopped')
  const old = repo.getSetting<StoredNotice | null>(NOTICE_KEY, null)
  const ids = [...new Set([...(old?.ids ?? []), ...atQuit, ...crashed])]
  const fresh = atQuit.length + crashed.length > 0
  if (ids.length) repo.setSetting(NOTICE_KEY, { at: fresh ? nowIso() : (old?.at ?? nowIso()), ids })
  return n
}

/** After the start: continues the collected threads one after another, so that many at once do not overload the computer. */
export async function autoResumeInterrupted(): Promise<number> {
  const repo = getRepo()
  let resumed = 0
  for (const [id, { crash }] of Object.entries(autoResumeList())) {
    if (quitting || getRepo() !== repo) break // the rest stays on the list for the next start
    if (!pendingAuto.has(id)) continue
    try {
      const waiting = () => autoResumeList()[id] && repo.getThread(id)?.status === 'stopped' && !isThreadActive(id)
      if (!waiting()) continue // meanwhile continued, stopped or dismissed by the user
      if ((await leftoverGone(id)) === false) {
        console.warn('[threads] Not continued by itself: the previous process may still be running')
        dropAutoResume(id)
        continue
      }
      if (quitting) break
      if (!waiting()) continue
      if (crash) noteCrashResume(id)
      await resumeThread(id, undefined, undefined, { auto: true })
      resumed++
    } catch (err) {
      console.warn('[threads] Not continued by itself:', (err as Error).message)
      dropAutoResume(id)
    } finally {
      pendingAuto.delete(id)
      const t = repo.getThread(id)
      if (t) emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: id }) // notice shows what is left
    }
    await new Promise((r) => setTimeout(r, resumeTiming.gapMs))
  }
  if (!quitting && getRepo() === repo) pendingAuto.clear()
  return resumed
}

/** Current notice: only threads that are still "Gestoppt" and weren't paused for a device switch. */
export function interruptedNotice(): InterruptedNotice | null {
  const repo = getRepo()
  const stored = repo.getSetting<StoredNotice | null>(NOTICE_KEY, null)
  if (!stored?.ids.length) return null
  const handoff = new Set(threadsPausedForHandoff())
  const threads = stored.ids
    .map((id) => repo.getThread(id))
    .filter((t): t is NonNullable<typeof t> => !!t && t.status === 'stopped' && !handoff.has(t.id) && !isThreadActive(t.id) && !pendingAuto.has(t.id))
    .map((t) => ({ threadId: t.id, projectId: t.projectId, projectName: repo.getProject(t.projectId)?.name ?? '', title: displayTitle(t.title) }))
    .filter((t) => !!t.projectName)
  if (!threads.length) {
    if (!stored.ids.some((id) => pendingAuto.has(id) || isThreadActive(id))) repo.setSetting(NOTICE_KEY, null)
    return null
  }
  return { at: stored.at, threads }
}

export function dismissInterrupted(threadIds?: string[]): void {
  const repo = getRepo()
  const gone = threadIds?.length ? threadIds : (repo.getSetting<StoredNotice | null>(NOTICE_KEY, null)?.ids ?? [])
  for (const id of threadIds?.length ? threadIds : Object.keys(autoResumeList())) if (!pendingAuto.has(id)) dropAutoResume(id)
  if (threadIds?.length) dropFromNotice(threadIds)
  else repo.setSetting(NOTICE_KEY, null)
  // The notice is on the Mac and on the phone: hidden in one place, it goes in the other too
  for (const id of gone) {
    const th = repo.getThread(id)
    if (th) emitUi({ type: 'thread.updated', projectId: th.projectId, threadId: id })
  }
}

/** Resume (all from the notice or the given ones); successfully resumed ones leave the notice. */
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
  const done = ids.filter((id) => !failed.some((f) => f.threadId === id))
  if (done.length) dismissInterrupted(done)
  return { resumed, failed }
}
