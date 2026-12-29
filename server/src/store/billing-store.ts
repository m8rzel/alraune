// Subscriptions, webhook events and invoices (migrations 5, 6, 10). Portable SQL as in sql-store.ts, for SQLite and Postgres.
import type { Tier } from '@alraune/protocol'
import type { BillingInterval } from '../billing/plans'
import type { BillingEvent, InvoiceInfo, SubscriptionStatus } from '../billing/provider'
import { one, type Sql } from './sql'

export interface SubscriptionRow {
  account_id: string
  tier: Tier
  status: SubscriptionStatus
  provider: string
  provider_ref: string | null
  renews_at: number | null
  updated_at: number
  /** Time (ms) of the last applied provider event (migration 6); null = unknown */
  event_at: number | null
  billing_interval: BillingInterval | null
  seats: number | null
  /** 1 = canceled at period end (renews_at) */
  cancel_at_period_end: number
  /** End of the grace period after a failed payment (ms); null = no open payment */
  grace_until: number | null
  provider_customer: string | null
}

export interface InvoiceRow {
  provider: string
  id: string
  account_id: string
  number: string | null
  status: InvoiceInfo['status']
  amount_cents: number
  tax_cents: number | null
  currency: string
  period_start: number | null
  period_end: number | null
  url: string | null
  created_at: number
}

export type ApplyResult = 'applied' | 'duplicate' | 'unknown_account' | 'stale'

const SUB_COLS =
  'account_id, tier, status, provider, provider_ref, renews_at, updated_at, event_at, billing_interval, seats, cancel_at_period_end, grace_until, provider_customer'
const n = (v: number | string | null): number | null => (v === null ? null : Number(v))
const subRow = (r: SubscriptionRow): SubscriptionRow => ({
  ...r,
  renews_at: n(r.renews_at),
  updated_at: Number(r.updated_at),
  event_at: n(r.event_at),
  seats: n(r.seats),
  cancel_at_period_end: Number(r.cancel_at_period_end),
  grace_until: n(r.grace_until),
})

export class BillingStore {
  constructor(private readonly sql: Sql) {}

  async getSubscription(accountId: string): Promise<SubscriptionRow | null> {
    const r = await one<SubscriptionRow>(this.sql, `SELECT ${SUB_COLS} FROM subscriptions WHERE account_id = ?`, [accountId])
    return r && subRow(r)
  }

