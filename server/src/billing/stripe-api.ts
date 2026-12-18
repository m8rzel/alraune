// Dünne HTTP-Schicht zur Stripe-API (statt des offiziellen SDK): Formular-Kodierung mit Klammer-Schlüsseln
// (line_items[0][price]), Bearer-Schlüssel, Idempotenz-Schlüssel, Fehler als HttpError. fetch und Basis-Adresse sind
// injizierbar – die Tests laufen gegen einen lokalen Nachbau (test/fake-stripe.ts), nie gegen Stripe.
import { randomUUID } from 'node:crypto'
import { HttpError } from '../http'

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number
  text(): Promise<string>
}>

export type StripeParams = { [key: string]: StripeValue }
type StripeValue = string | number | boolean | null | undefined | StripeParams | StripeValue[]

/** { a: { b: [ { c: 1 } ] } } → a[b][0][c]=1 – das Format, das Stripe für verschachtelte Parameter erwartet */
export function encodeForm(params: StripeParams): string {
  const out: string[] = []
  const walk = (prefix: string, v: StripeValue): void => {
    if (v === undefined || v === null) return
    if (Array.isArray(v)) return v.forEach((x, i) => walk(`${prefix}[${i}]`, x))
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(prefix ? `${prefix}[${k}]` : k, x)
      return
    }
    out.push(`${encodeURIComponent(prefix)}=${encodeURIComponent(String(v))}`)
  }
  walk('', params)
  return out.join('&')
}

export const STRIPE_API_BASE = 'https://api.stripe.com'
/** feste API-Version, damit sich Felder nicht unbemerkt verschieben */
export const STRIPE_API_VERSION = '2025-03-31.basil'

export class StripeApi {
  constructor(
    private readonly secretKey: string,
    private readonly fetchFn: FetchLike = fetch as unknown as FetchLike,
    private readonly base = STRIPE_API_BASE,
    private readonly timeoutMs = 20_000,
  ) {}

  async request<T = Record<string, unknown>>(method: 'GET' | 'POST' | 'DELETE', path: string, params: StripeParams = {}, idempotencyKey?: string): Promise<T> {
    const form = encodeForm(params)
    const url = `${this.base}${path}${method === 'GET' && form ? `?${form}` : ''}`
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.secretKey}`,
      'stripe-version': STRIPE_API_VERSION,
    }
    if (method === 'POST') {
      headers['content-type'] = 'application/x-www-form-urlencoded'
      // Wiederholungen derselben Absicht dürfen bei Stripe nichts doppelt anlegen
      headers['idempotency-key'] = idempotencyKey ?? randomUUID()
    }
    let res: { status: number; text(): Promise<string> }
    try {
      res = await this.fetchFn(url, { method, headers, body: method === 'POST' ? form : undefined, signal: AbortSignal.timeout(this.timeoutMs) })
    } catch {
      throw new HttpError(503, 'conflict', 'Zahlungsanbieter nicht erreichbar – bitte später erneut versuchen')
    }
    const text = await res.text()
    let data: unknown = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (res.status >= 200 && res.status < 300 && data && typeof data === 'object') return data as T
    const err = (data as { error?: { message?: unknown } } | null)?.error
    const msg = typeof err?.message === 'string' ? err.message : `HTTP ${res.status}`
    // Meldung des Anbieters nur ins Log/an den Aufrufer, keine Schlüssel – Stripe gibt keine zurück
    throw new HttpError(502, 'conflict', `Zahlungsanbieter meldet einen Fehler: ${msg}`)
  }
}
