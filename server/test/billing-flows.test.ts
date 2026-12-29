// Billing in full: grace period, downgrade read-only, prorated seats, cancellation at period end, invoices,
// replay safety – against the mock (SQLite always, Postgres with ALRAUNE_TEST_PG) and the Stripe integration
// against a local replica (test/fake-stripe.ts). No network except 127.0.0.1.
import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MOCK_SIGNATURE_HEADER, prorationCents } from '../src/billing/mock-provider'
import { loadBillingConfig, parsePlans, yearlyPrice } from '../src/billing/plans'
import { encodeForm } from '../src/billing/stripe-api'
import { signPayload, verifySignature } from '../src/billing/stripe-provider'
import { FakeStripe } from './fake-stripe'
import { bearer, harness, login, PG_URL, type Harness, type Session } from './helpers'

const MOCK_SECRET = 'test-mock-secret'
const HOSTED = { HOSTED: 'true', BILLING_PROVIDER: 'mock', BILLING_MOCK_SECRET: MOCK_SECRET }
const DAY = 24 * 60 * 60_000
const rid = (n = 16): string => randomBytes(n).toString('base64url')
const form = { 'content-type': 'application/x-www-form-urlencoded' }

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness | null = null
  afterEach(async () => {
    await h?.close()
    h = null
  })
  const start = async (env: Record<string, string> = {}): Promise<Harness> => (h = await harness(kind, env))
  const req = (s: Session, method: 'GET' | 'POST', url: string, payload?: object) => h!.app.inject({ method, url, payload, headers: bearer(s) })
  const billing = async (s: Session) => (await req(s, 'GET', '/v1/billing')).json()
  const mockWebhook = (event: object, opts: { secret?: string; at?: number; body?: string } = {}) => {
    const body = JSON.stringify(event)
    const sig = signPayload(opts.secret ?? MOCK_SECRET, body, Math.floor((opts.at ?? h!.clock.t) / 1000))
    return h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: opts.body ?? body, headers: { 'content-type': 'application/json', [MOCK_SIGNATURE_HEADER]: sig } })
  }
  async function buy(s: Session, tier: string, extra: object = {}) {
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier, interval: 'month', ...extra })
    expect(r.statusCode).toBe(200)
    const path = new URL(r.json().url).pathname
    expect((await h!.app.inject({ method: 'POST', url: path, payload: 'action=pay', headers: form })).body).toContain('Payment successful')
  }
  async function portal(s: Session, action: string) {
    const r = await req(s, 'POST', '/v1/billing/portal')
    expect(r.statusCode).toBe(200)
    const path = new URL(r.json().url).pathname
    return h!.app.inject({ method: 'POST', url: path, payload: `action=${action}`, headers: form })
  }
  /** Sessions expire after a while – sign in again after time jumps */
  const relogin = (email: string) => login(h!, email)

  it('webhook signature: forged, expired, manipulated → 400 and no event used up', async () => {
    await start(HOSTED)
    const s = await login(h!, 'sig@example.org')
    const evt = { id: 'evt_s1', type: 'checkout.completed', accountId: s.accountId, tier: 'pro', status: 'active', providerRef: 'sub_s', renewsAt: null }
    expect((await mockWebhook(evt, { secret: 'gefälscht' })).json().error).toBe('Webhook signature does not match')
    expect((await mockWebhook(evt, { at: h!.clock.t - 301_000 })).json().error).toMatch(/expired/)
    expect((await mockWebhook(evt, { at: h!.clock.t + 301_000 })).json().error).toMatch(/expired/)
    expect((await mockWebhook(evt, { body: JSON.stringify({ ...evt, tier: 'team' }) })).statusCode).toBe(400)
    // without header
    expect((await h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: JSON.stringify(evt), headers: { 'content-type': 'application/json' } })).statusCode).toBe(400)
    expect((await billing(s)).tier).toBe('free')
    // just within the tolerance: accepted, and the ID was not used up by the failed attempts
    expect((await mockWebhook(evt, { at: h!.clock.t - 299_000 })).json()).toEqual({ received: true, duplicate: false })
    expect((await billing(s)).tier).toBe('pro')
  })

  it('duplicate events: applied only once, the invoice also only once', async () => {
    await start(HOSTED)
    const s = await login(h!, 'dup2@example.org')
    const inv = { id: 'in_1', number: 'N-1', status: 'paid', amountCents: 600, taxCents: null, currency: 'EUR', periodStart: null, periodEnd: null, url: null, createdAt: h!.clock.t }
    const up = { id: 'evt_d1', type: 'checkout.completed', accountId: s.accountId, tier: 'pro', status: 'active', providerRef: 'sub_d', renewsAt: h!.clock.t + 30 * DAY, invoice: inv }
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: false })
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: true })
    const fail = { id: 'evt_d2', type: 'payment.failed', providerRef: 'sub_d', createdAt: h!.clock.t + 1 }
    expect((await mockWebhook(fail)).json()).toEqual({ received: true, duplicate: false })
    const graceUntil = (await billing(s)).graceUntil
    // the same failure event again (e.g. redelivery) does not extend the grace period
    h!.clock.t += DAY
    expect((await mockWebhook(fail)).json()).toEqual({ received: true, duplicate: true })
    const s2 = await relogin('dup2@example.org')
    expect((await billing(s2)).graceUntil).toBe(graceUntil)
    expect((await req(s2, 'GET', '/v1/billing/invoices')).json()).toHaveLength(1)
  })

  it('grace period: failed payment keeps the tier until expiry, then free; settling restores it', async () => {
    await start({ ...HOSTED, BILLING_GRACE_DAYS: '7' })
    const email = 'grace@example.org'
    let s = await login(h!, email)
    await buy(s, 'pro')
    h!.clock.t += 1000
    expect((await portal(s, 'fail')).body).toContain('Payment failed')
    let b = await billing(s)
    expect(b).toMatchObject({ tier: 'pro', status: 'past_due', downgraded: null })
    expect(Date.parse(b.graceUntil) - h!.clock.t).toBe(7 * DAY)
    // another failure does not extend the grace period
    h!.clock.t += 3 * DAY - 1000
    s = await relogin(email)
    await portal(s, 'fail')
    expect((await billing(s)).graceUntil).toBe(b.graceUntil)
    // shortly before expiry still pro, afterwards free
    h!.clock.t += 4 * DAY + 1000 - 1
    s = await relogin(email)
    expect((await billing(s)).tier).toBe('pro')
    h!.clock.t += 1
    b = await billing(s)
    expect(b).toMatchObject({ tier: 'free', status: 'past_due', downgraded: { from: 'pro', reason: 'grace_expired' }, limits: { devices: 2 } })
    // changing seats/tier does not work, settling via the portal does
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(200) // booking anew is allowed
    expect((await portal(s, 'settle')).body).toContain('Payment settled')
    b = await billing(s)
    expect(b).toMatchObject({ tier: 'pro', status: 'active', graceUntil: null, downgraded: null })
    const invoices = (await req(s, 'GET', '/v1/billing/invoices')).json()
    expect(invoices.map((i: { status: string }) => i.status)).toEqual(['paid', 'failed', 'failed', 'paid'])
  })

  it('downgrade read-only: writing and uploading rejected, reading/export and freeing space (compaction) work', async () => {
    const tiers = JSON.stringify([
      { tier: 'free', name: 'Free', priceMonthly: 0, currency: 'EUR', limits: { devices: 2, storageBytes: 100, shareMembers: 1, links: 3, orgs: false, seats: null } },
      { tier: 'pro', name: 'Pro', priceMonthly: 6, currency: 'EUR', limits: { devices: null, storageBytes: 100_000, shareMembers: null, links: 50, orgs: false, seats: null } },
    ])
    await start({ ...HOSTED, TIERS_JSON: tiers, BILLING_GRACE_DAYS: '0' })
    const email = 'ro@example.org'
    let s = await login(h!, email)
    await buy(s, 'pro')
    const space = rid()
    const object = rid()
    expect((await req(s, 'POST', '/v1/spaces', { id: space, kind: 'private', sealedKey: 'a1.k' })).statusCode).toBe(201)
    expect((await req(s, 'POST', `/v1/spaces/${space}/objects`, { id: object, kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })).statusCode).toBe(201)
    expect((await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'x'.repeat(500) }] })).statusCode).toBe(200)
    expect((await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'yjs-1', body: 'u'.repeat(200) }, { id: 'yjs-2', body: 'v'.repeat(200) }] })).statusCode).toBe(200)
    expect((await billing(s)).readOnly).toBeNull()
    // payment fails, grace period 0 days → free immediately
    await portal(s, 'fail')
    h!.clock.t += 1
    s = await relogin(email)
    const b = await billing(s)
    expect(b).toMatchObject({ tier: 'free', downgraded: { reason: 'grace_expired' }, readOnly: { storage: true } })
    expect(b.readOnly.message).toMatch(/^Read-only: 900 bytes used, Free allows 100 bytes/)
    // writing rejected with a clear message
    const w = await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'y' }] })
    expect(w.statusCode).toBe(402)
    expect(w.json()).toEqual({ code: 'limit', error: b.readOnly.message })
    // uploading rejected
    const up = await req(s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 10, parts: 1 })
    expect(up.statusCode).toBe(402)
    expect(up.json().error).toMatch(/^Read-only:/)
    // reading and export (feed) work
    const log = await req(s, 'GET', `/v1/objects/${object}/log`)
    expect(log.statusCode).toBe(200)
    expect(log.json().entries).toHaveLength(3)
    expect((await req(s, 'GET', '/v1/feed')).json().entries).toHaveLength(3)
    // compaction that grows is rejected; compaction that frees space works even above the limit
    const grow = await req(s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-big', body: 'w'.repeat(300) }, remove: ['yjs-1'] })
    expect(grow.statusCode).toBe(402)
    const shrink = await req(s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-snap', body: 'w'.repeat(250) }, remove: ['yjs-1', 'yjs-2'] })
    expect(shrink.statusCode).toBe(200)
    expect((await billing(s)).usage.storageBytes).toBe(750)
    // booking anew lifts the read-only state
    await buy(s, 'pro')
    expect((await billing(s)).readOnly).toBeNull()
    expect((await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'y' }] })).statusCode).toBe(200)
  })

  it('seats: team per seat, change billed prorated, limit follows the booked seats', async () => {
    await start(HOSTED)
    const email = 'team@example.org'
    const s = await login(h!, email)
    // organization with 3 people (directly in the store, keys do not matter here)
    const org = rid()
    expect(await h!.store.createOrg({ id: org, meta: 'm', spaceId: rid(), sealedKey: 'k', accountId: s.accountId, policies: '{}', now: h!.clock.t })).toBe('created')
    for (const m of ['m1@example.org', 'm2@example.org']) {
      const ms = await login(h!, m)
      const inv = rid()
      await h!.store.createInvite({ id: inv, org_id: org, email: m, role: 'member', invited_by: s.accountId, created_at: h!.clock.t, expires_at: h!.clock.t + DAY })
      expect(await h!.store.acceptInvite(inv, ms.accountId, h!.clock.t)).toBe(true)
    }
    // without value: as many seats as occupied; Pro knows no seats
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro', seats: 3 })).statusCode).toBe(400)
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', seats: 0 })).statusCode).toBe(400)
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', seats: 11 })).json().error).toMatch(/at most 10 seats/)
    await buy(s, 'team')
    let b = await billing(s)
    expect(b).toMatchObject({ tier: 'team', seats: 3, interval: 'month', limits: { seats: 3 } })
    expect(b.plans.find((p: { tier: string }) => p.tier === 'team')).toMatchObject({ perSeat: true, priceMonthly: 10 })
    // first invoice: 3 × €10
    expect((await req(s, 'GET', '/v1/billing/invoices')).json()[0]).toMatchObject({ amount: 3000, status: 'paid', currency: 'EUR' })
    // after 10 of 30 days to 5 seats: 2 × €10 × 20/30
    h!.clock.t += 10 * DAY
    const s2 = await relogin(email)
    const r = await req(s2, 'POST', '/v1/billing/seats', { seats: 5 })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toMatchObject({ seats: 5, limits: { seats: 5 } })
    const inv = (await req(s2, 'GET', '/v1/billing/invoices')).json()
    expect(inv).toHaveLength(2)
    expect(inv[0].amount).toBe(prorationCents(10, 2, 20 * DAY, 'month'))
    expect(inv[0].amount).toBe(1333)
    // going below the occupied seats does not work; the same number changes nothing
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 2 })).json().error).toMatch(/3 people/)
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 5 })).statusCode).toBe(200)
    expect((await req(s2, 'GET', '/v1/billing/invoices')).json()).toHaveLength(2)
    // fewer seats: credit (negative)
    h!.clock.t += 1000
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 4 })).json()).toMatchObject({ seats: 4 })
    b = (await req(s2, 'GET', '/v1/billing/invoices')).json()
    expect(b[0].amount).toBe(prorationCents(10, -1, 20 * DAY - 1000, 'month'))
    expect(b[0].amount).toBe(-667)
  })

  it('cancellation at period end, undo, end without completion notice, then the provider\'s notice', async () => {
    await start(HOSTED)
    const email = 'end@example.org'
    let s = await login(h!, email)
    expect((await req(s, 'POST', '/v1/billing/cancel')).statusCode).toBe(409)
    await buy(s, 'pro', { interval: 'year' })
    const renewsAt = (await billing(s)).renewsAt
    let b = (await req(s, 'POST', '/v1/billing/cancel')).json()
    expect(b).toMatchObject({ tier: 'pro', status: 'active', cancelAtPeriodEnd: true, renewsAt })
    b = (await req(s, 'POST', '/v1/billing/resume')).json()
    expect(b).toMatchObject({ tier: 'pro', cancelAtPeriodEnd: false })
    expect((await req(s, 'POST', '/v1/billing/cancel')).json().cancelAtPeriodEnd).toBe(true)
    // canceled, but not yet expired: no second subscription needed, rebooking the same tier rejected
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(409)
    h!.clock.t = Date.parse(renewsAt)
    s = await relogin(email)
    b = await billing(s)
    expect(b).toMatchObject({ tier: 'free', status: 'canceled', downgraded: { from: 'pro', reason: 'period_ended' } })
    expect((await req(s, 'POST', '/v1/billing/resume')).statusCode).toBe(409)
    // the provider's completion notice arrives later
    const row = await h!.store.billing.getSubscription(s.accountId)
    const del = { id: 'evt_end', type: 'subscription.canceled', accountId: s.accountId, tier: 'pro', status: 'canceled', providerRef: row!.provider_ref, renewsAt: null, createdAt: h!.clock.t }
    expect((await mockWebhook(del)).statusCode).toBe(200)
    expect(await billing(s)).toMatchObject({ tier: 'free', status: 'canceled', downgraded: null, cancelAtPeriodEnd: false })
  })
}

