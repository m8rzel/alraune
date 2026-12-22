// Event bus: distributes live events to all windows and optionally to listeners in the main process.
import { EventEmitter } from 'node:events'
import type { UiEvent } from '@shared/types'

type Sink = (e: UiEvent) => void
const sinks = new Set<Sink>()
export const internal = new EventEmitter()
internal.setMaxListeners(100)

export function addUiSink(sink: Sink): () => void {
  sinks.add(sink)
  return () => sinks.delete(sink)
}

export function emitUi(e: UiEvent): void {
  for (const s of sinks) {
    try {
      s(e)
    } catch {
      /* window closed */
    }
  }
  internal.emit('ui', e)
}

/**
 * Only to the windows of this Mac, to no other listeners (remote control, sync, internal listeners).
 * For transient content such as the incognito chat, which must never leave the main process via the bus.
 */
const windowSinks = new Set<Sink>()
export function addWindowSink(sink: Sink): () => void {
  windowSinks.add(sink)
  return () => windowSinks.delete(sink)
}
export function emitToWindows(e: UiEvent): void {
  for (const s of windowSinks) {
    try {
      s(e)
    } catch {
      /* window closed */
    }
  }
}
