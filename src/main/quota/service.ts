// Kontingente je Harness: echte Füllstände nur aus dem, was die CLIs selbst melden (Claude Code rate_limit_event,
// Codex token_count in ~/.codex/sessions). Limits aus den Läufen (harness.limit-Events). Verbrauch aus eigenen Daten.
// Wo nichts Verlässliches lesbar ist: status 'unknown', keine Schätzung.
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

/** Ohne resetsAt gilt ein Limit so lange (wie in routing/availability.ts). */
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
  // Füllstände kommen bei jedem Lauf – Oberfläche höchstens alle 5 s anstoßen
  if (Date.now() - lastEmit < 5000) return
  lastEmit = Date.now()
  emitUi({ type: 'harness.updated' })
}

/** Einmal beim Start: Seitenkanal der Parser anschließen, Limits aus den letzten Läufen wiederherstellen. */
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

/** Limits überleben einen Neustart: aus den harness.limit-Events der letzten Tage. */
export function restoreLimits(now = Date.now()): void {
  const events = getRepo().listEvents({ type: 'harness.limit', limit: 200 })
  // Ein späterer erfolgreicher Lauf (harness.limit_cleared) hebt ältere Limits auf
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

/** Kontingente aller Harnesses. Codex wird bei jedem Aufruf frisch aus den Logs gelesen. */
export function listQuotas(): HarnessQuota[] {
  const repo = getRepo()
  const events = [...repo.listEvents({ type: 'thread.run', limit: 5000 }), ...repo.listEvents({ type: 'harness.usage', limit: 5000 })]
  try {
    const codex = readCodexQuota()
    if (codex) storeSnapshot('codex', codex)
  } catch (err) {
    console.warn('[kontingent] Codex-Logs nicht lesbar:', (err as Error).message)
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
