// Hooks des Thread-Moduls für andere Teile des Hauptprozesses (z. B. macOS-Mitteilungen).
// Ohne Electron-Abhängigkeit.
import type { Thread } from '@shared/types'

export type ThreadAttentionKind = 'finished' | 'failed' | 'needs_you'
export interface ThreadAttention {
  kind: ThreadAttentionKind
  thread: Thread
  /** Kurztext für Mitteilung (Ergebnis, Frage, Fehler). */
  text: string
}

const hooks: Array<(a: ThreadAttention) => void> = []

export function onThreadAttention(h: (a: ThreadAttention) => void): () => void {
  hooks.push(h)
  return () => {
    const i = hooks.indexOf(h)
    if (i >= 0) hooks.splice(i, 1)
  }
}

export function emitThreadAttention(a: ThreadAttention): void {
  for (const h of hooks) {
    try {
      h(a)
    } catch (err) {
      console.error('[threads] Hook fehlgeschlagen:', err)
    }
  }
}
