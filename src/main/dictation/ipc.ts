// IPC for dictation: find the helper, start/stop a session, events to the UI.
import { app, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DictationAvailability, DictationEngine, DictationEvent } from '@shared/api/dictation'
import { dictationTerms, parseOwnTerms } from '@shared/dictation-terms'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { handle } from '../ipc/handle'
import { DictationController, type HelperCommand } from './controller'
import { DictationModel } from './model'
import type { WorkerConfig } from './worker-config'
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

const ENGINE_KEY = 'dictation.engine'
const TERMS_KEY = 'dictation.terms'
const MAX_TERMS_TEXT = 4000

let model: DictationModel | null = null
const getModel = (): DictationModel => (model ??= new DictationModel({ rootDir: join(getCtx().dataDir, 'dictation-model') }))
const engine = (): DictationEngine => (getRepo().getSetting<unknown>(ENGINE_KEY, 'system') === 'local' ? 'local' : 'system')
const ownTerms = (): string => {
  const v = getRepo().getSetting<unknown>(TERMS_KEY, '')
  return typeof v === 'string' ? v : ''
}
/** The error stays in the status and is shown in the settings. */
const install = (): void => void getModel().install().catch((err) => console.error('[dictation] model:', err))

/** The local model if chosen and downloaded, otherwise the macOS recognition; both speak the same protocol. */
function command(stdinAudio = false): HelperCommand | null {
  if (!availability().available) return null
  const helper = dictationHelperPath()
  const terms = dictationTerms(parseOwnTerms(ownTerms()), getRepo().listProjects().map((p) => p.name))
  const modelDir = engine() === 'local' ? getModel().dir() : null
  if (modelDir) {
    const config: WorkerConfig = { helper, modelDir, terms, ...(stdinAudio ? { stdinAudio } : {}) }
    return { cmd: process.execPath, args: [join(import.meta.dirname, 'dictation-worker.js')], env: { ELECTRON_RUN_AS_NODE: '1', ALRAUNE_DICTATION: JSON.stringify(config) } }
  }
  // The recognition language follows the app language. Apple recommends at most 100 terms.
  return { cmd: helper, args: ['--locale', localeTag(), '--terms', terms.slice(0, 100).join('\n'), ...(stdinAudio ? ['--stdin-audio'] : [])] }
}

let controller: DictationController | null = null

/** One recording for the desk buddy, apart from the one in the window: with its microphone or, if it has none, the Mac's. */
export function startVoiceInput(source: 'device' | 'mac', onEvent: (e: DictationEvent) => void): { push: (pcm: Buffer) => void; stop: () => void; kill: () => void } {
  const a = availability()
  if (!a.available) throw new Error(a.reason)
  const own = new DictationController({ command: () => command(source === 'device'), onEvent: (_id, e) => onEvent(e), maxDurationMs: 60_000 })
  const id = own.start()
  return { push: (pcm) => own.feed(id, pcm), stop: () => void own.stop(id), kill: () => own.kill() }
}
/** Window listeners per session; the late 'end' of a superseded session only detaches its own. */
const detachers = new Map<string, () => void>()

export function registerDictationIpc(): void {
  controller = new DictationController({
    command: () => command(),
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
  handle('dictation.settings', () => ({ engine: engine(), model: getModel().status(), terms: ownTerms(), supported: availability().available }))
  handle('dictation.setEngine', (next) => {
    const local = next === 'local'
    getRepo().setSetting(ENGINE_KEY, local ? 'local' : 'system')
    if (local) install()
  })
  handle('dictation.setTerms', (terms) => {
    getRepo().setSetting(TERMS_KEY, String(terms).slice(0, MAX_TERMS_TEXT))
  })
  handle('dictation.installModel', () => install())
  handle('dictation.removeModel', async () => {
    getRepo().setSetting(ENGINE_KEY, 'system')
    await getModel().remove()
  })
  app.on('will-quit', () => controller?.kill())
}
