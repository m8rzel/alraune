// IPC für das Diktat: Helfer suchen, Sitzung starten/stoppen, Ereignisse an die Oberfläche.
import { app, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DictationAvailability } from '@shared/api/dictation'
import { emitUi } from '../bus'
import { handle } from '../ipc/handle'
import { DictationController } from './controller'
import { PRODUCT_NAME } from '@shared/brand'
import { localeTag, t } from '@shared/i18n'

const HELPER_NAME = 'leitstand-dictation'

/** Gepackt: Contents/Resources/bin; in der Entwicklung: build/native (npm run build:native). */
export function dictationHelperPath(): string {
  // Nur in der Test-Instanz: Ersatz-Helfer mit eingespielten Daten, damit keine Mikrofon-Abfrage von macOS kommt
  const fake = process.env.LEITSTAND_TEST === '1' ? process.env.LEITSTAND_DICTATION_HELPER : undefined
  if (fake) return fake
  return app.isPackaged ? join(process.resourcesPath, 'bin', HELPER_NAME) : join(app.getAppPath(), 'build', 'native', HELPER_NAME)
}

function availability(): DictationAvailability {
  if (process.platform !== 'darwin') return { available: false, reason: t('Dictation is only available on macOS.') }
  if (!existsSync(dictationHelperPath())) return { available: false, reason: app.isPackaged ? t('The dictation helper is missing from this installation – please reinstall {product}.', { product: PRODUCT_NAME }) : t('The dictation helper is missing (npm run build:native).') }
  return { available: true }
}

let controller: DictationController | null = null
/** Fenster-Listener je Sitzung; das späte 'end' einer abgelösten Sitzung löst nur ihre eigenen. */
const detachers = new Map<string, () => void>()

export function registerDictationIpc(): void {
  controller = new DictationController({
    // The recognition language follows the app language.
    command: () => (availability().available ? { cmd: dictationHelperPath(), args: ['--locale', localeTag()] } : null),
    onEvent: (sessionId, event) => {
      if (event.kind === 'end') {
        detachers.get(sessionId)?.()
        detachers.delete(sessionId)
      }
      emitUi({ type: 'dictation.event', sessionId, event })
    }
  })
  handle('dictation.available', () => availability())
  // Direkt über ipcMain, weil die Aufnahme an genau das Fenster gebunden wird, das sie gestartet hat:
  // Fenster zu, Neuladen oder Absturz der Oberfläche → kein Stopp-Knopf mehr → Aufnahme sofort beenden.
  ipcMain.handle('dictation.start', (e) => {
    let sessionId: string
    try {
      sessionId = controller!.start()
    } catch (err) {
      console.error('[ipc] dictation.start:', err)
      throw err instanceof Error ? err : new Error(String(err))
    }
    const wc = e.sender
    const stop = (): void => {
      if (controller?.sessionId === sessionId) controller.kill()
      detach()
    }
    // Listener wieder lösen (nächster Start, Ende der Sitzung), damit sie sich nicht ansammeln
    const detach = (): void => {
      if (wc.isDestroyed()) return
      wc.off('did-navigate', stop)
      wc.off('render-process-gone', stop)
      wc.off('destroyed', stop)
    }
    detachers.set(sessionId, detach)
    wc.on('did-navigate', stop)
    wc.on('render-process-gone', stop)
    wc.on('destroyed', stop)
    return { sessionId }
  })
  handle('dictation.stop', async (sessionId) => {
    await controller!.stop(sessionId)
  })
  app.on('will-quit', () => controller?.kill())
}
