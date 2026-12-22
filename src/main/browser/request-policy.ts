// Mapping a request of the browser session to its window and deciding "load or block".
// Without Electron, so it is testable; window.ts calls this from session.webRequest.onBeforeRequest.

export interface RequestPolicyWindow {
  webContentsId: number
  /** The window's rule (if missing: allowed). */
  isRequestAllowed?(url: string): boolean
}

/**
 * May the request be loaded?
 * - With a window mapping: that window's rule.
 * - Without a mapping (service workers and the like, or window already closed): strictest rule – all passed windows (the
 *   caller only passes those of the same session) and `unowned` must agree; window.ts passes `() => true` for that,
 *   the offline session already blocks non-local requests beforehand.
 * - Error in a rule: block.
 */
export function decideRequest(
  windows: RequestPolicyWindow[],
  webContentsId: number | undefined,
  url: string,
  unowned: (url: string) => boolean
): boolean {
  try {
    const owner = webContentsId === undefined ? undefined : windows.find((w) => w.webContentsId === webContentsId)
    if (owner) return owner.isRequestAllowed?.(url) ?? true
    return windows.every((w) => w.isRequestAllowed?.(url) ?? true) && unowned(url)
  } catch {
    return false
  }
}
