// The app's one store of pull request states (pullRequestStore.ts), connected to the window and to gh.
import { useCallback, useSyncExternalStore } from 'react'
import type { PullRequestInfo } from '@shared/pull-requests'
import { invoke } from './api'
import { createPullRequestStore } from './pullRequestStore'

const store = createPullRequestStore(
  (keys) => invoke('github.pullRequests', keys),
  () => document.hidden
)
if (typeof window !== 'undefined') {
  window.addEventListener('focus', store.returned)
  document.addEventListener('visibilitychange', store.returned)
}

/** State of a pull request (key owner/repo#12), kept up to date while the component is shown; undefined = not known. */
export function usePullRequest(key: string | null): PullRequestInfo | undefined {
  const subscribe = useCallback((fn: () => void) => (key ? store.subscribe(key, fn) : () => {}), [key])
  return useSyncExternalStore(subscribe, () => (key ? store.get(key) : undefined))
}
