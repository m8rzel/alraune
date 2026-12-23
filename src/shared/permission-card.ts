// What a permission card shows (Decision.meta.card): a short title, the exact target and a note.
// Decision.question stays the full sentence for notifications, the phone and older versions.
import type { Decision } from './types'

export interface PermissionCardView {
  /** Short, without a question mark: "Open github.com". Open cards add the question mark. */
  title: string
  /** Exactly what is approved, never shortened: command, address, file path. */
  target?: string
  note?: string
}

/** Cards without meta.card (older ones, other versions): the first paragraph is the title, the rest the note. */
export function permissionCardView(d: Pick<Decision, 'question' | 'meta'>): PermissionCardView & { stored: boolean } {
  const c = d.meta?.card as Partial<PermissionCardView> | undefined
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined)
  const title = text(c?.title)
  if (title) return { title, target: text(c?.target), note: text(c?.note), stored: true }
  const [first, ...rest] = d.question.split(/\n\n/)
  return { title: first, note: text(rest.join('\n\n')), stored: false }
}

/** Denying is always the last option of a permission card; free text counts as a denial too. */
export function permissionOutcome(d: Pick<Decision, 'options' | 'status' | 'answer'>): 'open' | 'cancelled' | 'allowed' | 'denied' {
  if (d.status !== 'answered') return d.status
  const i = d.options.findIndex((o) => o.id === d.answer || o.label === d.answer)
  return i >= 0 && i < d.options.length - 1 ? 'allowed' : 'denied'
}
