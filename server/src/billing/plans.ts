// Stufen, Preise und Grenzen des gehosteten Dienstes. Sie stehen in der Server-Konfiguration (TIERS_JSON),
// nie im Code der App. Ohne TIERS_JSON gilt ein Standard für die Entwicklung.
import { randomBytes } from 'node:crypto'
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

export interface BillingConfig {
  provider: ProviderName
  plans: Plan[]
  /** HMAC-Schlüssel der Attrappe (BILLING_MOCK_SECRET); ohne Angabe zufällig je Start */
  mockSecret: string
  stripeSecretKey: string | null
  stripeWebhookSecret: string | null
  /** öffentliche Adresse des Servers für Rücksprung-/Checkout-Links; null = aus der Anfrage ableiten */
  publicUrl: string | null
}

const GB = 1024 * 1024 * 1024

export const UNLIMITED: TierLimits = { devices: null, storageBytes: null, shareMembers: null, links: null, orgs: true, seats: null }

const plan = (p: Omit<Plan, 'stripePriceMonthly' | 'stripePriceYearly' | 'perSeat'> & Partial<Plan>): Plan => ({
  perSeat: false,
  stripePriceMonthly: null,
  stripePriceYearly: null,
  ...p,
})

/** Standard für die Entwicklung; im Betrieb per TIERS_JSON ersetzen */
export const DEFAULT_PLANS: Plan[] = [
  plan({ tier: 'free', name: 'Free', priceMonthly: 0, priceYearly: 0, currency: 'EUR', limits: { devices: 2, storageBytes: GB, shareMembers: 3, links: 3, orgs: false, seats: null } }),
  plan({ tier: 'pro', name: 'Pro', priceMonthly: 8, priceYearly: 80, currency: 'EUR', limits: { devices: null, storageBytes: 50 * GB, shareMembers: null, links: 50, orgs: false, seats: null } }),
  plan({
    tier: 'team',
    name: 'Team',
    priceMonthly: 12,
    priceYearly: 120,
    currency: 'EUR',
    perSeat: true,
    limits: { devices: null, storageBytes: 50 * GB, shareMembers: null, links: 50, orgs: true, seats: 10 },
  }),
  plan({ tier: 'enterprise', name: 'Enterprise', priceMonthly: null, priceYearly: null, currency: 'EUR', limits: { ...UNLIMITED } }),
]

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

/** TIERS_JSON: Liste von { tier, name, priceMonthly, priceYearly, currency, perSeat?, limits, stripePriceMonthly?, stripePriceYearly? } */
export function parsePlans(raw: string | undefined): Plan[] {
  if (!raw || !raw.trim()) return DEFAULT_PLANS.map((p) => ({ ...p, limits: { ...p.limits } }))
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
    return {
      tier,
      name: optString(o.name, `[${i}].name`) ?? tier,
      priceMonthly: nullablePrice(o.priceMonthly, `[${i}].priceMonthly`),
      priceYearly: nullablePrice(o.priceYearly, `[${i}].priceYearly`),
      currency: optString(o.currency, `[${i}].currency`) ?? 'EUR',
      perSeat: o.perSeat === true,
      limits: {
        devices: nullableCount(l.devices, `[${i}].limits.devices`),
        storageBytes: nullableCount(l.storageBytes, `[${i}].limits.storageBytes`),
        shareMembers: nullableCount(l.shareMembers, `[${i}].limits.shareMembers`),
        links: nullableCount(l.links, `[${i}].limits.links`),
        orgs: l.orgs,
        seats: nullableCount(l.seats, `[${i}].limits.seats`),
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

export function loadBillingConfig(env: NodeJS.ProcessEnv, opts: { production: boolean }): BillingConfig {
  const rawProvider = (env.BILLING_PROVIDER || (opts.production ? 'none' : 'mock')).toLowerCase()
  if (rawProvider !== 'mock' && rawProvider !== 'stripe' && rawProvider !== 'none')
    throw new Error(`BILLING_PROVIDER muss mock, stripe oder none sein, nicht „${rawProvider}“`)
  // Die Attrappe schaltet Stufen ohne Zahlung frei – in Produktion nur mit ausdrücklichem Notausgang (z. B. Staging)
  if (rawProvider === 'mock' && opts.production && !/^(1|true|yes|ja)$/i.test(env.BILLING_MOCK_UNSAFE ?? ''))
    throw new Error('BILLING_PROVIDER=mock schaltet Stufen ohne Zahlung frei und ist mit NODE_ENV=production gesperrt (Staging: BILLING_MOCK_UNSAFE=true)')
  const publicUrl = env.PUBLIC_URL?.trim() || null
  if (publicUrl && !/^https?:\/\/[^/]+/.test(publicUrl)) throw new Error('PUBLIC_URL muss mit http:// oder https:// beginnen')
  return {
    provider: rawProvider,
    plans: parsePlans(env.TIERS_JSON),
    mockSecret: env.BILLING_MOCK_SECRET || randomBytes(32).toString('hex'),
    stripeSecretKey: env.STRIPE_SECRET_KEY || null,
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || null,
    publicUrl: publicUrl ? publicUrl.replace(/\/+$/, '') : null,
  }
}
