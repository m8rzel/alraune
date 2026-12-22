// Side channel from the adapter parsers to the quota service. No dependencies, so parser tests need not initialize anything.
// HarnessEvent has no 'quota' type (yet); until then parsers report fill levels and tokens through this.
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
    console.warn('[quota] fill level not saved:', err)
  }
}

export function reportUsage(harness: HarnessId, u: { inputTokens?: number; outputTokens?: number }): void {
  try {
    sink?.usage(harness, u)
  } catch (err) {
    console.warn('[quota] usage not saved:', err)
  }
}
