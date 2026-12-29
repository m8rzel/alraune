// Tiers, prices and limits of the hosted service. They live in the server configuration (TIERS_JSON),
// never in the app's code. Without TIERS_JSON a default for development applies.
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Tier, TierLimits } from '@alraune/protocol'

export const TIERS: readonly Tier[] = ['free', 'pro', 'team', 'enterprise']
export type BillingInterval = 'month' | 'year'
export type ProviderName = 'mock' | 'stripe' | 'none'

export interface Plan {
  tier: Tier
  name: string
  /** Price in whole units of the currency (8 = €8); null = on request */
  priceMonthly: number | null
  priceYearly: number | null
  currency: string
  /** Price applies per person (team) */
  perSeat: boolean
  limits: TierLimits
  /** Stripe price IDs (price_…), only for BILLING_PROVIDER=stripe */
  stripePriceMonthly: string | null
  stripePriceYearly: string | null
}

export type ProrationBehavior = 'always_invoice' | 'create_prorations' | 'none'

export interface BillingConfig {
  provider: ProviderName
  plans: Plan[]
  /** Discount for yearly payment in percent (BILLING_YEARLY_DISCOUNT_PERCENT, default 2 months free ≈ 16.67) */
  yearlyDiscountPercent: number
  /** Grace period after a failed payment in days (BILLING_GRACE_DAYS, default 7); afterwards free applies */
  graceDays: number
  /** Seat changes: bill prorated immediately (always_invoice), with the next invoice (create_prorations) or not at all */
  proration: ProrationBehavior
  /** HMAC key of the mock (BILLING_MOCK_SECRET); random per start if not specified */
  mockSecret: string
  stripeSecretKey: string | null
  stripeWebhookSecret: string | null
  /** EU VAT via Stripe Tax (STRIPE_AUTOMATIC_TAX=true): automatic_tax + address/VAT ID in checkout */
  stripeAutomaticTax: boolean
  /** Own customer portal configuration (STRIPE_PORTAL_CONFIGURATION, bpc_…) and the one for subscriptions with several
   *  seats (STRIPE_PORTAL_CONFIGURATION_SEATS); null = portal not available, never the account's default */
  stripePortalConfiguration: string | null
  stripePortalConfigurationSeats: string | null
  /** BILLING_CHECKOUT=off: no new subscriptions, existing ones keep running */
  checkoutEnabled: boolean
  /** public address of the server for return/checkout links; null = derive from the request */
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

/** 2 months free with yearly payment */
export const DEFAULT_YEARLY_DISCOUNT_PERCENT = (2 / 12) * 100

/** Yearly price from monthly price and discount, rounded to cents */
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

/** Default for development (Free, Pro €6/month, Team €10/seat/month, yearly 2 months free); replace via TIERS_JSON in production */
export const DEFAULT_PLANS: Plan[] = basePlans(DEFAULT_YEARLY_DISCOUNT_PERCENT)

const nullableCount = (v: unknown, where: string): number | null => {
  if (v === null) return null
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new Error(`TIERS_JSON: ${where} must be an integer ≥ 0 or null`)
  return v
}
const nullablePrice = (v: unknown, where: string): number | null => {
  if (v === null || v === undefined) return null
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`TIERS_JSON: ${where} must be a number ≥ 0 or null`)
  return v
}
const optString = (v: unknown, where: string): string | null => {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string' || !v) throw new Error(`TIERS_JSON: ${where} must be a string`)
  return v
}

/** TIERS_JSON: list of { tier, name, priceMonthly, priceYearly?, currency, perSeat?, limits, stripePriceMonthly?, stripePriceYearly? }.
 *  If priceYearly is missing (not null!), it is computed from priceMonthly and the yearly discount; null = on request. */
export function parsePlans(raw: string | undefined, discountPercent = DEFAULT_YEARLY_DISCOUNT_PERCENT): Plan[] {
  if (!raw || !raw.trim()) return basePlans(discountPercent)
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    throw new Error('TIERS_JSON is not valid JSON')
  }
  if (!Array.isArray(data) || data.length === 0) throw new Error('TIERS_JSON must be a non-empty list of tiers')
  const seen = new Set<Tier>()
  const plans = data.map((d: unknown, i): Plan => {
    if (!d || typeof d !== 'object') throw new Error(`TIERS_JSON[${i}] is not an object`)
    const o = d as Record<string, unknown>
    if (!TIERS.includes(o.tier as Tier)) throw new Error(`TIERS_JSON[${i}].tier must be free, pro, team or enterprise`)
    const tier = o.tier as Tier
    if (seen.has(tier)) throw new Error(`TIERS_JSON: tier "${tier}" appears twice`)
    seen.add(tier)
    const l = o.limits as Record<string, unknown> | undefined
    if (!l || typeof l !== 'object') throw new Error(`TIERS_JSON[${i}].limits is missing`)
    if (typeof l.orgs !== 'boolean') throw new Error(`TIERS_JSON[${i}].limits.orgs must be true or false`)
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
        // optional: missing = no tier limit (only BLOB_MAX_BYTES, if set)
        fileBytes: l.fileBytes === undefined ? null : nullableCount(l.fileBytes, `[${i}].limits.fileBytes`),
      },
      stripePriceMonthly: optString(o.stripePriceMonthly, `[${i}].stripePriceMonthly`),
      stripePriceYearly: optString(o.stripePriceYearly, `[${i}].stripePriceYearly`),
    }
  })
  if (!seen.has('free')) throw new Error('TIERS_JSON needs a "free" tier (applies to accounts without a subscription)')
  return plans
}

