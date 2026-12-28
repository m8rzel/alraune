// Live state of the pull requests currently shown somewhere. All links share one store and one timer: open ones are asked
// for often, finished ones rarely, nothing while the window is hidden. Coming back to the window asks right away, so a
// pull request merged on GitHub shows as merged at once.
import type { PullRequestInfo } from '@shared/pull-requests'

const OPEN_MS = 15_000
const SETTLED_MS = 5 * 60_000
/** gh missing, not signed in, offline or no access. */
const UNKNOWN_MS = 60_000
/** On return to the window: only skip what was asked for just now. */
const RETURN_MS = 2_000
/** Collects the links of a view; an address that is still being written has changed again by then. */
const COLLECT_MS = 250
const MAX_PER_REQUEST = 50

type Fetch = (keys: string[]) => Promise<Record<string, PullRequestInfo>>

export function createPullRequestStore(fetchStates: Fetch, hidden: () => boolean) {
  const info = new Map<string, PullRequestInfo>()
  const askedAt = new Map<string, number>()
  const shown = new Map<string, Set<() => void>>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let busy = false

  const dueAt = (key: string): number => {
    const at = askedAt.get(key)
    if (at === undefined) return 0
    const state = info.get(key)?.state
    return at + (!state ? UNKNOWN_MS : state === 'merged' || state === 'closed' ? SETTLED_MS : OPEN_MS)
  }

  const plan = (): void => {
    if (timer) clearTimeout(timer)
    timer = null
    if (busy || hidden() || !shown.size) return
    const next = Math.min(...[...shown.keys()].map(dueAt))
    timer = setTimeout(() => void ask([...shown.keys()].filter((k) => dueAt(k) <= Date.now())), Math.max(COLLECT_MS, next - Date.now()))
  }

  const ask = async (due: string[]): Promise<void> => {
    const keys = due.slice(0, MAX_PER_REQUEST)
    if (busy || !keys.length) return plan()
    busy = true
    const res = await fetchStates(keys).catch(() => ({}) as Record<string, PullRequestInfo>)
    busy = false
    for (const key of keys) {
      askedAt.set(key, Date.now())
      const next = res[key]
      // Not readable right now: the last known state stays
      if (!next || JSON.stringify(next) === JSON.stringify(info.get(key))) continue
      info.set(key, next)
      shown.get(key)?.forEach((fn) => fn())
    }
    plan()
  }

  return {
    get: (key: string): PullRequestInfo | undefined => info.get(key),
    subscribe: (key: string, fn: () => void): (() => void) => {
      const set = shown.get(key) ?? new Set()
      shown.set(key, set.add(fn))
      plan()
      return () => {
        set.delete(fn)
        if (!set.size && shown.get(key) === set) shown.delete(key)
        plan()
      }
    },
    /** Window visible or focused again. */
    returned: (): void => {
      if (hidden()) return
      void ask([...shown.keys()].filter((k) => Date.now() - (askedAt.get(k) ?? 0) > RETURN_MS))
    }
  }
}
