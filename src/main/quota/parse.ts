// Quota parser – purely functional (testable). Only numbers and points in time, never contents or secrets.
import { MAIN_ACCOUNT } from '@shared/api/harness-accounts'
import type { HarnessUsage, QuotaWindow } from '@shared/api/phase2'
import type { AppEventRecord, HarnessId } from '@shared/types'

export interface QuotaSnapshot {
  /** 'allowed' | 'allowed_warning' | 'rejected' … as reported by the CLI. */
  status: string | null
  windows: QuotaWindow[]
  plan: string | null
  /** Set when the CLI reports that the limit has been reached. */
  limitedUntil: string | null
  source: string
  observedAt: string
}

const WINDOW_LABELS: Record<string, string> = {
  five_hour: '5 Stunden',
  seven_day: '7 Tage',
  seven_day_opus: '7 Tage (Opus)',
  seven_day_sonnet: '7 Tage (Sonnet)',
  seven_day_oauth_apps: '7 Tage (Apps)'
}

const isoFromSec = (v: unknown): string | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? new Date(v * 1000).toISOString() : null)

/** Fraction 0..1 → percent; values above 1 are already treated as percent. */
function percent(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return null
  const p = v <= 1 ? v * 100 : v
  return Math.round(Math.min(100, p) * 10) / 10
}

/**
 * Claude Code stream-json `rate_limit_event` (checked live with claude 2.1.348):
 * {"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1797577200,"rateLimitType":"seven_day",
 *  "unifiedWindows":{"seven_day":{"utilization":0.09,"resetsAt":1797577200,"status":"allowed"}}, …}}
 * utilization is read as a fraction (0..1).
 */
export function parseClaudeRateLimitEvent(o: Record<string, any>, now = new Date()): QuotaSnapshot | null {
  if (o?.type !== 'rate_limit_event') return null
  const info = o.rate_limit_info
  if (!info || typeof info !== 'object') return null
  const windows: QuotaWindow[] = []
  const uw = info.unifiedWindows
  if (uw && typeof uw === 'object') {
    for (const [key, w] of Object.entries<any>(uw)) {
      if (!w || typeof w !== 'object') continue
      windows.push({ label: WINDOW_LABELS[key] ?? key.replace(/_/g, ' '), usedPercent: percent(w.utilization), resetsAt: isoFromSec(w.resetsAt) })
    }
  } else if (typeof info.rateLimitType === 'string') {
    windows.push({ label: WINDOW_LABELS[info.rateLimitType] ?? info.rateLimitType, usedPercent: percent(info.utilization), resetsAt: isoFromSec(info.resetsAt) })
  }
  const status = typeof info.status === 'string' ? info.status : null
  return {
    status,
    windows,
    plan: null,
    limitedUntil: status === 'rejected' ? isoFromSec(info.resetsAt) : null,
    source: 'Claude Code (rate_limit_event during the run)',
    observedAt: typeof o.written_at === 'string' ? o.written_at : now.toISOString()
  }
}

export function windowLabelFromMinutes(min: unknown): string {
  if (typeof min !== 'number' || !Number.isFinite(min) || min <= 0) return 'Fenster'
  if (min < 60) return `${min} Minuten`
  if (min < 1440) return `${Math.round(min / 60)} Stunden`
  return `${Math.round(min / 1440)} Tage`
}

/**
 * Codex: `token_count` event in ~/.codex/sessions/…/rollout-*.jsonl (read live with codex 0.178.0):
 * {"type":"event_msg","payload":{"type":"token_count","info":{…},"rate_limits":{"primary":{"used_percent":0.0,
 *  "window_minutes":43200,"resets_at":1800031718},"secondary":null,"plan_type":"free","rate_limit_reached_type":null}}}
 */
export function parseCodexTokenCountLine(line: string): QuotaSnapshot | null {
  if (!line.includes('"token_count"') || !line.includes('rate_limits')) return null
  let o: any
  try {
    o = JSON.parse(line)
  } catch {
    return null
  }
  const p = o?.type === 'event_msg' ? o.payload : o
  if (p?.type !== 'token_count' || !p.rate_limits || typeof p.rate_limits !== 'object') return null
  const rl = p.rate_limits
  const windows: QuotaWindow[] = []
  for (const k of ['primary', 'secondary']) {
    const w = rl[k]
    if (!w || typeof w !== 'object') continue
    const used = typeof w.used_percent === 'number' && Number.isFinite(w.used_percent) ? Math.round(w.used_percent * 10) / 10 : null
    windows.push({ label: windowLabelFromMinutes(w.window_minutes), usedPercent: used, resetsAt: isoFromSec(w.resets_at) })
  }
  const reached = rl.rate_limit_reached_type != null && rl.rate_limit_reached_type !== false
  const full = windows.find((w) => (w.usedPercent ?? 0) >= 100)
  return {
    status: reached || full ? 'rejected' : 'allowed',
    windows,
    plan: typeof rl.plan_type === 'string' ? rl.plan_type : null,
    limitedUntil: reached || full ? (full?.resetsAt ?? windows.find((w) => w.resetsAt)?.resetsAt ?? null) : null,
    source: 'Codex (token_count in ~/.codex/sessions)',
    observedAt: typeof o.timestamp === 'string' ? o.timestamp : new Date().toISOString()
  }
}

/** Last usable token_count from a log excerpt (searched from the end). */
export function lastCodexSnapshot(text: string): QuotaSnapshot | null {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = parseCodexTokenCountLine(lines[i])
    if (s) return s
  }
  return null
}

/** Usage of the last 7 days from own events (thread.run: costs; harness.usage: tokens). accountId: only this account. */
export function weekUsage(events: AppEventRecord[], harness: HarnessId, now = Date.now(), accountId?: string): HarnessUsage {
  const since = now - 7 * 24 * 3600 * 1000
  let runs = 0
  let cost: number | null = null
  let inTok: number | null = null
  let outTok: number | null = null
  for (const e of events) {
    if (Date.parse(e.createdAt) < since) continue
    if (e.payload.harness !== harness) continue
    if (accountId && (e.payload.account ?? MAIN_ACCOUNT) !== accountId) continue
    if (e.type === 'thread.run') {
      runs++
      if (typeof e.payload.costUsd === 'number') cost = (cost ?? 0) + e.payload.costUsd
    } else if (e.type === 'harness.usage') {
      if (typeof e.payload.inputTokens === 'number') inTok = (inTok ?? 0) + e.payload.inputTokens
      if (typeof e.payload.outputTokens === 'number') outTok = (outTok ?? 0) + e.payload.outputTokens
    }
  }
  return { runs, costUsd: cost === null ? null : Math.round(cost * 10000) / 10000, inputTokens: inTok, outputTokens: outTok }
}
