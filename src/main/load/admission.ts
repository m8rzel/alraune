// How many threads may start working on this computer, across all projects and harnesses? As long as the computer has
// room, every thread starts at once. If it gets tight, further ones wait in order and start by themselves, one at a time
// and each after a new measurement. A waiting thread already counts as a run (threads/manager.ts), only its harness has
// not started: stop, new messages, quit and crash work as with any other run.
import { measure, type Pressure } from './pressure'

const TIMING = {
  /** How often the computer is measured while threads wait. */
  tickMs: 5_000,
  /** Pause between two starts from the queue, so that the load of the previous one shows in the measurement. */
  gapMs: 15_000
}
export const admissionTiming = { ...TIMING }
/** For tests only. */
export function setAdmissionTiming(over: Partial<typeof TIMING> | null): void {
  Object.assign(admissionTiming, TIMING, over ?? {})
}

/** So many threads work at the same time in each state. One always may, otherwise nothing would ever continue. */
const LIMIT: Record<Pressure, number> = { ok: Infinity, tight: 2, critical: 1 }
/** Threads that continue by themselves after a restart: so many at once, the others one after another. */
const GENTLE_LIMIT = 2

export type WaitReason = 'busy' | 'turn'
interface Waiter {
  onWait: (reason: WaitReason) => void
  done: (admitted: boolean) => void
}

/** Threads that may work, with the question whether they only wait for the user right now. */
const admitted = new Map<string, () => boolean>()
const waiters = new Map<string, Waiter & { resting: () => boolean }>()
let lastStart = 0
let timer: ReturnType<typeof setInterval> | null = null
let ticking = false

const working = (): number => [...admitted.values()].filter((resting) => !resting()).length

export interface EnterOptions {
  /** Waits for an answer of the user and therefore does not count as working. */
  resting: () => boolean
  /** Called while the thread waits (repeatedly) with the reason to show. */
  onWait: (reason: WaitReason) => void
  /** Continues by itself after a restart: staggered even if there is room. */
  gentle?: boolean
}

/** true = may start right away; otherwise resolves as soon as it may. false = no longer wanted (leave). */
export function enter(id: string, o: EnterOptions): true | Promise<boolean> {
  if (waiters.size || working() > 0) return queueUp(id, o)
  admit(id, o.resting)
  return true
}

function admit(id: string, resting: () => boolean): void {
  waiters.delete(id)
  admitted.set(id, resting)
  lastStart = Date.now()
}

async function queueUp(id: string, o: EnterOptions): Promise<boolean> {
  let done!: (admitted: boolean) => void
  const result = new Promise<boolean>((r) => (done = r))
  const waiter = { onWait: o.onWait, done, resting: o.resting }
  // On the list before measuring, so that it can be called off in the meantime and keeps its place
  waiters.set(id, waiter)
  const { state } = await measure()
  if (waiters.get(id) !== waiter) return result
  const first = waiters.keys().next().value === id
  if (o.gentle ? first && working() < Math.min(GENTLE_LIMIT, LIMIT[state]) : state === 'ok' || (first && working() < LIMIT[state])) {
    admit(id, o.resting)
    return true
  }
  o.onWait(state === 'ok' ? 'turn' : 'busy')
  timer ??= setInterval(() => void tick(), admissionTiming.tickMs)
  timer.unref?.()
  return result
}

/** The run is over or was stopped while waiting. */
export function leave(id: string): void {
  admitted.delete(id)
  const w = waiters.get(id)
  waiters.delete(id)
  w?.done(false)
}

async function tick(): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const { state } = await measure()
    const next = waiters.entries().next().value
    if (next && working() < LIMIT[state] && Date.now() - lastStart >= admissionTiming.gapMs) {
      const [id, w] = next
      admit(id, w.resting)
      w.done(true)
    }
    for (const w of waiters.values()) w.onWait(state === 'ok' ? 'turn' : 'busy')
  } catch (err) {
    console.error('[load] Waiting threads not checked:', err)
  } finally {
    ticking = false
    if (!waiters.size && timer) {
      clearInterval(timer)
      timer = null
    }
  }
}
