// State of a dictation in the input field – without React so it can be tested.
// The text before and after the cursor stays as it is; the dictated part is "provisional"
// (italic, gray) until the recording ends. Escape discards only the dictated part.

export type DictationPhase = 'idle' | 'starting' | 'recording' | 'stopping'

export interface DictationState {
  phase: DictationPhase
  /** Text before the cursor at the start */
  before: string
  /** Text after the cursor at the start */
  after: string
  /** Text recognized so far in the session (the helper always sends the whole state) */
  interim: string
}

/** This many level values are kept – enough for the full width of a large input field. */
export const MAX_LEVELS = 160
/** Below this a value counts as silence (dot instead of dash). */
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

/** Extend level values (0…1, newest at the end) by one value. Lives outside the state so that the
 *  whole input field isn't redrawn for each of the roughly 25 values per second. */
export function pushLevel(levels: number[], value: number): number[] {
  const v = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
  return levels.length >= MAX_LEVELS ? [...levels.slice(levels.length - MAX_LEVELS + 1), v] : [...levels, v]
}

/** Stop pressed: recording ends, the final result is still to come. */
export function requestStop(s: DictationState): DictationState {
  return s.phase === 'idle' ? s : { ...s, phase: 'stopping' }
}

/** Inserts the dictated part between the existing text with sensible spaces. */
export function joinDictated(before: string, dictated: string, after: string): { text: string; caret: number } {
  const d = dictated.trim()
  if (!d) return { text: before + after, caret: before.length }
  const lead = before && !/\s$/.test(before) ? ' ' : ''
  const trail = after && !/^[\s.,;:!?)\]]/.test(after) ? ' ' : ''
  const head = before + lead + d
  return { text: head + trail + after, caret: head.length }
}

/** Accept the result (final result, end without result, or sending during recording). */
export function commit(s: DictationState, finalText?: string): { state: DictationState; text: string; caret: number } {
  const r = joinDictated(s.before, finalText ?? s.interim, s.after)
  return { state: IDLE, ...r }
}

/** Escape: discard the dictated part, the text from before remains. */
export function cancel(s: DictationState): { state: DictationState; text: string; caret: number } {
  return { state: IDLE, text: s.before + s.after, caret: s.before.length }
}

/** Display during recording: existing text normal, dictated part separate (italic, gray). */
export function display(s: DictationState): { before: string; interim: string; after: string } {
  const d = s.interim.trim()
  if (!d) return { before: s.before, interim: '', after: s.after }
  const lead = s.before && !/\s$/.test(s.before) ? ' ' : ''
  const trail = s.after && !/^[\s.,;:!?)\]]/.test(s.after) ? ' ' : ''
  return { before: s.before + lead, interim: d, after: trail + s.after }
}

export const isActive = (s: DictationState): boolean => s.phase !== 'idle'