describe('Billing – flows (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Billing – flows (Postgres)', () => suite('postgres'))

function stripeSuite(kind: 'sqlite' | 'postgres'): void {
  const WHSEC = 'whsec_test_fake'
  const T0 = Date.parse('2026-12-18T10:00:00Z')
  let h: Harness | null = null
  let fake: FakeStripe
  const PLANS = JSON.stringify([
    { tier: 'free', name: 'Free', priceMonthly: 0, currency: 'EUR', limits: { devices: 2, storageBytes: 1000, shareMembers: 3, links: 3, orgs: false, seats: null } },
    {
      tier: 'pro',
      name: 'Pro',
      priceMonthly: 6,
      currency: 'EUR',
      stripePriceMonthly: 'price_pro_m',
      stripePriceYearly: 'price_pro_y',
      limits: { devices: null, storageBytes: 100_000, shareMembers: null, links: 50, orgs: false, seats: null },
    },
    {
      tier: 'team',
      name: 'Team',
      priceMonthly: 10,
      currency: 'EUR',
      perSeat: true,
      stripePriceMonthly: 'price_team_m',
      limits: { devices: null, storageBytes: 100_000, shareMembers: null, links: 50, orgs: true, seats: 50 },
    },
  ])
  beforeEach(async () => {
    fake = new FakeStripe()
    await fake.start()
  })
  afterEach(async () => {
    await h?.close()
    h = null
    await fake.stop()
  })
  const start = async (env: Record<string, string> = {}) => {
    h = await harness(
      kind,
      { HOSTED: 'true', BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, TIERS_JSON: PLANS, STRIPE_PORTAL_CONFIGURATION: 'bpc_plans', STRIPE_PORTAL_CONFIGURATION_SEATS: 'bpc_seats', ...env },
      { stripeHttp: { apiBase: fake.base } },
    )
    fake.clock = () => Math.floor(h!.clock.t / 1000)
    return h
  }
  const req = (s: Session, method: 'GET' | 'POST', url: string, payload?: object) => h!.app.inject({ method, url, payload, headers: bearer(s) })
  const deliver = async () => {
    for (const e of fake.drain()) {
      const body = JSON.stringify(e)
      const r = await h!.app.inject({
        method: 'POST',
        url: '/v1/billing/webhook',
        payload: body,
        headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(WHSEC, body, Math.floor(h!.clock.t / 1000)) },
      })
      expect(r.statusCode).toBe(200)
    }
  }

  it('checkout with price ID, seats, metadata and Stripe Tax → events → tier, invoice, portal', async () => {
    await start({ STRIPE_AUTOMATIC_TAX: 'true' })
    expect(h!.clock.t).toBe(T0)
    const s = await login(h!, 'stripe-team@example.org')
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', interval: 'month', seats: 4 })
    expect(r.statusCode).toBe(200)
    expect(r.json().url).toMatch(/^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/)
    const call = fake.requests.find((q) => q.path === '/v1/checkout/sessions')!
    expect(call.headers.authorization).toBe('Bearer sk_test_fake')
    expect(call.headers['idempotency-key']).toBeTruthy()
    expect(call.params).toMatchObject({
      mode: 'subscription',
      'line_items[0][price]': 'price_team_m',
      'line_items[0][quantity]': '4',
      client_reference_id: s.accountId,
      customer_email: 'stripe-team@example.org',
      'subscription_data[metadata][app]': 'alraune',
      'subscription_data[metadata][accountId]': s.accountId,
      'subscription_data[metadata][tier]': 'team',
      'automatic_tax[enabled]': 'true',
      billing_address_collection: 'required',
      'tax_id_collection[enabled]': 'true',
    })
    expect(call.params.success_url).toMatch(/\/billing\/return\?status=success$/)
    // yearly is not configured as a price ID for Team → clear message
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', interval: 'year', seats: 4 })).json().error).toMatch(/No Stripe price ID/)

    const sid = new URL(r.json().url).pathname.split('/').pop()!
    const { subscription, customer } = fake.completeCheckout(sid)
    await deliver()
    let b = (await req(s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'team', status: 'active', seats: 4, interval: 'month', cancelAtPeriodEnd: false, provider: 'stripe', limits: { seats: 4 } })
    expect(Date.parse(b.renewsAt)).toBe(T0 + 30 * DAY)
    const row = await h!.store.billing.getSubscription(s.accountId)
    expect(row).toMatchObject({ provider_ref: subscription, provider_customer: customer })
    const inv = (await req(s, 'GET', '/v1/billing/invoices')).json()
    expect(inv).toEqual([
      expect.objectContaining({ status: 'paid', amount: 4000, tax: 760, currency: 'EUR', url: expect.stringMatching(/^https:\/\/invoice\.stripe\.com\//) }),
    ])
    // portal with the Stripe customer
    const p = await req(s, 'POST', '/v1/billing/portal')
    expect(p.json().url).toMatch(/^https:\/\/billing\.stripe\.com\/p\/session\//)
    // several seats: the configuration without a plan switch
    expect(fake.requests.find((q) => q.path === '/v1/billing_portal/sessions')!.params).toMatchObject({ customer, configuration: 'bpc_seats' })

    // change seats: item ID from the subscription, billed prorated immediately
    h!.clock.t += 15 * DAY
    const s2 = await login(h!, 'stripe-team@example.org')
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 6 })).statusCode).toBe(200)
    const upd = fake.requests.filter((q) => q.method === 'POST' && q.path === `/v1/subscriptions/${subscription}`).pop()!
    expect(upd.params).toMatchObject({ 'items[0][quantity]': '6', proration_behavior: 'always_invoice' })
    expect(upd.params['items[0][id]']).toMatch(/^si_/)
    await deliver()
    b = (await req(s2, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ seats: 6, limits: { seats: 6 } })
    expect((await req(s2, 'GET', '/v1/billing/invoices')).json()[0]).toMatchObject({ amount: 1000, status: 'paid' }) // 2 × €10 × 15/30

    // cancellation at period end via the API, the end comes as deleted
    expect((await req(s2, 'POST', '/v1/billing/cancel')).statusCode).toBe(200)
    expect(fake.requests.filter((q) => q.path === `/v1/subscriptions/${subscription}`).pop()!.params).toEqual({ cancel_at_period_end: 'true' })
    await deliver()
    expect((await req(s2, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'team', cancelAtPeriodEnd: true })
    fake.endPeriod(subscription)
    await deliver()
    expect((await req(s2, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'free', status: 'canceled' })
  })

  it('failed renewal: invoice without account metadata is assigned via the subscription, grace period runs', async () => {
    await start({ BILLING_GRACE_DAYS: '3' })
    const s = await login(h!, 'stripe-fail@example.org')
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro', interval: 'year' })
    expect(fake.requests.at(-1)!.params['line_items[0][price]']).toBe('price_pro_y')
    expect(fake.requests.at(-1)!.params['automatic_tax[enabled]']).toBeUndefined()
    const { subscription } = fake.completeCheckout(new URL(r.json().url).pathname.split('/').pop()!)
    await deliver()
    const sub = fake.subscriptions.get(subscription)!
    sub.metadata = {} // invoices then do not carry the account – assignment via provider_ref
    h!.clock.t += 1000
    fake.failRenewal(subscription)
    await deliver()
    const b = (await req(s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'pro', status: 'past_due', interval: 'year' })
    expect(Date.parse(b.graceUntil)).toBe(h!.clock.t + 3 * DAY)
    expect((await req(s, 'GET', '/v1/billing/invoices')).json()[0]).toMatchObject({ status: 'failed' })
  })

  it('canceled at period end and bought anew: the end of the old subscription does not take the new one away', async () => {
    await start()
    const s = await login(h!, 'stripe-switch@example.org')
    const buy = async (body: object) => {
      const r = await req(s, 'POST', '/v1/billing/checkout', body)
      expect(r.statusCode).toBe(200)
      return fake.completeCheckout(new URL(r.json().url).pathname.split('/').pop()!).subscription
    }
    const old = await buy({ tier: 'team', seats: 2 })
    await deliver()
    await req(s, 'POST', '/v1/billing/cancel')
    await deliver()
    h!.clock.t += 1000
    const next = await buy({ tier: 'pro' })
    await deliver()
    h!.clock.t += 60_000
    fake.endPeriod(old)
    await deliver()
    expect((await req(s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'pro', status: 'active' })
    // nor does an open payment of the old one
    h!.clock.t += 60_000
    const late = structuredClone(fake.subscriptions.get(old)!)
    late.status = 'past_due'
    late.cancel_at_period_end = false
    fake.events.push({ id: 'evt_late', type: 'customer.subscription.updated', created: fake.clock(), data: { object: late } })
    await deliver()
    expect((await req(s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'pro', status: 'active' })
    // also when the new one is canceled at period end as well
    const again = await login(h!, 'stripe-switch@example.org')
    await req(again, 'POST', '/v1/billing/cancel')
    await deliver()
    h!.clock.t += 60_000
    fake.endPeriod(old)
    await deliver()
    expect((await req(again, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'pro', cancelAtPeriodEnd: true })
    // the end of the current one still counts
    h!.clock.t += 60_000
    fake.endPeriod(next)
    await deliver()
    expect((await req(s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'free', status: 'canceled' })
  })

  it.each([2, 0])('subscription created dated %i s before checkout completed but delivered after it: the renewal date is taken over', async (seconds) => {
    await start()
    const s = await login(h!, 'stripe-order@example.org')
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', seats: 2 })
    fake.completeCheckout(new URL(r.json().url).pathname.split('/').pop()!)
    const [checkout, created, paid] = fake.drain()
    created.created = (checkout.created as number) - seconds
    ;(created.data as { object: { status: string } }).object.status = 'incomplete'
    fake.events.push(checkout, created, paid)
    await deliver()
    const b = (await req(s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'team', status: 'active', seats: 2, interval: 'month' })
    expect(Date.parse(b.renewsAt)).toBe(T0 + 30 * DAY)
  })

  it('BILLING_CHECKOUT=off: no new subscriptions', async () => {
    await start({ BILLING_CHECKOUT: 'off' })
    const s = await login(h!, 'stripe-off@example.org')
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(503)
    expect(fake.requests).toHaveLength(0)
  })

  it('portal: own configuration, never the default of the shared Stripe account', async () => {
    await start({ STRIPE_PORTAL_CONFIGURATION: '' })
    const s = await login(h!, 'stripe-portal@example.org')
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })
    fake.completeCheckout(new URL(r.json().url).pathname.split('/').pop()!)
    await deliver()
    const p = await req(s, 'POST', '/v1/billing/portal')
    expect(p.statusCode).toBe(503)
    expect(p.json().error).toMatch(/not configured/)
    expect(fake.requests.some((q) => q.path === '/v1/billing_portal/sessions')).toBe(false)
  })

  it('events of other products in the same Stripe account change nothing and are not recorded', async () => {
    await start()
    const s = await login(h!, 'stripe-shared@example.org')
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })
    fake.completeCheckout(new URL(r.json().url).pathname.split('/').pop()!)
    await deliver()
    const before = { sub: await h!.store.billing.getSubscription(s.accountId), invoices: (await req(s, 'GET', '/v1/billing/invoices')).json() }
    const foreignSub = (metadata: object, status = 'active') => ({
      id: 'sub_foreign',
      customer: 'cus_foreign',
      status,
      metadata,
      items: { data: [{ id: 'si_f', quantity: 9, price: { id: 'price_issora_team', recurring: { interval: 'month' } } }] },
    })
    const invoice = (metadata: object) => ({ id: 'in_foreign', status: 'paid', amount_paid: 9900, currency: 'eur', customer: 'cus_foreign', parent: { subscription_details: { subscription: 'sub_foreign', metadata } } })
    // as another product really sends them, and – worst case – with our account ID and a tier name in the metadata
    const meta = [{ workspaceId: 'ws_1' }, { accountId: s.accountId, tier: 'team' }, { app: 'issora', accountId: s.accountId, tier: 'team' }]
    let n = 0
    for (const m of meta)
      for (const [type, object] of [
        ['checkout.session.completed', { id: 'cs_f', client_reference_id: s.accountId, subscription: 'sub_foreign', customer: 'cus_foreign', payment_status: 'paid', metadata: m }],
        ['customer.subscription.created', foreignSub(m)],
        ['customer.subscription.updated', foreignSub(m, 'past_due')],
        ['customer.subscription.deleted', foreignSub(m, 'canceled')],
        ['invoice.paid', invoice(m)],
        ['invoice.payment_failed', { ...invoice(m), status: 'open' }],
      ] as const)
        fake.events.push({ id: `evt_foreign_${n++}`, type, created: fake.clock() + 60, data: { object } })
    const events = fake.drain()
    fake.events.push(...events)
    await deliver()
    expect({ sub: await h!.store.billing.getSubscription(s.accountId), invoices: (await req(s, 'GET', '/v1/billing/invoices')).json() }).toEqual(before)
    // not recorded: the same event ID would otherwise be reported as a duplicate
    for (const e of events) {
      const body = JSON.stringify(e)
      const again = await h!.app.inject({
        method: 'POST',
        url: '/v1/billing/webhook',
        payload: body,
        headers: { 'content-type': 'application/json', 'stripe-signature': signPayload(WHSEC, body, Math.floor(h!.clock.t / 1000)) },
      })
      expect(again.json().duplicate ?? false).toBe(false)
    }
  })

  it('provider errors and a wrong key are reported understandably', async () => {
    await start({ STRIPE_SECRET_KEY: 'rk_test_restricted' })
    const s = await login(h!, 'stripe-err@example.org')
    // the replica rejects keys without sk_test_ → 502 with the provider's message
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })
    expect(r.statusCode).toBe(502)
    expect(r.json().error).toBe('Payment provider reported an error: Invalid API Key provided')
  })
}

