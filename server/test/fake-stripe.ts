// Local replica of the Stripe endpoints used (only 127.0.0.1, no network to Stripe). Replicates Checkout Session,
// customer portal, read/change subscription (seats with proration_behavior, cancel_at_period_end) and creates
// webhook events in Stripe format for it, which the test sends signed to /v1/billing/webhook.
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'

type Obj = Record<string, unknown>
const id = (p: string): string => `${p}_${randomBytes(8).toString('hex')}`

export interface FakeRequest {
  method: string
  path: string
  params: Record<string, string>
  headers: IncomingMessage['headers']
}

export class FakeStripe {
  readonly requests: FakeRequest[] = []
  /** created events in order; the test delivers them */
  readonly events: Obj[] = []
  readonly sessions = new Map<string, Record<string, string>>()
  readonly subscriptions = new Map<string, Obj>()
  private server: Server | null = null
  /** Clock in seconds (Stripe timestamps) */
  clock = () => Math.floor(Date.now() / 1000)
  base = ''

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const params = Object.fromEntries(new URLSearchParams(req.method === 'GET' ? url.search : body))
        this.requests.push({ method: req.method ?? '', path: url.pathname, params, headers: req.headers })
        const send = (status: number, data: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' })
          res.end(JSON.stringify(data))
        }
        if (!/^Bearer sk_test_/.test(req.headers.authorization ?? '')) return send(401, { error: { type: 'invalid_request_error', message: 'Invalid API Key provided' } })
        try {
          send(200, this.route(req.method ?? '', url.pathname, params))
        } catch (e) {
          send((e as { status?: number }).status ?? 400, { error: { type: 'invalid_request_error', message: (e as Error).message } })
        }
      })
    })
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', r))
    const a = this.server.address()
    this.base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`
    return this.base
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()))
  }

  private route(method: string, path: string, p: Record<string, string>): unknown {
    if (method === 'POST' && path === '/v1/checkout/sessions') {
      if (p.mode !== 'subscription' || !p['line_items[0][price]']) throw Object.assign(new Error('missing line_items'), { status: 400 })
      const sid = id('cs_test')
      this.sessions.set(sid, p)
      return { id: sid, object: 'checkout.session', url: `https://checkout.stripe.com/c/pay/${sid}` }
    }
    if (method === 'POST' && path === '/v1/billing_portal/sessions') {
      if (!p.customer) throw new Error('missing customer')
      return { id: id('bps'), url: `https://billing.stripe.com/p/session/${id('test')}` }
    }
    const m = /^\/v1\/subscriptions\/([^/]+)$/.exec(path)
    if (m) {
      const sub = this.subscriptions.get(decodeURIComponent(m[1]))
      if (!sub) throw Object.assign(new Error('No such subscription'), { status: 404 })
      if (method === 'GET') return sub
      if (method === 'POST') return this.updateSubscription(sub, p)
    }
    throw Object.assign(new Error(`Unrecognized request URL (${method}: ${path})`), { status: 404 })
  }

  private event(type: string, object: Obj): Obj {
    const e = { id: id('evt'), object: 'event', type, created: this.clock(), data: { object: structuredClone(object) } }
    this.events.push(e)
    return e
  }

  private item(sub: Obj): Obj {
    return ((sub.items as Obj).data as Obj[])[0]
  }

  /** Customer completes checkout → checkout.session.completed, customer.subscription.created, invoice.paid */
  completeCheckout(sessionId: string): { subscription: string; customer: string } {
    const p = this.sessions.get(sessionId)
    if (!p) throw new Error('unbekannte Sitzung')
    const now = this.clock()
    const customer = p.customer ?? id('cus')
    const meta = { app: p['subscription_data[metadata][app]'], accountId: p['subscription_data[metadata][accountId]'], tier: p['subscription_data[metadata][tier]'] }
    const interval = p['subscription_data[metadata][interval]'] === 'year' ? 'year' : 'month'
    const end = now + (interval === 'year' ? 365 : 30) * 86_400
    const sub: Obj = {
      id: id('sub'),
      object: 'subscription',
      customer,
      status: 'active',
      cancel_at_period_end: false,
      metadata: meta,
      items: {
        data: [
          {
            id: id('si'),
            quantity: Number(p['line_items[0][quantity]'] ?? 1),
            current_period_start: now,
            current_period_end: end,
            price: { id: p['line_items[0][price]'], recurring: { interval }, unit_amount: 1000 },
          },
        ],
      },
    }
    this.subscriptions.set(sub.id as string, sub)
    this.event('checkout.session.completed', {
      id: sessionId,
      object: 'checkout.session',
      client_reference_id: p.client_reference_id,
      customer,
      subscription: sub.id,
      payment_status: 'paid',
      metadata: { app: p['metadata[app]'], accountId: p['metadata[accountId]'], tier: p['metadata[tier]'], interval: p['metadata[interval]'], seats: p['metadata[seats]'] },
    })
    this.event('customer.subscription.created', sub)
    this.invoice(sub, 'paid', 1000 * Number(this.item(sub).quantity))
    return { subscription: sub.id as string, customer }
  }

  private updateSubscription(sub: Obj, p: Record<string, string>): Obj {
    const item = this.item(sub)
    if (p['items[0][quantity]'] !== undefined) {
      if (p['items[0][id]'] !== item.id) throw new Error('unknown subscription item')
      const before = Number(item.quantity)
      item.quantity = Number(p['items[0][quantity]'])
      // prorated: rest of the period × price × difference (simplified as at Stripe)
      const now = this.clock()
      const share = Math.max(0, (Number(item.current_period_end) - now) / (Number(item.current_period_end) - Number(item.current_period_start)))
      const amount = Math.round(1000 * (Number(item.quantity) - before) * share)
      this.event('customer.subscription.updated', sub)
      if (p.proration_behavior === 'always_invoice' && amount !== 0) this.invoice(sub, 'paid', amount)
    }
    if (p.cancel_at_period_end !== undefined) {
      sub.cancel_at_period_end = p.cancel_at_period_end === 'true'
      this.event('customer.subscription.updated', sub)
    }
    return sub
  }

  invoice(sub: Obj, outcome: 'paid' | 'failed', amount: number): Obj {
    const item = this.item(sub)
    const inv = {
      id: id('in'),
      object: 'invoice',
      number: `TEST-${randomBytes(3).toString('hex').toUpperCase()}`,
      customer: sub.customer,
      status: outcome === 'paid' ? 'paid' : 'open',
      amount_paid: outcome === 'paid' ? amount : 0,
      amount_due: amount,
      currency: 'eur',
      total_taxes: [{ amount: Math.round(amount * 0.19) }],
      hosted_invoice_url: `https://invoice.stripe.com/i/${id('test')}`,
      created: this.clock(),
      lines: { data: [{ period: { start: item.current_period_start, end: item.current_period_end } }] },
      // newer API: subscription and metadata under parent.subscription_details
      parent: { subscription_details: { subscription: sub.id, metadata: sub.metadata } },
    }
    this.event(outcome === 'paid' ? 'invoice.paid' : 'invoice.payment_failed', inv)
    return inv
  }

  /** Renewal fails → invoice.payment_failed and subscription past_due */
  failRenewal(subId: string): void {
    const sub = this.subscriptions.get(subId)!
    this.invoice(sub, 'failed', 1000 * Number(this.item(sub).quantity))
    sub.status = 'past_due'
    this.event('customer.subscription.updated', sub)
  }

  /** Period end after cancellation → customer.subscription.deleted */
  endPeriod(subId: string): void {
    const sub = this.subscriptions.get(subId)!
    sub.status = 'canceled'
    this.event('customer.subscription.deleted', sub)
  }

  /** fetch collected events */
  drain(): Obj[] {
    return this.events.splice(0)
  }
}
