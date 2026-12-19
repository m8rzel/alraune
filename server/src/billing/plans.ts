// Stufen, Preise und Grenzen des gehosteten Dienstes. Sie stehen in der Server-Konfiguration (TIERS_JSON),
// nie im Code der App. Ohne TIERS_JSON gilt ein Standard für die Entwicklung.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Tier, TierLimits } from '@alraune/protocol'

export const TIERS: readonly Tier[] = ['free', 'pro', 'team', 'enterprise']
export type BillingInterval = 'month' | 'year'
export type ProviderName = 'mock' | 'stripe' | 'none'

export interface Plan {
  tier: Tier
  name: string
  /** Preis in ganzen Einheiten der Währung (8 = 8 €); null = auf Anfrage */
  priceMonthly: number | null
  priceYearly: number | null
  currency: string
  /** Preis gilt je Person (team) */
  perSeat: boolean
  limits: TierLimits
  /** Stripe-Preis-IDs (price_…), nur für BILLING_PROVIDER=stripe */
  stripePriceMonthly: string | null
  stripePriceYearly: string | null
}

export type ProrationBehavior = 'always_invoice' | 'create_prorations' | 'none'

export interface BillingConfig {
  provider: ProviderName
  plans: Plan[]
  /** Rabatt bei jährlicher Zahlung in Prozent (BILLING_YEARLY_DISCOUNT_PERCENT, Standard 2 Monate gratis ≈ 16,67) */
  yearlyDiscountPercent: number
  /** Schonfrist nach fehlgeschlagener Zahlung in Tagen (BILLING_GRACE_DAYS, Standard 7); danach gilt free */
  graceDays: number
  /** Sitz-Änderungen: sofort anteilig abrechnen (always_invoice), mit der nächsten Rechnung (create_prorations) oder gar nicht */
  proration: ProrationBehavior
  /** HMAC-Schlüssel der Attrappe (BILLING_MOCK_SECRET); ohne Angabe zufällig je Start */
  mockSecret: string
  stripeSecretKey: string | null
  stripeWebhookSecret: string | null
  /** EU-Umsatzsteuer über Stripe Tax (STRIPE_AUTOMATIC_TAX=true): automatic_tax + Adresse/USt-IdNr. im Checkout */
  stripeAutomaticTax: boolean
  /** öffentliche Adresse des Servers für Rücksprung-/Checkout-Links; null = aus der Anfrage ableiten */
  publicUrl: string | null
}

const GB = 1024 * 1024 * 1024
const MB = 1024 * 1024

export const UNLIMITED: TierLimits = { devices: null, storageBytes: null, shareMembers: null, links: null, orgs: true, seats: null, fileBytes: null }

const plan = (p: Omit<Plan, 'stripePriceMonthly' | 'stripePriceYearly' | 'perSeat'> & Partial<Plan>): Plan => ({
  perSeat: false,
  stripePriceMonthly: null,
  stripePriceYearly: null,
  ...p,
})

/** 2 Monate gratis bei jährlicher Zahlung */
export const DEFAULT_YEARLY_DISCOUNT_PERCENT = (2 / 12) * 100

/** Jahrespreis aus Monatspreis und Rabatt, auf Cent gerundet */
export function yearlyPrice(monthly: number, discountPercent: number): number {
  return Math.round(monthly * 12 * (1 - discountPercent / 100) * 100) / 100
}

const basePlans = (discount: number): Plan[] => [
  plan({ tier: 'free', name: 'Free', priceMonthly: 0, priceYearly: 0, currency: 'EUR', limits: { devices: 2, storageBytes: GB, shareMembers: 3, links: 3, orgs: false, seats: null, fileBytes: 100 * MB } }),
  plan({ tier: 'pro', name: 'Pro', priceMonthly: 6, priceYearly: yearlyPrice(6, discount), currency: 'EUR', limits: { devices: null, storageBytes: 50 * GB, shareMembers: null, links: 50, orgs: false, seats: null, fileBytes: null } }),
  plan({
    tier: 'team',
    name: 'Team',
    priceMonthly: 10,
    priceYearly: yearlyPrice(10, discount),
    currency: 'EUR',
    perSeat: true,
    limits: { devices: null, storageBytes: 50 * GB, shareMembers: null, links: 50, orgs: true, seats: 10, fileBytes: null },
  }),
  plan({ tier: 'enterprise', name: 'Enterprise', priceMonthly: null, priceYearly: null, currency: 'EUR', limits: { ...UNLIMITED } }),
]

