// Dictation via the native macOS helper (on-device speech recognition, without keys).
// Mixed into LeitstandApi (src/shared/ipc.ts); events arrive as UiEvent 'dictation.event'.

export interface DictationAvailability {
  available: boolean
  /** German reason if not available. */
  reason?: string
}

/** Events of a dictation session. partial/final each contain the whole text recognized so far. */
export type DictationEvent =
  | { kind: 'ready' }
  | { kind: 'partial'; text: string }
  /** Input level 0…1, about 25 values per second */
  | { kind: 'level'; value: number }
  | { kind: 'final'; text: string }
  | { kind: 'error'; code: string; message: string }
  /** The helper has ended; nothing more comes after that. */
  | { kind: 'end' }

export interface DictationApi {
  'dictation.available': () => DictationAvailability
  /** Starts a session (if one is already running, it is ended first). Events carry this sessionId. */
  'dictation.start': () => { sessionId: string }
  /** Ends the recording; the helper then still sends 'final'. */
  'dictation.stop': (sessionId: string) => void
}
