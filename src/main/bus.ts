// Ereignis-Bus: verteilt Live-Events an alle Fenster und optional an Listener im Hauptprozess.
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
      /* Fenster geschlossen */
    }
  }
  internal.emit('ui', e)
}