export function planFor(plans: Plan[], tier: Tier): Plan | null {
  return plans.find((p) => p.tier === tier) ?? null
}

const truthy = (v: string | undefined): boolean => /^(1|true|yes|ja)$/i.test(v ?? '')

export function loadBillingConfig(env: NodeJS.ProcessEnv, opts: { production: boolean; readFile?: (path: string) => string }): BillingConfig {
  const rawProvider = (env.BILLING_PROVIDER || (opts.production ? 'none' : 'mock')).toLowerCase()
  if (rawProvider !== 'mock' && rawProvider !== 'stripe' && rawProvider !== 'none')
    throw new Error(`BILLING_PROVIDER must be mock, stripe or none, not "${rawProvider}"`)
  // The mock unlocks tiers without payment – in production only with an explicit escape hatch (e.g. staging)
  if (rawProvider === 'mock' && opts.production && !truthy(env.BILLING_MOCK_UNSAFE))
    throw new Error('BILLING_PROVIDER=mock unlocks tiers without payment and is blocked with NODE_ENV=production (staging: BILLING_MOCK_UNSAFE=true)')
  const publicUrl = env.PUBLIC_URL?.trim() || null
  if (publicUrl && !/^https?:\/\/[^/]+/.test(publicUrl)) throw new Error('PUBLIC_URL must start with http:// or https://')
  const discountRaw = env.BILLING_YEARLY_DISCOUNT_PERCENT?.trim()
  const yearlyDiscountPercent = discountRaw ? Number(discountRaw) : DEFAULT_YEARLY_DISCOUNT_PERCENT
  if (!Number.isFinite(yearlyDiscountPercent) || yearlyDiscountPercent < 0 || yearlyDiscountPercent >= 100)
    throw new Error('BILLING_YEARLY_DISCOUNT_PERCENT must be a number from 0 to below 100')
  const graceRaw = env.BILLING_GRACE_DAYS?.trim()
  const graceDays = graceRaw ? Number(graceRaw) : 7
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 60) throw new Error('BILLING_GRACE_DAYS must be an integer from 0 to 60')
  const proration = (env.BILLING_PRORATION || 'always_invoice').toLowerCase()
  if (proration !== 'always_invoice' && proration !== 'create_prorations' && proration !== 'none')
    throw new Error('BILLING_PRORATION must be always_invoice, create_prorations or none')
  // Tiers from TIERS_JSON or from a file (TIERS_FILE, e.g. mounted as a Docker secret/volume)
  let tiersRaw = env.TIERS_JSON
  if (!tiersRaw?.trim() && env.TIERS_FILE?.trim()) {
    const read = opts.readFile ?? ((p: string) => readFileSync(p, 'utf8'))
    try {
      tiersRaw = read(env.TIERS_FILE.trim())
    } catch {
      throw new Error(`TIERS_FILE "${env.TIERS_FILE.trim()}" cannot be read`)
    }
  }
  const portalConfiguration = (name: 'STRIPE_PORTAL_CONFIGURATION' | 'STRIPE_PORTAL_CONFIGURATION_SEATS'): string | null => {
    const v = env[name]?.trim() || null
    if (v && !v.startsWith('bpc_')) throw new Error(`${name} must be a portal configuration ID (bpc_…)`)
    return v
  }
  const stripeSecretKey = env.STRIPE_SECRET_KEY || null
  // Protection against accidental real charges: live keys only with explicit approval
  if (stripeSecretKey && !stripeSecretKey.startsWith('sk_test_') && !stripeSecretKey.startsWith('rk_test_') && !truthy(env.STRIPE_LIVE))
    throw new Error('STRIPE_SECRET_KEY is not a test key (sk_test_…) – live mode only with STRIPE_LIVE=true')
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
    stripePortalConfiguration: portalConfiguration('STRIPE_PORTAL_CONFIGURATION'),
    stripePortalConfigurationSeats: portalConfiguration('STRIPE_PORTAL_CONFIGURATION_SEATS'),
    checkoutEnabled: !/^(0|false|no|off)$/i.test(env.BILLING_CHECKOUT?.trim() ?? ''),
    publicUrl: publicUrl ? publicUrl.replace(/\/+$/, '') : null,
  }
}
