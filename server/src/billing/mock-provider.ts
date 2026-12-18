// Attrappe eines Zahlungsanbieters für Entwicklung und Tests: es fließt kein Geld. Checkout und Portal zeigen eine
// kleine Seite unter /billing/mock/<id>; ein Klick erzeugt ein Ereignis, das wie bei einem echten Anbieter als
// signierter Webhook (HMAC-SHA256 mit BILLING_MOCK_SECRET, Schema „t=…,v1=…“) an /v1/billing/webhook geht.
// Plätze und Kündigung zum Periodenende laufen ebenso über signierte Webhooks; dazu Rechnungen mit anteiligen Beträgen.
import { randomBytes } from 'node:crypto'
import type { Tier } from '@alraune/protocol'
import { HttpError } from '../http'
import { planFor, TIERS, type BillingInterval, type Plan } from './plans'
import {
  header,
  type BillingEvent,
  type BillingProvider,
  type CheckoutRequest,
  type InvoiceInfo,
  type PortalRequest,
  type SubscriptionRef,
  type SubscriptionStatus,
} from './provider'
import { signPayload, verifySignature } from './stripe-provider'

export const MOCK_SIGNATURE_HEADER = 'alraune-mock-signature'
const SESSION_TTL_MS = 60 * 60_000
const DAY = 24 * 60 * 60_000

export type MockAction = 'pay' | 'cancel' | 'resume' | 'fail' | 'settle'

export interface MockSession {
  id: string
  kind: 'checkout' | 'portal'
  accountId: string
  tier: Tier
  interval: BillingInterval
  seats: number
  providerRef: string | null
  customerRef: string | null
  periodEnd: number | null
  cancelAtPeriodEnd: boolean
  expiresAt: number
}

/** Zustellung eines signierten Webhooks (setzt routes/billing.ts: im Prozess an /v1/billing/webhook) */
export type MockDeliver = (body: string, signature: string) => Promise<void>

export const periodLength = (interval: BillingInterval): number => (interval === 'year' ? 365 : 30) * DAY

/** Anteiliger Betrag in Cent für delta Plätze über den Rest der Periode (negativ = Gutschrift) */
export function prorationCents(unitPrice: number, delta: number, remainingMs: number, interval: BillingInterval): number {
  const share = Math.max(0, Math.min(1, remainingMs / periodLength(interval)))
  return Math.round(unitPrice * 100 * delta * share)
}

export class MockProvider implements BillingProvider {
  readonly name = 'mock' as const
  private readonly sessions = new Map<string, MockSession>()
  private deliver: MockDeliver | null = null

  constructor(
    private readonly secret: string,
    private readonly now: () => number,
    private readonly plans: Plan[] = [],
  ) {}

  setDeliver(fn: MockDeliver): void {
    this.deliver = fn
  }

  private put(s: Omit<MockSession, 'id' | 'expiresAt'>): MockSession {
    const t = this.now()
    for (const [k, v] of this.sessions) if (v.expiresAt <= t) this.sessions.delete(k)
    const session = { ...s, id: randomBytes(16).toString('base64url'), expiresAt: t + SESSION_TTL_MS }
    this.sessions.set(session.id, session)
    return session
  }

  private price(tier: Tier, interval: BillingInterval): number {
    const p = planFor(this.plans, tier)
    return (interval === 'year' ? p?.priceYearly : p?.priceMonthly) ?? 0
  }

  private invoice(amountCents: number, periodStart: number | null, periodEnd: number | null, status: InvoiceInfo['status']): InvoiceInfo {
    const t = this.now()
    const id = `in_mock_${randomBytes(9).toString('base64url')}`
    return { id, number: `MOCK-${new Date(t).getUTCFullYear()}-${id.slice(-6).toUpperCase()}`, status, amountCents, taxCents: null, currency: 'EUR', periodStart, periodEnd, url: null, createdAt: t }
  }

