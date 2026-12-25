// Read the output of the dictation helper (NDJSON on stdout) and translate error codes into German hints.
import type { DictationEvent } from '@shared/api/dictation'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

/** Text in the app language for a helper error code; detail = message from the helper (English, translated if known). */
export function dictationErrorText(code: string, detail?: string): string {
  const own = detail ? t(detail) : ''
  switch (code) {
    case 'mic_denied':
      return t('Microphone access is blocked for {product}. System Settings → Privacy & Security → Microphone → allow {product}.', { product: PRODUCT_NAME })
    case 'speech_denied':
      return t('Speech recognition is blocked for {product}. System Settings → Privacy & Security → Speech Recognition → allow {product}.', { product: PRODUCT_NAME })
    case 'unavailable':
      return own || t('macOS speech recognition is not available right now.')
    case 'no_input':
      return t('No microphone found.')
    case 'crashed':
      return own || t('The dictation helper quit unexpectedly.')
    default:
      return own || t('Dictation failed.')
  }
}

/**
 * Helper event: like DictationEvent, plus the number of the recognition task (task) on partial and final results
 * and 'segment' when a task has finished and the helper continues with a new one. whole = the text is already the whole
 * recording, not only the current task (local model, ./worker.ts).
 */
export type HelperEvent =
  | Exclude<DictationEvent, { kind: 'partial' } | { kind: 'final' }>
  | { kind: 'partial'; text: string; task?: number; whole?: true }
  | { kind: 'final'; text: string; task?: number; whole?: true }
  | { kind: 'segment'; text: string; task?: number }

/** One line from the helper → event. Unknown or broken → null (ignored). */
export function parseHelperLine(line: string): HelperEvent | null {
  const s = line.trim()
  if (!s.startsWith('{')) return null
  let o: unknown
  try {
    o = JSON.parse(s)
  } catch {
    return null
  }
  if (!o || typeof o !== 'object') return null
  const r = o as Record<string, unknown>
  const text = typeof r.text === 'string' ? r.text : ''
  const task = typeof r.task === 'number' && Number.isInteger(r.task) && r.task >= 0 ? { task: r.task } : {}
  const whole = r.whole === true ? { whole: true as const } : {}
  switch (r.type) {
    case 'ready':
      return { kind: 'ready' }
    case 'partial':
      return { kind: 'partial', text, ...task, ...whole }
    case 'level':
      return typeof r.value === 'number' && Number.isFinite(r.value) ? { kind: 'level', value: Math.max(0, Math.min(1, r.value)) } : null
    case 'final':
      return { kind: 'final', text, ...task, ...whole }
    case 'segment':
      return { kind: 'segment', text, ...task }
    case 'error': {
      const code = typeof r.code === 'string' ? r.code : 'unknown'
      return { kind: 'error', code, message: dictationErrorText(code, typeof r.message === 'string' ? r.message : undefined) }
    }
    default:
      return null
  }
}

/** Splits a byte stream into lines; incomplete remainders stay until the next chunk. */
export class LineSplitter {
  private rest = ''
  push(chunk: string): string[] {
    const parts = (this.rest + chunk).split('\n')
    this.rest = parts.pop() ?? ''
    return parts.filter((l) => l.trim() !== '')
  }
  flush(): string[] {
    const r = this.rest
    this.rest = ''
    return r.trim() ? [r] : []
  }
}
