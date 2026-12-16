// IPC und Hintergrunddienste für Browser und Bedienungshilfen. Wird in src/main/index.ts aufgerufen.
import { shell, systemPreferences } from 'electron'
import { appControlStatus, listAppGrants, revokeAppGrant, SETTINGS_URL, setTrustCheck } from '../accessibility/app-control'
import { handle } from '../ipc/handle'
import { getBrowserDriver, hasBrowserDriver, setBrowserDriver } from './driver'
import { listGrants } from './grants-repo'
import { revokeSite } from './service'
import { electronBrowserDriver } from './window'

export function registerBrowserIpc(): void {
  setBrowserDriver(electronBrowserDriver)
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
