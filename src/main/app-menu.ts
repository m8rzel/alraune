// App-Menü wie das Electron-Standardmenü, aber ⌘W schließt zuerst den aktiven Inhalts-Tab (die Oberfläche entscheidet
// und schließt das Fenster nur, wenn nichts zu schließen ist). Als Menü-Kürzel greift ⌘W auch, wenn ein iframe den Fokus hat.
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { emitUi } from './bus'

/** Hauptfenster: nur dort entscheidet die Oberfläche; andere Fenster (z. B. eingebauter Browser) schließen sich direkt. */
export function installAppMenu(isMainWindow: (w: BrowserWindow) => boolean): void {
  const file: MenuItemConstructorOptions = {
    label: 'Ablage',
    submenu: [
      { id: 'close-tab', label: 'Tab schließen', accelerator: 'CmdOrCtrl+W', click: (_item, w) => {
          const win = (w as BrowserWindow | undefined) ?? BrowserWindow.getFocusedWindow()
          if (!win) return
          if (isMainWindow(win)) emitUi({ type: 'app.closeTab' })
          else win.close()
        }
      },
      { label: 'Fenster schließen', role: 'close', accelerator: 'Shift+CmdOrCtrl+W' }
    ]
  }
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ label: app.name, role: 'appMenu' as const }] : []),
    file,
    { role: 'editMenu' },
    { role: 'viewMenu' },
    process.platform === 'darwin' ? { role: 'windowMenu' } : { label: 'Fenster', submenu: [{ role: 'minimize' }] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
