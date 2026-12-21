// Vertrag zwischen Browser-Logik (service.ts, ohne Electron) und dem echten Fenster (window.ts, Electron).
// Der echte Treiber wird in registerBrowserIpc() gesetzt; Tests setzen einen Ersatz.

export interface PageState {
  url: string
  title: string
}

export interface CaptureResult {
  /** PNG, verkleinert, base64 (ohne data:-Präfix). */
  pngBase64: string
  /** Kleines JPEG als data:-URL für die Aktivitätskarte. */
  thumbnailDataUrl: string
  width: number
  height: number
}

export interface WindowOptions {
  /** Fensterschlüssel: Thread-ID oder project:<id>. */
  key: string
  projectId: string
  title: string
  /** Darf die Hauptseite zu dieser Adresse navigieren? (Synchron, für will-navigate/will-redirect.) */
  isUrlAllowed(url: string): boolean
  /**
   * Darf diese Unterressource/Anfrage (Bild, Skript, fetch, XHR, WebSocket, Unterrahmen …) geladen werden?
   * Synchron, für session.webRequest.onBeforeRequest. Fehlt die Funktion, wird nichts zusätzlich geblockt.
   */
  isRequestAllowed?(url: string): boolean
  /** Steht das Projekt gerade auf „Netzwerk: ablehnen“? (Für die WebRTC-Richtlinie des Fensters.) */
  isNetworkDenied?(): boolean
  /** Fenster wurde geschlossen (vom Nutzer oder per close). */
  onClosed(): void
}

export interface BrowserDriver {
  /** Öffnet das Fenster, falls nötig, und lädt die Adresse. Wirft bei Zeitüberschreitung/Fehler. */
  open(opts: WindowOptions, url: string, timeoutMs: number): Promise<PageState>
  has(key: string): boolean
  state(key: string): PageState | null
  /** Führt ein Skript in der isolierten Welt der Hauptseite aus. */
  evaluate<T>(key: string, script: string, timeoutMs: number): Promise<T>
  /** Tippt Text ins fokussierte Element (echte Eingabe-Events). */
  insertText(key: string, text: string): Promise<void>
  pressEnter(key: string): Promise<void>
  /** Wartet kurz, ob eine Navigation beginnt, und dann bis sie fertig ist. */
  settle(key: string, timeoutMs: number): Promise<PageState>
  goBack(key: string, timeoutMs: number): Promise<PageState | null>
  capture(key: string): Promise<CaptureResult>
  /** Letzte blockierte Navigation (Website ohne Erlaubnis), danach zurückgesetzt. */
  takeBlocked(key: string): string | null
  focus(key: string): boolean
  close(key: string): void
  /** Welcher Browser das Fenster zeigt (nur der Router weiß es). */
  engineOf?(key: string): string | null
  /** Fenster-ID im Chrome (gleich der windowId der Erweiterungs-API); null beim eingebauten Browser. */
  windowIdOf?(key: string): Promise<number | null>
  /** Tab-Modus: Kennung des Tabs für die Tab-Gruppe der Erweiterung; null = eigenes Fenster bzw. eingebauter Browser. */
  tabMarkerOf?(key: string): string | null
}

let driver: BrowserDriver | null = null

export function setBrowserDriver(d: BrowserDriver | null): void {
  driver = d
}

export function getBrowserDriver(): BrowserDriver {
  if (!driver) throw new Error('Der eingebaute Browser ist in dieser Umgebung nicht verfügbar.')
  return driver
}

export function hasBrowserDriver(): boolean {
  return !!driver
}
