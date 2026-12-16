// Seitenkanal von den Adapter-Parsern zum Kontingent-Dienst. Ohne Abhängigkeiten, damit Parser-Tests nichts initialisieren müssen.
// HarnessEvent kennt (noch) keinen 'quota'-Typ; bis dahin melden Parser Füllstände und Token hierüber.
import type { HarnessId } from '@shared/types'
import type { QuotaSnapshot } from './parse'

export interface QuotaSink {
  snapshot(harness: HarnessId, snap: QuotaSnapshot): void
  usage(harness: HarnessId, u: { inputTokens?: number; outputTokens?: number }): void
}

let sink: QuotaSink | null = null

export function setQuotaSink(s: QuotaSink | null): void {
  sink = s
}

export function reportQuota(harness: HarnessId, snap: QuotaSnapshot): void {
  try {
    sink?.snapshot(harness, snap)
  } catch (err) {
    console.warn('[kontingent] Füllstand nicht gespeichert:', err)
  }
}

export function reportUsage(harness: HarnessId, u: { inputTokens?: number; outputTokens?: number }): void {
  try {
    sink?.usage(harness, u)
  } catch (err) {
    console.warn('[kontingent] Verbrauch nicht gespeichert:', err)
  }
}
