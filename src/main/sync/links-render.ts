// Skriptseiten ohne Live-Laufzeit für einen Lese-Link einmal unsichtbar laufen lassen und den fertigen Stand erfassen.
// Wie bei den Miniaturen (hub/thumbnail-render.ts): unsichtbares Fenster (Sandbox, ohne Preload, ohne Navigation), darin
// die Seite in <iframe sandbox="allow-scripts"> (eigener, undurchsichtiger Ursprung; Netz sperrt die CSP des Schemas).
// Der Hauptprozess liest den DOM über den Unterrahmen (webFrameMain.executeJavaScript) – in die Seite kommt kein Skript.
// Live-Seiten (alraune.json) nicht hier: deren Daten gibt es nur über die Brücke der geöffneten Vorschau.
import { BrowserWindow } from 'electron'
import type { RenderedPage } from '@shared/api/share'
import { ARTIFACT_SCHEME } from '../artifact-protocol'
import { framed } from '../hub/thumbnail-render'
import { SERIALIZE_PAGE } from '../runtime/page-snapshot'
import { t } from '@shared/i18n'

const LIMIT_MS = 15_000
/** Nach dem Laden kurz warten: Skripte zeichnen oft erst danach (Diagramme, nachgeladene Teile) */
const SETTLE_MS = 1_500

/** Fertig gerenderter Stand der Seite (Version version) oder null, wenn sie nicht rechtzeitig lädt */
export async function renderArtifactPage(artifactId: string, version: number): Promise<RenderedPage | null> {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, webSecurity: true, spellcheck: false }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.setAudioMuted(true)
    const limit = new Promise<never>((_r, reject) => (timer = setTimeout(() => reject(new Error(t('Page didn\'t load in time'))), LIMIT_MS)))
    const ready = new Promise<void>((resolve) => win.webContents.on('page-title-updated', (_e, t) => t === '__ready' && resolve()))
    const loading = win.loadURL(framed(`${ARTIFACT_SCHEME}://${encodeURIComponent(artifactId)}/@v${version}/`, SETTLE_MS))
    loading.catch(() => undefined)
    await Promise.race([loading, limit])
    await Promise.race([ready, limit])
    const frame = win.webContents.mainFrame.frames[0]
    if (!frame) return null
    const html = (await Promise.race([frame.executeJavaScript(SERIALIZE_PAGE), limit])) as unknown
    return typeof html === 'string' && html.trim() ? { html, at: new Date().toISOString() } : null
  } catch (e) {
    console.warn('[links] Page not captured', artifactId, e instanceof Error ? e.message : e)
    return null
  } finally {
    clearTimeout(timer)
    win.destroy()
  }
}
