// Stufen und Bezahlen (Phase 3), Vertrag in packages/protocol/src/wire-share.ts (BillingWire).
// Selbst gehostet (HOSTED=false) gibt es kein Abo: GET /v1/billing meldet 'enterprise' ohne Grenzen, alles andere 404.
import type { BillingWire, Tier } from '@alraune/protocol'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { LimitChecker } from '../billing/limits'
import { MOCK_SIGNATURE_HEADER, MockProvider } from '../billing/mock-provider'
import { planFor, type BillingConfig, type BillingInterval, type Plan } from '../billing/plans'
import type { BillingProvider } from '../billing/provider'
import { StripeProvider } from '../billing/stripe-provider'
import type { Config } from '../config'
import { HttpError } from '../http'
import type { LiveHub } from '../live'
import type { Store } from '../store/types'

export interface BillingRouteDeps {
  config: Config
  store: Store
  limits: LimitChecker
  hub: LiveHub
  now: () => number
  /** preHandler aus app.ts: setzt req.ctx oder wirft 401 */
  requireAuth: (req: FastifyRequest) => Promise<void>
}

/** Anbieter nur beim gehosteten Dienst; selbst gehostet gibt es keine Abo-Seite */
export function createProvider(hosted: boolean, billing: BillingConfig, now: () => number): BillingProvider | null {
  if (!hosted || billing.provider === 'none') return null
  if (billing.provider === 'mock') return new MockProvider(billing.mockSecret, now)
  return new StripeProvider({ secretKey: billing.stripeSecretKey, webhookSecret: billing.stripeWebhookSecret }, now)
}

const planWire = (p: Plan): BillingWire['plans'][number] => ({
  tier: p.tier,
  name: p.name,
  priceMonthly: p.priceMonthly,
  priceYearly: p.priceYearly,
  currency: p.currency,
  limits: { ...p.limits },
})

