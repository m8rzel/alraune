// Stufen und Bezahlen (Phase 3), Vertrag in packages/protocol/src/wire-share.ts (BillingWire, InvoiceWire).
// Selbst gehostet (HOSTED=false) gibt es kein Abo: GET /v1/billing meldet 'enterprise' ohne Grenzen, alles andere 404.
// Zustandsänderungen kommen nur über den Webhook in die Datenbank – auch die, die der Server selbst anstößt.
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
  /** preHandler aus app.ts: setzt req.ctx oder wirft 401 */
  requireAuth: (req: FastifyRequest) => Promise<void>
  /** nur Tests: Stripe-Aufrufe gegen einen lokalen Nachbau */
  stripeHttp?: { fetch?: FetchLike; apiBase?: string }
}

const DAY = 24 * 60 * 60_000
const MAX_SEATS = 1000

/** Anbieter nur beim gehosteten Dienst; selbst gehostet gibt es keine Abo-Seite */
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
  // Host-Kopf nur in Entwicklung/selbst gehostet; in Produktion erzwingt loadConfig PUBLIC_URL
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

  /** laufendes Abo (nicht gekündigt) oder 409 */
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
      // Standard: so viele Plätze, wie die größte eigene Organisation schon belegt
      seats = b.seats === undefined ? Math.max(1, await store.billing.maxOwnedOrgMembers(accountId)) : (b.seats as number)
      if (!Number.isSafeInteger(seats) || seats < 1 || seats > MAX_SEATS) throw new HttpError(400, 'invalid', `Seats must be between 1 and ${MAX_SEATS}`)
      if (plan.limits.seats !== null && seats > plan.limits.seats) throw new HttpError(400, 'invalid', `${plan.name} allows at most ${plan.limits.seats} seats`)
    } else if (b.seats !== undefined && b.seats !== 1) throw new HttpError(400, 'invalid', `${plan.name} is not billed per seat`)
    const eff = await limits.effective(accountId)
    if (eff.tier === plan.tier) throw new HttpError(409, 'conflict', `${plan.name} is already active`)
    // kein zweites Abo neben einem laufenden: beim Anbieter würde sonst doppelt abgebucht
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

  // Rücksprung von der Zahlungsseite (Stripe success_url/cancel_url/return_url)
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

  // Webhook ohne Anmeldung: die Signatur braucht den unveränderten Rohbody, daher eigener Parser in diesem Teilbereich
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
      else if (r === 'unknown_account') req.log.warn({ event: event.id }, 'Webhook for unknown account')
      else if (r === 'stale') req.log.info({ event: event.id }, 'Webhook older than the stored state – discarded')
      return { received: true, duplicate: r === 'duplicate' }
    })
  })

  if (!(provider instanceof MockProvider)) return
  const mock = provider
  // Attrappe stellt ihre Webhooks im Prozess zu – derselbe Weg samt Signaturprüfung wie bei einem echten Anbieter
  mock.setDeliver(async (body, signature) => {
    const r = await app.inject({
      method: 'POST',
      url: '/v1/billing/webhook',
      headers: { 'content-type': 'application/json', [MOCK_SIGNATURE_HEADER]: signature },
      payload: body,
    })
    if (r.statusCode !== 200) throw new HttpError(502, 'conflict', 'The mock webhook was rejected')
  })

  // Testseite der Attrappe: Bezahlen, Kündigen usw. löst einen signierten Webhook aus (im Prozess, ohne Netz)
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
        if (s.kind === 'checkout') mock.discard(s.id) // Abbrechen auf der Zahlungsseite verbraucht die Sitzung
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