  async createCheckout(req: CheckoutRequest): Promise<{ url: string }> {
    const s = this.put({
      kind: 'checkout',
      accountId: req.accountId,
      tier: req.tier,
      interval: req.interval,
      seats: req.seats,
      providerRef: null,
      customerRef: req.customerRef,
      periodEnd: null,
      cancelAtPeriodEnd: false,
    })
    return { url: `${req.baseUrl}/billing/mock/${s.id}` }
  }

  async createPortal(req: PortalRequest): Promise<{ url: string }> {
    const s = this.put({ ...req, kind: 'portal' })
    return { url: `${req.baseUrl}/billing/mock/${s.id}` }
  }

  async updateSeats(sub: SubscriptionRef, seats: number): Promise<void> {
    const t = this.now()
    const unit = this.price(sub.tier, sub.interval)
    const amount = prorationCents(unit, seats - sub.seats, (sub.periodEnd ?? t) - t, sub.interval)
    // Mehr Plätze: sofort anteilig berechnet; weniger Plätze: Gutschrift für die Restlaufzeit (negativer Betrag)
    await this.send(this.subEvent(sub, { seats, invoice: amount !== 0 ? this.invoice(amount, t, sub.periodEnd, 'paid') : null }))
  }

  async setCancelAtPeriodEnd(sub: SubscriptionRef, cancel: boolean): Promise<void> {
    await this.send(this.subEvent(sub, { cancelAtPeriodEnd: cancel }))
  }

  private subEvent(sub: SubscriptionRef, change: Partial<BillingEvent>): BillingEvent {
    const t = this.now()
    return {
      id: `evt_mock_${randomBytes(12).toString('base64url')}`,
      type: 'subscription.updated',
      accountId: sub.accountId,
      tier: sub.tier,
      status: 'active',
      providerRef: sub.providerRef,
      customerRef: sub.customerRef,
      renewsAt: sub.periodEnd,
      createdAt: t,
      interval: sub.interval,
      seats: sub.seats,
      cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      ...change,
    }
  }

  private async send(event: BillingEvent): Promise<void> {
    if (!this.deliver) throw new HttpError(503, 'conflict', 'Attrappe ist nicht verbunden')
    const signed = this.sign(event)
    await this.deliver(signed.body, signed.signature)
  }

  sign(event: BillingEvent): { body: string; signature: string } {
    const body = JSON.stringify(event)
    return { body, signature: signPayload(this.secret, body, Math.floor(this.now() / 1000)) }
  }

  /** Sitzung verwerfen (Abbrechen auf der Testseite) */
  discard(id: string): void {
    this.sessions.delete(id)
  }

  session(id: string): MockSession | null {
    const s = this.sessions.get(id)
    if (!s || s.expiresAt <= this.now()) return null
    return s
  }

  /** Klick auf der Testseite → Ereignis samt signiertem Rohbody; die Sitzung ist danach verbraucht.
   *  checkout: pay. portal: cancel (zum Periodenende), resume, fail (Zahlung scheitert), settle (offene Zahlung begleichen). */
  complete(id: string, action: MockAction): { body: string; signature: string; event: BillingEvent } | null {
    const s = this.session(id)
    if (!s) return null
    const t = this.now()
    const evtId = `evt_mock_${randomBytes(12).toString('base64url')}`
    let event: BillingEvent
    if (s.kind === 'checkout') {
      if (action !== 'pay') return null // Abbrechen auf der Zahlungsseite ändert nichts
      const end = t + periodLength(s.interval)
      event = {
        id: evtId,
        type: 'checkout.completed',
        accountId: s.accountId,
        tier: s.tier,
        status: 'active',
        providerRef: `sub_mock_${randomBytes(9).toString('base64url')}`,
        customerRef: s.customerRef ?? `cus_mock_${randomBytes(9).toString('base64url')}`,
        renewsAt: end,
        createdAt: t,
        interval: s.interval,
        seats: s.seats,
        cancelAtPeriodEnd: false,
        invoice: this.invoice(Math.round(this.price(s.tier, s.interval) * s.seats * 100), t, end, 'paid'),
      }
    } else {
      const sub: SubscriptionRef = s
      if (action === 'cancel') event = { ...this.subEvent(sub, { cancelAtPeriodEnd: true }), id: evtId }
      else if (action === 'resume') event = { ...this.subEvent(sub, { cancelAtPeriodEnd: false }), id: evtId }
      else if (action === 'fail' || action === 'settle') {
        const amount = Math.round(this.price(s.tier, s.interval) * s.seats * 100)
        event = {
          id: evtId,
          type: action === 'fail' ? 'payment.failed' : 'payment.succeeded',
          accountId: s.accountId,
          tier: null,
          status: null,
          providerRef: s.providerRef,
          renewsAt: null,
          createdAt: t,
          invoice: this.invoice(amount, s.periodEnd, s.periodEnd === null ? null : s.periodEnd + periodLength(s.interval), action === 'fail' ? 'failed' : 'paid'),
        }
      } else return null
    }
    this.sessions.delete(id)
    return { ...this.sign(event), event }
  }

