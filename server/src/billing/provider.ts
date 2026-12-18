// Schnittstelle zum Zahlungsanbieter. Umsetzungen: Attrappe (mock-provider.ts) und Stripe (stripe-provider.ts).
// Der Server kennt nur diese Schnittstelle; Ereignisse des Anbieters werden auf BillingEvent abgebildet.
// Zustandsänderungen (Abo, Plätze, Kündigung, Zahlungen) erfährt der Server ausschließlich über Webhooks – auch dann,
// wenn er sie selbst angestoßen hat (updateSeats, setCancelAtPeriodEnd). So gibt es genau einen Weg in die Datenbank.
import type { BillingWire, Tier } from '@alraune/protocol'
import type { BillingInterval } from './plans'

export type SubscriptionStatus = Exclude<BillingWire['status'], 'none'>

export interface CheckoutRequest {
  accountId: string
  email: string
  tier: Tier
  interval: BillingInterval
  /** Plätze (nur Stufen je Person, sonst 1) */
  seats: number
  /** Kunde beim Anbieter aus einem früheren Abo (subscriptions.provider_customer) */
  customerRef: string | null
  /** öffentliche Adresse des Servers ohne abschließenden Schrägstrich */
  baseUrl: string
}

/** Stand des laufenden Abos, wie der Server ihn kennt */
export interface SubscriptionRef {
  accountId: string
  /** Kennung des Abos beim Anbieter (subscriptions.provider_ref) */
  providerRef: string | null
  customerRef: string | null
  tier: Tier
  interval: BillingInterval
  seats: number
  /** Ende der laufenden Periode (ms) */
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
  /** Cent */
  amountCents: number
  taxCents: number | null
  currency: string
  periodStart: number | null
  periodEnd: number | null
  url: string | null
  createdAt: number
}

/** Vom Anbieter gemeldete Änderung, schon auf unser Modell abgebildet */
export interface BillingEvent {
  /** Ereignis-ID des Anbieters – wird nur einmal verarbeitet */
  id: string
  type: 'checkout.completed' | 'subscription.updated' | 'subscription.canceled' | 'payment.succeeded' | 'payment.failed'
  /** null = über providerRef aus der Datenbank auflösen (Rechnungs-Ereignisse von Stripe tragen das Konto nicht immer) */
  accountId: string | null
  /** null = unverändert (Zahlungs-Ereignisse) */
  tier: Tier | null
  /** null = unverändert bzw. aus dem Ereignistyp abgeleitet (payment.*) */
  status: SubscriptionStatus | null
  providerRef: string | null
  customerRef?: string | null
  /** Ende der laufenden Periode = nächste Verlängerung (ms) */
  renewsAt: number | null
  /** Zeitpunkt des Ereignisses beim Anbieter (ms; Stripe: event.created). Ältere Ereignisse als das zuletzt
   *  angewandte desselben Kontos werden verworfen (Webhooks kommen nicht zwingend in Reihenfolge). null = unbekannt */
  createdAt?: number | null
  interval?: BillingInterval | null
  seats?: number | null
  cancelAtPeriodEnd?: boolean | null
  /** Rechnung zum Ereignis (wird gespeichert und unter /v1/billing/invoices gelistet) */
  invoice?: InvoiceInfo | null
}

export interface BillingProvider {
  readonly name: 'mock' | 'stripe'
  /** Zahlungsseite anlegen → URL, auf die die App den Browser schickt */
  createCheckout(req: CheckoutRequest): Promise<{ url: string }>
  /** Seite zum Verwalten des Abos (Zahlungsart, Rechnungsadresse, Kündigung) */
  createPortal(req: PortalRequest): Promise<{ url: string }>
  /** Plätze ändern, anteilig abgerechnet; das Ergebnis kommt als Webhook */
  updateSeats(sub: SubscriptionRef, seats: number): Promise<void>
  /** Kündigung zum Periodenende setzen bzw. zurücknehmen; das Ergebnis kommt als Webhook */
  setCancelAtPeriodEnd(sub: SubscriptionRef, cancel: boolean): Promise<void>
  /** prüft die Signatur (wirft WebhookSignatureError) und bildet das Ereignis ab; null = Ereignis ohne Bedeutung für uns */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<BillingEvent | null>
}

export const header = (headers: Record<string, string | string[] | undefined>, name: string): string | null => {
  const v = headers[name.toLowerCase()]
  return typeof v === 'string' ? v : Array.isArray(v) ? (v[0] ?? null) : null
}
