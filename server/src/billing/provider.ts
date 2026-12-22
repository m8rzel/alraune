// Interface to the payment provider. Implementations: mock (mock-provider.ts) and Stripe (stripe-provider.ts).
// The server only knows this interface; provider events are mapped to BillingEvent.
// The server learns about state changes (subscription, seats, cancellation, payments) exclusively via webhooks – even
// when it triggered them itself (updateSeats, setCancelAtPeriodEnd). This way there is exactly one path into the database.
import type { BillingWire, Tier } from '@alraune/protocol'
import type { BillingInterval } from './plans'

export type SubscriptionStatus = Exclude<BillingWire['status'], 'none'>

export interface CheckoutRequest {
  accountId: string
  email: string
  tier: Tier
  interval: BillingInterval
  /** Seats (only per-person tiers, otherwise 1) */
  seats: number
  /** Customer at the provider from an earlier subscription (subscriptions.provider_customer) */
  customerRef: string | null
  /** public address of the server without trailing slash */
  baseUrl: string
}

/** State of the running subscription as known to the server */
export interface SubscriptionRef {
  accountId: string
  /** Identifier of the subscription at the provider (subscriptions.provider_ref) */
  providerRef: string | null
  customerRef: string | null
  tier: Tier
  interval: BillingInterval
  seats: number
  /** End of the current period (ms) */
  periodEnd: number | null
  cancelAtPeriodEnd: boolean
}

export interface PortalRequest extends SubscriptionRef {
  baseUrl: string
}

export interface InvoiceInfo {
  id: string
  number: string | null
  status: 'paid' | 'open' | 'failed' | 'void'
  /** cents */
  amountCents: number
  taxCents: number | null
  currency: string
  periodStart: number | null
  periodEnd: number | null
  url: string | null
  createdAt: number
}

/** Change reported by the provider, already mapped to our model */
export interface BillingEvent {
  /** Event ID of the provider – processed only once */
  id: string
  type: 'checkout.completed' | 'subscription.updated' | 'subscription.canceled' | 'payment.succeeded' | 'payment.failed'
  /** null = resolve via providerRef from the database (invoice events from Stripe do not always carry the account) */
  accountId: string | null
  /** null = unchanged (payment events) */
  tier: Tier | null
  /** null = unchanged or derived from the event type (payment.*) */
  status: SubscriptionStatus | null
  providerRef: string | null
  customerRef?: string | null
  /** End of the current period = next renewal (ms) */
  renewsAt: number | null
  /** Time of the event at the provider (ms; Stripe: event.created). Events older than the last
   *  applied one of the same account are discarded (webhooks do not necessarily arrive in order). null = unknown */
  createdAt?: number | null
  interval?: BillingInterval | null
  seats?: number | null
  cancelAtPeriodEnd?: boolean | null
  /** Invoice for the event (stored and listed under /v1/billing/invoices) */
  invoice?: InvoiceInfo | null
}

export interface BillingProvider {
  readonly name: 'mock' | 'stripe'
  /** Create payment page → URL to which the app sends the browser */
  createCheckout(req: CheckoutRequest): Promise<{ url: string }>
  /** Page for managing the subscription (payment method, billing address, cancellation) */
  createPortal(req: PortalRequest): Promise<{ url: string }>
  /** Change seats, billed prorated; the result comes as a webhook */
  updateSeats(sub: SubscriptionRef, seats: number): Promise<void>
  /** Set or undo cancellation at period end; the result comes as a webhook */
  setCancelAtPeriodEnd(sub: SubscriptionRef, cancel: boolean): Promise<void>
  /** verifies the signature (throws WebhookSignatureError) and maps the event; null = event irrelevant for us */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<BillingEvent | null>
}

export const header = (headers: Record<string, string | string[] | undefined>, name: string): string | null => {
  const v = headers[name.toLowerCase()]
  return typeof v === 'string' ? v : Array.isArray(v) ? (v[0] ?? null) : null
}
