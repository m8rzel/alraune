// Stripe – nur Gerüst hinter der BillingProvider-Schnittstelle. Fertig ist die Webhook-Signaturprüfung nach Stripes
// Schema (Kopf „Stripe-Signature: t=<Sekunden>,v1=<hex>“, HMAC-SHA256 über „<t>.<Rohbody>“, Toleranz) und die Abbildung
// der Ereignisse. Checkout und Portal rufen (noch) nicht die Stripe-API auf – siehe README „Stufen und Bezahlen“.
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Tier } from '@alraune/protocol'
import { HttpError } from '../http'
import { WebhookSignatureError } from './errors'
import { TIERS } from './plans'
import { header, type BillingEvent, type BillingProvider, type CheckoutRequest, type PortalRequest, type SubscriptionStatus } from './provider'

/** Stripes Standard-Toleranz: 5 Minuten */
export const SIGNATURE_TOLERANCE_S = 300

/** Kopfwert „t=…,v1=…“ erzeugen (Tests, Attrappe) */
export function signPayload(secret: string, rawBody: Buffer | string, timestampS: number): string {
  const mac = createHmac('sha256', secret).update(`${timestampS}.`).update(rawBody).digest('hex')
  return `t=${timestampS},v1=${mac}`
}

/** prüft einen Kopf „t=…,v1=…[,v1=…]“; wirft WebhookSignatureError bei Fehlen, Abweichung oder Ablauf */
export function verifySignature(secret: string, rawBody: Buffer, headerValue: string | null, nowMs: number, toleranceS = SIGNATURE_TOLERANCE_S): void {
  if (!headerValue) throw new WebhookSignatureError('Webhook-Signatur fehlt')
  let t: number | null = null
  const v1: string[] = []
  for (const part of headerValue.split(',')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    const v = part.slice(i + 1).trim()
    if (k === 't' && /^\d{1,12}$/.test(v)) t = Number(v)
    else if (k === 'v1' && /^[0-9a-f]{64}$/i.test(v)) v1.push(v.toLowerCase())
  }
  if (t === null || v1.length === 0) throw new WebhookSignatureError('Webhook-Signatur hat ein ungültiges Format')
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex'), 'utf8')
  const ok = v1.some((s) => {
    const got = Buffer.from(s, 'utf8')
    return got.length === want.length && timingSafeEqual(got, want)
  })
  if (!ok) throw new WebhookSignatureError('Webhook-Signatur stimmt nicht')
  if (Math.abs(Math.floor(nowMs / 1000) - t) > toleranceS) throw new WebhookSignatureError('Webhook-Signatur ist abgelaufen')
}

const STATUS: Record<string, SubscriptionStatus> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  unpaid: 'past_due',
  incomplete: 'past_due',
  canceled: 'canceled',
  incomplete_expired: 'canceled',
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {})
const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const tierOf = (v: unknown): Tier | null => (TIERS.includes(v as Tier) ? (v as Tier) : null)

/** Stripe-Ereignis → BillingEvent. Erwartet metadata.accountId und metadata.tier am Checkout bzw. Abo (setzt createCheckout). */
export function mapStripeEvent(evt: Obj): BillingEvent | null {
  const id = s(evt.id)
  const type = s(evt.type)
  const o = obj(obj(evt.data).object)
  const meta = obj(o.metadata)
  const createdAt = typeof evt.created === 'number' ? evt.created * 1000 : null
  if (!id || !type) return null
  if (type === 'checkout.session.completed') {
    const accountId = s(o.client_reference_id) ?? s(meta.accountId)
    const tier = tierOf(meta.tier)
    if (!accountId || !tier) return null
    return { id, type: 'checkout.completed', accountId, tier, status: 'active', providerRef: s(o.subscription), renewsAt: null, createdAt }
  }
  if (type === 'customer.subscription.updated' || type === 'customer.subscription.created' || type === 'customer.subscription.deleted') {
    const accountId = s(meta.accountId)
    const tier = tierOf(meta.tier)
    if (!accountId || !tier) return null
    const deleted = type === 'customer.subscription.deleted'
    const status = deleted ? 'canceled' : (STATUS[s(o.status) ?? ''] ?? 'past_due')
    const end = typeof o.current_period_end === 'number' ? o.current_period_end * 1000 : null
    return { id, type: status === 'canceled' ? 'subscription.canceled' : 'subscription.updated', accountId, tier, status, providerRef: s(o.id), renewsAt: end, createdAt }
  }
  return null
}

export class StripeProvider implements BillingProvider {
  readonly name = 'stripe' as const
  constructor(
    private readonly opts: { secretKey: string | null; webhookSecret: string | null },
    private readonly now: () => number,
  ) {}

  private notReady(): never {
    if (!this.opts.secretKey) throw new HttpError(503, 'conflict', 'Stripe ist nicht konfiguriert (STRIPE_SECRET_KEY fehlt)')
    // Gerüst: der Aufruf der Stripe-API (Checkout Session / Billing Portal) ist noch nicht gebaut
    throw new HttpError(503, 'conflict', 'Stripe-Anbindung ist noch nicht fertig – Checkout und Portal fehlen')
  }

  async createCheckout(_req: CheckoutRequest): Promise<{ url: string }> {
    return this.notReady()
  }

  async createPortal(_req: PortalRequest): Promise<{ url: string }> {
    return this.notReady()
  }

  async parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<BillingEvent | null> {
    if (!this.opts.webhookSecret) throw new WebhookSignatureError('Stripe ist nicht konfiguriert (STRIPE_WEBHOOK_SECRET fehlt)')
    verifySignature(this.opts.webhookSecret, rawBody, header(headers, 'stripe-signature'), this.now())
    let evt: unknown
    try {
      evt = JSON.parse(rawBody.toString('utf8'))
    } catch {
      throw new HttpError(400, 'invalid', 'Webhook ist kein gültiges JSON')
    }
    return mapStripeEvent(obj(evt))
  }
}
