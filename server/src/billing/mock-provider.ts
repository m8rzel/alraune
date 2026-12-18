// Attrappe eines Zahlungsanbieters für Entwicklung und Tests: es fließt kein Geld. Checkout und Portal zeigen eine
// kleine Seite unter /billing/mock/<id>; ein Klick erzeugt ein Ereignis, das wie bei einem echten Anbieter als
// signierter Webhook (HMAC-SHA256 mit BILLING_MOCK_SECRET, Schema „t=…,v1=…“) an /v1/billing/webhook geht.
import { randomBytes } from 'node:crypto'
import type { Tier } from '@alraune/protocol'
import { HttpError } from '../http'
import { TIERS, type BillingInterval } from './plans'
import { header, type BillingEvent, type BillingProvider, type CheckoutRequest, type PortalRequest, type SubscriptionStatus } from './provider'
import { signPayload, verifySignature } from './stripe-provider'

export const MOCK_SIGNATURE_HEADER = 'alraune-mock-signature'
const SESSION_TTL_MS = 60 * 60_000
const DAY = 24 * 60 * 60_000

export interface MockSession {
  id: string
  kind: 'checkout' | 'portal'
  accountId: string
  tier: Tier
  interval: BillingInterval
  providerRef: string | null
  expiresAt: number
}

export class MockProvider implements BillingProvider {
  readonly name = 'mock' as const
  private readonly sessions = new Map<string, MockSession>()

  constructor(
    private readonly secret: string,
    private readonly now: () => number,
  ) {}

  private put(s: Omit<MockSession, 'id' | 'expiresAt'>): MockSession {
    const t = this.now()
    for (const [k, v] of this.sessions) if (v.expiresAt <= t) this.sessions.delete(k)
    const session = { ...s, id: randomBytes(16).toString('base64url'), expiresAt: t + SESSION_TTL_MS }
    this.sessions.set(session.id, session)
    return session
  }

  async createCheckout(req: CheckoutRequest): Promise<{ url: string }> {
    const s = this.put({ kind: 'checkout', accountId: req.accountId, tier: req.tier, interval: req.interval, providerRef: null })
    return { url: `${req.baseUrl}/billing/mock/${s.id}` }
  }

  async createPortal(req: PortalRequest): Promise<{ url: string }> {
    const s = this.put({ kind: 'portal', accountId: req.accountId, tier: req.tier, interval: 'month', providerRef: req.providerRef })
    return { url: `${req.baseUrl}/billing/mock/${s.id}` }
  }

  session(id: string): MockSession | null {
    const s = this.sessions.get(id)
    if (!s || s.expiresAt <= this.now()) return null
    return s
  }

  /** Klick auf der Testseite → Ereignis samt signiertem Rohbody; die Sitzung ist danach verbraucht */
  complete(id: string, action: 'pay' | 'cancel'): { body: string; signature: string; event: BillingEvent } | null {
    const s = this.session(id)
    if (!s) return null
    this.sessions.delete(id)
    const t = this.now()
    const evtId = `evt_mock_${randomBytes(12).toString('base64url')}`
    let event: BillingEvent
    if (s.kind === 'checkout') {
      if (action !== 'pay') return null // Abbrechen auf der Zahlungsseite ändert nichts
      event = {
        id: evtId,
        type: 'checkout.completed',
        accountId: s.accountId,
        tier: s.tier,
        status: 'active',
        providerRef: `sub_mock_${randomBytes(9).toString('base64url')}`,
        renewsAt: t + (s.interval === 'year' ? 365 : 30) * DAY,
        createdAt: t,
      }
    } else {
      if (action !== 'cancel') return null
      event = { id: evtId, type: 'subscription.canceled', accountId: s.accountId, tier: s.tier, status: 'canceled', providerRef: s.providerRef, renewsAt: null, createdAt: t }
    }
    const body = JSON.stringify(event)
    return { body, signature: signPayload(this.secret, body, Math.floor(t / 1000)), event }
  }

  async parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<BillingEvent | null> {
    verifySignature(this.secret, rawBody, header(headers, MOCK_SIGNATURE_HEADER), this.now())
    let e: Record<string, unknown>
    try {
      e = JSON.parse(rawBody.toString('utf8')) as Record<string, unknown>
    } catch {
      throw new HttpError(400, 'invalid', 'Webhook ist kein gültiges JSON')
    }
    const types = ['checkout.completed', 'subscription.updated', 'subscription.canceled']
    const statuses: SubscriptionStatus[] = ['active', 'trialing', 'past_due', 'canceled']
    if (
      typeof e.id !== 'string' ||
      !types.includes(e.type as string) ||
      typeof e.accountId !== 'string' ||
      !TIERS.includes(e.tier as Tier) ||
      !statuses.includes(e.status as SubscriptionStatus)
    )
      throw new HttpError(400, 'invalid', 'Webhook der Attrappe ist unvollständig')
    return {
      id: e.id,
      type: e.type as BillingEvent['type'],
      accountId: e.accountId,
      tier: e.tier as Tier,
      status: e.status as SubscriptionStatus,
      providerRef: typeof e.providerRef === 'string' ? e.providerRef : null,
      renewsAt: typeof e.renewsAt === 'number' ? e.renewsAt : null,
      createdAt: typeof e.createdAt === 'number' ? e.createdAt : null,
    }
  }
}
