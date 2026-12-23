// Which dot a thread gets and whether it waits for you. No app imports, so the tests of the Mac app can load it.
import type { Thread, ThreadStatus } from '../api/contract'

/**
 * run/wait/off/err: Verbindungs- und Connector-Status. Für Threads die Punkte wie auf dem Mac (lib/statusDots.ts):
 * busy = grau pulsierend (arbeitet), new = blau (Neues, noch nicht geöffnet), wait = bernstein (wartet auf deine
 * Antwort), none = kein Punkt. „Auf anderem Gerät“ fehlt, weil der Thread-Vertrag lockedByDevice nicht kennt.
 */
export type DotKind = 'run' | 'wait' | 'off' | 'err' | 'busy' | 'new' | 'none'

/** Punkt einer Thread-Zeile, Bedeutung und Reihenfolge wie chatDot auf dem Mac. */
export function threadDot(th: Pick<Thread, 'status' | 'unread'>): DotKind {
  if (needsYou(th.status)) return 'wait'
  if (th.status === 'running' || th.status === 'queued') return 'busy'
  return th.unread ? 'new' : 'none'
}

/** Only an open question or decision counts. A finished thread (review) is news at most, it does not wait for you. */
export const needsYou = (s: ThreadStatus) => s === 'needs_you'
