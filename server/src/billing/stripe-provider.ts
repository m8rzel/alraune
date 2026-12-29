// Stripe behind the BillingProvider interface: Checkout Session, customer portal, seats (prorated), cancellation at
// period end, webhook signature verification per Stripe's scheme (header "Stripe-Signature: t=<seconds>,v1=<hex>", HMAC-SHA256
// over "<t>.<raw body>", tolerance) and the mapping of events. Calls via stripe-api.ts (fetch injectable).
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Tier } from '@alraune/protocol'
import { HttpError } from '../http'
import { WebhookSignatureError } from './errors'
import { planFor, TIERS, type BillingInterval, type Plan, type ProrationBehavior } from './plans'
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
import { StripeApi, type FetchLike } from './stripe-api'

/** Stripe's default tolerance: 5 minutes */
export const SIGNATURE_TOLERANCE_S = 300

/** Create header value "t=…,v1=…" (tests, mock) */
export function signPayload(secret: string, rawBody: Buffer | string, timestampS: number): string {
  const mac = createHmac('sha256', secret).update(`${timestampS}.`).update(rawBody).digest('hex')
  return `t=${timestampS},v1=${mac}`
}

/** verifies a header "t=…,v1=…[,v1=…]"; throws WebhookSignatureError if missing, mismatched or expired */
export function verifySignature(secret: string, rawBody: Buffer, headerValue: string | null, nowMs: number, toleranceS = SIGNATURE_TOLERANCE_S): void {
  if (!headerValue) throw new WebhookSignatureError('Webhook signature missing')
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
  if (t === null || v1.length === 0) throw new WebhookSignatureError('Webhook signature has an invalid format')
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.`).update(rawBody).digest('hex'), 'utf8')
  const ok = v1.some((s) => {
    const got = Buffer.from(s, 'utf8')
    return got.length === want.length && timingSafeEqual(got, want)
  })
  if (!ok) throw new WebhookSignatureError('Webhook signature does not match')
  if (Math.abs(Math.floor(nowMs / 1000) - t) > toleranceS) throw new WebhookSignatureError('Webhook signature has expired')
}

const STATUS: Record<string, SubscriptionStatus> = {
  active: 'active',
  trialing: 'trialing',
  past_due: 'past_due',
  unpaid: 'past_due',
  incomplete: 'past_due',
  paused: 'past_due',
  canceled: 'canceled',
  incomplete_expired: 'canceled',
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const ms = (v: unknown): number | null => (num(v) === null ? null : (v as number) * 1000)
const tierOf = (v: unknown): Tier | null => (TIERS.includes(v as Tier) ? (v as Tier) : null)
const intervalOf = (v: unknown): BillingInterval | null => (v === 'month' || v === 'year' ? v : null)
/** Stripe returns IDs of linked objects as a string or – expanded – as an object with id */
const ref = (v: unknown): string | null => s(v) ?? s(obj(v).id)

/** Subscription fields: newer API versions carry the period on the subscription item instead of the subscription */
function subscriptionFields(o: Obj): Pick<BillingEvent, 'renewsAt' | 'seats' | 'interval' | 'cancelAtPeriodEnd'> {
  const item = obj((obj(o.items).data as unknown[] | undefined)?.[0])
  const price = obj(item.price)
  return {
    renewsAt: ms(o.current_period_end) ?? ms(item.current_period_end),
    seats: num(item.quantity) ?? num(o.quantity),
    interval: intervalOf(obj(price.recurring).interval) ?? intervalOf(obj(obj(o.plan)).interval),
    cancelAtPeriodEnd: o.cancel_at_period_end === true,
  }
}

function invoiceOf(o: Obj, failed: boolean): InvoiceInfo | null {
  const id = s(o.id)
  if (!id) return null
  const line = obj((obj(o.lines).data as unknown[] | undefined)?.[0])
  const period = obj(line.period)
  const taxes = Array.isArray(o.total_taxes) ? (o.total_taxes as unknown[]).reduce<number>((a, t) => a + (num(obj(t).amount) ?? 0), 0) : num(o.tax)
  const paid = o.status === 'paid'
  return {
    id,
    number: s(o.number),
    status: paid ? 'paid' : failed ? 'failed' : o.status === 'void' ? 'void' : 'open',
    amountCents: (paid ? num(o.amount_paid) : num(o.amount_due)) ?? num(o.total) ?? 0,
    taxCents: taxes,
    currency: (s(o.currency) ?? 'eur').toUpperCase(),
    periodStart: ms(period.start) ?? ms(o.period_start),
    periodEnd: ms(period.end) ?? ms(o.period_end),
    url: s(o.hosted_invoice_url),
    createdAt: ms(o.created) ?? 0,
  }
}

/** metadata.app on everything Alraune creates at Stripe. The Stripe account is shared with other products, and a webhook
 *  endpoint receives the events of the whole account: only objects with this mark (or with one of our prices) are ours. */
export const APP_MARK = 'alraune'

/** Stripe event → BillingEvent; null = irrelevant or from another product in the same Stripe account.
 *  Expects metadata.app, accountId and tier on the checkout or subscription (set by createCheckout). */
export function mapStripeEvent(evt: Obj, plans: Plan[] = []): BillingEvent | null {
  const id = s(evt.id)
  const type = s(evt.type)
  const o = obj(obj(evt.data).object)
  const meta = obj(o.metadata)
  const createdAt = typeof evt.created === 'number' ? evt.created * 1000 : null
  if (!id || !type) return null
  if (type === 'checkout.session.completed') {
    if (meta.app !== APP_MARK) return null
    const accountId = s(o.client_reference_id) ?? s(meta.accountId)
    const tier = tierOf(meta.tier)
    if (!accountId || !tier) return null
    // asynchronous payment methods (e.g. SEPA): only the subscription event decides the status
    if (o.payment_status === 'unpaid') return null
    return {
      id,
      type: 'checkout.completed',
      accountId,
      tier,
      status: 'active',
      providerRef: ref(o.subscription),
      customerRef: ref(o.customer),
      renewsAt: null,
      createdAt,
      interval: intervalOf(meta.interval),
      seats: Number(meta.seats) > 0 ? Number(meta.seats) : null,
      cancelAtPeriodEnd: false,
    }
  }
  if (type === 'customer.subscription.updated' || type === 'customer.subscription.created' || type === 'customer.subscription.deleted') {
    const accountId = s(meta.accountId)
    // Tier from the price ID (a change in the customer portal does not change the metadata), otherwise from the metadata
    const priceId = s(obj(obj((obj(o.items).data as unknown[] | undefined)?.[0]).price).id)
    const byPrice = priceId ? plans.find((p) => p.stripePriceMonthly === priceId || p.stripePriceYearly === priceId)?.tier : undefined
    // foreign subscription: marked by another product, or neither our mark nor one of our prices (subscriptions from before the mark)
    if (meta.app !== undefined ? meta.app !== APP_MARK : !byPrice) return null
    const tier = byPrice ?? tierOf(meta.tier)
    if (!accountId || !tier) return null
    const deleted = type === 'customer.subscription.deleted'
    const status = deleted ? 'canceled' : (STATUS[s(o.status) ?? ''] ?? 'past_due')
    return {
      id,
      type: status === 'canceled' ? 'subscription.canceled' : 'subscription.updated',
      accountId,
      tier,
      status,
      providerRef: s(o.id),
      customerRef: ref(o.customer),
      createdAt,
      ...subscriptionFields(o),
      ...(deleted ? { cancelAtPeriodEnd: false } : {}),
    }
  }
  if (type === 'invoice.paid' || type === 'invoice.payment_succeeded' || type === 'invoice.payment_failed') {
    // Subscription and account: depending on API version directly on the invoice or under parent.subscription_details
    const details = obj(o.subscription_details)
    const parentDetails = obj(obj(o.parent).subscription_details)
    const subMeta = { ...obj(parentDetails.metadata), ...obj(details.metadata) }
    const providerRef = ref(o.subscription) ?? ref(parentDetails.subscription)
    if (!providerRef) return null // one-off invoice without subscription – irrelevant for us
    if (subMeta.app !== undefined && subMeta.app !== APP_MARK) return null
    const failed = type === 'invoice.payment_failed'
    return {
      id,
      type: failed ? 'payment.failed' : 'payment.succeeded',
      // without our mark the account in the metadata does not count: the store resolves it via the known subscription, or ignores it
      accountId: subMeta.app === APP_MARK ? s(subMeta.accountId) : null,
      tier: null,
      status: null,
      providerRef,
      customerRef: ref(o.customer),
      renewsAt: null,
      createdAt,
      invoice: invoiceOf(o, failed),
    }
  }
  return null
}

export interface StripeOptions {
  secretKey: string | null
  webhookSecret: string | null
  plans: Plan[]
  automaticTax: boolean
  proration: ProrationBehavior
  /** Customer portal configurations (bpc_…); without them no portal – the account's default belongs to other products */
  portalConfiguration?: string | null
  portalConfigurationSeats?: string | null
  /** tests only: local replica instead of api.stripe.com */
  fetch?: FetchLike
  apiBase?: string
}

export class StripeProvider implements BillingProvider {
  readonly name = 'stripe' as const
  private readonly api: StripeApi | null

  constructor(
    private readonly opts: StripeOptions,
    private readonly now: () => number,
  ) {
    this.api = opts.secretKey ? new StripeApi(opts.secretKey, opts.fetch, opts.apiBase) : null
  }

  private client(): StripeApi {
    if (!this.api) throw new HttpError(503, 'conflict', 'Stripe is not configured (STRIPE_SECRET_KEY is missing)')
    return this.api
  }

  private priceId(tier: Tier, interval: BillingInterval): string {
    const plan = planFor(this.opts.plans, tier)
    const id = plan ? (interval === 'year' ? plan.stripePriceYearly : plan.stripePriceMonthly) : null
    if (!id) throw new HttpError(503, 'conflict', `No Stripe price ID is configured for ${plan?.name ?? tier} (${interval === 'year' ? 'yearly' : 'monthly'}) (TIERS_JSON)`)
    return id
  }

  async createCheckout(req: CheckoutRequest): Promise<{ url: string }> {
    const api = this.client()
    const price = this.priceId(req.tier, req.interval)
    const meta = { app: APP_MARK, accountId: req.accountId, tier: req.tier, interval: req.interval, seats: String(req.seats) }
    const tax = this.opts.automaticTax
    const session = await api.request('POST', '/v1/checkout/sessions', {
      mode: 'subscription',
      line_items: [{ price, quantity: req.seats }],
      client_reference_id: req.accountId,
      ...(req.customerRef ? { customer: req.customerRef } : { customer_email: req.email }),
      success_url: `${req.baseUrl}/billing/return?status=success`,
      cancel_url: `${req.baseUrl}/billing/return?status=cancel`,
      metadata: meta,
      subscription_data: { metadata: meta },
      allow_promotion_codes: true,
      // EU VAT: Stripe Tax calculates it from the billing address; companies provide their VAT ID (reverse charge)
      ...(tax
        ? {
            automatic_tax: { enabled: true },
            billing_address_collection: 'required',
            tax_id_collection: { enabled: true },
            ...(req.customerRef ? { customer_update: { address: 'auto', name: 'auto' } } : {}),
          }
        : {}),
    })
    const url = s(session.url)
    if (!url) throw new HttpError(502, 'conflict', 'Stripe did not return a checkout page')
    return { url }
  }

  async createPortal(req: PortalRequest): Promise<{ url: string }> {
    if (!req.customerRef) throw new HttpError(409, 'conflict', 'No Stripe customer is known for this subscription')
    // Stripe keeps the quantity when switching plans in the portal: with several seats a switch to a plan without seats
    // would charge that plan several times – such subscriptions get the configuration without a plan switch
    const configuration = req.seats > 1 ? this.opts.portalConfigurationSeats : this.opts.portalConfiguration
    if (!configuration) throw new HttpError(503, 'conflict', 'The billing portal is not configured (STRIPE_PORTAL_CONFIGURATION, STRIPE_PORTAL_CONFIGURATION_SEATS)')
    const portal = await this.client().request('POST', '/v1/billing_portal/sessions', { customer: req.customerRef, configuration, return_url: `${req.baseUrl}/billing/return?status=portal` })
    const url = s(portal.url)
    if (!url) throw new HttpError(502, 'conflict', 'Stripe did not return a billing portal page')
    return { url }
  }

  async updateSeats(sub: SubscriptionRef, seats: number): Promise<void> {
    const api = this.client()
    if (!sub.providerRef) throw new HttpError(409, 'conflict', 'No active subscription at the payment provider')
    const current = await api.request('GET', `/v1/subscriptions/${encodeURIComponent(sub.providerRef)}`)
    const item = ref((obj(current.items).data as unknown[] | undefined)?.[0])
    if (!item) throw new HttpError(502, 'conflict', 'Subscription at the payment provider has no line item')
    // no fixed idempotency key: with one per number of seats, 2 → 3 → 2 → 3 within its lifetime would silently stay at 2.
    // Repeating the same number changes and charges nothing at Stripe.
    await api.request('POST', `/v1/subscriptions/${encodeURIComponent(sub.providerRef)}`, {
      items: [{ id: item, quantity: seats }],
      proration_behavior: this.opts.proration,
      metadata: { seats: String(seats) },
    })
  }

  async setCancelAtPeriodEnd(sub: SubscriptionRef, cancel: boolean): Promise<void> {
    if (!sub.providerRef) throw new HttpError(409, 'conflict', 'No active subscription at the payment provider')
    await this.client().request('POST', `/v1/subscriptions/${encodeURIComponent(sub.providerRef)}`, { cancel_at_period_end: cancel })
  }

  async parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<BillingEvent | null> {
    if (!this.opts.webhookSecret) throw new WebhookSignatureError('Stripe is not configured (STRIPE_WEBHOOK_SECRET is missing)')
    verifySignature(this.opts.webhookSecret, rawBody, header(headers, 'stripe-signature'), this.now())
    let evt: unknown
    try {
      evt = JSON.parse(rawBody.toString('utf8'))
    } catch {
      throw new HttpError(400, 'invalid', 'Webhook is not valid JSON')
    }
    return mapStripeEvent(obj(evt), this.opts.plans)
  }
}
