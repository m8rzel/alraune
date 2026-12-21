// Ganzer Text einer Diktat-Sitzung aus den Teilergebnissen des Helfers.
// Die macOS-Erkennung beginnt nach einer Sprechpause oft wieder bei null (neues Teilergebnis ohne das Bisherige),
// und der Helfer startet nach dem Ende einer Erkennungsaufgabe eine neue (task zählt hoch). Beides darf nie Text
// verlieren: Was abgeschlossen ist, wandert in den festen Teil; das Neue wird dahinter angehängt.

import { localeTag } from '@shared/i18n'

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean)

/**
 * Beginnt `next` neu, statt `prev` fortzusetzen oder zu verbessern? Die Erkennung darf frühere Wörter
 * korrigieren, aber ein Neubeginn ist kürzer und hat einen anderen Anfang.
 */
export function isRestart(prev: string, next: string): boolean {
  const a = norm(prev)
  const b = norm(next)
  if (!a.length || !b.length) return false
  // Viel kürzer als ein längerer Stand: neu begonnen, auch mit gleichem ersten Wort („Ich baue das Formular.“ → „Ich“)
  if (a.length >= 4 && next.trim().length < prev.trim().length * 0.4) return true
  // Gleicher Anfang (erstes Wort oder dessen erste Buchstaben) → Fortsetzung oder Korrektur
  if (a[0] === b[0] || a[0].slice(0, 2) === b[0].slice(0, 2)) return false
  // Kürzer mit anderem Anfang → neu begonnen
  if (next.trim().length < prev.trim().length) return true
  // Gleich lang oder länger: nur bei einem längeren Stand und ohne gemeinsame erste Wörter neu (frühe Korrekturen
  // wie „Er“ → „Hier ist“ sind kein Neubeginn)
  return a.length >= 3 && !shareStart(a, b)
}

/** Haben die ersten drei Wörter beider Stände ein Wort gemeinsam? (Korrektur des ersten Worts: „Erst das“ → „Ernst das“) */
function shareStart(a: string[], b: string[]): boolean {
  const head = new Set(a.slice(0, 3))
  return b.slice(0, 3).some((w) => head.has(w))
}

/** Zwei Stücke zusammenfügen: ein Leerzeichen dazwischen, nach Satzende großer Anfangsbuchstabe. */
export function joinSegments(fixed: string, next: string): string {
  const a = fixed.trimEnd()
  const b = next.trim()
  if (!a) return b
  if (!b) return a
  const capital = /[.!?…]$/.test(a) ? b.charAt(0).toLocaleUpperCase(localeTag()) + b.slice(1) : b
  return `${a} ${capital}`
}

export class DictationTranscript {
  private fixed = ''
  private current = ''
  private task = 0

  /** Neues Teilergebnis der Aufgabe `task` (ganzer Text dieser Aufgabe). */
  partial(task: number, text: string): string {
    if (task !== this.task) {
      // Neue Erkennungsaufgabe: die alte ist vorbei, ihr letzter Stand bleibt
      this.commit()
      this.task = task
    } else if (!text.trim()) return this.text() // leeres Zwischenergebnis löscht nichts
    else if (isRestart(this.current, text)) this.commit()
    this.current = text
    return this.text()
  }

  /** Die Aufgabe hat abgeschlossen (Ergebnis endgültig); der Helfer macht mit einer neuen weiter. */
  segment(task: number, text: string): string {
    this.partial(task, text)
    this.commit()
    return this.text()
  }

  text(): string {
    return joinSegments(this.fixed, this.current)
  }

  private commit(): void {
    this.fixed = joinSegments(this.fixed, this.current)
    this.current = ''
  }
}