/** Standard für die Entwicklung (Free, Pro 6 €/Monat, Team 10 €/Platz/Monat, jährlich 2 Monate gratis); im Betrieb per TIERS_JSON ersetzen */
export const DEFAULT_PLANS: Plan[] = basePlans(DEFAULT_YEARLY_DISCOUNT_PERCENT)

const nullableCount = (v: unknown, where: string): number | null => {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error(`TIERS_JSON: ${where} muss eine ganze Zahl ≥ 0 oder null sein`)
  return v
}
const nullablePrice = (v: unknown, where: string): number | null => {
  if (v === null || v === undefined) return null
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`TIERS_JSON: ${where} muss eine Zahl ≥ 0 oder null sein`)
  return v
}
const optString = (v: unknown, where: string): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string' || !v) throw new Error(`TIERS_JSON: ${where} muss eine Zeichenkette sein`)
  return v
}

/** TIERS_JSON: Liste von { tier, name, priceMonthly, priceYearly?, currency, perSeat?, limits, stripePriceMonthly?, stripePriceYearly? }.
 *  Fehlt priceYearly (nicht null!), wird er aus priceMonthly und dem Jahresrabatt berechnet; null = auf Anfrage. */
export function parsePlans(raw: string | undefined, discountPercent = DEFAULT_YEARLY_DISCOUNT_PERCENT): Plan[] {
  if (!raw || !raw.trim()) return basePlans(discountPercent)
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('TIERS_JSON ist kein gültiges JSON')
  }
  if (!Array.isArray(data) || data.length === 0) throw new Error('TIERS_JSON muss eine nicht-leere Liste von Stufen sein')
  const seen = new Set<Tier>()
  const plans = data.map((d: unknown, i): Plan => {
    if (!d || typeof d !== 'object') throw new Error(`TIERS_JSON[${i}] ist kein Objekt`)
    const o = d as Record<string, unknown>
    if (!TIERS.includes(o.tier as Tier)) throw new Error(`TIERS_JSON[${i}].tier muss free, pro, team oder enterprise sein`)
    const tier = o.tier as Tier
    if (seen.has(tier)) throw new Error(`TIERS_JSON: Stufe „${tier}“ doppelt`)
    seen.add(tier)
    const l = o.limits as Record<string, unknown> | undefined
    if (!l || typeof l !== 'object') throw new Error(`TIERS_JSON[${i}].limits fehlt`)
    if (typeof l.orgs !== 'boolean') throw new Error(`TIERS_JSON[${i}].limits.orgs muss true oder false sein`)
    const priceMonthly = nullablePrice(o.priceMonthly, `[${i}].priceMonthly`)
    return {
      tier,
      name: optString(o.name, `[${i}].name`) ?? tier,
      priceMonthly,
      priceYearly:
        o.priceYearly === undefined ? (priceMonthly === null ? null : yearlyPrice(priceMonthly, discountPercent)) : nullablePrice(o.priceYearly, `[${i}].priceYearly`),
      currency: optString(o.currency, `[${i}].currency`) ?? 'EUR',
      perSeat: o.perSeat === true,
      limits: {
        devices: nullableCount(l.devices, `[${i}].limits.devices`),
        storageBytes: nullableCount(l.storageBytes, `[${i}].limits.storageBytes`),
        shareMembers: nullableCount(l.shareMembers, `[${i}].limits.shareMembers`),
        links: nullableCount(l.links, `[${i}].limits.links`),
        orgs: l.orgs,
        seats: nullableCount(l.seats, `[${i}].limits.seats`),
        // optional: fehlt = keine Grenze der Stufe (nur BLOB_MAX_BYTES, falls gesetzt)
        fileBytes: l.fileBytes === undefined ? null : nullableCount(l.fileBytes, `[${i}].limits.fileBytes`),
      },
      stripePriceMonthly: optString(o.stripePriceMonthly, `[${i}].stripePriceMonthly`),
      stripePriceYearly: optString(o.stripePriceYearly, `[${i}].stripePriceYearly`),
    }
  })
  if (!seen.has('free')) throw new Error('TIERS_JSON braucht eine Stufe „free“ (gilt für Konten ohne Abo)')
  return plans
}

