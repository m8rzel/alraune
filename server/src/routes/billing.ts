// Tiers and payment (phase 3), contract in packages/protocol/src/wire-share.ts (BillingWire, InvoiceWire).
// Self-hosted (HOSTED=false) there is no subscription: GET /v1/billing reports 'enterprise' without limits, everything else 404.
// State changes reach the database only via the webhook – including those the server triggers itself.
import type { BillingWire, InvoiceWire, Tier } from '@alraune/protocol'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { readOnlyMessage, type EffectiveTier, type LimitChecker } from '../billing/limits'
import { MOCK_SIGNATURE_HEADER, MockProvider, type MockAction } from '../billing/mock-provider'
import { planFor, type BillingConfig, type BillingInterval, type Plan } from '../billing/plans'
import type { BillingProvider, SubscriptionRef } from '../billing/provider'
import type { FetchLike } from '../billing/stripe-api'
import { StripeProvider } from '../billing/stripe-provider'
import type { Config } from '../config'
import { HttpError } from '../http'
import type { LiveHub } from '../live'
import type { InvoiceRow } from '../store/billing-store'
import type { Store } from '../store/types'
import { BRAND_PAGE_CSP, brandPage, type BrandMark } from '../brand-page'

export interface BillingRouteDeps {
  config: Config
  store: Store
  limits: LimitChecker
  hub: LiveHub
  now: () => number
  /** preHandler from app.ts: sets req.ctx or throws 401 */
  requireAuth: (req: FastifyRequest) => Promise<void>
  /** tests only: Stripe calls against a local replica */
  stripeHttp?: { fetch?: FetchLike; apiBase?: string }
}

const DAY = 24 * 60 * 60_000
const MAX_SEATS = 1000

/** Provider only for the hosted service; self-hosted there is no subscription page */
export function createProvider(hosted: boolean, billing: BillingConfig, now: () => number, stripeHttp?: BillingRouteDeps['stripeHttp']): BillingProvider | null {
  if (!hosted || billing.provider === 'none') return null
  if (billing.provider === 'mock') return new MockProvider(billing.mockSecret, now, billing.plans)
  return new StripeProvider(
    {
      secretKey: billing.stripeSecretKey,
      webhookSecret: billing.stripeWebhookSecret,
      plans: billing.plans,
      automaticTax: billing.stripeAutomaticTax,
      proration: billing.proration,
      portalConfiguration: billing.stripePortalConfiguration,
      portalConfigurationSeats: billing.stripePortalConfigurationSeats,
      fetch: stripeHttp?.fetch,
      apiBase: stripeHttp?.apiBase,
    },
    now,
  )
}

const planWire = (p: Plan): BillingWire['plans'][number] => ({
  tier: p.tier,
  name: p.name,
  priceMonthly: p.priceMonthly,
  priceYearly: p.priceYearly,
  currency: p.currency,
  limits: { ...p.limits },
  perSeat: p.perSeat,
})

const iso = (t: number | null): string | null => (t === null ? null : new Date(t).toISOString())
const invoiceWire = (r: InvoiceRow): InvoiceWire => ({
  id: r.id,
  number: r.number,
  status: r.status,
  amount: r.amount_cents,
  tax: r.tax_cents,
  currency: r.currency,
  createdAt: new Date(r.created_at).toISOString(),
  periodStart: iso(r.period_start),
  periodEnd: iso(r.period_end),
  url: r.url,
})

const noBilling = (): HttpError => new HttpError(404, 'not_found', 'This server does not offer subscriptions')
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function page(title: string, body: string, testMode = true, mark: BrandMark = null): string {
  return brandPage({ title, body, testMode, mark })
}

