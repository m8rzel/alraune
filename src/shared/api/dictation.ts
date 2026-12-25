// Dictation via the native macOS helper (on-device speech recognition, without keys).
// Mixed into LeitstandApi (src/shared/ipc.ts); events arrive as UiEvent 'dictation.event'.

export interface DictationAvailability {
  available: boolean
  /** German reason if not available. */
  reason?: string
}

/** 'system' = macOS speech recognition, 'local' = downloaded model that copes with mixed languages. */
export type DictationEngine = 'system' | 'local'

export type DictationModelStatus = { state: 'missing' } | { state: 'downloading'; progress: number } | { state: 'ready' } | { state: 'error'; error: string }

export interface DictationSettings {
  engine: DictationEngine
  model: DictationModelStatus
  /** The user's own words, as typed (separated by commas or line breaks). */
  terms: string
  /** false = no dictation on this system, the setting is hidden. */
  supported: boolean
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
  'dictation.settings': () => DictationSettings
  /** 'local' also downloads the model if it is missing; until it is ready, the system recognition is used. */
  'dictation.setEngine': (engine: DictationEngine) => void
  'dictation.setTerms': (terms: string) => void
  'dictation.installModel': () => void
  /** Deletes the model (or cancels the download) and goes back to the system recognition. */
  'dictation.removeModel': () => void
}
