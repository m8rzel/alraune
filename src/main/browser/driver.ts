// Contract between the browser logic (service.ts, without Electron) and the real window (window.ts, Electron).
// The real driver is set in registerBrowserIpc(); tests set a substitute.

export interface PageState {
  url: string
  title: string
}

export interface CaptureResult {
  /** PNG, downscaled, base64 (without data: prefix). */
  pngBase64: string
  /** Small JPEG as a data: URL for the activity card. */
  thumbnailDataUrl: string
  width: number
  height: number
}

export interface WindowOptions {
  /** Window key: thread ID or project:<id>. */
  key: string
  projectId: string
  title: string
  /** May the main page navigate to this address? (Synchronous, for will-navigate/will-redirect.) */
  isUrlAllowed(url: string): boolean
  /**
   * May this subresource/request (image, script, fetch, XHR, WebSocket, subframe …) be loaded?
   * Synchronous, for session.webRequest.onBeforeRequest. If the function is missing, nothing extra is blocked.
   */
  isRequestAllowed?(url: string): boolean
  /** Is the project currently set to "Network: deny"? (For the window's WebRTC policy.) */
  isNetworkDenied?(): boolean
  /** Window was closed (by the user or via close). */
  onClosed(): void
}

export interface BrowserDriver {
  /** Opens the window if needed and loads the address. Throws on timeout/error. */
  open(opts: WindowOptions, url: string, timeoutMs: number): Promise<PageState>
  has(key: string): boolean
  state(key: string): PageState | null
  /** Runs a script in the isolated world of the main page. */
  evaluate<T>(key: string, script: string, timeoutMs: number): Promise<T>
  /** Types text into the focused element (real input events). */
  insertText(key: string, text: string): Promise<void>
  pressEnter(key: string): Promise<void>
  /** Waits briefly for a navigation to begin, and then until it is done. */
  settle(key: string, timeoutMs: number): Promise<PageState>
  goBack(key: string, timeoutMs: number): Promise<PageState | null>
  capture(key: string): Promise<CaptureResult>
  /** Last blocked navigation (website without permission), reset afterwards. */
  takeBlocked(key: string): string | null
  focus(key: string): boolean
  close(key: string): void
  /** Which browser shows the window (only the router knows). */
  engineOf?(key: string): string | null
  /** Window ID in Chrome (same as the extension API's windowId); null for the built-in browser. */
  windowIdOf?(key: string): Promise<number | null>
  /** Tab mode: ID of the tab for the extension's tab group; null = own window or built-in browser. */
  tabMarkerOf?(key: string): string | null
  /** Is this tab the selected one in a window the user also uses? false = no or unknown. */
  inView?(key: string): Promise<boolean>
}

let driver: BrowserDriver | null = null

export function setBrowserDriver(d: BrowserDriver | null): void {
  driver = d
}

export function getBrowserDriver(): BrowserDriver {
  if (!driver) throw new Error('The built-in browser is not available in this environment.')
  return driver
}

export function hasBrowserDriver(): boolean {
  return !!driver
}
