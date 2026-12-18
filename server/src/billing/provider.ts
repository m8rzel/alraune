// Schnittstelle zum Zahlungsanbieter. Umsetzungen: Attrappe (mock-provider.ts) und Stripe-Gerüst (stripe-provider.ts).
// Der Server kennt nur diese Schnittstelle; Ereignisse des Anbieters werden auf BillingEvent abgebildet.
import type { BillingWire, Tier } from '@alraune/protocol'
import type { BillingInterval } from './plans'

export type SubscriptionStatus = Exclude<BillingWire['status'], 'none'>

export interface CheckoutRequest {
  accountId: string
  email: string
  tier: Tier
  interval: BillingInterval
  /** öffentliche Adresse des Servers ohne abschließenden Schrägstrich */
  baseUrl: string
}

export interface PortalRequest {
  accountId: string
  /** Kennung des Abos beim Anbieter (subscriptions.provider_ref) */
  providerRef: string | null
  /** aktuell gebuchte Stufe */
  tier: Tier
  baseUrl: string
}

/** Vom Anbieter gemeldete Änderung, schon auf unser Modell abgebildet */
export interface BillingEvent {
  /** Ereignis-ID des Anbieters – wird nur einmal verarbeitet */
  id: string
  type: 'checkout.completed' | 'subscription.updated' | 'subscription.canceled'
  accountId: string
  tier: Tier
  status: SubscriptionStatus
  providerRef: string | null
  /** nächste Verlängerung (ms) */
  renewsAt: number | null
  /** Zeitpunkt des Ereignisses beim Anbieter (ms; Stripe: event.created). Ältere Ereignisse als das zuletzt
   *  angewandte desselben Kontos werden verworfen (Webhooks kommen nicht zwingend in Reihenfolge). null = unbekannt */
  createdAt?: number | null
}

export interface BillingProvider {
  readonly name: 'mock' | 'stripe'
  /** Zahlungsseite anlegen → URL, auf die die App den Browser schickt */
  createCheckout(req: CheckoutRequest): Promise<{ url: string }>
  /** Seite zum Verwalten/Kündigen des Abos */
  createPortal(req: PortalRequest): Promise<{ url: string }>
  /** prüft die Signatur (wirft WebhookSignatureError) und bildet das Ereignis ab; null = Ereignis ohne Bedeutung für uns */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<BillingEvent | null>
}

export const header = (headers: Record<string, string | string[] | undefined>, name: string): string | null => {
  const v = headers[name.toLowerCase()]
  return typeof v === 'string' ? v : Array.isArray(v) ? (v[0] ?? null) : null
}
