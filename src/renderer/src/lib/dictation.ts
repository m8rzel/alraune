// Zustand eines Diktats im Eingabefeld – ohne React, damit er sich testen lässt.
// Der Text vor und hinter dem Cursor bleibt unverändert stehen; der diktierte Teil ist „vorläufig“
// (kursiv, grau), bis die Aufnahme endet. Escape verwirft nur den diktierten Teil.

export type DictationPhase = 'idle' | 'starting' | 'recording' | 'stopping'

export interface DictationState {
  phase: DictationPhase
  /** Text vor dem Cursor beim Start */
  before: string
  /** Text hinter dem Cursor beim Start */
  after: string
  /** Bisher erkannter Text der Sitzung (der Helfer schickt immer den ganzen Stand) */
  interim: string
}

/** So viele Pegelwerte bleiben stehen – reicht für die volle Breite eines großen Eingabefelds. */
export const MAX_LEVELS = 160
/** Darunter gilt ein Wert als Stille (Punkt statt Strich). */
export const SILENCE = 0.06

export const IDLE: DictationState = { phase: 'idle', before: '', after: '', interim: '' }

export function begin(text: string, caret: number): DictationState {
  const at = Math.max(0, Math.min(caret, text.length))
  return { phase: 'starting', before: text.slice(0, at), after: text.slice(at), interim: '' }
}

export function onReady(s: DictationState): DictationState {
  return s.phase === 'starting' ? { ...s, phase: 'recording' } : s
}

export function onPartial(s: DictationState, text: string): DictationState {
  if (s.phase === 'idle') return s
  return { ...s, phase: s.phase === 'starting' ? 'recording' : s.phase, interim: text }
}

/** Pegelwerte (0…1, neueste am Ende) um einen Wert verlängern. Liegt außerhalb des Zustands, damit nicht das
 *  ganze Eingabefeld bei jedem der etwa 25 Werte je Sekunde neu gezeichnet wird. */
export function pushLevel(levels: number[], value: number): number[] {
  const v = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
  return levels.length >= MAX_LEVELS ? [...levels.slice(levels.length - MAX_LEVELS + 1), v] : [...levels, v]
}

/** Stopp gedrückt: Aufnahme endet, das Endergebnis kommt noch. */
export function requestStop(s: DictationState): DictationState {
  return s.phase === 'idle' ? s : { ...s, phase: 'stopping' }
}

/** Fügt den diktierten Teil mit sinnvollen Leerzeichen zwischen den stehenden Text. */
export function joinDictated(before: string, dictated: string, after: string): { text: string; caret: number } {
  const d = dictated.trim()
  if (!d) return { text: before + after, caret: before.length }
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^[\s.,;:!?)\]]/.test(after) ? ' ' : ''
  const head = before + lead + d
  return { text: head + trail + after, caret: head.length }
}

/** Ergebnis übernehmen (Endergebnis, Ende ohne Ergebnis oder Senden während der Aufnahme). */
export function commit(s: DictationState, finalText?: string): { state: DictationState; text: string; caret: number } {
  const r = joinDictated(s.before, finalText ?? s.interim, s.after)
  return { state: IDLE, ...r }
}

/** Escape: diktierten Teil verwerfen, der Text von vorher bleibt. */
export function cancel(s: DictationState): { state: DictationState; text: string; caret: number } {
  return { state: IDLE, text: s.before + s.after, caret: s.before.length }
}

/** Anzeige während der Aufnahme: stehender Text normal, diktierter Teil getrennt (kursiv, grau). */
export function display(s: DictationState): { before: string; interim: string; after: string } {
  const d = s.interim.trim()
  if (!d) return { before: s.before, interim: '', after: s.after }
  const lead = s.before && !/\s$/.test(s.before) ? ' ' : ''
  const trail = s.after && !/^[\s.,;:!?)\]]/.test(s.after) ? ' ' : ''
  return { before: s.before + lead, interim: d, after: trail + s.after }
}

export const isActive = (s: DictationState): boolean => s.phase !== 'idle'
