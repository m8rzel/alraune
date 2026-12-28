// Threads that lost the internet (lid closed, Wi-Fi gone, VPN dropped) continue by themselves as soon as the Mac is back
// online. The thread manager decides what counts as a lost connection and how the thread continues; this file only keeps
// the list of waiting threads and the clock. In memory only: after an app restart the threads are "queued" leftovers and
// show up in the notice with the button (interrupted.ts).
import { isOnline } from '../net/online'

const TIMING = {
  /** How often waiting threads are checked. */
  tickMs: 5_000,
  /** Pause after the network is back: DNS, VPN and Wi-Fi need a moment. */
  settleMs: 4_000,
  /** Online, but the provider still can't be reached: pause before attempt 1, 2, 3 …; after the last one the thread fails. */
  delaysMs: [5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000, 300_000, 300_000],
  /** After waking up: a run without any sign of life for this long hangs on a dead connection. */
  stallMs: 180_000,
  /** Output this long after waking up shows that the connection works again. */
  aliveMs: 60_000,
  /** A run that worked for this long before the connection broke starts counting attempts from zero. */
  healthyMs: 300_000
}
export type ReconnectTiming = typeof TIMING
export const reconnectTiming: ReconnectTiming = { ...TIMING }

/** For tests only. */
export function setReconnectTiming(over: Partial<ReconnectTiming> | null): void {
  Object.assign(reconnectTiming, TIMING, over ?? {})
}

const CONNECTION_RE =
  /ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNABORTED|ETIMEDOUT|ENETUNREACH|ENETDOWN|EHOSTUNREACH|EPIPE|UND_ERR_(CONNECT|SOCKET|HEADERS|BODY)|fetch failed|connection error|unable to connect|cannot connect to api|error sending request|stream disconnected before completion|socket (hang up|connection was closed)|connection (was )?(lost|reset|closed|timed out)|request timed out|operation timed out|network (error|is unreachable|connection was lost)|could not resolve host|no route to host|broken pipe|internet connection/i
/** A refused connection is a wrong address or a service that is off, and so is anything on this computer. */
const NOT_CONNECTION_RE = /refused|\blocalhost\b|\b127\.0\.0\.1\b/i

/** Does this error message of a CLI say that the network broke away? */
export const isConnectionError = (message: string): boolean => CONNECTION_RE.test(message) && !NOT_CONNECTION_RE.test(message)

export const mayRetry = (attempt: number): boolean => attempt < reconnectTiming.delaysMs.length

interface Waiting {
  notBefore: number
  /** Called once when it is time; the argument says whether the computer really was offline in the meantime. */
  go: (wasOffline: boolean) => void
  wasOffline: boolean
}
const waiting = new Map<string, Waiting>()
let timer: ReturnType<typeof setInterval> | null = null

export function waitForConnection(threadId: string, attempt: number, go: Waiting['go']): void {
  const delay = reconnectTiming.delaysMs[Math.min(attempt, reconnectTiming.delaysMs.length - 1)]
  waiting.set(threadId, { notBefore: Date.now() + delay, go, wasOffline: !isOnline() })
  timer ??= setInterval(tick, reconnectTiming.tickMs)
  timer.unref?.()
}

export const isWaitingForConnection = (threadId: string): boolean => waiting.has(threadId)
export const waitingForConnection = (): string[] => [...waiting.keys()]

export function cancelWaiting(threadId: string): void {
  waiting.delete(threadId)
  if (waiting.size || !timer) return
  clearInterval(timer)
  timer = null
}

function tick(): void {
  const online = isOnline()
  for (const [id, w] of [...waiting]) {
    if (!online) {
      w.wasOffline = true
      w.notBefore = Date.now() + reconnectTiming.settleMs
    } else if (Date.now() >= w.notBefore) {
      cancelWaiting(id)
      try {
        w.go(w.wasOffline)
      } catch (err) {
        console.error('[threads] Not continued after the connection came back:', err)
      }
    }
  }
}

/** The computer woke up: don't sit out a long pause between attempts. */
export function hurryWaiting(): void {
  for (const w of waiting.values()) w.notBefore = Math.min(w.notBefore, Date.now() + reconnectTiming.settleMs)
}
