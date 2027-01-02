// Builds and test runs of threads that already work. Before a harness runs a shell command, its hook asks Alraune
// (permissions/kill-guard.ts). Commands known to be heavy get one of a few places there; without a free place the hook
// waits and asks again, before the command has started, so nothing is ever interrupted. With room on the computer more
// than these places run at the same time. Gemini has no such hook; builds inside unknown scripts are not recognised.
import { cpus } from 'node:os'
import { PRODUCT_NAME } from '@shared/brand'
import { measure } from './pressure'

/** Answer to the hook: ask again in a moment. */
export const WAIT = '__alraune_wait__'

const TIMING = {
  /** Longest wait; stays below the time limit of the hooks (kill-guard.ts). */
  maxWaitMs: 9 * 60_000,
  /** With room on the computer: pause between two starts beyond the places. */
  gapMs: 3_000,
  /** No longer asked about for this long: the harness gave up. */
  goneMs: 20_000,
  /** A place is given back with the result of the command; at the latest after this time. */
  holdMs: 15 * 60_000,
  /** The result of a background command comes at once although it still works. */
  backgroundMs: 5 * 60_000
}
const timing = { ...TIMING }
/** For tests only; also forgets all places. */
export function resetHeavyCommands(over: Partial<typeof TIMING> = {}): void {
  Object.assign(timing, TIMING, over)
  holds.clear()
  waiting.clear()
  lastStart = 0
}

export const heavySlots = (cores = cpus().length): number => Math.min(4, Math.max(2, Math.floor(cores / 6)))

const SCRIPT = String.raw`(?:build|test|typecheck|check|lint|dist|package|bundle|compile|e2e)(?:[:\w-]*)`
const HEAVY = new RegExp(
  // Only where a command begins (also behind sudo, npx, variables …), not in the middle of a commit message
  String.raw`(?:^|[\n;&|(\x60]|\s["']?-\w{0,3}c["']?\s+["']|\b(?:npx|bunx|(?:npm|pnpm|yarn|bun)\s+(?:exec|dlx|x)|sudo|time|exec|nice|nohup|env|command|caffeinate|timeout|then|do)\s+(?:(?:-\S+|\d+\w?)\s+){0,4}|\b\w{1,60}=\S{0,300}\s+)[ \t]*(?:[^\s;&|"']{0,200}/)?(?:` +
    [
      String.raw`go\s+(?:-C\s+\S+\s+)?(?:build|test|vet|install|run|generate)`,
      String.raw`cargo\s+(?:\+\S+\s+)?(?:build|test|check|clippy|run|bench|install|nextest|doc)`,
      String.raw`(?:npm|pnpm|yarn|bun)\s+(?:(?:-[\w-]+(?:[=\s]\S+)?|run|exec|workspaces?)\s+){0,6}${SCRIPT}`,
      String.raw`(?:next|vite|electron-vite|nuxt|astro|ng|expo|turbo|nx|webpack|rollup)\s+(?:run\s+)?(?:build|test|export|bundle)`,
      String.raw`(?:tsc|vitest|jest|playwright\s+test|webpack|electron-builder|electron-rebuild|golangci-lint|pytest|make|gmake|ninja|xcodebuild|bazel|bazelisk|gradle|gradlew|mvn|mvnw|goreleaser)`,
      String.raw`cmake\s+--build`,
      String.raw`swift\s+(?:build|test|run)`,
      String.raw`dotnet\s+(?:build|test|publish|run)`,
      String.raw`docker\s+(?:buildx\s+|compose\s+(?:\S+\s+){0,6}?)?(?:build|bake)`
    ].join('|') +
    String.raw`)(?=$|[\s;&|)"'])`
)
/** Does this command usually load the computer for a while? */
export const isHeavyCommand = (command: string): boolean => HEAVY.test(command.slice(0, 20_000))

interface Hold {
  threadId: string
  until: number
  background: boolean
}
const holds = new Map<string, Hold>()
const waiting = new Map<string, { threadId: string; since: number; seen: number }>()
let lastStart = 0

interface Host {
  /** Does this thread still work? Otherwise nobody waits for the answer. */
  works: (threadId: string) => boolean
  /** Show that a command of the thread waits, or no longer does. */
  showWaiting: (threadId: string, waits: boolean) => void
}
let host: Host = { works: () => true, showWaiting: () => {} }
export function setHeavyCommandHost(h: Host): void {
  host = h
}

export interface HeavyCall {
  threadId: string
  command: string
  /** ID of the tool step, if the harness names one. */
  toolId?: string
  background?: boolean
}

/** Empty = go ahead, WAIT = ask again, everything else is a message for the agent (the command does not run). */
export async function askForPlace(c: HeavyCall): Promise<string> {
  if (!isHeavyCommand(c.command) || !host.works(c.threadId)) return ''
  const key = `${c.threadId}\n${c.toolId ?? c.command}`
  const { state, load, available } = await measure()
  const now = Date.now()
  if (!host.works(c.threadId)) return '' // ended while measuring: nobody would give the place back
  for (const [k, h] of holds) if (now > h.until) holds.delete(k)
  for (const [k, w] of waiting)
    if (now - w.seen > timing.goneMs) {
      waiting.delete(k)
      stopShowing(w.threadId)
    }
  const mine = waiting.get(key) ?? { threadId: c.threadId, since: now, seen: now }
  const first = [...waiting.keys()][0] ?? key
  // Each place counts for one build. More only while the computer really has room, and not all in the same moment.
  const places = state === 'ok' ? heavySlots() : state === 'tight' ? 1 : 0
  const room = state === 'ok' && load < 0.8 && available > 0.4 && now - lastStart >= timing.gapMs
  const late = now - mine.since >= timing.maxWaitMs
  if (first === key && (holds.size < places || room)) {
    waiting.delete(key)
    stopShowing(c.threadId)
    holds.set(key, { threadId: c.threadId, until: now + (c.background ? timing.backgroundMs : timing.holdMs), background: !!c.background })
    lastStart = now
    return ''
  }
  if (late) {
    waiting.delete(key)
    stopShowing(c.threadId)
    return `Not started by ${PRODUCT_NAME}: this computer is overloaded, and another build could bring it down. Nothing is wrong with the command. Go on with work that needs no build and try it again in a few minutes; do not work around this.`
  }
  waiting.set(key, { ...mine, seen: now })
  host.showWaiting(c.threadId, true)
  return WAIT
}

const stopShowing = (threadId: string): void => {
  if (![...waiting.values()].some((w) => w.threadId === threadId)) host.showWaiting(threadId, false)
}

/** A tool step is done (no step open anymore: all of them). Commands in the background keep their place for a while. */
export function commandDone(threadId: string, toolId: string, noneOpen: boolean): void {
  for (const [k, h] of holds) if (h.threadId === threadId && !h.background && (noneOpen || k === `${threadId}\n${toolId}`)) holds.delete(k)
}

/** The run is over: its places and waiting commands are gone. */
export function forgetCommands(threadId: string): void {
  for (const map of [holds, waiting]) for (const [k, v] of map) if (v.threadId === threadId) map.delete(k)
}
