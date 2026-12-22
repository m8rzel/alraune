// Quotas per harness: real fill levels only from what the CLIs report themselves (Claude Code rate_limit_event,
// Codex token_count in ~/.codex/sessions). Limits from the runs (harness.limit events). Usage from own data.
// Where nothing reliable can be read: status 'unknown', no estimate.
import type { HarnessQuota } from '@shared/api/phase2'
import type { HarnessId } from '@shared/types'
import { HARNESS_IDS } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { cachedHarness } from '../harness/registry'
import { harnessLimitedUntil, markHarnessLimited } from '../routing/availability'
import { readCodexQuota } from './codex'
import { type QuotaSnapshot, weekUsage } from './parse'
import { setQuotaSink } from './sink'

/** Without resetsAt a limit applies for this long (as in routing/availability.ts). */
const DEFAULT_LIMIT_MS = 60 * 60 * 1000

function loadSnapshot(h: HarnessId): QuotaSnapshot | null {
  const row = getRepo().db.prepare('SELECT data FROM harness_quota WHERE harness = ?').get(h) as { data: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.data) as QuotaSnapshot
  } catch {
    return null
  }
}

export function storeSnapshot(h: HarnessId, snap: QuotaSnapshot): void {
  getRepo()
    .db.prepare('INSERT INTO harness_quota (harness, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(harness) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .run(h, JSON.stringify(snap), nowIso())
  if (snap.limitedUntil && Date.parse(snap.limitedUntil) > Date.now()) markHarnessLimited(h, snap.limitedUntil)
}

let lastEmit = 0
function notify(): void {
  // Fill levels arrive with every run – nudge the UI at most every 5 s
  if (Date.now() - lastEmit < 5000) return
  lastEmit = Date.now()
  emitUi({ type: 'harness.updated' })
}

/** Once at startup: attach the parsers' side channel, restore limits from the last runs. */
export function initQuota(): void {
  setQuotaSink({
    snapshot(h, snap) {
      storeSnapshot(h, snap)
      notify()
    },
    usage(h, u) {
      if (!u.inputTokens && !u.outputTokens) return
      getRepo().addEvent('harness.usage', { harness: h, inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0 })
    }
  })
  restoreLimits()
}

/** Limits survive a restart: from the harness.limit events of the last days. */
export function restoreLimits(now = Date.now()): void {
  const events = getRepo().listEvents({ type: 'harness.limit', limit: 200 })
  // A later successful run (harness.limit_cleared) lifts older limits
  const cleared = new Map<string, number>()
  for (const c of getRepo().listEvents({ type: 'harness.limit_cleared', limit: 200 })) {
    const h = String(c.payload.harness)
    cleared.set(h, Math.max(cleared.get(h) ?? 0, Date.parse(c.createdAt)))
  }
  for (const e of events) {
    const h = e.payload.harness as HarnessId
    if (!HARNESS_IDS.includes(h)) continue
    if ((cleared.get(h) ?? 0) >= Date.parse(e.createdAt)) continue
    const until = typeof e.payload.resetsAt === 'string' ? Date.parse(e.payload.resetsAt) : Date.parse(e.createdAt) + DEFAULT_LIMIT_MS
    if (Number.isFinite(until) && until > now && (harnessLimitedUntil(h) ?? 0) < until) markHarnessLimited(h, until)
  }
}

function lastLimitOf(h: HarnessId): HarnessQuota['lastLimit'] {
  const e = getRepo()
    .listEvents({ type: 'harness.limit', limit: 200 })
    .find((x) => x.payload.harness === h)
  if (!e) return null
  return { message: String(e.payload.message ?? 'Limit erreicht').slice(0, 300), at: e.createdAt, resetsAt: typeof e.payload.resetsAt === 'string' ? e.payload.resetsAt : null }
}

/** Quotas of all harnesses. Codex is read fresh from the logs on every call. */
export function listQuotas(): HarnessQuota[] {
  const repo = getRepo()
  const events = [...repo.listEvents({ type: 'thread.run', limit: 5000 }), ...repo.listEvents({ type: 'harness.usage', limit: 5000 })]
  try {
    const codex = readCodexQuota()
    if (codex) storeSnapshot('codex', codex)
  } catch (err) {
    console.warn('[quota] Codex logs not readable:', (err as Error).message)
  }
  return HARNESS_IDS.map((h) => {
    const snap = loadSnapshot(h)
    const until = harnessLimitedUntil(h)
    const lastLimit = lastLimitOf(h)
    const status: HarnessQuota['status'] = until ? 'limited' : snap ? 'ok' : 'unknown'
    return {
      harness: h,
      status,
      limitedUntil: until ? new Date(until).toISOString() : null,
      lastLimit,
      windows: snap?.windows ?? [],
      source: snap?.source ?? null,
      observedAt: snap?.observedAt ?? null,
      plan: snap?.plan ?? cachedHarness(h)?.plan ?? null,
      week: weekUsage(events, h)
    }
  })
}
