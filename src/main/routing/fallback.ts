// Fallback harness on limit – purely functional (testable).
import type { HarnessId } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { DEFAULT_ORDER, type HarnessAvailability, isAvailable } from './router'
import { localeTag, t } from '@shared/i18n'

/**
 * Next available harness: first the fallback order of the routing decision, then the default.
 * Never the current one, never one already tried, never one that is not installed/not signed in/limited.
 */
export function pickFallbackHarness(current: HarnessId, order: HarnessId[], availability: HarnessAvailability, tried: HarnessId[] = []): HarnessId | null {
  const chain = [...new Set([...order, ...DEFAULT_ORDER])]
  return chain.find((h) => h !== current && !tried.includes(h) && isAvailable(availability, h)) ?? null
}

/** "18:30" (today) or "Mo., 21.12., 18:30"; empty without a time. */
export function untilText(resetsAt: string | null | undefined, now = new Date()): string {
  if (!resetsAt) return ''
  const d = new Date(resetsAt)
  if (Number.isNaN(d.getTime())) return ''
  const time = d.toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return time
  return `${d.toLocaleDateString(localeTag(), { weekday: 'short', day: '2-digit', month: '2-digit' })}, ${time}`
}

/** Status line "Codex übernimmt, weil Claude-Code-Limit bis 18:30". */
export function fallbackStatusText(from: HarnessId, to: HarnessId, resetsAt?: string | null, now = new Date()): string {
  const until = untilText(resetsAt, now)
  return until
    ? t('{to} takes over because the {from} limit is reached until {until}.', { to: HARNESS_LABELS[to], from: HARNESS_LABELS[from], until })
    : t('{to} takes over because the {from} limit is reached.', { to: HARNESS_LABELS[to], from: HARNESS_LABELS[from] })
}