export function planFor(plans: Plan[], tier: Tier): Plan | null {
  return plans.find((p) => p.tier === tier) ?? null
}

const truthy = (v: string | undefined): boolean => /^(1|true|yes|ja)$/i.test(v ?? '')

export function loadBillingConfig(env: NodeJS.ProcessEnv, opts: { production: boolean; readFile?: (path: string) => string }): BillingConfig {
  const rawProvider = (env.BILLING_PROVIDER || (opts.production ? 'none' : 'mock')).toLowerCase()
  if (rawProvider !== 'mock' && rawProvider !== 'stripe' && rawProvider !== 'none')
    throw new Error(`BILLING_PROVIDER muss mock, stripe oder none sein, nicht „${rawProvider}“`)
  // Die Attrappe schaltet Stufen ohne Zahlung frei – in Produktion nur mit ausdrücklichem Notausgang (z. B. Staging)
  if (rawProvider === 'mock' && opts.production && !truthy(env.BILLING_MOCK_UNSAFE))
    throw new Error('BILLING_PROVIDER=mock schaltet Stufen ohne Zahlung frei und ist mit NODE_ENV=production gesperrt (Staging: BILLING_MOCK_UNSAFE=true)')
  const publicUrl = env.PUBLIC_URL?.trim() || null
  if (publicUrl && !/^https?:\/\/[^/]+/.test(publicUrl)) throw new Error('PUBLIC_URL muss mit http:// oder https:// beginnen')
  const discountRaw = env.BILLING_YEARLY_DISCOUNT_PERCENT?.trim()
  const yearlyDiscountPercent = discountRaw ? Number(discountRaw) : DEFAULT_YEARLY_DISCOUNT_PERCENT
  if (!Number.isFinite(yearlyDiscountPercent) || yearlyDiscountPercent < 0 || yearlyDiscountPercent >= 100)
    throw new Error('BILLING_YEARLY_DISCOUNT_PERCENT muss eine Zahl von 0 bis unter 100 sein')
  const graceRaw = env.BILLING_GRACE_DAYS?.trim()
  const graceDays = graceRaw ? Number(graceRaw) : 7
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 60) throw new Error('BILLING_GRACE_DAYS muss eine ganze Zahl von 0 bis 60 sein')
  const proration = (env.BILLING_PRORATION || 'always_invoice').toLowerCase()
  if (proration !== 'always_invoice' && proration !== 'create_prorations' && proration !== 'none')
    throw new Error('BILLING_PRORATION muss always_invoice, create_prorations oder none sein')
  // Stufen aus TIERS_JSON oder aus einer Datei (TIERS_FILE, z. B. als Docker-Secret/Volume eingehängt)
  let tiersRaw = env.TIERS_JSON
  if (!tiersRaw?.trim() && env.TIERS_FILE?.trim()) {
    const read = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'))
    try {
      tiersRaw = read(env.TIERS_FILE.trim())
    } catch {
      throw new Error(`TIERS_FILE „${env.TIERS_FILE.trim()}“ lässt sich nicht lesen`)
    }
  }
  const stripeSecretKey = env.STRIPE_SECRET_KEY || null
  // Schutz gegen versehentlich echte Abbuchungen: Live-Schlüssel nur mit ausdrücklicher Freigabe
  if (stripeSecretKey && !stripeSecretKey.startsWith('sk_test_') && !stripeSecretKey.startsWith('rk_test_') && !truthy(env.STRIPE_LIVE))
    throw new Error('STRIPE_SECRET_KEY ist kein Testschlüssel (sk_test_…) – Live-Betrieb nur mit STRIPE_LIVE=true')
  return {
    provider: rawProvider,
    plans: parsePlans(tiersRaw, yearlyDiscountPercent),
    yearlyDiscountPercent,
    graceDays,
    proration,
    mockSecret: env.BILLING_MOCK_SECRET || randomBytes(32).toString('hex'),
    stripeSecretKey,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || null,
    stripeAutomaticTax: truthy(env.STRIPE_AUTOMATIC_TAX),
    publicUrl: publicUrl ? publicUrl.replace(/\/+$/, '') : null,
  }
}