  async parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<BillingEvent | null> {
    verifySignature(this.secret, rawBody, header(headers, MOCK_SIGNATURE_HEADER), this.now())
    let e: Record<string, unknown>
    try {
      e = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>
    } catch {
      throw new HttpError(400, 'invalid', 'Webhook ist kein gültiges JSON')
    }
    const types: BillingEvent['type'][] = ['checkout.completed', 'subscription.updated', 'subscription.canceled', 'payment.succeeded', 'payment.failed']
    const statuses: SubscriptionStatus[] = ['active', 'trialing', 'past_due', 'canceled']
    const payment = e.type === 'payment.succeeded' || e.type === 'payment.failed'
    const bad = (): never => {
      throw new HttpError(400, 'invalid', 'Webhook der Attrappe ist unvollständig')
    }
    if (typeof e.id !== 'string' || !types.includes(e.type as BillingEvent['type'])) bad()
    if (!payment && (typeof e.accountId !== 'string' || !TIERS.includes(e.tier as Tier) || !statuses.includes(e.status as SubscriptionStatus))) bad()
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
    const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    const inv = e.invoice && typeof e.invoice === 'object' ? (e.invoice as Record<string, unknown>) : null
    const invStatus = ['paid', 'open', 'failed', 'void'].includes(inv?.status as string) ? (inv!.status as InvoiceInfo['status']) : null
    return {
      id: e.id as string,
      type: e.type as BillingEvent['type'],
      accountId: str(e.accountId),
      tier: TIERS.includes(e.tier as Tier) ? (e.tier as Tier) : null,
      status: statuses.includes(e.status as SubscriptionStatus) ? (e.status as SubscriptionStatus) : null,
      providerRef: str(e.providerRef),
      customerRef: str(e.customerRef),
      renewsAt: n(e.renewsAt),
      createdAt: n(e.createdAt),
      interval: e.interval === 'month' || e.interval === 'year' ? e.interval : null,
      seats: n(e.seats) !== null && Number.isSafeInteger(e.seats) && (e.seats as number) > 0 ? (e.seats as number) : null,
      cancelAtPeriodEnd: typeof e.cancelAtPeriodEnd === 'boolean' ? e.cancelAtPeriodEnd : null,
      invoice:
        inv && typeof inv.id === 'string' && invStatus && n(inv.amountCents) !== null
          ? {
              id: inv.id,
              number: str(inv.number),
              status: invStatus,
              amountCents: inv.amountCents as number,
              taxCents: n(inv.taxCents),
              currency: str(inv.currency) ?? 'EUR',
              periodStart: n(inv.periodStart),
              periodEnd: n(inv.periodEnd),
              url: str(inv.url),
              createdAt: n(inv.createdAt) ?? this.now(),
            }
          : null,
    }
  }
}
