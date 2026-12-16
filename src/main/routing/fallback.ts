// Ausweich-Harness bei Limit – rein funktional (testbar).
import type { HarnessId } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { DEFAULT_ORDER, type HarnessAvailability, isAvailable } from './router'

/**
 * Nächste verfügbare Harness: erst die Ausweich-Reihenfolge der Routing-Entscheidung, dann der Standard.
 * Nie die aktuelle, nie eine schon versuchte, nie eine nicht installierte/nicht angemeldete/im Limit.
 */
export function pickFallbackHarness(current: HarnessId, order: HarnessId[], availability: HarnessAvailability, tried: HarnessId[] = []): HarnessId | null {
  const chain = [...new Set([...order, ...DEFAULT_ORDER])]
  return chain.find((h) => h !== current && !tried.includes(h) && isAvailable(availability, h)) ?? null
}

/** „bis 18:30“ (heute) bzw. „bis Mo., 21.12., 18:30“; ohne Zeitpunkt leer. */
export function untilText(resetsAt: string | null | undefined, now = new Date()): string {
  if (!resetsAt) return ''
  const d = new Date(resetsAt)
  if (Number.isNaN(d.getTime())) return ''
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === now.toDateString()) return ` bis ${time}`
  return ` bis ${d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}, ${time}`
}

/** Statuszeile „Codex übernimmt, weil Claude-Code-Limit bis 18:30“. */
export function fallbackStatusText(from: HarnessId, to: HarnessId, resetsAt?: string | null, now = new Date()): string {
  return `${HARNESS_LABELS[to]} übernimmt, weil ${HARNESS_LABELS[from]}-Limit${untilText(resetsAt, now)} erreicht ist.`
}