export async function registerBillingRoutes(app: FastifyInstance, deps: BillingRouteDeps): Promise<void> {
  const { config, store, limits, hub, now, requireAuth } = deps
  const provider = createProvider(config.hosted, config.billing, now, deps.stripeHttp)
  const plans = config.billing.plans
  const graceMs = config.billing.graceDays * DAY
  const accountOf = (req: FastifyRequest): string => {
    if (!req.ctx) throw new HttpError(401, 'auth', 'Not signed in')
    return req.ctx.accountId
  }
  // Host header only in development/self-hosted; in production loadConfig enforces PUBLIC_URL
  const baseUrl = (req: FastifyRequest): string => config.billing.publicUrl ?? `${req.protocol}://${req.host}`

  async function wire(accountId: string): Promise<BillingWire> {
    const eff = await limits.effective(accountId)
    const usage = await limits.usage(accountId)
    const cap = eff.plan.limits.storageBytes
    const overStorage = config.hosted && cap !== null && usage.storageBytes > cap
    return {
      hosted: config.hosted,
      tier: eff.tier,
      status: eff.status,
      renewsAt: iso(eff.renewsAt),
      limits: { ...eff.plan.limits },
      usage,
      plans: config.hosted ? plans.map(planWire) : [],
      provider: provider?.name ?? 'none',
      interval: eff.interval,
      seats: eff.seats,
      cancelAtPeriodEnd: eff.cancelAtPeriodEnd,
      graceUntil: eff.status === 'past_due' ? iso(eff.graceUntil) : null,
      downgraded: eff.downgraded,
      readOnly: overStorage ? { storage: true, message: readOnlyMessage(eff.plan.name, usage.storageBytes, cap) } : null,
      yearlyDiscountPercent: config.billing.yearlyDiscountPercent,
    }
  }

  /** running subscription (not canceled) or 409 */
  async function running(accountId: string): Promise<{ eff: EffectiveTier; ref: SubscriptionRef }> {
    const eff = await limits.effective(accountId)
    if (eff.subscribedTier === null || eff.status === 'none' || eff.status === 'canceled') throw new HttpError(409, 'conflict', 'No active subscription')
    return {
      eff,
      ref: {
        accountId,
        providerRef: eff.providerRef,
        customerRef: eff.customerRef,
        tier: eff.subscribedTier,
        interval: eff.interval ?? 'month',
        seats: eff.seats ?? 1,
        periodEnd: eff.renewsAt,
        cancelAtPeriodEnd: eff.cancelAtPeriodEnd,
      },
    }
  }

  app.get('/v1/billing', { preHandler: requireAuth }, async (req) => wire(accountOf(req)))

  app.get('/v1/billing/invoices', { preHandler: requireAuth }, async (req) => {
    if (!provider) throw noBilling()
    return (await store.billing.listInvoices(accountOf(req))).map(invoiceWire)
  })

  app.post('/v1/billing/checkout', { preHandler: requireAuth }, async (req) => {
    if (!provider) throw noBilling()
    if (!config.billing.checkoutEnabled) throw new HttpError(503, 'conflict', 'New subscriptions are not available at the moment')
    const accountId = accountOf(req)
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
    const plan = typeof b.tier === 'string' ? planFor(plans, b.tier as Tier) : null
    if (!plan || plan.tier === 'free') throw new HttpError(400, 'invalid', 'Invalid plan')
    const interval = b.interval === undefined ? 'month' : b.interval
    if (interval !== 'month' && interval !== 'year') throw new HttpError(400, 'invalid', 'Invalid interval (month or year)')
    if ((interval === 'month' ? plan.priceMonthly : plan.priceYearly) === null)
      throw new HttpError(400, 'invalid', `${plan.name} is only available on request`)
    let seats = 1
    if (plan.perSeat) {
      // Default: as many seats as the largest own organization already occupies
      seats = b.seats === undefined ? Math.max(1, await store.billing.maxOwnedOrgMembers(accountId)) : (b.seats as number)
      if (!Number.isSafeInteger(seats) || seats < 1 || seats > MAX_SEATS) throw new HttpError(400, 'invalid', `Seats must be between 1 and ${MAX_SEATS}`)
      if (plan.limits.seats !== null && seats > plan.limits.seats) throw new HttpError(400, 'invalid', `${plan.name} allows at most ${plan.limits.seats} seats`)
    } else if (b.seats !== undefined && b.seats !== 1) throw new HttpError(400, 'invalid', `${plan.name} is not billed per seat`)
    const eff = await limits.effective(accountId)
    if (eff.tier === plan.tier) throw new HttpError(409, 'conflict', `${plan.name} is already active`)
    // no second subscription next to a running one: the provider would otherwise charge twice
    if (eff.subscribedTier !== null && eff.status !== 'none' && eff.status !== 'canceled' && !eff.downgraded && !eff.cancelAtPeriodEnd)
      throw new HttpError(409, 'conflict', `A subscription is already active (${planFor(plans, eff.subscribedTier)?.name ?? eff.subscribedTier}) – change the plan via "Manage payment" or cancel first`)
    const account = await store.getAccount(accountId)
    if (!account) throw new HttpError(401, 'auth', 'Not signed in')
    return provider.createCheckout({
      accountId,
      email: account.email,
      tier: plan.tier,
      interval: interval as BillingInterval,
      seats,
      customerRef: eff.customerRef,
      baseUrl: baseUrl(req),
    })
  })

  app.post('/v1/billing/portal', { preHandler: requireAuth }, async (req) => {
    if (!provider) throw noBilling()
    const { ref } = await running(accountOf(req))
    return provider.createPortal({ ...ref, baseUrl: baseUrl(req) })
  })

  app.post('/v1/billing/seats', { preHandler: requireAuth }, async (req) => {
    if (!provider) throw noBilling()
    const accountId = accountOf(req)
    const { eff, ref } = await running(accountId)
    const plan = planFor(plans, ref.tier)
    if (!plan?.perSeat) throw new HttpError(409, 'conflict', `${plan?.name ?? ref.tier} is not billed per seat`)
    if (eff.downgraded) throw new HttpError(409, 'conflict', 'Settle the outstanding payment first, then change seats')
    const seats = ((req.body ?? {}) as Record<string, unknown>).seats
    if (!Number.isSafeInteger(seats) || (seats as number) < 1 || (seats as number) > MAX_SEATS)
      throw new HttpError(400, 'invalid', `Seats must be between 1 and ${MAX_SEATS}`)
    if (plan.limits.seats !== null && (seats as number) > plan.limits.seats) throw new HttpError(400, 'invalid', `${plan.name} allows at most ${plan.limits.seats} seats`)
    const used = await store.billing.maxOwnedOrgMembers(accountId)
    if ((seats as number) < used) throw new HttpError(409, 'conflict', `Your organization has ${used} people – remove members first, then reduce seats`)
    if (seats === ref.seats) return wire(accountId)
    await provider.updateSeats(ref, seats as number)
    return wire(accountId)
  })

  for (const [path, cancel] of [
    ['/v1/billing/cancel', true],
    ['/v1/billing/resume', false],
  ] as const) {
    app.post(path, { preHandler: requireAuth }, async (req) => {
      if (!provider) throw noBilling()
      const accountId = accountOf(req)
      const { eff, ref } = await running(accountId)
      if (eff.downgraded?.reason === 'period_ended') throw new HttpError(409, 'conflict', 'The billing period has already ended – please subscribe again')
      if (ref.cancelAtPeriodEnd !== cancel) await provider.setCancelAtPeriodEnd(ref, cancel)
      return wire(accountId)
    })
  }

  // Return from the payment page (Stripe success_url/cancel_url/return_url)
  app.get<{ Querystring: { status?: string } }>('/billing/return', async (req, reply) => {
    reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').header('content-security-policy', BRAND_PAGE_CSP).header('x-frame-options', 'DENY').header('referrer-policy', 'no-referrer')
    const st = req.query.status
    const title = st === 'success' ? 'Thank you – payment received' : st === 'cancel' ? 'Canceled' : 'Done'
    const text = st === 'cancel' ? 'Nothing was booked.' : 'The change will appear in the app within a few seconds.'
    return page(
      title,
      `<p>${esc(text)} You can close this window and go back.</p><div class="actions"><a class="button secondary" href="/konto">View account</a></div>`,
      false,
      st === 'cancel' ? 'off' : 'done',
    )
  })

  // Webhook without sign-in: the signature needs the unchanged raw body, hence a dedicated parser in this sub-scope
  await app.register(async (sub) => {
    sub.removeAllContentTypeParsers()
    sub.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))
    sub.post('/v1/billing/webhook', async (req) => {
      if (!provider) throw noBilling()
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
      const event = await provider.parseWebhook(raw, req.headers)
      if (!event) return { received: true, ignored: true }
      const { result: r, accountId } = await store.billing.applyEvent(provider.name, event, now(), { graceMs })
      if (r === 'applied' && accountId) hub.push([accountId], { type: 'billing' })
      // without an account: normal for invoices of other products in the same Stripe account
      else if (r === 'unknown_account') req.log[accountId ? 'warn' : 'info']({ event: event.id }, 'Webhook for unknown account')
      else if (r === 'stale') req.log.info({ event: event.id }, 'Webhook older than the stored state – discarded')
      return { received: true, duplicate: r === 'duplicate' }
    })
  })

  if (!(provider instanceof MockProvider)) return
  const mock = provider
  // The mock delivers its webhooks in-process – the same path including signature verification as with a real provider
  mock.setDeliver(async (body, signature) => {
    const r = await app.inject({
      method: 'POST',
      url: '/v1/billing/webhook',
      headers: { 'content-type': 'application/json', [MOCK_SIGNATURE_HEADER]: signature },
      payload: body,
    })
    if (r.statusCode !== 200) throw new HttpError(502, 'conflict', 'The mock webhook was rejected')
  })

  // Test page of the mock: pay, cancel etc. triggers a signed webhook (in-process, without network)
  await app.register(async (sub) => {
    sub.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) =>
      done(null, Object.fromEntries(new URLSearchParams(body as string))),
    )
    sub.get<{ Params: { id: string } }>('/billing/mock/:id', async (req, reply) => {
      const s = mock.session(req.params.id)
      reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').header('content-security-policy', BRAND_PAGE_CSP).header('x-frame-options', 'DENY').header('referrer-policy', 'no-referrer')
      if (!s) return reply.status(404).send(page('Session expired', '<p>Please start again in Alraune.</p>'))
      const plan = planFor(plans, s.tier)
      const name = plan?.name ?? s.tier
      const action = `/billing/mock/${encodeURIComponent(s.id)}`
      const btn = (value: MockAction, label: string, primary = false): string =>
        `<button${primary ? '' : ' class="secondary"'} name="action" value="${value}">${esc(label)}</button>`
      if (s.kind === 'checkout') {
        const price = plan ? (s.interval === 'year' ? plan.priceYearly : plan.priceMonthly) : null
        const seats = plan?.perSeat ? ` × ${s.seats} ${s.seats === 1 ? 'seat' : 'seats'}` : ''
        const priceText = price === null ? '' : ` – ${price} ${plan!.currency} per ${s.interval === 'year' ? 'year' : 'month'}${plan!.perSeat ? ' and seat' : ''}${seats}`
        return page(
          `Subscribe to ${name}`,
          `<p>Plan <b>${esc(name)}</b>${esc(priceText)}</p><form method="post" action="${action}"><div class="actions">${btn('pay', 'Pay', true)}<button class="secondary" name="action" value="abort">Cancel</button></div></form>`,
        )
      }
      const end = s.periodEnd === null ? '' : ` until ${new Date(s.periodEnd).toISOString().slice(0, 10)}`
      return page(
        'Manage subscription',
        `<p>Active: <b>${esc(name)}</b>${esc(end)}${s.cancelAtPeriodEnd ? ' (canceled at period end)' : ''}</p><form method="post" action="${action}"><div class="actions">
${s.cancelAtPeriodEnd ? btn('resume', 'Undo cancellation', true) : btn('cancel', 'Cancel at period end', true)}
${btn('fail', 'Make payment fail (test)')}${btn('settle', 'Settle outstanding payment (test)')}</div></form>`,
      )
    })
    sub.post<{ Params: { id: string } }>('/billing/mock/:id', async (req, reply) => {
      const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
      const actions: MockAction[] = ['pay', 'cancel', 'resume', 'fail', 'settle']
      reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').header('content-security-policy', BRAND_PAGE_CSP).header('x-frame-options', 'DENY').header('referrer-policy', 'no-referrer')
      const s = mock.session(req.params.id)
      if (!s) return reply.status(404).send(page('Session expired', '<p>Please start again in Alraune.</p>'))
      const done = actions.includes(b.action as MockAction) ? mock.complete(s.id, b.action as MockAction) : null
      if (!done) {
        if (s.kind === 'checkout') mock.discard(s.id) // canceling on the payment page uses up the session
        return page('Canceled', '<p>Nothing changed. You can close this window.</p>', true, 'off')
      }
      const r = await app.inject({
        method: 'POST',
        url: '/v1/billing/webhook',
        headers: { 'content-type': 'application/json', [MOCK_SIGNATURE_HEADER]: done.signature },
        payload: done.body,
      })
      if (r.statusCode !== 200) return reply.status(502).send(page('Error', '<p>The webhook was rejected.</p>'))
      const titles: Record<MockAction, string> = {
        pay: 'Payment successful',
        cancel: 'Subscription canceled at period end',
        resume: 'Cancellation undone',
        fail: 'Payment failed (test)',
        settle: 'Payment settled',
      }
      return page(titles[b.action as MockAction], '<p>Done. You can close this window and return to Alraune.</p>', true, 'done')
    })
  })
}
