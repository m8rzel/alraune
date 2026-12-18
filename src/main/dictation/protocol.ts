// Ausgabe des Diktat-Helfers (NDJSON auf stdout) lesen und Fehlercodes in deutsche Hinweise übersetzen.
import type { DictationEvent } from '@shared/api/dictation'

const MIC_HINT = 'Mikrofon ist für Konrad gesperrt. Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon → Konrad erlauben.'
const SPEECH_HINT = 'Spracherkennung ist für Konrad gesperrt. Systemeinstellungen → Datenschutz & Sicherheit → Spracherkennung → Konrad erlauben.'

/** Deutscher Text für einen Fehlercode des Helfers; detail = Meldung des Helfers. */
export function dictationErrorText(code: string, detail?: string): string {
  switch (code) {
    case 'mic_denied':
      return MIC_HINT
    case 'speech_denied':
      return SPEECH_HINT
    case 'unavailable':
      return detail || 'Die Spracherkennung von macOS ist gerade nicht verfügbar.'
    case 'no_input':
      return 'Kein Mikrofon gefunden.'
    case 'crashed':
      return detail || 'Der Diktat-Helfer ist unerwartet beendet worden.'
    default:
      return detail || 'Diktat fehlgeschlagen.'
  }
}

/** Eine Zeile des Helfers → Ereignis. Unbekanntes oder Kaputtes → null (wird ignoriert). */
export function parseHelperLine(line: string): DictationEvent | null {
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
  switch (r.type) {
    case 'ready':
      return { kind: 'ready' }
    case 'partial':
      return { kind: 'partial', text }
    case 'level':
      return typeof r.value === 'number' && Number.isFinite(r.value) ? { kind: 'level', value: Math.max(0, Math.min(1, r.value)) } : null
    case 'final':
      return { kind: 'final', text }
    case 'error': {
      const code = typeof r.code === 'string' ? r.code : 'unknown'
      return { kind: 'error', code, message: dictationErrorText(code, typeof r.message === 'string' ? r.message : undefined) }
    }
    default:
      return null
  }
}

/** Zerlegt einen Byte-Strom in Zeilen; unvollständige Reste bleiben bis zum nächsten Stück liegen. */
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
