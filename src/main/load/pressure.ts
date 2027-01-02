// How busy is this computer? Basis for the overload protection: admission.ts (starting threads) and heavy-commands.ts
// (builds of threads that already run). Many parallel builds can use up the memory so far that the whole Mac stops
// reacting. Only reads values of the operating system, never touches other processes.
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { cpus, freemem, loadavg, totalmem } from 'node:os'

/** ok = no limits; tight = only a little at a time; critical = nothing heavy on top. */
export type Pressure = 'ok' | 'tight' | 'critical'

export interface Sample {
  /** Share of the memory that is still available (0 to 1). */
  available: number
  /** Memory pressure as macOS reports it: 1 normal, 2 warning, 4 critical. Elsewhere always 1. */
  level: number
  /** Processes waiting for the CPU per core (average of the last minute); 0 on Windows. */
  load: number
}
export interface Measured extends Sample {
  state: Pressure
}

const CALM: Sample = { available: 1, level: 1, load: 0 }
const TIMEOUT_MS = 3000
const FRESH_MS = 2000

/** Leaving a state needs clearly better values than entering it, otherwise starts would flap around the limit. */
export function classify(s: Sample, before: Pressure): Pressure {
  if (s.level >= 4 || s.available < (before === 'critical' ? 0.12 : 0.08)) return 'critical'
  const relaxed = before !== 'ok'
  return s.level >= 2 || s.available < (relaxed ? 0.27 : 0.2) || s.load > (relaxed ? 1.5 : 2.5) ? 'tight' : 'ok'
}

const loadPerCore = (): number => loadavg()[0] / Math.max(1, cpus().length)

async function measureComputer(): Promise<Sample> {
  const load = loadPerCore()
  // Linux: MemAvailable, Windows: available physical memory. On macOS that value leaves out most of what can be freed.
  if (process.platform !== 'darwin') return { available: freemem() / totalmem(), level: 1, load }
  return new Promise((resolve) =>
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level'], { timeout: TIMEOUT_MS }, (err, out) => {
      // Not even this small program gets done in time: the computer is overloaded
      if (err?.killed) return resolve({ available: 0.15, level: 2, load })
      const [level, percent] = String(out).trim().split(/\s+/).map(Number)
      // Not readable (other macOS version): never hold anything back because of that
      resolve(err || !(level > 0) || !(percent >= 0) ? { ...CALM, load } : { available: percent / 100, level, load })
    })
  )
}

/** Tests measure nothing; a test instance can read made-up values from a file. */
async function defaultProbe(): Promise<Sample> {
  if (process.env.VITEST) return CALM
  const file = process.env.LEITSTAND_TEST === '1' ? process.env.LEITSTAND_FAKE_LOAD : undefined
  return file ? { ...CALM, ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<Sample>) } : measureComputer()
}

let probe = defaultProbe
let last: (Measured & { at: number }) | null = null
let running: Promise<Measured> | null = null

/** Current state; several questions at the same time share one measurement. */
export function measure(): Promise<Measured> {
  if (last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last)
  running ??= probe()
    .catch(() => CALM)
    .then((s) => (last = { ...s, state: classify(s, last?.state ?? 'ok'), at: Date.now() }))
    .finally(() => (running = null))
  return running
}

/** For tests only. */
export function setLoadProbe(fn: (() => Sample) | null): void {
  probe = fn ? async () => fn() : defaultProbe
  last = null
  running = null
}
/** For tests only: the next question measures again, the previous state still counts. */
export function expireMeasurement(): void {
  if (last) last.at = 0
}
