// Last unexpected error of the app, kept in the documents folder: a crash leaves no trace in the app otherwise,
// and iOS does not always write a crash report. The next start shows it once as a notice.
// Written synchronously before the original handler ends the app.
import { readJsonSync, writeJsonSync } from './localFiles'
import { flushDrafts } from './drafts'

const FILE = 'last-error.json'

export interface LastError {
  at: string
  message: string
  stack: string | null
  fatal: boolean
  where: string
  /** Already shown to the user once after the restart. */
  shown?: boolean
}

export function recordError(err: unknown, where: string, fatal = false): void {
  const e = err instanceof Error ? err : new Error(String(err))
  writeJsonSync(FILE, { at: new Date().toISOString(), message: e.message.slice(0, 2000), stack: (e.stack ?? '').slice(0, 6000) || null, fatal, where } satisfies LastError)
}

export const readLastError = (): LastError | null => readJsonSync<LastError>(FILE)
export function markLastErrorShown(): void {
  const last = readLastError()
  if (last) writeJsonSync(FILE, { ...last, shown: true })
}

let installed = false
/** Remember uncaught JS errors before React Native handles them (in a release build: ends the app). */
export function installCrashLog(): void {
  if (installed) return
  installed = true
  const g = globalThis as { ErrorUtils?: { getGlobalHandler: () => (e: unknown, fatal?: boolean) => void; setGlobalHandler: (h: (e: unknown, fatal?: boolean) => void) => void } }
  const eu = g.ErrorUtils
  if (!eu) return
  const prev = eu.getGlobalHandler()
  eu.setGlobalHandler((e, fatal) => {
    // A fatal error that was not shown yet is not replaced by a lighter one
    const last = readLastError()
    if (fatal || !last?.fatal || last.shown) recordError(e, 'global', !!fatal)
    flushDrafts()
    prev(e, fatal)
  })
}
