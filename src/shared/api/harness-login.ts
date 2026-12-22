// IPC channels and types: login states of the harnesses (card with command, automatic rechecking).
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { HarnessId, HarnessInfo } from '../types'

/** Note for a harness that is not signed in. Leitstand never signs in by itself. */
export interface HarnessLoginHint {
  harness: HarnessId
  label: string
  /** Exactly this command is run in the user's own terminal, e.g. `opencode auth login`. */
  command: string
  /** What to do afterwards, one sentence. */
  after: string
  /** true = harness also works without a login (e.g. OpenCode with local models). */
  optional: boolean
}

export interface HarnessRecheckResult {
  list: HarnessInfo[]
  /** Harnesses whose detection has changed. */
  changed: HarnessId[]
  /** Harnesses that have just been signed in (login needed before, not anymore). */
  loggedIn: HarnessId[]
}

export interface HarnessLoginApi {
  /** Login notes of all installed harnesses that are not signed in (from the cache). */
  'harness.loginHints': () => HarnessLoginHint[]
  /** Re-detect only these harnesses (cheap, for periodic rechecking). Reports harness.updated only on change. */
  'harness.recheck': (ids: HarnessId[]) => HarnessRecheckResult
}
