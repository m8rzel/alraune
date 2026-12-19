// App-Menü wie das Electron-Standardmenü, aber ⌘W schließt zuerst den aktiven Inhalts-Tab (die Oberfläche entscheidet
// und schließt das Fenster nur, wenn nichts zu schließen ist). Als Menü-Kürzel greift ⌘W auch, wenn ein iframe den Fokus hat.
import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { PRODUCT_NAME } from '@shared/brand'
import { emitUi } from './bus'

/** Hauptfenster: nur dort entscheidet die Oberfläche; andere Fenster (z. B. eingebauter Browser) schließen sich direkt. */
export function installAppMenu(isMainWindow: (w: BrowserWindow) => boolean, showMainWindow: () => Promise<void>): void {
  // Öffnet den Einstellungsdialog; ⌘, fängt die Oberfläche auch selbst ab – doppelt ausgelöst ändert nichts
  const settings: MenuItemConstructorOptions = { label: 'Einstellungen…', accelerator: 'CmdOrCtrl+,', click: () => void showMainWindow().then(() => emitUi({ type: 'app.settings' })) }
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
      { label: 'Fenster schließen', role: 'close', accelerator: 'Shift+CmdOrCtrl+W' },
      // Ohne macOS-App-Menü stehen die Einstellungen hier
      ...(process.platform === 'darwin' ? [] : [{ type: 'separator' as const }, settings])
    ]
  }
  const template: MenuItemConstructorOptions[] = [
    // Eigenes App-Menü statt role 'appMenu': das nähme app.name, und der bleibt intern „leitstand“.
    ...(process.platform === 'darwin'
      ? [
          {
            label: PRODUCT_NAME,
            submenu: [
              { label: `Über ${PRODUCT_NAME}`, click: () => void showMainWindow().then(() => emitUi({ type: 'app.about' })) },
              { type: 'separator' as const },
              settings,
              { type: 'separator' as const },
              { label: 'Dienste', role: 'services' as const },
              { type: 'separator' as const },
              { label: `${PRODUCT_NAME} ausblenden`, role: 'hide' as const },
              { label: 'Andere ausblenden', role: 'hideOthers' as const },
              { label: 'Alle einblenden', role: 'unhide' as const },
              { type: 'separator' as const },
              { label: `${PRODUCT_NAME} beenden`, role: 'quit' as const }
            ]
          }
        ]
      : []),
    file,
    { role: 'editMenu' },
    { role: 'viewMenu' },
    process.platform === 'darwin' ? { role: 'windowMenu' } : { label: 'Fenster', submenu: [{ role: 'minimize' }] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
