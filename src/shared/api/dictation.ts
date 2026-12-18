// Diktat über den nativen macOS-Helfer (Spracherkennung auf dem Gerät, ohne Schlüssel).
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt; Ereignisse kommen als UiEvent 'dictation.event'.

export interface DictationAvailability {
  available: boolean
  /** Deutscher Grund, wenn nicht verfügbar. */
  reason?: string
}

/** Ereignisse einer Diktat-Sitzung. partial/final enthalten jeweils den ganzen bisher erkannten Text. */
export type DictationEvent =
  | { kind: 'ready' }
  | { kind: 'partial'; text: string }
  /** Eingangspegel 0…1, etwa 25 Werte je Sekunde */
  | { kind: 'level'; value: number }
  | { kind: 'final'; text: string }
  | { kind: 'error'; code: string; message: string }
  /** Der Helfer ist beendet; danach kommt nichts mehr. */
  | { kind: 'end' }

export interface DictationApi {
  'dictation.available': () => DictationAvailability
  /** Startet eine Sitzung (läuft schon eine, wird sie vorher beendet). Ereignisse tragen diese sessionId. */
  'dictation.start': () => { sessionId: string }
  /** Beendet die Aufnahme; der Helfer schickt dann noch 'final'. */
  'dictation.stop': (sessionId: string) => void
}
