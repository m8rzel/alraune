import { app, BrowserWindow, nativeTheme, shell } from 'electron'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { UI_EVENT_CHANNEL } from '@shared/ipc'
import { handleArtifactProtocol, registerArtifactScheme } from './artifact-protocol'
import { addUiSink } from './bus'
import { initContext } from './context'
import { registerCoordinatorIpc } from './coordinator/ipc'
import { registerHandoffIpc } from './handoff/ipc'
import { registerCoreIpc } from './ipc/core'
import { registerThreadIpc } from './threads/ipc'
import { runningCount, stopAllThreads } from './threads/manager'
import { closeAllPtys } from './threads/pty'

// Zweite Instanz für Tests/Gerätewechsel: LEITSTAND_DATA_DIR=/pfad npm run dev
const dataDir = process.env.LEITSTAND_DATA_DIR || join(app.getPath('userData'), 'data')
if (process.env.LEITSTAND_DATA_DIR) app.setPath('userData', join(process.env.LEITSTAND_DATA_DIR, 'electron'))

registerArtifactScheme()

function deviceName(): string {
  return process.env.LEITSTAND_DEVICE_NAME || hostname().replace(/\.local$/, '')
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    show: false,
    title: 'Leitstand',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: '#FFFFFF',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  const off = addUiSink((e) => {
    if (!win.isDestroyed()) win.webContents.send(UI_EVENT_CHANNEL, e)
  })
  win.on('closed', off)
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

app.whenReady().then(async () => {
  nativeTheme.themeSource = 'light'
  initContext({ dataDir, deviceName: deviceName() })
  handleArtifactProtocol()
  registerCoreIpc()
  registerThreadIpc()
  registerCoordinatorIpc()
  registerHandoffIpc()
  // Module mit Hintergrunddiensten hängen sich über startServices ein (siehe services/startup.ts)
  const { startServices } = await import('./services/startup')
  await startServices()
  createWindow()
  installQuitHook()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

/** Beim Beenden Terminals schließen und laufende Threads sauber anhalten (sie lassen sich mit --resume fortsetzen). */
function installQuitHook(): void {
  let quitting = false
  app.on('before-quit', (e) => {
    closeAllPtys()
    if (quitting || runningCount() === 0) return
    quitting = true
    e.preventDefault()
    void stopAllThreads().finally(() => app.quit())
  })
}

app.on('window-all-closed', () => {
  // macOS: App bleibt aktiv, laufende Threads arbeiten weiter.
  if (process.platform !== 'darwin') app.quit()
})
