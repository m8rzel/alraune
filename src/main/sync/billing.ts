// Abo und Stufen (Phase 3). Preise und Grenzen kommen vom Server, nie aus der App. Die Zahlungsseite öffnet sich im
// Browser – aber nur für Adressen des eingestellten Servers oder der Zahlungsseiten von Stripe.
import type { BillingWire, InvoiceWire } from '@protocol'
import type { BillingInfo, BillingInvoice, Tier } from '@shared/api/share'
import { CLOUD_ACCOUNT_PATH } from '@shared/cloud'
import { SyncHttpError } from './client'
import type { SyncEngine } from './engine'
import { t } from '@shared/i18n'

const PAYMENT_HOSTS = new Set(['checkout.stripe.com', 'billing.stripe.com', 'invoice.stripe.com', 'pay.stripe.com'])

export function toBillingInfo(b: BillingWire): BillingInfo {
  return {
    hosted: b.hosted,
    tier: b.tier,
    status: b.status,
    renewsAt: b.renewsAt,
    limits: b.limits,
    usage: b.usage,
    plans: b.plans,
    provider: b.provider,
    interval: b.interval ?? null,
    seats: b.seats ?? null,
    cancelAtPeriodEnd: b.cancelAtPeriodEnd ?? false,
    graceUntil: b.graceUntil ?? null,
    downgraded: b.downgraded ?? null,
    readOnly: b.readOnly ?? null,
    yearlyDiscountPercent: b.yearlyDiscountPercent ?? null,
  }
}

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

/** Einmal-Link zu den Konto-Seiten: nur gleiche Herkunft wie der Server und genau /konto/anmelden */
export function accountUrl(raw: string, server: string): string | null {
  try {
    const base = new URL(server)
    const u = new URL(raw)
    if (u.origin !== base.origin || u.username || u.password) return null
    if (u.pathname !== `${CLOUD_ACCOUNT_PATH}/anmelden` || u.search) return null
    return u.toString()
  } catch {
    return null
  }
}

export class BillingService {
  constructor(private engine: SyncEngine, private openExternal: (url: string) => Promise<void>) {}

  async get(): Promise<BillingInfo> {
    return toBillingInfo(await this.engine.http().req<BillingWire>('GET', '/v1/billing'))
  }

  private async openFrom(path: string, body: unknown): Promise<{ url: string }> {
    const r = await this.engine.http().req<{ url: string }>('POST', path, body)
    const server = this.engine.serverUrl()
    const url = server && typeof r?.url === 'string' ? allowedPaymentUrl(r.url, server) : null
    if (!url) throw new Error(t('The server returned an unknown payment page – it will not be opened'))
    await this.openExternal(url)
    return { url }
  }

  checkout(tier: Tier, interval: 'month' | 'year', seats?: number): Promise<{ url: string }> {
    if (interval !== 'month' && interval !== 'year') throw new Error(t('Invalid billing period'))
    if (seats !== undefined && (!Number.isSafeInteger(seats) || seats < 1)) throw new Error(t('Invalid number of seats'))
    return this.openFrom('/v1/billing/checkout', seats === undefined ? { tier, interval } : { tier, interval, seats })
  }

  async invoices(): Promise<BillingInvoice[]> {
    return this.engine.http().req<InvoiceWire[]>('GET', '/v1/billing/invoices')
  }

  async setSeats(seats: number): Promise<BillingInfo> {
    if (!Number.isSafeInteger(seats) || seats < 1) throw new Error(t('Invalid number of seats'))
    return toBillingInfo(await this.engine.http().req<BillingWire>('POST', '/v1/billing/seats', { seats }))
  }

  async cancelAtPeriodEnd(cancel: boolean): Promise<BillingInfo> {
    return toBillingInfo(await this.engine.http().req<BillingWire>('POST', cancel ? '/v1/billing/cancel' : '/v1/billing/resume', {}))
  }

  /** Rechnungs-Link nur öffnen, wenn er zum Server oder zu Stripe gehört */
  async openInvoice(raw: string): Promise<void> {
    const server = this.engine.serverUrl()
    const url = server && typeof raw === 'string' ? allowedPaymentUrl(raw, server) : null
    if (!url) throw new Error(t('Unknown billing address – it will not be opened'))
    await this.openExternal(url)
  }

  portal(): Promise<{ url: string }> {
    return this.openFrom('/v1/billing/portal', {})
  }

  /** Konto-Seiten des Servers (/konto) im Browser, per Einmal-Link schon angemeldet. Nur der eingestellte Server. */
  async account(section: string | null): Promise<{ url: string }> {
    const server = this.engine.serverUrl()
    if (!server) throw new Error(t('No server configured'))
    const s = section && /^[a-z]{1,20}$/.test(section) ? section : null
    let r: { url: string } | null
    try {
      r = await this.engine.http().req<{ url: string }>('POST', '/v1/web/auth/handoff', s ? { section: s } : {})
    } catch (e) {
      // Konto zum Löschen vorgemerkt: keine Übergabe aus der App – die Konto-Seiten öffnen, dort per E-Mail-Link
      // oder Passkey anmelden und das Löschen zurücknehmen
      if (!(e instanceof SyncHttpError && e.code === 'deletion_pending')) throw e
      const url = new URL(CLOUD_ACCOUNT_PATH, server).toString()
      await this.openExternal(url)
      return { url }
    }
    const url = typeof r?.url === 'string' ? accountUrl(r.url, server) : null
    if (!url) throw new Error(t('The server\'s account page does not match the configured address (check PUBLIC_URL)'))
    await this.openExternal(url)
    return { url }
  }
}
