// Enforce tier limits – ONLY for the hosted service (HOSTED=true). Self-hosted there is no check:
// the tier there is always 'enterprise' without limits (storage is still governed by QUOTA_BYTES).
// Principle on downgrade: existing things stay, only new things are limited.
import type { BillingWire, Tier, TierLimits } from '@alraune/protocol'
import type { Store } from '../store/types'
import { LimitError } from './errors'
import { planFor, UNLIMITED, type BillingInterval, type Plan } from './plans'

export type LimitKind = 'devices' | 'storage' | 'shareMembers' | 'links' | 'orgs' | 'seats'
/** counts the current state; scopeId depending on kind: space (shareMembers), organization (seats) */
export type LimitCounter = (accountId: string, scopeId?: string) => Promise<number>

/** Contract for routes: throws LimitError (402) if the account would be over the limit with one more element.
 *  accountId = the paying account: for shareMembers the owner of the space (scopeId = space),
 *  for seats the owner of the organization (scopeId = organization). */
export interface Limits {
  check(accountId: string, kind: LimitKind, scopeId?: string): Promise<void>
}

export interface EffectiveTier {
  tier: Tier
  status: BillingWire['status']
  renewsAt: number | null
  providerRef: string | null
  plan: Plan
  /** Subscription details; empty or null for accounts without subscription */
  customerRef: string | null
  interval: BillingInterval | null
  seats: number | null
  cancelAtPeriodEnd: boolean
  graceUntil: number | null
  /** booked tier no longer applies although the subscription still exists at the provider */
  downgraded: { from: Tier; reason: 'grace_expired' | 'period_ended' } | null
  /** booked tier (even if it does not apply right now); null = no subscription */
  subscribedTier: Tier | null
}

const GB = 1024 * 1024 * 1024
const MB = 1024 * 1024
export function formatBytes(n: number): string {
  if (n >= GB) return `${Number.isInteger(n / GB) ? n / GB : (n / GB).toFixed(1)} GB`
  if (n >= MB) return `${Math.round(n / MB)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} bytes`
}

const UPGRADE = ' – upgrade under Billing'
export function limitMessage(planName: string, kind: LimitKind, limit: number | boolean): string {
  const n = typeof limit === 'number' ? limit : 0
  const none = n === 0
  switch (kind) {
    case 'devices':
      return `${planName} allows ${none ? 'no devices' : n === 1 ? '1 device' : `${n} devices`}${UPGRADE}`
    case 'storage':
      return `${planName} allows ${formatBytes(n)} of storage${UPGRADE}`
    case 'shareMembers':
      return `${planName} allows ${none ? 'no sharing' : n === 1 ? 'sharing with 1 person' : `sharing with ${n} people`} per space${UPGRADE}`
    case 'links':
      return `${planName} allows ${none ? 'no links' : n === 1 ? '1 link' : `${n} links`}${UPGRADE}`
    case 'orgs':
      return `${planName} does not include organizations${UPGRADE}`
    case 'seats':
      return `${planName} allows ${n === 1 ? '1 seat' : `${n} seats`} per organization${UPGRADE}`
  }
}

/** Per-seat tier, the limit comes from the booked seats (not from the tier): more seats instead of upgrade */
export function bookedSeatsMessage(booked: number): string {
  return `Your plan includes ${booked === 1 ? '1 seat' : `${booked} seats`} and all are taken – add more seats under Billing`
}

/** Account is over the storage limit: reading and export work, new things are rejected */
export function readOnlyMessage(planName: string, used: number, limit: number): string {
  return `Read-only: ${formatBytes(used)} used, ${planName} allows ${formatBytes(limit)} – reading and export still work. Free up space or upgrade under Billing`
}

const ENTERPRISE_SELF_HOSTED: Plan = {
  tier: 'enterprise',
  name: 'Self-hosted',
  priceMonthly: null,
  priceYearly: null,
  currency: 'EUR',
  perSeat: false,
  limits: UNLIMITED,
  stripePriceMonthly: null,
  stripePriceYearly: null,
}

export class LimitChecker implements Limits {
  private readonly counters = new Map<LimitKind, LimitCounter>()

  constructor(private readonly opts: { hosted: boolean; plans: Plan[]; store: Store; now?: () => number }) {
    const { store } = opts
    this.counters.set('devices', (a) => store.billing.countDevices(a))
    this.counters.set('storage', (a) => store.usageBytes(a))
    this.counters.set('shareMembers', (a, space) => {
      if (!space) throw new Error('shareMembers requires the space ID as scopeId')
      return store.billing.countSpaceMembers(space, a)
    })
  }

  get hosted(): boolean {
    return this.opts.hosted
  }

  /** Counters for kinds whose tables other phases create (links, seats) – or for replacing in tests */
  setCounter(kind: LimitKind, fn: LimitCounter): void {
    this.counters.set(kind, fn)
  }

