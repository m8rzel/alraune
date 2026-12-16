// Zuordnung einer Anfrage der Browser-Sitzung zu ihrem Fenster und Entscheidung „laden oder sperren“.
// Ohne Electron, damit testbar; window.ts ruft das aus session.webRequest.onBeforeRequest auf.

export interface RequestPolicyWindow {
  webContentsId: number
  /** Regel des Fensters (fehlt sie: frei). */
  isRequestAllowed?(url: string): boolean
}

/**
 * Darf die Anfrage geladen werden?
 * - Mit Fenster-Zuordnung: die Regel dieses Fensters.
 * - Ohne Zuordnung (Service Worker u. Ä., oder Fenster schon zu): strengste Regel – alle übergebenen Fenster (der
 *   Aufrufer reicht nur die derselben Sitzung) und `unowned` müssen zustimmen; window.ts übergibt dafür `() => true`,
 *   die Offline-Sitzung sperrt Nicht-Lokales schon vorher.
 * - Fehler in einer Regel: sperren.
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