const noBilling = (): HttpError => new HttpError(404, 'not_found', 'Dieser Server bietet kein Abo an')
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function page(title: string, body: string): string {
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#1d1d1f}
.hint{background:#fff4d6;border:1px solid #e8c766;border-radius:8px;padding:.6rem .8rem;margin:1rem 0}
button{font:inherit;padding:.5rem 1rem;border-radius:6px;border:1px solid #888;background:#fff;cursor:pointer;margin-right:.5rem}
button.primary{background:#1d1d1f;color:#fff;border-color:#1d1d1f}
</style></head><body><h1>${esc(title)}</h1><p class="hint">Testzahlung – es fließt kein Geld.</p>${body}</body></html>`
}

export async function registerBillingRoutes(app: FastifyInstance, deps: BillingRouteDeps): Promise<void> {
  const { config, store, limits, hub, now, requireAuth } = deps
  const provider = createProvider(config.hosted, config.billing, now)
  const plans = config.billing.plans
  const accountOf = (req: FastifyRequest): string => {
    if (!req.ctx) throw new HttpError(401, 'auth', 'Nicht angemeldet')
    return req.ctx.accountId
  }
  // Host-Kopf nur in Entwicklung/selbst gehostet; in Produktion erzwingt loadConfig PUBLIC_URL
  const baseUrl = (req: FastifyRequest): string => config.billing.publicUrl ?? `${req.protocol}://${req.host}`

  app.get('/v1/billing', { preHandler: requireAuth }, async (req) => {
    const accountId = accountOf(req)
    const eff = await limits.effective(accountId)
    return {
      hosted: config.hosted,
      tier: eff.tier,
      status: eff.status,
      renewsAt: eff.renewsAt === null ? null : new Date(eff.renewsAt).toISOString(),
      limits: { ...eff.plan.limits },
      usage: await limits.usage(accountId),
      plans: config.hosted ? plans.map(planWire) : [],
      provider: provider?.name ?? 'none',
    } satisfies BillingWire
  })

  app.post('/v1/billing/checkout', { preHandler: requireAuth }, async (req) => {
    if (!provider) throw noBilling()
    const accountId = accountOf(req)
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
    const plan = typeof b.tier === 'string' ? planFor(plans, b.tier as Tier) : null
    if (!plan || plan.tier === 'free') throw new HttpError(400, 'invalid', 'Ungültige Stufe')
    const interval = b.interval === undefined ? 'month' : b.interval
    if (interval !== 'month' && interval !== 'year') throw new HttpError(400, 'invalid', 'Ungültiger Zeitraum (month oder year)')
    if ((interval === 'month' ? plan.priceMonthly : plan.priceYearly) === null)
      throw new HttpError(400, 'invalid', `${plan.name} gibt es nur auf Anfrage`)
    const eff = await limits.effective(accountId)
    if (eff.tier === plan.tier) throw new HttpError(409, 'conflict', `${plan.name} ist schon gebucht`)
    const account = await store.getAccount(accountId)
    if (!account) throw new HttpError(401, 'auth', 'Nicht angemeldet')
    return provider.createCheckout({ accountId, email: account.email, tier: plan.tier, interval: interval as BillingInterval, baseUrl: baseUrl(req) })
  })

  app.post('/v1/billing/portal', { preHandler: requireAuth }, async (req) => {
    if (!provider) throw noBilling()
    const accountId = accountOf(req)
    const eff = await limits.effective(accountId)
    if (eff.status === 'none' || eff.status === 'canceled') throw new HttpError(409, 'conflict', 'Kein laufendes Abo')
    return provider.createPortal({ accountId, providerRef: eff.providerRef, tier: eff.tier, baseUrl: baseUrl(req) })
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
      const r = await store.billing.applyEvent(provider.name, event, now())
      if (r === 'applied') hub.push([event.accountId], { type: 'billing' })
      else if (r === 'unknown_account') req.log.warn({ event: event.id }, 'Webhook für unbekanntes Konto')
      else if (r === 'stale') req.log.info({ event: event.id }, 'Webhook älter als der gespeicherte Stand – verworfen')
      return { received: true, duplicate: r === 'duplicate' }
    })
  })

  if (!(provider instanceof MockProvider)) return
  const mock = provider

  // Testseite der Attrappe: Bezahlen bzw. Kündigen löst einen signierten Webhook aus (im Prozess, ohne Netz)
  await app.register(async (sub) => {
    sub.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) =>
      done(null, Object.fromEntries(new URLSearchParams(body as string))),
    )
    sub.get<{ Params: { id: string } }>('/billing/mock/:id', async (req, reply) => {
      const s = mock.session(req.params.id)
      reply.type('text/html; charset=utf-8').header('cache-control', 'no-store')
      if (!s) return reply.status(404).send(page('Sitzung abgelaufen', '<p>Bitte in Alraune neu starten.</p>'))
      const plan = planFor(plans, s.tier)
      const name = plan?.name ?? s.tier
      const action = `/billing/mock/${encodeURIComponent(s.id)}`
      if (s.kind === 'checkout') {
        const price = plan ? (s.interval === 'year' ? plan.priceYearly : plan.priceMonthly) : null
        const priceText = price === null ? '' : ` – ${price} ${plan!.currency} je ${s.interval === 'year' ? 'Jahr' : 'Monat'}${plan!.perSeat ? ' und Person' : ''}`
        return page(
          `${name} buchen`,
          `<p>Stufe <b>${esc(name)}</b>${esc(priceText)}</p><form method="post" action="${action}">
<button class="primary" name="action" value="pay">Bezahlen</button><button name="action" value="cancel">Abbrechen</button></form>`,
        )
      }
      return page(
        'Abo verwalten',
        `<p>Gebucht: <b>${esc(name)}</b></p><form method="post" action="${action}">
<button class="primary" name="action" value="cancel">Abo kündigen</button></form>`,
      )
    })
    sub.post<{ Params: { id: string } }>('/billing/mock/:id', async (req, reply) => {
      const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
      const action = b.action === 'pay' ? 'pay' : 'cancel'
      reply.type('text/html; charset=utf-8').header('cache-control', 'no-store')
      const s = mock.session(req.params.id)
      if (!s) return reply.status(404).send(page('Sitzung abgelaufen', '<p>Bitte in Alraune neu starten.</p>'))
      const done = mock.complete(s.id, action)
      if (!done) return page('Abgebrochen', '<p>Nichts geändert. Du kannst das Fenster schließen.</p>')
      const r = await app.inject({
        method: 'POST',
        url: '/v1/billing/webhook',
        headers: { 'content-type': 'application/json', [MOCK_SIGNATURE_HEADER]: done.signature },
        payload: done.body,
      })
      if (r.statusCode !== 200) return reply.status(502).send(page('Fehler', '<p>Der Webhook wurde abgelehnt.</p>'))
      return page(
        done.event.type === 'subscription.canceled' ? 'Abo gekündigt' : 'Zahlung erfolgreich',
        '<p>Fertig. Du kannst das Fenster schließen und zu Alraune zurückkehren.</p>',
      )
    })
  })
}
