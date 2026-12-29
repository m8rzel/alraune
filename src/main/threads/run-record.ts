// What was running when the app ended? Every run of this device is recorded in the settings while it lasts, so that the
// next start knows after a crash which threads and coordinator turns to continue, and whether the old harness process
// is still alive (a crashed app cannot end its children). A leftover process is only ever ended by its recorded pid
// together with its start time, never by name; entries of a copied data folder are ignored.
import { execFile } from 'node:child_process'
import { getCtx, getRepo } from '../context'

const RUNS_KEY = 'threads.activeRuns'
const AUTO_KEY = 'threads.autoResume'
const CRASH_RESUMES_KEY = 'threads.crashResumes'

/** Continued by itself this often after a crash within the time window, then only with the button. */
export const CRASH_RESUME_MAX = 2
const CRASH_RESUME_WINDOW_MS = 60 * 60_000

export interface RunRecord {
  /** App process that started the run. */
  owner: number
  /** Work location on another machine: whether the CLI there still runs cannot be told from here. */
  remote?: boolean
  /** The harness was started; without a pid it was not known yet whether and as which process it runs. */
  spawned?: boolean
  pid?: number
  /** Start time of the process as `ps` prints it; identifies it together with the pid. */
  started?: string
}

/** Settings value that only counts in the data folder it was written in (not in a copy, e.g. of a test instance). */
interface Local<T> {
  dir: string
  value: T
}
export function readLocal<T>(key: string, fallback: T): T {
  const v = getRepo().getSetting<Local<T> | null>(key, null)
  return v && v.dir === getCtx().dataDir ? v.value : fallback
}
export function writeLocal<T>(key: string, value: T): void {
  getRepo().setSetting(key, { dir: getCtx().dataDir, value } satisfies Local<T>)
}

const readRuns = () => readLocal<Record<string, RunRecord>>(RUNS_KEY, {})

export function noteRun(id: string, remote = false): void {
  writeLocal(RUNS_KEY, { ...readRuns(), [id]: { owner: process.pid, ...(remote ? { remote } : {}) } })
}

export function forgetRun(id: string): void {
  const all = readRuns()
  if (!all[id]) return
  delete all[id]
  writeLocal(RUNS_KEY, all)
}

/** Right before the harness starts: from now on a process may exist, even if its pid is not recorded yet. */
export function noteSpawn(id: string): void {
  const all = readRuns()
  if (all[id]) writeLocal(RUNS_KEY, { ...all, [id]: { ...all[id], spawned: true, pid: undefined, started: undefined } })
}

/** Records the process of a run. The pid may come a moment later (OpenCode) or change (Claude Code without input stream). */
export function noteRunProcess(id: string, pidOf: () => number | undefined): void {
  const look = async (): Promise<void> => {
    const pid = pidOf()
    const cur = readRuns()
    if (!pid || !cur[id] || (cur[id].pid === pid && cur[id].started)) return
    writeLocal(RUNS_KEY, { ...cur, [id]: { ...cur[id], pid, started: undefined } })
    const started = (await startOf(pid)) ?? undefined
    const all = readRuns()
    if (!all[id] || pidOf() !== pid) return
    writeLocal(RUNS_KEY, { ...all, [id]: { ...all[id], pid, started } })
  }
  const safe = () => void look().catch((err) => console.warn('[threads] Process of the run not recorded:', (err as Error).message))
  safe()
  for (const ms of [1000, 5000, 20_000, 60_000]) setTimeout(safe, ms).unref?.()
}

/** On start: the runs the last app process left behind; the list starts empty again (endLeftovers puts back what still has to be ended). */
export function takeRunRecords(): Record<string, RunRecord> {
  const all = readRuns()
  writeLocal(RUNS_KEY, {})
  return all
}

// ---------------------------------------------------------------------------------------------
// Leftover processes

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Start time of a process; null if it does not exist or cannot be read (Windows). */
export function startOf(pid: number): Promise<string | null> {
  if (process.platform === 'win32') return Promise.resolve(null)
  return new Promise((resolve) =>
    execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 10_000 }, (err, out) => resolve(err ? null : out.trim() || null))
  )
}

