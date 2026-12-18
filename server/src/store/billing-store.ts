// Abos, Webhook-Ereignisse und Rechnungen (Migrationen 5, 6, 10). Portables SQL wie in sql-store.ts, für SQLite und Postgres.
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
  /** Zeitpunkt (ms) des zuletzt angewandten Anbieter-Ereignisses (Migration 6); null = unbekannt */
  event_at: number | null
  billing_interval: BillingInterval | null
  seats: number | null
  /** 1 = gekündigt zum Periodenende (renews_at) */
  cancel_at_period_end: number
  /** Ende der Schonfrist nach fehlgeschlagener Zahlung (ms); null = keine offene Zahlung */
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

  /** verarbeitet ein Ereignis genau einmal: 'duplicate' wenn die Ereignis-ID schon bekannt ist,
   *  'unknown_account' wenn das Konto fehlt bzw. sich nicht über das Abo auflösen lässt (Ereignis wird trotzdem vermerkt),
   *  'stale' wenn es älter ist als das zuletzt angewandte (S-4: Webhooks außer der Reihe; ebenfalls vermerkt –
   *  eine mitgelieferte Rechnung wird trotzdem gespeichert).
   *  graceMs: Schonfrist ab der ersten fehlgeschlagenen Zahlung; danach gilt free (siehe LimitChecker.effective). */
  applyEvent(provider: string, e: BillingEvent, now: number, opts: { graceMs: number } = { graceMs: 7 * 24 * 60 * 60_000 }): Promise<{ result: ApplyResult; accountId: string | null }> {
    return this.sql.tx(async (t) => {
      // Konto auflösen: direkt aus dem Ereignis oder über die Abo-Kennung beim Anbieter
      let accountId = e.accountId
      if (!accountId && e.providerRef) {
        const r = await one<{ account_id: string }>(t, 'SELECT account_id FROM subscriptions WHERE provider = ? AND provider_ref = ?', [provider, e.providerRef])
        accountId = r?.account_id ?? null
      }
      const ins = await t.run(
        'INSERT INTO billing_events (provider, id, type, account_id, received_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider, id) DO NOTHING',
        [provider, e.id, e.type, accountId, now],
      )
      if (ins === 0) return { result: 'duplicate', accountId }
      if (!accountId || !(await one(t, 'SELECT id FROM accounts WHERE id = ?', [accountId]))) return { result: 'unknown_account', accountId }

      if (e.invoice) await this.putInvoice(t, provider, accountId, e.invoice)

      const raw = await one<SubscriptionRow>(t, `SELECT ${SUB_COLS} FROM subscriptions WHERE account_id = ?`, [accountId])
      const cur = raw && subRow(raw)
      const at = e.createdAt ?? null
      const payment = e.type === 'payment.succeeded' || e.type === 'payment.failed'
      if (cur) {
        // älter als das zuletzt angewandte Ereignis → verwerfen
        if (at !== null && cur.event_at !== null && at < cur.event_at) return { result: 'stale', accountId }
        // ein gekündigtes Abo lebt beim Anbieter nicht wieder auf: gleichzeitige oder zeitlose Ereignisse desselben Abos
        // dürfen es nicht zurück auf aktiv setzen (Stripe-Zeitstempel haben nur Sekunden)
        const sameSub = e.providerRef !== null && e.providerRef === cur.provider_ref
        if (sameSub && cur.status === 'canceled' && (payment || e.status !== 'canceled') && (at === null || cur.event_at === null || at === cur.event_at))
          return { result: 'stale', accountId }
        // Zahlung zu einem anderen (altes, abgelöstes) Abo ändert den Stand nicht
        if (payment && e.providerRef !== null && cur.provider_ref !== null && e.providerRef !== cur.provider_ref) return { result: 'applied', accountId }
      }

      let next: Omit<SubscriptionRow, 'account_id' | 'provider' | 'updated_at'>
      if (payment) {
        if (!cur) return { result: 'applied', accountId } // Rechnung ohne bekanntes Abo: nur die Rechnung zählt
        if (cur.status === 'canceled') return { result: 'applied', accountId }
        next =
          e.type === 'payment.failed'
            ? // Schonfrist beginnt mit der ersten fehlgeschlagenen Zahlung und verlängert sich durch weitere Fehlschläge nicht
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
          // past_due: Schonfrist läuft (ggf. ab jetzt); jeder andere Status beendet sie
          grace_until: status === 'past_due' ? (cur?.grace_until ?? now + opts.graceMs) : null,
          provider_customer: e.customerRef ?? cur?.provider_customer ?? null,
        }
        // gekündigt: Periode endet, Ende nicht mehr als „Verlängerung“ melden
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

  /** Rechnung speichern; eine bezahlte Rechnung wird durch spätere Meldungen nicht wieder „offen“ */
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

  /** nicht widerrufene Geräte des Kontos */
  async countDevices(accountId: string): Promise<number> {
    const r = await one<{ n: number | string }>(this.sql, 'SELECT COUNT(*) AS n FROM devices WHERE account_id = ? AND revoked_at IS NULL', [accountId])
    return Number(r?.n ?? 0)
  }

  /** Besitzer eines Bereichs (zahlen den Speicher) */
  async spaceOwners(spaceId: string): Promise<string[]> {
    return (await this.sql.all<{ account_id: string }>("SELECT account_id FROM space_members WHERE space_id = ? AND role = 'owner' ORDER BY account_id", [spaceId])).map(
      (r) => r.account_id,
    )
  }

  /** Mitglieder eines Bereichs außer dem angegebenen Konto (Personen, mit denen geteilt wird) */
  async countSpaceMembers(spaceId: string, exceptAccountId: string): Promise<number> {
    const r = await one<{ n: number | string }>(this.sql, 'SELECT COUNT(*) AS n FROM space_members WHERE space_id = ? AND account_id <> ?', [spaceId, exceptAccountId])
    return Number(r?.n ?? 0)
  }

  /** größte Mitgliederzahl unter den Organisationen, deren owner das Konto ist (belegte Plätze) */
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
