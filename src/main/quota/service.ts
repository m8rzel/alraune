// Quotas per harness: real fill levels only from what the CLIs report themselves (Claude Code rate_limit_event,
// Codex token_count in ~/.codex/sessions). Limits from the runs (harness.limit events). Usage from own data.
// Where nothing reliable can be read: status 'unknown', no estimate.
import { accountKey, MAIN_ACCOUNT, supportsAccounts } from '@shared/api/harness-accounts'
import type { HarnessQuota, QuotaWindow } from '@shared/api/phase2'
import type { HarnessId } from '@shared/types'
import { HARNESS_IDS } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { codexSessionAccounts, defaultAccount, extraAccounts, hasAccount, listAccounts } from '../harness/accounts'
import { cachedHarnessFor } from '../harness/registry'
import { harnessLimitedUntil, markHarnessLimited } from '../routing/availability'
import { readCodexQuota } from './codex'
import { type QuotaSnapshot, weekUsage } from './parse'
import { setQuotaSink } from './sink'

/** Without resetsAt a limit applies for this long (as in routing/availability.ts). */
const DEFAULT_LIMIT_MS = 60 * 60 * 1000

function loadSnapshot(h: HarnessId, accountId?: string): QuotaSnapshot | null {
  const row = getRepo().db.prepare('SELECT data FROM harness_quota WHERE harness = ?').get(accountKey(h, accountId)) as { data: string } | undefined
  if (!row) return null
  try {
    return JSON.parse(row.data) as QuotaSnapshot
  } catch {
    return null
  }
}

export function storeSnapshot(h: HarnessId, snap: QuotaSnapshot, accountId?: string): void {
  // The newest Codex log may be gone or belong to another account by now; an older one must not win over what is known
  const known = loadSnapshot(h, accountId)
  if (known && Date.parse(known.observedAt) > Date.parse(snap.observedAt)) return
  getRepo()
    .db.prepare('INSERT INTO harness_quota (harness, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(harness) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .run(accountKey(h, accountId), JSON.stringify(snap), nowIso())
  if (snap.limitedUntil && Date.parse(snap.limitedUntil) > Date.now()) markHarnessLimited(h, snap.limitedUntil, accountId)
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
    snapshot(h, snap, accountId) {
      storeSnapshot(h, snap, accountId)
      notify()
    },
    usage(h, u, accountId) {
      if (!u.inputTokens && !u.outputTokens) return
      getRepo().addEvent('harness.usage', { harness: h, inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, account: accountId })
    }
  })
  restoreLimits()
}

const accountOf = (payload: Record<string, unknown>): string => (typeof payload.account === 'string' ? payload.account : MAIN_ACCOUNT)
const keyOf = (payload: Record<string, unknown>): string => accountKey(payload.harness as HarnessId, accountOf(payload))

/** Limits survive a restart: from the harness.limit events of the last days. */
export function restoreLimits(now = Date.now()): void {
  const events = getRepo().listEvents({ type: 'harness.limit', limit: 200 })
  // A later successful run (harness.limit_cleared) lifts older limits
  const cleared = new Map<string, number>()
  for (const c of getRepo().listEvents({ type: 'harness.limit_cleared', limit: 200 })) {
    const h = keyOf(c.payload)
    cleared.set(h, Math.max(cleared.get(h) ?? 0, Date.parse(c.createdAt)))
  }
  for (const e of events) {
    const h = e.payload.harness as HarnessId
    if (!HARNESS_IDS.includes(h)) continue
    const account = accountOf(e.payload)
    if (!hasAccount(h, account)) continue
    if ((cleared.get(keyOf(e.payload)) ?? 0) >= Date.parse(e.createdAt)) continue
    const until = typeof e.payload.resetsAt === 'string' ? Date.parse(e.payload.resetsAt) : Date.parse(e.createdAt) + DEFAULT_LIMIT_MS
    if (Number.isFinite(until) && until > now && (harnessLimitedUntil(h, account) ?? 0) < until) markHarnessLimited(h, until, account)
  }
}

