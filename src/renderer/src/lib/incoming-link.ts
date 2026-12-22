// Link address that arrived via the app scheme (alraune://link/…): App.tsx fetches it from the main process and stores it
// here, "Import from link" (share/LinkImport) pre-fills it. It is never imported automatically.
import { useSyncExternalStore } from 'react'

let current: { url: string; seq: number } | null = null
let seq = 0
const subs = new Set<() => void>()

export function setIncomingLink(url: string): void {
  current = { url, seq: ++seq }
  subs.forEach((fn) => fn())
}

/** After importing or discarding: hide the notice again */
export function clearIncomingLink(): void {
  if (!current) return
  current = null
  subs.forEach((fn) => fn())
}

export function useIncomingLink(): { url: string; seq: number } | null {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
    () => current
  )
}