/** Ends the harness process of a crashed app. true = certainly gone, so a new run cannot work next to it. */
export async function endLeftover(r: RunRecord, waitMs = 8000): Promise<boolean> {
  if (r.remote) return false
  if (!r.pid) return !r.spawned
  if (!alive(r.pid)) return true
  // Its app still lives (or its pid was given away again): hands off
  if (r.owner === process.pid || alive(r.owner)) return false
  const same = async () => {
    const now = await startOf(r.pid!)
    return now ? now === r.started : alive(r.pid!) ? null : false
  }
  const gone = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((res) => setTimeout(res, 100))) if (!alive(r.pid!)) return true
    return !alive(r.pid!)
  }
  for (const [signal, ms] of [['SIGTERM', waitMs], ['SIGKILL', 2000]] as const) {
    const is = r.started ? await same() : null
    if (is === false) return true // the pid belongs to another process now
    if (is === null) return false // cannot tell
    try {
      process.kill(r.pid, signal)
    } catch {
      return !alive(r.pid)
    }
    if (await gone(ms)) return true
  }
  return false
}

const leftovers = new Map<string, Promise<boolean>>()
export function endLeftovers(records: Record<string, RunRecord>): void {
  leftovers.clear()
  // Stay on record until they are certainly gone, in case the app ends again before that
  const local = Object.entries(records).filter(([, r]) => !r.remote)
  writeLocal(RUNS_KEY, { ...readRuns(), ...Object.fromEntries(local) })
  const repo = getRepo()
  for (const [id, r] of Object.entries(records)) {
    leftovers.set(
      id,
      endLeftover(r)
        .catch(() => false)
        .then((gone) => {
          const now = gone && getRepo() === repo ? readRuns()[id] : null
          if (now && now.owner === r.owner && now.pid === r.pid && now.started === r.started) forgetRun(id)
          return gone
        })
    )
  }
}
/** Resolves when no old process of this run works anymore; false = that is not certain. undefined = there was none. */
export const leftoverGone = (id: string): Promise<boolean> | undefined => leftovers.get(id)

// ---------------------------------------------------------------------------------------------
// Threads that continue by themselves at the next start

/** crash: counts towards the loop protection (a normal quit does not). */
export type AutoResume = Record<string, { crash: boolean }>
export const autoResumeList = (): AutoResume => readLocal<AutoResume>(AUTO_KEY, {})
export const setAutoResumeList = (list: AutoResume): void => writeLocal(AUTO_KEY, list)

/** The thread runs again or the user stopped it: nothing left to continue. */
export function dropAutoResume(id: string): void {
  const all = autoResumeList()
  if (!all[id]) return
  delete all[id]
  setAutoResumeList(all)
}

/** Interrupted threads shown with a button (interrupted.ts). */
export const NOTICE_KEY = 'threads.interruptedNotice'
export interface StoredNotice {
  at: string
  ids: string[]
}
export function dropFromNotice(threadIds: string[]): void {
  const stored = getRepo().getSetting<StoredNotice | null>(NOTICE_KEY, null)
  if (!stored?.ids.some((id) => threadIds.includes(id))) return
  const left = stored.ids.filter((id) => !threadIds.includes(id))
  getRepo().setSetting(NOTICE_KEY, left.length ? { at: stored.at, ids: left } : null)
}

const recent = (times: number[] | undefined) => (times ?? []).filter((x) => Date.now() - x < CRASH_RESUME_WINDOW_MS)
const crashResumes = () => readLocal<Record<string, number[]>>(CRASH_RESUMES_KEY, {})
export const mayResumeAfterCrash = (id: string): boolean => recent(crashResumes()[id]).length < CRASH_RESUME_MAX
export function noteCrashResume(id: string): void {
  const all = crashResumes()
  writeLocal(CRASH_RESUMES_KEY, { ...all, [id]: [...recent(all[id]), Date.now()] })
}
/** Finished normally or continued by the user: start counting from zero. */
export function clearCrashResumes(id: string): void {
  const all = crashResumes()
  if (!all[id]) return
  delete all[id]
  writeLocal(CRASH_RESUMES_KEY, all)
}