describe('Billing – Stripe against local replica (SQLite)', () => stripeSuite('sqlite'))
describe.skipIf(!PG_URL)('Billing – Stripe against local replica (Postgres)', () => stripeSuite('postgres'))

describe('Billing – building blocks', () => {
  it('form encoding like Stripe', () => {
    expect(encodeForm({ a: 1, line_items: [{ price: 'p', quantity: 2 }], meta: { x: 'ä b' }, skip: undefined, no: null, t: true })).toBe(
      'a=1&line_items%5B0%5D%5Bprice%5D=p&line_items%5B0%5D%5Bquantity%5D=2&meta%5Bx%5D=%C3%A4%20b&t=true',
    )
  })
  it('prices: Pro €6, Team €10 per seat, yearly 2 months free; discount configurable', () => {
    const c = loadBillingConfig({}, { production: false })
    expect(c.plans.find((p) => p.tier === 'pro')).toMatchObject({ priceMonthly: 6, priceYearly: 60, perSeat: false })
    expect(c.plans.find((p) => p.tier === 'team')).toMatchObject({ priceMonthly: 10, priceYearly: 100, perSeat: true })
    expect(c.graceDays).toBe(7)
    expect(c.proration).toBe('always_invoice')
    const c2 = loadBillingConfig({ BILLING_YEARLY_DISCOUNT_PERCENT: '20' }, { production: false })
    expect(c2.plans.find((p) => p.tier === 'pro')!.priceYearly).toBe(57.6)
    expect(yearlyPrice(10, 0)).toBe(120)
    // explicit yearly price stays, null = on request
    const p = parsePlans('[{"tier":"free","limits":{"orgs":false,"devices":1,"storageBytes":1,"shareMembers":0,"links":0,"seats":null}},{"tier":"pro","priceMonthly":5,"priceYearly":null,"limits":{"orgs":false,"devices":null,"storageBytes":null,"shareMembers":null,"links":null,"seats":null}}]', 10)
    expect(p[1].priceYearly).toBeNull()
    expect(() => loadBillingConfig({ BILLING_YEARLY_DISCOUNT_PERCENT: '100' }, { production: false })).toThrow(/DISCOUNT/)
    expect(() => loadBillingConfig({ BILLING_GRACE_DAYS: '1.5' }, { production: false })).toThrow(/GRACE/)
    expect(() => loadBillingConfig({ BILLING_PRORATION: 'later' }, { production: false })).toThrow(/PRORATION/)
  })
  it('tiers from file (TIERS_FILE), live keys only with STRIPE_LIVE', () => {
    const file = '[{"tier":"free","name":"Datei","limits":{"orgs":false,"devices":1,"storageBytes":1,"shareMembers":0,"links":0,"seats":null}}]'
    const c = loadBillingConfig({ TIERS_FILE: '/etc/alraune/tiers.json' }, { production: false, readFile: (p) => (p === '/etc/alraune/tiers.json' ? file : '') })
    expect(c.plans[0].name).toBe('Datei')
    expect(() => loadBillingConfig({ TIERS_FILE: '/fehlt' }, { production: false, readFile: () => { throw new Error('ENOENT') } })).toThrow(/TIERS_FILE/)
    expect(() => loadBillingConfig({ BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_x' }, { production: false })).toThrow(/not a test key/)
    expect(loadBillingConfig({ BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_LIVE: 'true' }, { production: false }).stripeSecretKey).toBe('sk_live_x')
    expect(loadBillingConfig({ STRIPE_AUTOMATIC_TAX: 'true' }, { production: false }).stripeAutomaticTax).toBe(true)
  })
  it('signature: tolerance limit exactly 300 s', () => {
    const body = Buffer.from('{}')
    const sig = signPayload('k', body, 1000)
    expect(() => verifySignature('k', body, sig, 1300 * 1000)).not.toThrow()
    expect(() => verifySignature('k', body, sig, 1301 * 1000)).toThrow(/expired/)
  })
})
