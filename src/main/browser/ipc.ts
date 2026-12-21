// IPC und Hintergrunddienste für Browser und Bedienungshilfen. Wird in src/main/index.ts aufgerufen.
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { app, shell, systemPreferences } from 'electron'
import { BROWSER_ENGINE_SETTING_KEY, BROWSER_OVERLAY_SETTING_KEY, normalizeBrowserEngine, normalizeOverlaySetting, type BrowserEngine, type BrowserEngineInfo } from '@shared/browser-engine'
import type { UiEvent } from '@shared/types'
import { internal } from '../bus'
import { getRepo } from '../context'
import { appControlStatus, listAppGrants, revokeAppGrant, SETTINGS_URL, setTrustCheck } from '../accessibility/app-control'
import { handle } from '../ipc/handle'
import { getBrowserDriver, hasBrowserDriver, setBrowserDriver } from './driver'
import { listGrants } from './grants-repo'
import { overlayEnabled, removeOverlays, revokeSite } from './service'
import { electronBrowserDriver } from './window'
import { ChromeDriver } from './chrome-driver'
import { CHROME_INSPECT_URL, findChrome } from './chrome-launch'
import { RoutingBrowserDriver } from './router'

const readEngine = (): BrowserEngine => normalizeBrowserEngine(getRepo().getSetting<unknown>(BROWSER_ENGINE_SETTING_KEY, null))
const engineInfo = (): BrowserEngineInfo => ({ engine: readEngine(), chromeInstalled: !!findChrome(), overlay: overlayEnabled() })

export function registerBrowserIpc(): void {
  const router = new RoutingBrowserDriver(
    {
      builtin: () => electronBrowserDriver,
      // userData zeigt in Test-Instanzen (LEITSTAND_DATA_DIR) schon auf deren eigenen Ordner (index.ts)
      'chrome-profile': () => new ChromeDriver({ mode: 'profile', profileDir: join(app.getPath('userData'), 'chrome-profile') }),
      'chrome-user': () => new ChromeDriver({ mode: 'user' })
    },
    readEngine
  )
  setBrowserDriver(router)
  // Projekt auf „Netzwerk: ablehnen“ gewechselt → dessen Chrome-Tabs schließen (danach nur noch eingebauter Browser)
  internal.on('ui', (ev: UiEvent) => {
    if (ev.type === 'project.updated') router.enforceNetwork()
  })
  // Beim Beenden nur eigene Tabs schließen; das von Alraune gestartete Chrome (eigenes Profil) beenden, das des Nutzers nicht
  app.on('will-quit', () => void router.shutdown())
  handle('browser.engine', () => engineInfo())
  handle('browser.setEngine', async (v) => {
    const next = normalizeBrowserEngine(v)
    if (next !== readEngine()) {
      getRepo().setSetting(BROWSER_ENGINE_SETTING_KEY, next)
      await router.switchEngine(next)
    }
    return engineInfo()
  })
  handle('browser.setOverlay', async (v) => {
    const on = normalizeOverlaySetting(v)
    getRepo().setSetting(BROWSER_OVERLAY_SETTING_KEY, on)
    if (!on) await removeOverlays()
    return engineInfo()
  })
  // Nur auf Klick des Nutzers: öffnet chrome://inspect/#remote-debugging in Chrome (dort schaltet er die Fernsteuerung selbst ein)
  handle('browser.openChromeInspect', async () => {
    const chrome = findChrome()
    if (!chrome) return false
    if (process.platform === 'darwin')
      return await new Promise<boolean>((resolve) => execFile('open', ['-a', 'Google Chrome', CHROME_INSPECT_URL], (err) => resolve(!err)))
    return await new Promise<boolean>((resolve) => execFile(chrome, [CHROME_INSPECT_URL], (err) => resolve(!err)))
  })
  // false = NICHT nachfragen, nur nachsehen. Kein Dialog, keine Änderung an den Systemeinstellungen.
  setTrustCheck(() => (process.platform === 'darwin' ? systemPreferences.isTrustedAccessibilityClient(false) : false))

  handle('browser.focus', (windowKey) => (hasBrowserDriver() ? getBrowserDriver().focus(String(windowKey)) : false))
  handle('browser.grants', (projectId) => listGrants(projectId))
  handle('browser.revokeGrant', (projectId, site) => revokeSite(projectId, site))
  handle('appControl.status', () => appControlStatus())
  handle('appControl.grants', (projectId) => listAppGrants(projectId))
  handle('appControl.revokeGrant', (projectId, app) => revokeAppGrant(projectId, app))
  // Nur auf Klick des Nutzers: öffnet die Seite „Bedienungshilfen“ in den Systemeinstellungen, ändert nichts
  handle('appControl.openSettings', async () => {
    if (process.platform === 'darwin') await shell.openExternal(SETTINGS_URL)
  })
}
