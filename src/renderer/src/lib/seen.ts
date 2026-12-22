// What counts as seen: only what is open while the window is in front (meaning of the dots: statusDots.ts).
import { useEffect, useSyncExternalStore } from 'react'
import type { Thread } from '@shared/types'
import { getPref, PREF, setPref } from './prefs'
import { isNewSince, latestUnread } from './statusDots'

const onFocusChange = (cb: () => void) => {
  window.addEventListener('focus', cb)
  window.addEventListener('blur', cb)
  return () => {
    window.removeEventListener('focus', cb)
    window.removeEventListener('blur', cb)
  }
}

/** Is the window in front? What finishes in the background stays unread until you come back. */
export function useWindowFocused(): boolean {
  return useSyncExternalStore(onFocusChange, () => document.hasFocus())
}

/** Open project in the focused window: remember its unread threads as seen (each thread itself stays unread in the list). */
export function useMarkProjectSeen(projectId: string, threads: Thread[]): void {
  const focused = useWindowFocused()
  const unreadAt = latestUnread(threads)
  useEffect(() => {
    if (!focused) return
    const seen = getPref<Record<string, string>>(PREF.projectSeen, {})
    if (isNewSince(unreadAt, seen[projectId])) setPref(PREF.projectSeen, { ...seen, [projectId]: unreadAt })
  }, [focused, unreadAt, projectId])
}