  /** processes an event exactly once: 'duplicate' if the event ID is already known,
   *  'unknown_account' if the account is missing (event is recorded anyway) or cannot be resolved via the subscription
   *  (not recorded: usually an invoice of another product in the same Stripe account),
   *  'stale' if it is older than the last applied one (S-4: out-of-order webhooks; also recorded –
   *  an included invoice is stored anyway).
   *  graceMs: grace period from the first failed payment; afterwards free applies (see LimitChecker.effective). */
  applyEvent(provider: string, e: BillingEvent, now: number, opts: { graceMs: number } = { graceMs: 7 * 24 * 60 * 60_000 }): Promise<{ result: ApplyResult; accountId: string | null }> {
    return this.sql.tx(async (t) => {
      // resolve account: directly from the event or via the provider's subscription identifier
      let accountId = e.accountId
      if (!accountId && e.providerRef) {
        const r = await one<{ account_id: string }>(t, 'SELECT account_id FROM subscriptions WHERE provider = ? AND provider_ref = ?', [provider, e.providerRef])
        accountId = r?.account_id ?? null
      }
      if (!accountId) return { result: 'unknown_account', accountId: null }
      const ins = await t.run(
        'INSERT INTO billing_events (provider, id, type, account_id, received_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider, id) DO NOTHING',
        [provider, e.id, e.type, accountId, now],
      )
      if (ins === 0) return { result: 'duplicate', accountId }
      if (!(await one(t, 'SELECT id FROM accounts WHERE id = ?', [accountId]))) return { result: 'unknown_account', accountId }

      if (e.invoice) await this.putInvoice(t, provider, accountId, e.invoice)

      const raw = await one<SubscriptionRow>(t, `SELECT ${SUB_COLS} FROM subscriptions WHERE account_id = ?`, [accountId])
      const cur = raw && subRow(raw)
      const at = e.createdAt ?? null
      const payment = e.type === 'payment.succeeded' || e.type === 'payment.failed'
      if (cur) {
        const sameSub = e.providerRef !== null && e.providerRef === cur.provider_ref
        // older than the last applied event → discard
        // (same second as the checkout and not yet paid: "created" was only the beginning, too)
        const beginning = sameSub && cur.renews_at === null && cur.status === 'active' && e.status === 'past_due' && at === cur.event_at
        if (at !== null && cur.event_at !== null && (at < cur.event_at || beginning)) {
          // Stripe dates "subscription created" before "checkout completed" but may deliver it afterwards: only it knows the
          // end of the period, so take over what is still missing (the status stays that of the newer event)
          if (!sameSub || payment || cur.status === 'canceled' || cur.renews_at !== null || !e.renewsAt) return { result: 'stale', accountId }
          await t.run('UPDATE subscriptions SET renews_at = ?, billing_interval = COALESCE(billing_interval, ?), seats = COALESCE(seats, ?), updated_at = ? WHERE account_id = ?', [
            e.renewsAt,
            e.interval ?? null,
            e.seats ?? null,
            now,
            accountId,
          ])
          return { result: 'applied', accountId }
        }
        // a canceled subscription does not come back to life at the provider: simultaneous or timeless events of the same subscription
        // must not set it back to active (Stripe timestamps only have seconds)
        if (sameSub && cur.status === 'canceled' && (payment || e.status !== 'canceled') && (at === null || cur.event_at === null || at === cur.event_at))
          return { result: 'stale', accountId }
        // payment for a different (old, superseded) subscription does not change the state
        const otherSub = e.providerRef !== null && cur.provider_ref !== null && e.providerRef !== cur.provider_ref
        if (payment && otherSub) return { result: 'applied', accountId }
        // already bought anew (after a cancellation or an unpaid old subscription): the end, a late change or an open payment of
        // the old subscription must not take the new one away
        if (otherSub && cur.status !== 'canceled' && (e.status === 'canceled' || (e.status === 'past_due' && cur.status !== 'past_due') || (e.cancelAtPeriodEnd === true && cur.cancel_at_period_end === 0)))
          return { result: 'applied', accountId }
      }

      let next: Omit<SubscriptionRow, 'account_id' | 'provider' | 'updated_at'>
      if (payment) {
        if (!cur) return { result: 'applied', accountId } // invoice without known subscription: only the invoice counts
        if (cur.status === 'canceled') return { result: 'applied', accountId }
        next =
          e.type === 'payment.failed'
            ? // grace period starts with the first failed payment and is not extended by further failures
              { ...cur, status: 'past_due', grace_until: cur.grace_until ?? now + opts.graceMs, event_at: at ?? cur.event_at }
            : { ...cur, status: cur.status === 'past_due' ? 'active' : cur.status, grace_until: null, event_at: at ?? cur.event_at }
      } else {
        const status = e.status ?? cur?.status ?? 'active'
        const newSub = !cur || (e.providerRef !== null && e.providerRef !== cur.provider_ref)
        next = {
          tier: e.tier ?? cur?.tier ?? 'free',
          status,
          provider_ref: e.providerRef ?? cur?.provider_ref ?? null,
          renews_at: e.renewsAt ?? (newSub ? null : (cur?.renews_at ?? null)),
          event_at: at ?? cur?.event_at ?? null,
          billing_interval: e.interval ?? (newSub ? null : (cur?.billing_interval ?? null)),
          seats: e.seats ?? (newSub ? null : (cur?.seats ?? null)),
          cancel_at_period_end: status === 'canceled' ? 0 : e.cancelAtPeriodEnd === true ? 1 : e.cancelAtPeriodEnd === false || newSub ? 0 : (cur?.cancel_at_period_end ?? 0),
          // past_due: grace period runs (possibly from now); any other status ends it
          grace_until: status === 'past_due' ? (cur?.grace_until ?? now + opts.graceMs) : null,
          provider_customer: e.customerRef ?? cur?.provider_customer ?? null,
        }
        // canceled: period ends, no longer report the end as a "renewal"
        if (status === 'canceled') next.renews_at = null
      }
      await t.run(
        `INSERT INTO subscriptions (${SUB_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_id) DO UPDATE SET tier = excluded.tier, status = excluded.status, provider = excluded.provider,
           provider_ref = excluded.provider_ref, renews_at = excluded.renews_at, updated_at = excluded.updated_at, event_at = excluded.event_at,
           billing_interval = excluded.billing_interval, seats = excluded.seats, cancel_at_period_end = excluded.cancel_at_period_end,
           grace_until = excluded.grace_until, provider_customer = excluded.provider_customer`,
        [
          accountId,
          next.tier,
          next.status,
          provider,
          next.provider_ref,
          next.renews_at,
          now,
          next.event_at,
          next.billing_interval,
          next.seats,
          next.cancel_at_period_end,
          next.grace_until,
          next.provider_customer,
        ],
      )
      return { result: 'applied', accountId }
    })
  }

