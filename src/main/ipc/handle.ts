import { ipcMain } from 'electron'
import type { ApiChannel, LeitstandApi } from '@shared/ipc'

type AnyHandler = (...args: unknown[]) => unknown

/** The same handlers as via IPC, for calls from the main process (remote control, src/main/handoff/remote.ts). */
const registry = new Map<string, AnyHandler>()

/**
 * Calls from the UI that concern a project of another computer go there instead (handoff/peers.ts). null = handled here.
 * Only for the UI: remote control and the main process always get this computer's handlers, so nothing can go in circles.
 */
/** Answer of the route after looking around: belongs to no other computer after all */
export const NOT_THERE = Symbol('not there')
let peerRoute: ((channel: string, args: unknown[]) => Promise<unknown> | null) | null = null
export function setPeerRoute(route: typeof peerRoute): void {
  peerRoute = route
}

/** Registers a typed IPC handler. Errors go to the UI as an Error with a German message. */
export function handle<K extends ApiChannel>(channel: K, fn: (...args: Parameters<LeitstandApi[K]>) => ReturnType<LeitstandApi[K]> | Promise<Awaited<ReturnType<LeitstandApi[K]>>>): void {
  registry.set(channel, fn as AnyHandler)
  ipcMain.handle(channel, async (_e, ...args) => {
    const peer = peerRoute?.(channel, args)
    if (peer) {
      const there = await peer
      if (there !== NOT_THERE) return there
    }
    try {
      return await (fn as AnyHandler)(...args)
    } catch (err) {
      console.error(`[ipc] ${channel}:`, err)
      throw err instanceof Error ? err : new Error(String(err))
    }
  })
}

/** Like handle, additionally with the calling window (null for calls from the main process). */
export function handleWithSender<K extends ApiChannel>(
  channel: K,
  fn: (sender: Electron.WebContents | null, ...args: Parameters<LeitstandApi[K]>) => ReturnType<LeitstandApi[K]> | Promise<Awaited<ReturnType<LeitstandApi[K]>>>
): void {
  const run = fn as (sender: Electron.WebContents | null, ...args: unknown[]) => unknown
  registry.set(channel, (...args) => run(null, ...args))
  ipcMain.handle(channel, async (e, ...args) => {
    const peer = peerRoute?.(channel, args)
    if (peer) {
      const there = await peer
      if (there !== NOT_THERE) return there
    }
    try {
      return await run(e.sender, ...args)
    } catch (err) {
      console.error(`[ipc] ${channel}:`, err)
      throw err instanceof Error ? err : new Error(String(err))
    }
  })
}

/** Call a registered handler directly; null if the channel is not registered (yet). */
export function localHandler(channel: string): AnyHandler | null {
  return registry.get(channel) ?? null
}
