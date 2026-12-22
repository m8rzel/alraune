// Hooks of the thread module for other parts of the main process (e.g. macOS notifications).
// No Electron dependency.
import type { Thread } from '@shared/types'

export type ThreadAttentionKind = 'finished' | 'failed' | 'needs_you'
export interface ThreadAttention {
  kind: ThreadAttentionKind
  thread: Thread
  /** Short text for the notification (result, question, error). */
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
      console.error('[threads] Hook failed:', err)
    }
  }
}
