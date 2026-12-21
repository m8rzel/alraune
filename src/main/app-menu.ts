// App menu like Electron's default menu, but ⌘W first closes the active content tab (the UI decides and only closes
// the window when there is nothing to close). As a menu shortcut ⌘W also works when an iframe has focus.
import { BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron'
import { PRODUCT_NAME } from '@shared/brand'
import { onLocaleChange, t } from '@shared/i18n'
import { emitUi } from './bus'

let unsubscribe: (() => void) | null = null

/** Main window: only there the UI decides; other windows (e.g. the built-in browser) close directly. */
export function installAppMenu(isMainWindow: (w: BrowserWindow) => boolean, showMainWindow: () => Promise<void>): void {
  buildMenu(isMainWindow, showMainWindow)
  // Rebuild in the new language when it changes
  unsubscribe?.()
  unsubscribe = onLocaleChange(() => buildMenu(isMainWindow, showMainWindow))
}

function buildMenu(isMainWindow: (w: BrowserWindow) => boolean, showMainWindow: () => Promise<void>): void {
  // Opens the settings dialog; the UI also catches ⌘, itself – triggering twice changes nothing
  const settings: MenuItemConstructorOptions = { label: t('Settings…'), accelerator: 'CmdOrCtrl+,', click: () => void showMainWindow().then(() => emitUi({ type: 'app.settings' })) }
  const file: MenuItemConstructorOptions = {
    label: t('File'),
    submenu: [
      { id: 'close-tab', label: t('Close Tab'), accelerator: 'CmdOrCtrl+W', click: (_item, w) => {
          const win = (w as BrowserWindow | undefined) ?? BrowserWindow.getFocusedWindow()
          if (!win) return
          if (isMainWindow(win)) emitUi({ type: 'app.closeTab' })
          else win.close()
        }
      },
      { label: t('Close Window'), role: 'close', accelerator: 'Shift+CmdOrCtrl+W' },
      // Without a macOS app menu the settings live here
      ...(process.platform === 'darwin' ? [] : [{ type: 'separator' as const }, settings])
    ]
  }
  const template: MenuItemConstructorOptions[] = [
    // Own app menu instead of role 'appMenu': that would use app.name, which stays "leitstand" internally.
    ...(process.platform === 'darwin'
      ? [
          {
            label: PRODUCT_NAME,
            submenu: [
              { label: t('About {name}', { name: PRODUCT_NAME }), click: () => void showMainWindow().then(() => emitUi({ type: 'app.about' })) },
              { type: 'separator' as const },
              settings,
              { type: 'separator' as const },
              { label: t('Services'), role: 'services' as const },
              { type: 'separator' as const },
              { label: t('Hide {name}', { name: PRODUCT_NAME }), role: 'hide' as const },
              { label: t('Hide Others'), role: 'hideOthers' as const },
              { label: t('Show All'), role: 'unhide' as const },
              { type: 'separator' as const },
              { label: t('Quit {name}', { name: PRODUCT_NAME }), role: 'quit' as const }
            ]
          }
        ]
      : []),
    file,
    { role: 'editMenu' },
    { role: 'viewMenu' },
    process.platform === 'darwin' ? { role: 'windowMenu' } : { label: t('Window'), submenu: [{ role: 'minimize' }] }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
