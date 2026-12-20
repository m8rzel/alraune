import { ipcMain } from 'electron'
import type { ApiChannel, LeitstandApi } from '@shared/ipc'

type AnyHandler = (...args: unknown[]) => unknown

/** Dieselben Handler wie über IPC, für Aufrufe aus dem Hauptprozess (Fernsteuerung, src/main/handoff/remote.ts). */
const registry = new Map<string, AnyHandler>()

/** Registriert einen typisierten IPC-Handler. Fehler gehen als Error mit deutscher Meldung an die Oberfläche. */
export function handle<K extends ApiChannel>(channel: K, fn: (...args: Parameters<LeitstandApi[K]>) => ReturnType<LeitstandApi[K]> | Promise<Awaited<ReturnType<LeitstandApi[K]>>>): void {
  registry.set(channel, fn as AnyHandler)
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return await (fn as AnyHandler)(...args)
    } catch (err) {
      console.error(`[ipc] ${channel}:`, err)
      throw err instanceof Error ? err : new Error(String(err))
    }
  })
}

/** Wie handle, zusätzlich mit dem aufrufenden Fenster (null bei Aufrufen aus dem Hauptprozess). */
export function handleWithSender<K extends ApiChannel>(
  channel: K,
  fn: (sender: Electron.WebContents | null, ...args: Parameters<LeitstandApi[K]>) => ReturnType<LeitstandApi[K]> | Promise<Awaited<ReturnType<LeitstandApi[K]>>>
): void {
  const run = fn as (sender: Electron.WebContents | null, ...args: unknown[]) => unknown
  registry.set(channel, (...args) => run(null, ...args))
  ipcMain.handle(channel, async (e, ...args) => {
    try {
      return await run(e.sender, ...args)
    } catch (err) {
      console.error(`[ipc] ${channel}:`, err)
      throw err instanceof Error ? err : new Error(String(err))
    }
  })
}

/** Registrierten Handler direkt aufrufen; null, wenn der Kanal (noch) nicht registriert ist. */
export function localHandler(channel: string): AnyHandler | null {
  return registry.get(channel) ?? null
}
