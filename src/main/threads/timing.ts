// Response times per run: from sending to the harness's first sign of life, to the first text and to the end.
// The marks end up in the thread.run event (payload.timing) and in the log – basis for `npm run measure:latency`.

export type TimingMark = 'routing' | 'workdir' | 'connectors' | 'spawn' | 'session' | 'firstText' | 'done'

interface Clock {
  start: number
  marks: Partial<Record<TimingMark, number>>
}

const clocks = new Map<string, Clock>()

/** Starts the clock for a run (sending the message). `start` allows a timestamp taken earlier. */
export function startClock(threadId: string, start = performance.now()): void {
  clocks.set(threadId, { start, marks: {} })
}

/** Sets a mark once per run (the first one counts). */
export function mark(threadId: string, name: TimingMark): void {
  const c = clocks.get(threadId)
  if (c && c.marks[name] === undefined) c.marks[name] = Math.round(performance.now() - c.start)
}

/** Milliseconds since sending per mark; stops the clock. */
export function takeTiming(threadId: string): Partial<Record<TimingMark, number>> | null {
  const c = clocks.get(threadId)
  if (!c) return null
  clocks.delete(threadId)
  return c.marks
}

export function timingLine(threadId: string, harness: string, t: Partial<Record<TimingMark, number>>): string {
  return `[timing] ${threadId} ${harness} ` + Object.entries(t).map(([k, v]) => `${k}=${v}ms`).join(' ')
}
