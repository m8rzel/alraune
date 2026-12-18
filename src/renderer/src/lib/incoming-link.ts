// Über das App-Schema (alraune://link/…) angekommene Link-Adresse: App.tsx holt sie im Hauptprozess ab und legt sie
// hier ab, „Aus Link übernehmen“ (share/LinkImport) füllt sie vor. Übernommen wird nie automatisch.
import { useSyncExternalStore } from 'react'

let current: { url: string; seq: number } | null = null
let seq = 0
const subs = new Set<() => void>()

export function setIncomingLink(url: string): void {
  current = { url, seq: ++seq }
  subs.forEach((fn) => fn())
}

/** Nach dem Übernehmen oder Verwerfen: Hinweis wieder ausblenden */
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
