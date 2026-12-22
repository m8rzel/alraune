// Sync clock. Device clocks are sometimes off by hours or days (battery dead, time zone, set by hand) –
// "last wins" must not fail because of that: timestamps of a record therefore always increase per record
// (a new version never lies before the one this device already knows), and server-side expirations (sign-in via the
// company account) are computed using the server's clock.
//
// Test switch: in test instances (LEITSTAND_TEST=1) LEITSTAND_TEST_CLOCK_OFFSET_MS shifts the sync clock
// (device runs fast/slow) without touching the system clock.
import { t, tn } from '@shared/i18n'

/** Timestamps further than this in the future are nonsense (broken clock, forgery) and count as now */
export const FUTURE_LIMIT_MS = 400 * 86_400_000

/** From this deviation from the server's clock on, the app points out the time of day */
export const CLOCK_SKEW_WARN_MS = 5 * 60_000

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export type Clock = () => number

/** Sync clock: system time, shifted by LEITSTAND_TEST_CLOCK_OFFSET_MS in test instances */
export function defaultClock(env: NodeJS.ProcessEnv = process.env): Clock {
  const raw = env.LEITSTAND_TEST === '1' ? Number(env.LEITSTAND_TEST_CLOCK_OFFSET_MS) : 0
  const offset = Number.isFinite(raw) ? raw : 0
  return offset ? () => Date.now() + offset : Date.now
}

/**
 * Timestamp of a received version: ISO timestamps only; nonsense (more than FUTURE_LIMIT_MS ahead) counts as now.
 * A clock that runs hours or days fast is kept – otherwise this device would later discard the others'
 * changes (they would seemingly lie before the already known version).
 */
export function normalizeAt(at: unknown, now: number): string {
  const raw = typeof at === 'string' && ISO_RE.test(at) ? at : ''
  return raw > new Date(now + FUTURE_LIMIT_MS).toISOString() ? new Date(now).toISOString() : raw
}

/**
 * Timestamp for a new own version: now, but always after the version this device already knows (own or
 * fetched). If the own clock runs slow, the own change still wins against what it replaces.
 */
export function stampAfter(now: number, knownAt: string | null | undefined): string {
  const base = new Date(now).toISOString()
  if (!knownAt || !ISO_RE.test(knownAt) || knownAt < base) return base
  const next = Date.parse(knownAt) + 1
  // Upper limit: never more than FUTURE_LIMIT_MS ahead (otherwise another device would not accept the version's timestamp)
  return new Date(Math.min(next, now + FUTURE_LIMIT_MS)).toISOString()
}

/** Deviation of the own clock from the server (ms, positive: device runs fast) from the Date header of a response */
export function skewFromDateHeader(header: string | null, sentAt: number, receivedAt: number): number | null {
  if (!header) return null
  const server = Date.parse(header)
  if (!Number.isFinite(server)) return null
  // Date has second resolution: middle of the second against the middle of the request
  return Math.round((sentAt + receivedAt) / 2 - (server + 500))
}

/** Note for messages when the clock is noticeably wrong (otherwise empty) */
export function clockHint(skewMs: number | null): string {
  if (skewMs === null || Math.abs(skewMs) < CLOCK_SKEW_WARN_MS) return ''
  const h = Math.abs(skewMs) / 3_600_000
  const amount = h >= 48 ? tn(Math.round(h / 24), '{count} day', '{count} days') : h >= 1.5 ? tn(Math.round(h), '{count} hour', '{count} hours') : tn(Math.max(5, Math.round(h * 60)), '{count} minute', '{count} minutes')
  return skewMs > 0
    ? t(" – this device's clock is about {amount} fast; please check the date and time", { amount })
    : t(" – this device's clock is about {amount} slow; please check the date and time", { amount })
}
