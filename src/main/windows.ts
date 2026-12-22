// Hidden helper windows are no windows for the user: they must not count when the app looks for one to show, or whether any is left.
import { BrowserWindow } from 'electron'

const helpers = new Set<BrowserWindow>()

export function markHelper(w: BrowserWindow): void {
  helpers.add(w)
  w.once('closed', () => helpers.delete(w))
}
export const closeHelpers = (): void => [...helpers].forEach((w) => !w.isDestroyed() && w.destroy())
export const appWindows = (): BrowserWindow[] => BrowserWindow.getAllWindows().filter((w) => !helpers.has(w))
