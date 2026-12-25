// Full text of a dictation session from the helper's partial results.
// After a speech pause the macOS recognition often starts again from zero (new partial result without what came before),
// and the helper starts a new recognition task after one ends (task counts up). Neither may ever lose
// text: what is finished moves into the fixed part; the new part is appended after it.

import { localeTag } from '@shared/i18n'

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .split(/\s+/)
    .filter(Boolean)

/**
 * Does `next` start over instead of continuing or improving `prev`? The recognition may correct earlier words,
 * but a restart is shorter and has a different beginning.
 */
export function isRestart(prev: string, next: string): boolean {
  const a = norm(prev)
  const b = norm(next)
  if (!a.length || !b.length) return false
  // Much shorter than a longer state: started over, even with the same first word ("Ich baue das Formular." → "Ich")
  if (a.length >= 4 && next.trim().length < prev.trim().length * 0.4) return true
  // Same beginning (first word or its first letters) → continuation or correction
  if (a[0] === b[0] || a[0].slice(0, 2) === b[0].slice(0, 2)) return false
  // Shorter with a different beginning → started over
  if (next.trim().length < prev.trim().length) return true
  // Same length or longer: only new with a longer state and without shared first words (early corrections
  // like "Er" → "Hier ist" are not a restart)
  return a.length >= 3 && !shareStart(a, b)
}

/** Do the first three words of both states share a word? (correction of the first word: "Erst das" → "Ernst das") */
function shareStart(a: string[], b: string[]): boolean {
  const head = new Set(a.slice(0, 3))
  return b.slice(0, 3).some((w) => head.has(w))
}

/** Join two pieces: a space in between, capital initial letter after the end of a sentence. */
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

  /** New partial result of task `task` (full text of this task). */
  partial(task: number, text: string): string {
    if (task !== this.task) {
      // New recognition task: the old one is over, its last state stays
      this.commit()
      this.task = task
    } else if (!text.trim()) return this.text() // an empty intermediate result deletes nothing
    else if (isRestart(this.current, text)) this.commit()
    this.current = text
    return this.text()
  }

  /** The task has finished (result final); the helper continues with a new one. */
  segment(task: number, text: string): string {
    this.partial(task, text)
    this.commit()
    return this.text()
  }

  /** The recognizer always sends the whole text itself (local model): it applies as it is, without the restart guess. */
  replace(whole: string): string {
    this.fixed = ''
    this.current = whole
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
