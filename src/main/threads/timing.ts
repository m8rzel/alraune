// Antwortzeiten je Lauf: vom Absenden bis zum ersten Lebenszeichen der Harness, zum ersten Text und zum Ende.
// Die Marken landen im thread.run-Ereignis (payload.timing) und im Protokoll – Grundlage für `npm run measure:latency`.

export type TimingMark = 'routing' | 'workdir' | 'connectors' | 'spawn' | 'session' | 'firstText' | 'done'

interface Clock {
  start: number
  marks: Partial<Record<TimingMark, number>>
}

const clocks = new Map<string, Clock>()

/** Startet die Uhr für einen Lauf (Absenden der Nachricht). `start` erlaubt einen früher genommenen Zeitpunkt. */
export function startClock(threadId: string, start = performance.now()): void {
  clocks.set(threadId, { start, marks: {} })
}

/** Setzt eine Marke einmal je Lauf (die erste zählt). */
export function mark(threadId: string, name: TimingMark): void {
  const c = clocks.get(threadId)
  if (c && c.marks[name] === undefined) c.marks[name] = Math.round(performance.now() - c.start)
}

/** Millisekunden seit dem Absenden je Marke; beendet die Uhr. */
export function takeTiming(threadId: string): Partial<Record<TimingMark, number>> | null {
  const c = clocks.get(threadId)
  if (!c) return null
  clocks.delete(threadId)
  return c.marks
}

export function timingLine(threadId: string, harness: string, t: Partial<Record<TimingMark, number>>): string {
  return `[timing] ${threadId} ${harness} ` + Object.entries(t).map(([k, v]) => `${k}=${v}ms`).join(' ')
}
