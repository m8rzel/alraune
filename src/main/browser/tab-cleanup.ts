// Closes Chrome tabs that agents no longer need ("My Chrome" and the test Chrome): otherwise every thread that ever
// opened a page leaves a tab in the "Alraune" group. Without Electron, testable. The built-in browser is not affected.
//
// - Thread resolved or deleted, project archived or deleted: the tab goes right away.
// - Thread working, or a browser tool is still running (e.g. waiting for a permission card): the tab stays.
// - Otherwise the agent rests: the tab goes after REST_MS without a browser tool. If the thread waits for the user, after
//   WAITING_MS – they may have been asked to sign in there.
// - A tab the user is looking at stays until they switch to another one.
// If the thread continues later, browser_open simply creates a new tab.
import type { ThreadStatus } from '@shared/types'

export const REST_MS = 10 * 60_000
export const WAITING_MS = 60 * 60_000

/** What a window key belongs to. gone = resolved, deleted or archived. */
export type TabOwner = 'gone' | 'working' | 'waiting' | 'resting'

export function ownerOfThread(status: ThreadStatus | null | undefined): TabOwner {
  if (!status || status === 'done') return 'gone'
  if (status === 'running') return 'working'
  return status === 'needs_you' ? 'waiting' : 'resting'
}

const running = new Map<string, number>()
const lastUse = new Map<string, number>()

/** Runs a browser tool: as long as it runs, the key's tab is not closed. */
export async function whileUsingTab<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  running.set(key, (running.get(key) ?? 0) + 1)
  try {
    return await fn()
  } finally {
    const n = (running.get(key) ?? 1) - 1
    if (n > 0) running.set(key, n)
    else running.delete(key)
    lastUse.set(key, Date.now())
  }
}

export interface TabCleanupDeps {
  /** Keys with an open Chrome tab. */
  keys(): string[]
  owner(key: string): TabOwner
  /** Is it the selected tab of a window the user also uses? */
  inView(key: string): Promise<boolean>
  close(key: string): void
  now?(): number
}

function unneeded(d: TabCleanupDeps, key: string, now: number): boolean {
  if (running.has(key)) return false
  const owner = d.owner(key)
  if (owner === 'working') return false
  if (owner === 'gone') return true
  return now - (lastUse.get(key) ?? 0) >= (owner === 'waiting' ? WAITING_MS : REST_MS)
}

/** Closes the tabs that are no longer needed; returns their keys. */
export async function closeUnneededTabs(d: TabCleanupDeps): Promise<string[]> {
  const now = () => d.now?.() ?? Date.now()
  const closed: string[] = []
  const open = new Set(d.keys())
  for (const key of [...lastUse.keys()]) if (!open.has(key) && !running.has(key)) lastUse.delete(key)
  for (const key of open) {
    if (!unneeded(d, key, now()) || (await d.inView(key))) continue
    // The agent may have continued while we were asking Chrome
    if (!unneeded(d, key, now())) continue
    d.close(key)
    lastUse.delete(key)
    closed.push(key)
  }
  return closed
}
