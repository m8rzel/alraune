import { ipcMain } from 'electron'
import type { ApiChannel, LeitstandApi } from '@shared/ipc'

/** Registriert einen typisierten IPC-Handler. Fehler gehen als Error mit deutscher Meldung an die Oberfläche. */
export function handle<K extends ApiChannel>(channel: K, fn: (...args: Parameters<LeitstandApi[K]>) => ReturnType<LeitstandApi[K]> | Promise<Awaited<ReturnType<LeitstandApi[K]>>>): void {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return await (fn as (...a: unknown[]) => unknown)(...args)
    } catch (err) {
      console.error(`[ipc] ${channel}:`, err)
      throw err instanceof Error ? err : new Error(String(err))
    }
  })
}