  /** Store invoice; a paid invoice does not become "open" again through later notifications */
  private async putInvoice(t: Sql, provider: string, accountId: string, i: InvoiceInfo): Promise<void> {
    await t.run(
      `INSERT INTO invoices (provider, id, account_id, number, status, amount_cents, tax_cents, currency, period_start, period_end, url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (provider, id) DO UPDATE SET
         status = CASE WHEN invoices.status = 'paid' THEN invoices.status ELSE excluded.status END,
         number = COALESCE(excluded.number, invoices.number), amount_cents = excluded.amount_cents, tax_cents = excluded.tax_cents,
         url = COALESCE(excluded.url, invoices.url)`,
      [provider, i.id, accountId, i.number, i.status, i.amountCents, i.taxCents, i.currency, i.periodStart, i.periodEnd, i.url, i.createdAt],
    )
  }

  async listInvoices(accountId: string, limit = 100): Promise<InvoiceRow[]> {
    const rows = await this.sql.all<InvoiceRow>(
      'SELECT provider, id, account_id, number, status, amount_cents, tax_cents, currency, period_start, period_end, url, created_at FROM invoices WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      [accountId, limit],
    )
    return rows.map((r) => ({
      ...r,
      amount_cents: Number(r.amount_cents),
      tax_cents: n(r.tax_cents),
      period_start: n(r.period_start),
      period_end: n(r.period_end),
      created_at: Number(r.created_at),
    }))
  }

  /** non-revoked devices of the account */
  async countDevices(accountId: string): Promise<number> {
    const r = await one<{ n: number | string }>(this.sql, 'SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND revoked_at IS NULL', [accountId])
    return Number(r?.n ?? 0)
  }

  /** Owners of a space (pay for the storage) */
  async spaceOwners(spaceId: string): Promise<string[]> {
    return (await this.sql.all<{ account_id: string }>("SELECT account_id FROM space_members WHERE space_id = ? AND role = 'owner' ORDER BY account_id", [spaceId])).map(
      (r) => r.account_id,
    )
  }

  /** Members of a space except the given account (people it is shared with) */
  async countSpaceMembers(spaceId: string, exceptAccountId: string): Promise<number> {
    const r = await one<{ n: number | string }>(this.sql, 'SELECT COUNT(*) AS n FROM space_members WHERE space_id = ? AND account_id <> ?', [spaceId, exceptAccountId])
    return Number(r?.n ?? 0)
  }

  /** largest member count among the organizations whose owner the account is (occupied seats) */
  async maxOwnedOrgMembers(accountId: string): Promise<number> {
    const r = await one<{ n: number | string | null }>(
      this.sql,
      `SELECT MAX(c) AS n FROM (SELECT COUNT(*) AS c FROM org_members m WHERE m.org_id IN
         (SELECT org_id FROM org_members WHERE account_id = ? AND role = 'owner') GROUP BY m.org_id) x`,
      [accountId],
    )
    return Number(r?.n ?? 0)
  }
}
