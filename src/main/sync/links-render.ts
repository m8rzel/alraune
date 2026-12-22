// Run script pages without a live runtime once invisibly for a read link and capture the finished state.
// Like the thumbnails (hub/thumbnail-render.ts): invisible window (sandbox, no preload, no navigation), inside it
// the page in <iframe sandbox="allow-scripts"> (own opaque origin; the scheme's CSP blocks the network).
// The main process reads the DOM via the subframe (webFrameMain.executeJavaScript) – no script gets into the page.
// Live pages (alraune.json) not here: their data is only available via the bridge of the open preview.
import { BrowserWindow } from 'electron'
import type { RenderedPage } from '@shared/api/share'
import { ARTIFACT_SCHEME } from '../artifact-protocol'
import { framed } from '../hub/thumbnail-render'
import { SERIALIZE_PAGE } from '../runtime/page-snapshot'
import { t } from '@shared/i18n'

const LIMIT_MS = 15_000
/** Wait briefly after loading: scripts often only draw afterwards (charts, lazily loaded parts) */
const SETTLE_MS = 1_500

/** Fully rendered state of the page (version version) or null if it does not load in time */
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
