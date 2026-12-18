// Abo und Stufen (Phase 3). Preise und Grenzen kommen vom Server, nie aus der App. Die Zahlungsseite öffnet sich im
// Browser – aber nur für Adressen des eingestellten Servers oder der Zahlungsseiten von Stripe.
import type { BillingWire } from '@protocol'
import type { BillingInfo, Tier } from '@shared/api/share'
import type { SyncEngine } from './engine'

const PAYMENT_HOSTS = new Set(['checkout.stripe.com', 'billing.stripe.com'])

/** Vom Server gelieferte Adresse prüfen und absolut machen; null = nicht öffnen */
export function allowedPaymentUrl(raw: string, server: string): string | null {
  let base: URL
  let u: URL
  try {
    base = new URL(server)
    u = new URL(raw, base.origin + '/')
  } catch {
    return null
  }
  if (u.username || u.password) return null
  if (u.origin === base.origin && (u.protocol === 'https:' || u.protocol === 'http:')) return u.toString()
  if (u.protocol === 'https:' && PAYMENT_HOSTS.has(u.hostname) && !u.port) return u.toString()
  return null
}

export class BillingService {
  constructor(private engine: SyncEngine, private openExternal: (url: string) => Promise<void>) {}

  async get(): Promise<BillingInfo> {
    const b = await this.engine.http().req<BillingWire>('GET', '/v1/billing')
    return { hosted: b.hosted, tier: b.tier, status: b.status, renewsAt: b.renewsAt, limits: b.limits, usage: b.usage, plans: b.plans, provider: b.provider }
  }

  private async openFrom(path: string, body: unknown): Promise<{ url: string }> {
    const r = await this.engine.http().req<{ url: string }>('POST', path, body)
    const server = this.engine.serverUrl()
    const url = server && typeof r?.url === 'string' ? allowedPaymentUrl(r.url, server) : null
    if (!url) throw new Error('Der Server liefert eine unbekannte Zahlungsseite – sie wird nicht geöffnet')
    await this.openExternal(url)
    return { url }
  }

  checkout(tier: Tier, interval: 'month' | 'year'): Promise<{ url: string }> {
    if (interval !== 'month' && interval !== 'year') throw new Error('Ungültiger Zeitraum')
    return this.openFrom('/v1/billing/checkout', { tier, interval })
  }

  portal(): Promise<{ url: string }> {
    return this.openFrom('/v1/billing/portal', {})
  }
}
