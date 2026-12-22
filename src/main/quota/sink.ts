// Side channel from the adapter parsers to the quota service. No dependencies, so parser tests need not initialize anything.
// HarnessEvent has no 'quota' type (yet); until then parsers report fill levels and tokens through this.
import type { HarnessId } from '@shared/types'
import type { QuotaSnapshot } from './parse'

export interface QuotaSink {
  snapshot(harness: HarnessId, snap: QuotaSnapshot, accountId?: string): void
  usage(harness: HarnessId, u: { inputTokens?: number; outputTokens?: number }, accountId?: string): void
}

let sink: QuotaSink | null = null

export function setQuotaSink(s: QuotaSink | null): void {
  sink = s
}

export function reportQuota(harness: HarnessId, snap: QuotaSnapshot, accountId?: string): void {
  try {
    sink?.snapshot(harness, snap, accountId)
  } catch (err) {
    console.warn('[quota] fill level not saved:', err)
  }
}

export function reportUsage(harness: HarnessId, u: { inputTokens?: number; outputTokens?: number }, accountId?: string): void {
  try {
    sink?.usage(harness, u, accountId)
  } catch (err) {
    console.warn('[quota] usage not saved:', err)
  }
}