function lastLimitOf(h: HarnessId, accountId: string): HarnessQuota['lastLimit'] {
  const e = getRepo()
    .listEvents({ type: 'harness.limit', limit: 200 })
    .find((x) => keyOf(x.payload) === accountKey(h, accountId))
  if (!e) return null
  return { message: String(e.payload.message ?? 'Limit erreicht').slice(0, 300), at: e.createdAt, resetsAt: typeof e.payload.resetsAt === 'string' ? e.payload.resetsAt : null }
}

/**
 * Codex writes its fill levels only to the session logs, which all accounts share. Alraune knows which account ran a
 * session last; readings from before that belong to the previous account. Unknown sessions count for the main account.
 */
function readCodexLevels(): void {
  if (!extraAccounts('codex').length) {
    const snap = readCodexQuota()
    if (snap) storeSnapshot('codex', snap)
    return
  }
  const sessions = codexSessionAccounts()
  for (const a of listAccounts('codex')) {
    const snap = readCodexQuota(undefined, (id, s) => (sessions[id] ? sessions[id].account === a.id && s.observedAt >= sessions[id].since : a.id === MAIN_ACCOUNT))
    if (snap) storeSnapshot('codex', snap, a.id)
  }
}

/** After the reset the old fill level no longer counts; the new one is unknown until the CLI reports it. */
const currentWindows = (windows: QuotaWindow[], now = Date.now()): QuotaWindow[] =>
  windows.map((w) => (w.resetsAt && Date.parse(w.resetsAt) <= now ? { ...w, usedPercent: null } : w))

let resetTimer: NodeJS.Timeout | null = null
/** Without a run nothing would reload an open view at the reset: it would go on showing the old level. */
function announceReset(quotas: HarnessQuota[]): void {
  const now = Date.now()
  const ahead = quotas
    .flatMap((q) => q.accounts ?? [q])
    .flatMap((q) => [q.limitedUntil, ...q.windows.map((w) => w.resetsAt)])
    .map((at) => (at ? Date.parse(at) : NaN))
    .filter((at) => at > now)
  if (resetTimer) clearTimeout(resetTimer)
  // Longer waits do not fit into a timer; by then the list has long been read again
  resetTimer = ahead.length ? setTimeout(() => emitUi({ type: 'harness.updated' }), Math.min(Math.min(...ahead) - now + 500, 2 ** 31 - 1)) : null
  resetTimer?.unref()
}

/** Quotas of all harnesses. Codex is read fresh from the logs on every call. */
export function listQuotas(): HarnessQuota[] {
  const repo = getRepo()
  const events = [...repo.listEvents({ type: 'thread.run', limit: 5000 }), ...repo.listEvents({ type: 'harness.usage', limit: 5000 })]
  try {
    readCodexLevels()
  } catch (err) {
    console.warn('[quota] Codex logs not readable:', (err as Error).message)
  }
  const quotaOf = (h: HarnessId, accountId: string, several: boolean): HarnessQuota => {
    const snap = loadSnapshot(h, accountId)
    const until = harnessLimitedUntil(h, accountId)
    const lastLimit = lastLimitOf(h, accountId)
    const info = cachedHarnessFor(h, accountId)
    const status: HarnessQuota['status'] = until ? 'limited' : snap && info?.loggedIn !== false ? 'ok' : 'unknown'
    return {
      harness: h,
      status,
      limitedUntil: until ? new Date(until).toISOString() : null,
      lastLimit,
      windows: currentWindows(snap?.windows ?? []),
      source: snap?.source ?? null,
      observedAt: snap?.observedAt ?? null,
      plan: snap?.plan ?? info?.plan ?? null,
      week: weekUsage(events, h, undefined, several ? accountId : undefined)
    }
  }
  const quotas = HARNESS_IDS.map((h) => {
    const list = supportsAccounts(h) ? listAccounts(h) : []
    if (list.length < 2) return quotaOf(h, MAIN_ACCOUNT, false)
    const accounts = list.map((a) => ({ ...quotaOf(h, a.id, true), accountId: a.id }))
    const { accountId: _id, ...shown } = accounts.find((a) => a.accountId === defaultAccount(h))!
    return { ...shown, accounts }
  })
  announceReset(quotas)
  return quotas
}
