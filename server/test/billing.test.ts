// Tiers and payment (phase 3): limits only hosted, mock → webhook → tier, idempotency, cancellation, Stripe signature.
// Always runs against SQLite; against Postgres only if ALRAUNE_TEST_PG contains a connection URL. No network calls.
import { certifyDevice, createDeviceKeys, deriveIdentity, deviceBindProof, publicIdentity, type Identity } from '@alraune/protocol'
import { randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { LimitError } from '../src/billing/errors'
import { LimitChecker } from '../src/billing/limits'
import { MOCK_SIGNATURE_HEADER } from '../src/billing/mock-provider'
import { DEFAULT_PLANS, loadBillingConfig, parsePlans } from '../src/billing/plans'
import { mapStripeEvent, signPayload, StripeProvider, verifySignature } from '../src/billing/stripe-provider'
import { loadConfig } from '../src/config'
import { bearer, harness, login, PG_URL, type Harness, type Session } from './helpers'

const MOCK_SECRET = 'test-mock-secret'
const HOSTED = { HOSTED: 'true', BILLING_PROVIDER: 'mock', BILLING_MOCK_SECRET: MOCK_SECRET }
const rid = (n = 16): string => randomBytes(n).toString('base64url')

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness | null = null
  afterEach(async () => {
    await h?.close()
    h = null
  })
  const start = async (env: Record<string, string> = {}): Promise<Harness> => (h = await harness(kind, env))
  const req = (s: Session | null, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h!.app.inject({ method, url, payload, headers: s ? bearer(s) : {} })

  /** Account with identity; device() registers a new device each time via its own session */
  async function account(email: string) {
    const s = await login(h!, email)
    const id = await deriveIdentity(randomBytes(32))
    expect((await req(s, 'PUT', '/v1/me/identity', await publicIdentity(id))).statusCode).toBe(200)
    return { s, id, device: (name?: string) => addDevice(email, id, name) }
  }
  async function addDevice(email: string, id: Identity, name = 'Gerät') {
    const s = await login(h!, email)
    const dk = await createDeviceKeys()
    const cert = await certifyDevice(id, dk.signPublic, name)
    return req(s, 'POST', '/v1/devices', { certificate: JSON.stringify(cert), proof: await deviceBindProof(dk.signSecret, s.token) })
  }
  /** Checkout via the mock up to the click on "Pay" */
  async function buy(s: Session, tier: string, interval = 'month') {
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier, interval })
    expect(r.statusCode).toBe(200)
    const path = new URL(r.json().url).pathname
    expect(path).toMatch(/^\/billing\/mock\/[A-Za-z0-9_-]+$/)
    const pageRes = await h!.app.inject({ method: 'GET', url: path })
    expect(pageRes.statusCode).toBe(200)
    expect(pageRes.headers['content-type']).toMatch(/text\/html/)
    expect(pageRes.body).toContain('Test payment – no money is charged')
    const paid = await h!.app.inject({ method: 'POST', url: path, payload: 'action=pay', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(paid.statusCode).toBe(200)
    expect(paid.body).toContain('Payment successful')
    return path
  }
  const mockWebhook = (event: object, opts: { secret?: string; at?: number } = {}) => {
    const body = JSON.stringify(event)
    const sig = signPayload(opts.secret ?? MOCK_SECRET, body, Math.floor((opts.at ?? h!.clock.t) / 1000))
    return h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: body, headers: { 'content-type': 'application/json', [MOCK_SIGNATURE_HEADER]: sig } })
  }
  const tierOf = async (s: Session): Promise<string> => (await req(s, 'GET', '/v1/billing')).json().tier

  it('self-hosted: no limits, no subscription, no subscription page', async () => {
    await start({ BILLING_PROVIDER: 'mock', BILLING_MOCK_SECRET: MOCK_SECRET })
    const a = await account('self@example.org')
    for (let i = 0; i < 4; i++) expect((await a.device(`G${i}`)).statusCode).toBe(201)
    const b = await req(a.s, 'GET', '/v1/billing')
    expect(b.statusCode).toBe(200)
    expect(b.json()).toEqual({
      hosted: false,
      tier: 'enterprise',
      status: 'none',
      renewsAt: null,
      limits: { devices: null, storageBytes: null, shareMembers: null, links: null, orgs: true, seats: null, fileBytes: null },
      usage: { devices: 4, storageBytes: 0, storageLogBytes: 0, storageFileBytes: 0, links: 0 },
      plans: [],
      provider: 'none',
      interval: null,
      seats: null,
      cancelAtPeriodEnd: false,
      graceUntil: null,
      downgraded: null,
      readOnly: null,
      yearlyDiscountPercent: (2 / 12) * 100,
    })
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'pro', interval: 'month' })).statusCode).toBe(404)
    expect((await req(a.s, 'POST', '/v1/billing/portal')).statusCode).toBe(404)
    expect((await mockWebhook({ id: 'evt_1', type: 'checkout.completed', accountId: a.s.accountId, tier: 'pro', status: 'active' })).statusCode).toBe(404)
    expect((await h!.app.inject({ method: 'GET', url: '/billing/mock/abc' })).statusCode).toBe(404)
    // LimitChecker checks nothing when self-hosted
    const limits = new LimitChecker({ hosted: false, plans: h!.config.billing.plans, store: h!.store })
    await expect(limits.check(a.s.accountId, 'orgs')).resolves.toBeUndefined()
    await expect(limits.check(a.s.accountId, 'links')).resolves.toBeUndefined()
  })

  it('hosted free: third device 402 with plain text, known devices stay', async () => {
    await start(HOSTED)
    const a = await account('free@example.org')
    const b = (await req(a.s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ hosted: true, tier: 'free', status: 'none', provider: 'mock', limits: { devices: 2, orgs: false } })
    expect(b.plans.map((p: { tier: string }) => p.tier)).toEqual(['free', 'pro', 'team', 'enterprise'])
    expect((await a.device('Eins')).statusCode).toBe(201)
    expect((await a.device('Zwei')).statusCode).toBe(201)
    const third = await a.device('Drei')
    expect(third.statusCode).toBe(402)
    expect(third.json()).toEqual({ code: 'limit', error: 'Free allows 2 devices – upgrade under Billing' })
    expect((await req(a.s, 'GET', '/v1/devices')).json()).toHaveLength(2)
    expect((await req(a.s, 'GET', '/v1/billing')).json().usage.devices).toBe(2)
    // Invalid checkouts
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'free' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'gold' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'pro', interval: 'week' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'enterprise' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/portal')).statusCode).toBe(409)
    expect((await req(null, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(401)
  })

  it('checkout mock → webhook → pro → third device works, live notification billing', async () => {
    await start(HOSTED)
    const a = await account('pro@example.org')
    expect((await a.device()).statusCode).toBe(201)
    expect((await a.device()).statusCode).toBe(201)
    expect((await a.device()).statusCode).toBe(402)

    await h!.app.listen({ host: '127.0.0.1', port: 0 })
    const addr = h!.app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/live`)
    const messages: { type: string }[] = []
    const billingMsg = new Promise<void>((resolve) =>
      ws.on('message', (d) => {
        const m = JSON.parse(d.toString())
        messages.push(m)
        if (m.type === 'billing') resolve()
      }),
    )
    await new Promise<void>((r) => ws.on('open', () => r()))
    ws.send(JSON.stringify({ type: 'auth', token: a.s.token }))
    await new Promise<void>((r) => {
      const t = setInterval(() => messages.length > 0 && (clearInterval(t), r()), 10)
    })

    await buy(a.s, 'pro', 'year')
    await billingMsg
    ws.close()
    const b = (await req(a.s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'pro', status: 'active', limits: { devices: null } })
    expect(Date.parse(b.renewsAt) - h!.clock.t).toBe(365 * 24 * 60 * 60_000)
    expect((await a.device('Drei')).statusCode).toBe(201)
    // do not book the same tier twice; a used test page is gone
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(409)
    // no second subscription next to the running one
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'team', interval: 'month' })).statusCode).toBe(409)
    // canceling on the payment page changes nothing
    const other = await account('pro-abort@example.org')
    const r = await req(other.s, 'POST', '/v1/billing/checkout', { tier: 'team', interval: 'month' })
    const path = new URL(r.json().url).pathname
    const cancel = await h!.app.inject({ method: 'POST', url: path, payload: 'action=cancel', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(cancel.body).toContain('Canceled')
    expect(await tierOf(a.s)).toBe('pro')
    expect(await tierOf(other.s)).toBe('free')
    expect((await h!.app.inject({ method: 'GET', url: path })).statusCode).toBe(404)
  })

  it('webhook with wrong, missing or expired signature → 400, nothing changed', async () => {
    await start(HOSTED)
    const a = await account('sig@example.org')
    const evt = { id: 'evt_sig', type: 'checkout.completed', accountId: a.s.accountId, tier: 'pro', status: 'active' }
    const wrong = await mockWebhook(evt, { secret: 'falsch' })
    expect(wrong.statusCode).toBe(400)
    expect(wrong.json()).toEqual({ code: 'invalid', error: 'Webhook signature does not match' })
    expect((await h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: JSON.stringify(evt), headers: { 'content-type': 'application/json' } })).statusCode).toBe(400)
    const old = await mockWebhook(evt, { at: h!.clock.t - 10 * 60_000 })
    expect(old.statusCode).toBe(400)
    expect(old.json().error).toMatch(/expired/)
    // manipulated body with valid signature of the original
    const body = JSON.stringify(evt)
    const sig = signPayload(MOCK_SECRET, body, Math.floor(h!.clock.t / 1000))
    const tampered = await h!.app.inject({
      method: 'POST',
      url: '/v1/billing/webhook',
      payload: body.replace('"pro"', '"team"'),
      headers: { 'content-type': 'application/json', [MOCK_SIGNATURE_HEADER]: sig },
    })
    expect(tampered.statusCode).toBe(400)
    expect(await tierOf(a.s)).toBe('free')
    // the same event ID was not used up by the failed attempts
    expect((await mockWebhook(evt)).json()).toEqual({ received: true, duplicate: false })
    expect(await tierOf(a.s)).toBe('pro')
  })

  it('duplicate event is processed only once', async () => {
    await start(HOSTED)
    const a = await account('dup@example.org')
    const up = { id: 'evt_up', type: 'checkout.completed', accountId: a.s.accountId, tier: 'pro', status: 'active', providerRef: 'sub_1', renewsAt: null }
    const down = { id: 'evt_down', type: 'subscription.canceled', accountId: a.s.accountId, tier: 'pro', status: 'canceled', providerRef: 'sub_1', renewsAt: null }
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: false })
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: true })
    expect((await mockWebhook(down)).json()).toEqual({ received: true, duplicate: false })
    // replaying the old upgrade after the cancellation must not turn anything back
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: true })
    expect(await tierOf(a.s)).toBe('free')
    // event for an unknown account: accepted, but without effect
    expect((await mockWebhook({ ...up, id: 'evt_x', accountId: 'gibt-es-nicht' })).statusCode).toBe(200)
  })

  it('cancellation at period end → free afterwards, existing data stays, only new things are limited', async () => {
    const tiers = JSON.stringify([
      { tier: 'free', name: 'Free', priceMonthly: 0, priceYearly: 0, currency: 'EUR', limits: { devices: 2, storageBytes: 100, shareMembers: 1, links: 3, orgs: false, seats: null } },
      { tier: 'pro', name: 'Pro', priceMonthly: 8, priceYearly: 80, currency: 'EUR', limits: { devices: null, storageBytes: 1000, shareMembers: null, links: 50, orgs: false, seats: null } },
    ])
    await start({ ...HOSTED, TIERS_JSON: tiers })
    const a = await account('cancel@example.org')
    await buy(a.s, 'pro')
    for (let i = 0; i < 3; i++) expect((await a.device(`G${i}`)).statusCode).toBe(201)
    const space = rid()
    const object = rid()
    expect((await req(a.s, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'a1.k' })).statusCode).toBe(201)
    expect((await req(a.s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })).statusCode).toBe(201)
    expect((await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'x'.repeat(300) }] })).statusCode).toBe(200)

    // cancel via the mock's portal
    const portal = await req(a.s, 'POST', '/v1/billing/portal')
    expect(portal.statusCode).toBe(200)
    const path = new URL(portal.json().url).pathname
    expect((await h!.app.inject({ method: 'GET', url: path })).body).toContain('Cancel at period end')
    const done = await h!.app.inject({ method: 'POST', url: path, payload: 'action=cancel', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(done.body).toContain('Subscription canceled at period end')
    // until the period end Pro still applies
    expect((await req(a.s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'pro', status: 'active', cancelAtPeriodEnd: true })
    h!.clock.t += 31 * 24 * 60 * 60_000
    a.s = await login(h!, 'cancel@example.org') // sign-in has expired in the meantime
    const b = (await req(a.s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'free', status: 'canceled', renewsAt: null, usage: { devices: 3, storageBytes: 300 }, downgraded: { from: 'pro', reason: 'period_ended' } })
    expect(b.readOnly).toEqual({ storage: true, message: 'Read-only: 300 bytes used, Free allows 100 bytes – reading and export still work. Free up space or upgrade under Billing' })

    // existing things stay readable
    expect((await req(a.s, 'GET', '/v1/devices')).json()).toHaveLength(3)
    expect((await req(a.s, 'GET', `/v1/objects/${object}/log`)).json().entries).toHaveLength(1)
    // new things are limited: device and storage, with plain text
    expect((await a.device('Vier')).json()).toEqual({ code: 'limit', error: 'Free allows 2 devices – upgrade under Billing' })
    const over = await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'y' }] })
    expect(over.statusCode).toBe(402)
    expect(over.json()).toEqual({ code: 'limit', error: 'Read-only: 300 bytes used, Free allows 100 bytes – reading and export still work. Free up space or upgrade under Billing' })
    // idempotent repetition of an existing entry costs nothing
    expect((await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'x'.repeat(300) }] })).statusCode).toBe(200)

    // limits for the routes of other phases: sharing, organizations, links (counter comes from there)
    const limits = new LimitChecker({ hosted: true, plans: h!.config.billing.plans, store: h!.store, now: () => h!.clock.t })
    await expect(limits.check(a.s.accountId, 'shareMembers', space)).resolves.toBeUndefined()
    const other = await login(h!, 'other@example.org')
    await h!.store.putMember({ spaceId: space, accountId: other.accountId, role: 'editor', sealedKey: 'a1.k', keyVersion: 1 })
    await expect(limits.check(a.s.accountId, 'shareMembers', space)).rejects.toThrow('Free allows sharing with 1 person per space – upgrade under Billing')
    await expect(limits.check(a.s.accountId, 'orgs')).rejects.toBeInstanceOf(LimitError)
    await expect(limits.check(a.s.accountId, 'links')).rejects.toThrow(/No counter/)
    limits.setCounter('links', async () => 3)
    await expect(limits.check(a.s.accountId, 'links')).rejects.toThrow('Free allows 3 links – upgrade under Billing')
    // the owner's storage also applies to writing members
    const o = await login(h!, 'other@example.org')
    expect((await h!.app.inject({ method: 'POST', url: `/v1/objects/${object}/log`, payload: { entries: [{ id: 'e3', body: 'z' }] }, headers: bearer(o) })).statusCode).toBe(402)
  })

  it('out-of-order events: updated after deleted leaves the subscription canceled (S-4)', async () => {
    const secret = 'whsec_test_' + rid(8)
    await start({ HOSTED: 'true', BILLING_PROVIDER: 'stripe', STRIPE_WEBHOOK_SECRET: secret })
    const a = await account('order@example.org')
    const T = 1_800_000_000
    const sub = (id: string, type: string, status: string, created: number) => ({
      id,
      type,
      created,
      data: { object: { id: 'sub_ord', status, current_period_end: T + 30 * 86_400, metadata: { app: 'alraune', accountId: a.s.accountId, tier: 'pro' } } },
    })
    const send = (evt: object) => {
      const body = JSON.stringify(evt)
      const sig = signPayload(secret, body, Math.floor(h!.clock.t / 1000))
      return h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: body, headers: { 'content-type': 'application/json', 'stripe-signature': sig } })
    }
    expect((await send(sub('evt_o1', 'customer.subscription.created', 'active', T))).statusCode).toBe(200)
    expect(await tierOf(a.s)).toBe('pro')
    // deleted (created later) arrives before updated (created earlier)
    expect((await send(sub('evt_o3', 'customer.subscription.deleted', 'canceled', T + 20))).statusCode).toBe(200)
    expect((await send(sub('evt_o2', 'customer.subscription.updated', 'active', T + 10))).json()).toEqual({ received: true, duplicate: false })
    expect((await req(a.s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'free', status: 'canceled' })
    // same second: a canceled subscription does not come back to life
    expect((await send(sub('evt_o4', 'customer.subscription.updated', 'active', T + 20))).statusCode).toBe(200)
    expect((await req(a.s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'free', status: 'canceled' })
    const row = await h!.store.billing.getSubscription(a.s.accountId)
    expect(row).toMatchObject({ status: 'canceled', provider_ref: 'sub_ord' })
    expect(Number(row!.event_at)).toBe((T + 20) * 1000)
    // a newer event (e.g. new subscription after another checkout) is applied again
    expect((await send({ ...sub('evt_o5', 'customer.subscription.created', 'active', T + 30), data: { object: { id: 'sub_neu', status: 'active', metadata: { app: 'alraune', accountId: a.s.accountId, tier: 'team' } } } })).statusCode).toBe(200)
    expect(await tierOf(a.s)).toBe('team')
  })

  it('Stripe scaffold: webhook with Stripe signature sets the tier, checkout without key 503', async () => {
    const secret = 'whsec_test_' + rid(8)
    await start({ HOSTED: 'true', BILLING_PROVIDER: 'stripe', STRIPE_WEBHOOK_SECRET: secret })
    const a = await account('stripe@example.org')
    expect((await req(a.s, 'GET', '/v1/billing')).json().provider).toBe('stripe')
    const co = await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'pro', interval: 'month' })
    expect(co.statusCode).toBe(503)
    expect(co.json().error).toMatch(/not configured/)
    const evt = {
      id: 'evt_stripe_1',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_123', status: 'active', current_period_end: 1_800_000_000, metadata: { app: 'alraune', accountId: a.s.accountId, tier: 'team' } } },
    }
    const body = JSON.stringify(evt)
    const send = (sig: string) => h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: body, headers: { 'content-type': 'application/json', 'stripe-signature': sig } })
    expect((await send(signPayload('whsec_falsch', body, Math.floor(h!.clock.t / 1000)))).statusCode).toBe(400)
    expect((await send(signPayload(secret, body, Math.floor(h!.clock.t / 1000)))).json()).toEqual({ received: true, duplicate: false })
    const b = (await req(a.s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'team', status: 'active', renewsAt: new Date(1_800_000_000_000).toISOString(), limits: { orgs: true, seats: 10 } })
    // unknown event types are accepted and skipped
    const other = JSON.stringify({ id: 'evt_2', type: 'invoice.paid', data: { object: {} } })
    const r = await h!.app.inject({
      method: 'POST',
      url: '/v1/billing/webhook',
      payload: other,
      headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(secret, other, Math.floor(h!.clock.t / 1000)) },
    })
    expect(r.json()).toEqual({ received: true, ignored: true })
  })
}

describe('Tiers and payment (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Tiers and payment (Postgres)', () => suite('postgres'))

describe('Stripe signature verification (test vector)', () => {
  const secret = 'whsec_vektor'
  const body = Buffer.from('{"id":"evt_v","type":"invoice.paid"}')
  const t = 1_766_052_000 // 2025-12-18T10:00:00Z
  const header = signPayload(secret, body, t)

  it('creates the Stripe scheme t=…,v1=<hex>', () => {
    expect(header).toMatch(/^t=1766052000,v1=[0-9a-f]{64}$/)
  })
  it('valid within the tolerance, also with several v1 values', () => {
    expect(() => verifySignature(secret, body, header, t * 1000)).not.toThrow()
    expect(() => verifySignature(secret, body, header, (t + 299) * 1000)).not.toThrow()
    const v1 = header.split('v1=')[1]
    expect(() => verifySignature(secret, body, `t=${t},v1=${'0'.repeat(64)},v1=${v1}`, t * 1000)).not.toThrow()
  })
  it('expired outside the tolerance (300 s)', () => {
    expect(() => verifySignature(secret, body, header, (t + 301) * 1000)).toThrow(/expired/)
    expect(() => verifySignature(secret, body, header, (t - 301) * 1000)).toThrow(/expired/)
  })
  it('wrong with a different secret, different body, different timestamp or broken header', () => {
    expect(() => verifySignature('whsec_anders', body, header, t * 1000)).toThrow(/does not match/)
    expect(() => verifySignature(secret, Buffer.from('{"id":"evt_w"}'), header, t * 1000)).toThrow(/does not match/)
    expect(() => verifySignature(secret, body, header.replace(`t=${t}`, `t=${t + 1}`), t * 1000)).toThrow(/does not match/)
    expect(() => verifySignature(secret, body, 'v1=abc', t * 1000)).toThrow(/invalid format/)
    expect(() => verifySignature(secret, body, null, t * 1000)).toThrow(/missing/)
  })
  it('StripeProvider: rejected without webhook secret; events are mapped', async () => {
    const so = { plans: DEFAULT_PLANS, automaticTax: false, proration: 'always_invoice' as const }
    await expect(new StripeProvider({ secretKey: null, webhookSecret: null, ...so }, () => t * 1000).parseWebhook(body, { 'stripe-signature': header })).rejects.toThrow(
      /not configured/,
    )
    await expect(new StripeProvider({ secretKey: null, webhookSecret: secret, ...so }, () => t * 1000).parseWebhook(body, { 'stripe-signature': header })).resolves.toBeNull()
    expect(
      mapStripeEvent({ id: 'e1', type: 'checkout.session.completed', data: { object: { client_reference_id: 'acc', subscription: 'sub_1', metadata: { app: 'alraune', tier: 'pro' } } } }),
    ).toEqual({
      id: 'e1',
      type: 'checkout.completed',
      accountId: 'acc',
      tier: 'pro',
      status: 'active',
      providerRef: 'sub_1',
      customerRef: null,
      renewsAt: null,
      createdAt: null,
      interval: null,
      seats: null,
      cancelAtPeriodEnd: false,
    })
    expect(mapStripeEvent({ id: 'e2', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled', metadata: { app: 'alraune', accountId: 'acc', tier: 'pro' } } } }))
      .toMatchObject({ type: 'subscription.canceled', status: 'canceled' })
  })
})

describe('Configuration of the tiers', () => {
  it('default for development', () => {
    const c = loadConfig({})
    expect(c.billing.provider).toBe('mock')
    expect(c.billing.plans).toEqual(DEFAULT_PLANS)
    const free = c.billing.plans.find((p) => p.tier === 'free')!
    expect(free.limits).toEqual({ devices: 2, storageBytes: 1024 ** 3, shareMembers: 3, links: 3, orgs: false, seats: null, fileBytes: 100 * 1024 ** 2 })
    expect(c.billing.plans.find((p) => p.tier === 'team')).toMatchObject({ perSeat: true, limits: { orgs: true, seats: 10 } })
  })
  it('production: no provider without configuration, mock only with escape hatch', () => {
    expect(loadBillingConfig({}, { production: true }).provider).toBe('none')
    expect(() => loadBillingConfig({ BILLING_PROVIDER: 'mock' }, { production: true })).toThrow(/blocked/)
    expect(loadBillingConfig({ BILLING_PROVIDER: 'mock', BILLING_MOCK_UNSAFE: 'true' }, { production: true }).provider).toBe('mock')
    expect(() => loadBillingConfig({ BILLING_PROVIDER: 'paypal' }, { production: false })).toThrow(/BILLING_PROVIDER/)
  })
  it('production with hosted subscription: PUBLIC_URL is mandatory', () => {
    const base = { NODE_ENV: 'production', HOSTED: 'true', MAIL_MODE: 'off', BILLING_PROVIDER: 'stripe' }
    expect(() => loadConfig(base)).toThrow(/PUBLIC_URL/)
    expect(loadConfig({ ...base, PUBLIC_URL: 'https://sync.example.org/' }).billing.publicUrl).toBe('https://sync.example.org')
    // without provider or self-hosted it stays optional
    expect(() => loadConfig({ ...base, BILLING_PROVIDER: 'none' })).not.toThrow()
    expect(() => loadConfig({ NODE_ENV: 'production', MAIL_MODE: 'off', BILLING_PROVIDER: 'stripe' })).not.toThrow()
  })
  it('TIERS_JSON is checked', () => {
    expect(() => parsePlans('kein json')).toThrow(/not valid JSON/)
    expect(() => parsePlans('[]')).toThrow(/non-empty/)
    expect(() => parsePlans('[{"tier":"pro","limits":{"orgs":false,"devices":null,"storageBytes":null,"shareMembers":null,"links":null,"seats":null}}]')).toThrow(/free/)
    expect(() => parsePlans('[{"tier":"free","limits":{"orgs":false,"devices":-1}}]')).toThrow(/devices/)
    expect(() => parsePlans('[{"tier":"free","limits":{"devices":1}}]')).toThrow(/orgs/)
    const p = parsePlans('[{"tier":"free","name":"Gratis","limits":{"orgs":false,"devices":1,"storageBytes":10,"shareMembers":0,"links":0,"seats":null}}]')
    expect(p[0]).toMatchObject({ tier: 'free', name: 'Gratis', currency: 'EUR', priceMonthly: null, limits: { devices: 1 } })
  })
})