  async effective(accountId: string): Promise<EffectiveTier> {
    const none = { customerRef: null, interval: null, seats: null, cancelAtPeriodEnd: false, graceUntil: null, downgraded: null, subscribedTier: null }
    if (!this.opts.hosted) return { tier: 'enterprise', status: 'none', renewsAt: null, providerRef: null, plan: ENTERPRISE_SELF_HOSTED, ...none }
    const free = planFor(this.opts.plans, 'free')!
    const sub = await this.opts.store.billing.getSubscription(accountId)
    if (!sub) return { tier: 'free', status: 'none', renewsAt: null, providerRef: null, plan: free, ...none }
    const now = (this.opts.now ?? Date.now)()
    const plan = planFor(this.opts.plans, sub.tier)
    const details = {
      customerRef: sub.provider_customer,
      interval: sub.billing_interval,
      seats: sub.seats,
      cancelAtPeriodEnd: sub.cancel_at_period_end === 1,
      graceUntil: sub.grace_until,
      subscribedTier: sub.tier,
    }
    // canceled (or tier no longer offered): back to free
    if (sub.status === 'canceled' || !plan)
      return { tier: 'free', status: sub.status, renewsAt: null, providerRef: sub.provider_ref, plan: free, ...details, cancelAtPeriodEnd: false, downgraded: null }
    // cancellation at period end: from the end free applies, even if the provider's completion notice is (still) missing
    if (details.cancelAtPeriodEnd && sub.renews_at !== null && sub.renews_at <= now)
      return { tier: 'free', status: 'canceled', renewsAt: null, providerRef: sub.provider_ref, plan: free, ...details, downgraded: { from: sub.tier, reason: 'period_ended' } }
    // failed payment: tier applies until the end of the grace period, then free (read-only above the limits)
    if (sub.status === 'past_due' && sub.grace_until !== null && sub.grace_until <= now)
      return { tier: 'free', status: 'past_due', renewsAt: null, providerRef: sub.provider_ref, plan: free, ...details, downgraded: { from: sub.tier, reason: 'grace_expired' } }
    // per-person tiers: seats = booked count (at most the tier's limit, if set)
    const seatLimit = plan.perSeat && sub.seats !== null ? (plan.limits.seats === null ? sub.seats : Math.min(sub.seats, plan.limits.seats)) : plan.limits.seats
    return {
      tier: sub.tier,
      status: sub.status,
      renewsAt: sub.renews_at,
      providerRef: sub.provider_ref,
      plan: seatLimit === plan.limits.seats ? plan : { ...plan, limits: { ...plan.limits, seats: seatLimit } },
      ...details,
      downgraded: null,
    }
  }

  async limitsOf(accountId: string): Promise<TierLimits> {
    return (await this.effective(accountId)).plan.limits
  }

  async check(accountId: string, kind: LimitKind, scopeId?: string): Promise<void> {
    if (!this.opts.hosted) return
    const { plan } = await this.effective(accountId)
    if (kind === 'orgs') {
      if (!plan.limits.orgs) throw new LimitError(limitMessage(plan.name, 'orgs', false))
      return
    }
    const limit = kind === 'storage' ? plan.limits.storageBytes : plan.limits[kind]
    if (limit === null) return
    const count = this.counters.get(kind)
    if (!count) throw new Error(`No counter registered for the limit "${kind}" (LimitChecker.setCounter)`)
    if ((await count(accountId, scopeId)) < limit) return
    // per-person seats: if the limit is below the tier's, booked seats are missing – no upgrade needed
    if (kind === 'seats' && plan.perSeat) {
      const tierCap = planFor(this.opts.plans, plan.tier)?.limits.seats ?? null
      if (tierCap === null || limit < tierCap) throw new LimitError(bookedSeatsMessage(limit))
    }
    throw new LimitError(limitMessage(plan.name, kind, limit))
  }

  /** Storage limit for appends to a space (for store.appendLog): smallest limit among the owners.
   *  Self-hosted: QUOTA_BYTES (selfHostedQuota). bytes = 0 means unlimited. */
  async storageQuota(spaceId: string, selfHostedQuota: number): Promise<{ bytes: number; error: LimitError | null }> {
    if (!this.opts.hosted) return { bytes: selfHostedQuota, error: null }
    let best: { bytes: number; name: string; owner: string } | null = null
    for (const owner of await this.opts.store.billing.spaceOwners(spaceId)) {
      const { plan } = await this.effective(owner)
      const b = plan.limits.storageBytes
      if (b !== null && (!best || b < best.bytes)) best = { bytes: b, name: plan.name, owner }
    }
    if (!best) return { bytes: 0, error: null }
    // already over the limit (e.g. after a downgrade): read-only – own, clear message
    const owner = best.owner
    const used = await this.opts.store.usageBytes(owner)
    const error = used > best.bytes ? new LimitError(readOnlyMessage(best.name, used, best.bytes)) : new LimitError(limitMessage(best.name, 'storage', best.bytes))
    // 0 would mean "unlimited" for appendLog – enforce a limit of 0 bytes as 1 byte
    return { bytes: Math.max(1, best.bytes), error }
  }

  /** Largest file for attachments in a space: smallest limit among the owners (hosted only; otherwise null) */
  async fileMax(spaceId: string): Promise<{ bytes: number | null; error: LimitError | null }> {
    if (!this.opts.hosted) return { bytes: null, error: null }
    let best: { bytes: number; name: string } | null = null
    for (const owner of await this.opts.store.billing.spaceOwners(spaceId)) {
      const { plan } = await this.effective(owner)
      const b = plan.limits.fileBytes ?? null
      if (b !== null && (!best || b < best.bytes)) best = { bytes: b, name: plan.name }
    }
    if (!best) return { bytes: null, error: null }
    return { bytes: best.bytes, error: new LimitError(`${best.name} allows files up to ${formatBytes(best.bytes)}${UPGRADE}`) }
  }

  /** Storage used by the account (own spaces only), total and broken down */
  private async storage(accountId: string): Promise<Pick<BillingWire['usage'], 'storageBytes' | 'storageLogBytes' | 'storageFileBytes'>> {
    const d = await this.opts.store.usageDetail(accountId)
    return { storageBytes: d.logBytes + d.fileBytes, storageLogBytes: d.logBytes, storageFileBytes: d.fileBytes }
  }

  async usage(accountId: string): Promise<BillingWire['usage']> {
    const links = this.counters.get('links')
    return {
      devices: await this.opts.store.billing.countDevices(accountId),
      ...(await this.storage(accountId)),
      links: links ? await links(accountId) : 0,
    }
  }
}
