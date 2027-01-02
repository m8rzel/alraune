// Modest defaults for everything a harness run starts on this computer. They are inherited by all child processes, so
// they hold for every harness. Values of the user or the project always win.
import { cpus, setPriority, totalmem } from 'node:os'

/** Half of the cores, fewer with little memory (a Go compiler or linker easily needs several hundred MB). */
export const buildParallelism = (cores = cpus().length, memoryBytes = totalmem()): number =>
  Math.max(1, Math.min(cores, Math.max(2, Math.min(Math.floor(cores / 2), Math.floor(memoryBytes / 2 ** 30 / 4)))))

/**
 * GOMAXPROCS also sets the default of `go build -p`, i.e. how many compilers and linkers run side by side; an explicit -p
 * (command line, GOFLAGS) still counts. Deliberately not through GOFLAGS: as a variable it would hide the value the user
 * saved with `go env -w`. Other tools have no variable that leaves the settings of the project alone (CARGO_BUILD_JOBS
 * overrides .cargo/config.toml, VITEST_MAX_WORKERS the Vitest config, MAKEFLAGS=-j makes make parallel in the first place).
 */
export const runLimitsEnv = (env: NodeJS.ProcessEnv = process.env): Record<string, string> => (env.GOMAXPROCS ? {} : { GOMAXPROCS: String(buildParallelism()) })

/** Lower priority than the system and the user's programs, inherited by every build. Only noticeable when the CPU is full. */
const NICE = 5
export function lowerPriority(pid: number | undefined): void {
  if (!pid || process.platform === 'win32') return
  try {
    setPriority(pid, NICE)
  } catch {
    /* already ended or not allowed */
  }
}
