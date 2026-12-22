// IPC for dictation: find the helper, start/stop a session, events to the UI.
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

/** Packaged: Contents/Resources/bin; in development: build/native (npm run build:native). */
export function dictationHelperPath(): string {
  // Only in the test instance: substitute helper with recorded data, so that no microphone prompt comes from macOS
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
/** Window listeners per session; the late 'end' of a superseded session only detaches its own. */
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
  // Directly via ipcMain, because the recording is bound to exactly the window that started it:
  // window closed, reload or crash of the UI → no stop button anymore → end the recording immediately.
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
    // Detach listeners again (next start, end of the session) so that they do not pile up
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
