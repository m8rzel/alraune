// Abos und Webhook-Ereignisse (Migration 5). Portables SQL wie in sql-store.ts, für SQLite und Postgres.
import type { Tier } from '@alraune/protocol'
import type { BillingEvent, SubscriptionStatus } from '../billing/provider'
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
}

export class BillingStore {
  constructor(private readonly sql: Sql) {}

  getSubscription(accountId: string): Promise<SubscriptionRow | null> {
    return one<SubscriptionRow>(
      this.sql,
      'SELECT account_id, tier, status, provider, provider_ref, renews_at, updated_at, event_at FROM subscriptions WHERE account_id = ?',
      [accountId],
    )
  }

  /** verarbeitet ein Ereignis genau einmal: 'duplicate' wenn die Ereignis-ID schon bekannt ist,
   *  'unknown_account' wenn das Konto fehlt (Ereignis wird trotzdem vermerkt),
   *  'stale' wenn es älter ist als das zuletzt angewandte (S-4: Webhooks außer der Reihe; ebenfalls vermerkt) */
  applyEvent(provider: string, e: BillingEvent, now: number): Promise<'applied' | 'duplicate' | 'unknown_account' | 'stale'> {
    return this.sql.tx(async (t) => {
      const n = await t.run(
        'INSERT INTO billing_events (provider, id, type, account_id, received_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (provider, id) DO NOTHING',
        [provider, e.id, e.type, e.accountId, now],
      )
      if (n === 0) return 'duplicate'
      if (!(await one(t, 'SELECT id FROM accounts WHERE id = ?', [e.accountId]))) return 'unknown_account'
      const at = e.createdAt ?? null
      const cur = await one<{ status: SubscriptionStatus; provider_ref: string | null; event_at: number | string | null }>(
        t,
        'SELECT status, provider_ref, event_at FROM subscriptions WHERE account_id = ?',
        [e.accountId],
      )
      if (cur) {
        const curAt = cur.event_at === null ? null : Number(cur.event_at)
        // älter als das zuletzt angewandte Ereignis → verwerfen
        if (at !== null && curAt !== null && at < curAt) return 'stale'
        // ein gekündigtes Abo lebt beim Anbieter nicht wieder auf: gleichzeitige oder zeitlose Ereignisse desselben Abos
        // dürfen es nicht zurück auf aktiv setzen (Stripe-Zeitstempel haben nur Sekunden)
        const sameSub = e.providerRef !== null && e.providerRef === cur.provider_ref
        if (sameSub && cur.status === 'canceled' && e.status !== 'canceled' && (at === null || curAt === null || at === curAt)) return 'stale'
      }
      await t.run(
        `INSERT INTO subscriptions (account_id, tier, status, provider, provider_ref, renews_at, updated_at, event_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (account_id) DO UPDATE SET tier = excluded.tier, status = excluded.status, provider = excluded.provider,
           provider_ref = COALESCE(excluded.provider_ref, subscriptions.provider_ref), renews_at = excluded.renews_at, updated_at = excluded.updated_at,
           event_at = COALESCE(excluded.event_at, subscriptions.event_at)`,
        [e.accountId, e.tier, e.status, provider, e.providerRef, e.renewsAt, now, at],
      )
      return 'applied'
    })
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
}
