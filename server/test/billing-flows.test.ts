// Bezahlen vollständig: Schonfrist, Herabstufung nur lesend, Plätze anteilig, Kündigung zum Periodenende, Rechnungen,
// Wiederholungssicherheit – gegen die Attrappe (SQLite immer, Postgres mit ALRAUNE_TEST_PG) und die Stripe-Anbindung
// gegen einen lokalen Nachbau (test/fake-stripe.ts). Kein Netz außer 127.0.0.1.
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
    expect((await h!.app.inject({ method: 'POST', url: path, payload: 'action=pay', headers: form })).body).toContain('Zahlung erfolgreich')
  }
  async function portal(s: Session, action: string) {
    const r = await req(s, 'POST', '/v1/billing/portal')
    expect(r.statusCode).toBe(200)
    const path = new URL(r.json().url).pathname
    return h!.app.inject({ method: 'POST', url: path, payload: `action=${action}`, headers: form })
  }
  /** Sitzungen laufen nach einiger Zeit ab – nach Zeitsprüngen neu anmelden */
  const relogin = (email: string) => login(h!, email)

  it('Webhook-Signatur: gefälscht, abgelaufen, manipuliert → 400 und kein Ereignis verbraucht', async () => {
    await start(HOSTED)
    const s = await login(h!, 'sig@example.org')
    const evt = { id: 'evt_s1', type: 'checkout.completed', accountId: s.accountId, tier: 'pro', status: 'active', providerRef: 'sub_s', renewsAt: null }
    expect((await mockWebhook(evt, { secret: 'gefälscht' })).json().error).toBe('Webhook-Signatur stimmt nicht')
    expect((await mockWebhook(evt, { at: h!.clock.t - 301_000 })).json().error).toMatch(/abgelaufen/)
    expect((await mockWebhook(evt, { at: h!.clock.t + 301_000 })).json().error).toMatch(/abgelaufen/)
    expect((await mockWebhook(evt, { body: JSON.stringify({ ...evt, tier: 'team' }) })).statusCode).toBe(400)
    // ohne Kopf
    expect((await h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: JSON.stringify(evt), headers: { 'content-type': 'application/json' } })).statusCode).toBe(400)
    expect((await billing(s)).tier).toBe('free')
    // gerade noch in der Toleranz: angenommen, und die ID war durch die Fehlversuche nicht verbraucht
    expect((await mockWebhook(evt, { at: h!.clock.t - 299_000 })).json()).toEqual({ received: true, duplicate: false })
    expect((await billing(s)).tier).toBe('pro')
  })

  it('doppelte Ereignisse: nur einmal angewandt, auch die Rechnung nur einmal', async () => {
    await start(HOSTED)
    const s = await login(h!, 'dup2@example.org')
    const inv = { id: 'in_1', number: 'N-1', status: 'paid', amountCents: 600, taxCents: null, currency: 'EUR', periodStart: null, periodEnd: null, url: null, createdAt: h!.clock.t }
    const up = { id: 'evt_d1', type: 'checkout.completed', accountId: s.accountId, tier: 'pro', status: 'active', providerRef: 'sub_d', renewsAt: h!.clock.t + 30 * DAY, invoice: inv }
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: false })
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: true })
    const fail = { id: 'evt_d2', type: 'payment.failed', providerRef: 'sub_d', createdAt: h!.clock.t + 1 }
    expect((await mockWebhook(fail)).json()).toEqual({ received: true, duplicate: false })
    const graceUntil = (await billing(s)).graceUntil
    // dasselbe Fehlschlag-Ereignis nochmal (z. B. Neuzustellung) verlängert die Schonfrist nicht
    h!.clock.t += DAY
    expect((await mockWebhook(fail)).json()).toEqual({ received: true, duplicate: true })
    const s2 = await relogin('dup2@example.org')
    expect((await billing(s2)).graceUntil).toBe(graceUntil)
    expect((await req(s2, 'GET', '/v1/billing/invoices')).json()).toHaveLength(1)
  })

  it('Schonfrist: fehlgeschlagene Zahlung behält die Stufe bis zum Ablauf, danach free; Begleichen stellt wieder her', async () => {
    await start({ ...HOSTED, BILLING_GRACE_DAYS: '7' })
    const email = 'grace@example.org'
    let s = await login(h!, email)
    await buy(s, 'pro')
    h!.clock.t += 1000
    expect((await portal(s, 'fail')).body).toContain('Zahlung fehlgeschlagen')
    let b = await billing(s)
    expect(b).toMatchObject({ tier: 'pro', status: 'past_due', downgraded: null })
    expect(Date.parse(b.graceUntil) - h!.clock.t).toBe(7 * DAY)
    // ein weiterer Fehlschlag verlängert die Schonfrist nicht
    h!.clock.t += 3 * DAY - 1000
    s = await relogin(email)
    await portal(s, 'fail')
    expect((await billing(s)).graceUntil).toBe(b.graceUntil)
    // kurz vor Ablauf noch pro, danach free
    h!.clock.t += 4 * DAY + 1000 - 1
    s = await relogin(email)
    expect((await billing(s)).tier).toBe('pro')
    h!.clock.t += 1
    b = await billing(s)
    expect(b).toMatchObject({ tier: 'free', status: 'past_due', downgraded: { from: 'pro', reason: 'grace_expired' }, limits: { devices: 2 } })
    // Plätze/Stufe ändern geht nicht, Begleichen über das Portal schon
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(200) // neu buchen ist erlaubt
    expect((await portal(s, 'settle')).body).toContain('Zahlung beglichen')
    b = await billing(s)
    expect(b).toMatchObject({ tier: 'pro', status: 'active', graceUntil: null, downgraded: null })
    const invoices = (await req(s, 'GET', '/v1/billing/invoices')).json()
    expect(invoices.map((i: { status: string }) => i.status)).toEqual(['paid', 'failed', 'failed', 'paid'])
  })

  it('Herabstufung nur lesend: Schreiben und Hochladen abgelehnt, Lesen/Export und Platz freigeben (Verdichten) gehen', async () => {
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
    // Zahlung scheitert, Schonfrist 0 Tage → sofort free
    await portal(s, 'fail')
    h!.clock.t += 1
    s = await relogin(email)
    const b = await billing(s)
    expect(b).toMatchObject({ tier: 'free', downgraded: { reason: 'grace_expired' }, readOnly: { storage: true } })
    expect(b.readOnly.message).toMatch(/^Nur lesen: 900 Byte belegt, Free erlaubt 100 Byte/)
    // Schreiben abgelehnt mit klarer Meldung
    const w = await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'y' }] })
    expect(w.statusCode).toBe(402)
    expect(w.json()).toEqual({ code: 'limit', error: b.readOnly.message })
    // Hochladen abgelehnt
    const up = await req(s, 'POST', `/v1/objects/${object}/blobs`, { id: rid(), size: 10, parts: 1 })
    expect(up.statusCode).toBe(402)
    expect(up.json().error).toMatch(/^Nur lesen:/)
    // Lesen und Export (Feed) gehen
    const log = await req(s, 'GET', `/v1/objects/${object}/log`)
    expect(log.statusCode).toBe(200)
    expect(log.json().entries).toHaveLength(3)
    expect((await req(s, 'GET', '/v1/feed')).json().entries).toHaveLength(3)
    // Verdichten, das wächst, ist abgelehnt; Verdichten, das Platz freigibt, geht auch über der Grenze
    const grow = await req(s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-big', body: 'w'.repeat(300) }, remove: ['yjs-1'] })
    expect(grow.statusCode).toBe(402)
    const shrink = await req(s, 'POST', `/v1/objects/${object}/compact`, { entry: { id: 'yjs-snap', body: 'w'.repeat(250) }, remove: ['yjs-1', 'yjs-2'] })
    expect(shrink.statusCode).toBe(200)
    expect((await billing(s)).usage.storageBytes).toBe(750)
    // neu buchen hebt das Nur-Lesen auf
    await buy(s, 'pro')
    expect((await billing(s)).readOnly).toBeNull()
    expect((await req(s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'y' }] })).statusCode).toBe(200)
  })

  it('Plätze: Team je Platz, Änderung anteilig berechnet, Grenze folgt den gebuchten Plätzen', async () => {
    await start(HOSTED)
    const email = 'team@example.org'
    const s = await login(h!, email)
    // Organisation mit 3 Personen (direkt im Store, Schlüssel spielen hier keine Rolle)
    const org = rid()
    expect(await h!.store.createOrg({ id: org, meta: 'm', spaceId: rid(), sealedKey: 'k', accountId: s.accountId, policies: '{}', now: h!.clock.t })).toBe('created')
    for (const m of ['m1@example.org', 'm2@example.org']) {
      const ms = await login(h!, m)
      const inv = rid()
      await h!.store.createInvite({ id: inv, org_id: org, email: m, role: 'member', invited_by: s.accountId, created_at: h!.clock.t, expires_at: h!.clock.t + DAY })
      expect(await h!.store.acceptInvite(inv, ms.accountId, h!.clock.t)).toBe(true)
    }
    // ohne Angabe: so viele Plätze wie belegt; Pro kennt keine Plätze
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro', seats: 3 })).statusCode).toBe(400)
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', seats: 0 })).statusCode).toBe(400)
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', seats: 11 })).json().error).toMatch(/höchstens 10 Plätze/)
    await buy(s, 'team')
    let b = await billing(s)
    expect(b).toMatchObject({ tier: 'team', seats: 3, interval: 'month', limits: { seats: 3 } })
    expect(b.plans.find((p: { tier: string }) => p.tier === 'team')).toMatchObject({ perSeat: true, priceMonthly: 10 })
    // erste Rechnung: 3 × 10 €
    expect((await req(s, 'GET', '/v1/billing/invoices')).json()[0]).toMatchObject({ amount: 3000, status: 'paid', currency: 'EUR' })
    // nach 10 von 30 Tagen auf 5 Plätze: 2 × 10 € × 20/30
    h!.clock.t += 10 * DAY
    const s2 = await relogin(email)
    const r = await req(s2, 'POST', '/v1/billing/seats', { seats: 5 })
    expect(r.statusCode).toBe(200)
    expect(r.json()).toMatchObject({ seats: 5, limits: { seats: 5 } })
    const inv = (await req(s2, 'GET', '/v1/billing/invoices')).json()
    expect(inv).toHaveLength(2)
    expect(inv[0].amount).toBe(prorationCents(10, 2, 20 * DAY, 'month'))
    expect(inv[0].amount).toBe(1333)
    // unter die belegten Plätze geht nicht; gleiche Zahl ändert nichts
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 2 })).json().error).toMatch(/3 Personen/)
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 5 })).statusCode).toBe(200)
    expect((await req(s2, 'GET', '/v1/billing/invoices')).json()).toHaveLength(2)
    // weniger Plätze: Gutschrift (negativ)
    h!.clock.t += 1000
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 4 })).json()).toMatchObject({ seats: 4 })
    b = (await req(s2, 'GET', '/v1/billing/invoices')).json()
    expect(b[0].amount).toBe(prorationCents(10, -1, 20 * DAY - 1000, 'month'))
    expect(b[0].amount).toBe(-667)
  })

  it('Kündigung zum Periodenende, zurücknehmen, Ende ohne Abschluss-Meldung, danach Meldung des Anbieters', async () => {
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
    // gekündigt, aber noch nicht abgelaufen: kein zweites Abo nötig, Neubuchung derselben Stufe abgelehnt
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(409)
    h!.clock.t = Date.parse(renewsAt)
    s = await relogin(email)
    b = await billing(s)
    expect(b).toMatchObject({ tier: 'free', status: 'canceled', downgraded: { from: 'pro', reason: 'period_ended' } })
    expect((await req(s, 'POST', '/v1/billing/resume')).statusCode).toBe(409)
    // Abschluss-Meldung des Anbieters kommt später an
    const row = await h!.store.billing.getSubscription(s.accountId)
    const del = { id: 'evt_end', type: 'subscription.canceled', accountId: s.accountId, tier: 'pro', status: 'canceled', providerRef: row!.provider_ref, renewsAt: null, createdAt: h!.clock.t }
    expect((await mockWebhook(del)).statusCode).toBe(200)
    expect(await billing(s)).toMatchObject({ tier: 'free', status: 'canceled', downgraded: null, cancelAtPeriodEnd: false })
  })
}

describe('Bezahlen – Abläufe (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Bezahlen – Abläufe (Postgres)', () => suite('postgres'))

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
      { HOSTED: 'true', BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WHSEC, TIERS_JSON: PLANS, ...env },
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

  it('Checkout mit Preis-ID, Plätzen, Metadaten und Stripe Tax → Ereignisse → Stufe, Rechnung, Portal', async () => {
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
      'subscription_data[metadata][accountId]': s.accountId,
      'subscription_data[metadata][tier]': 'team',
      'automatic_tax[enabled]': 'true',
      billing_address_collection: 'required',
      'tax_id_collection[enabled]': 'true',
    })
    expect(call.params.success_url).toMatch(/\/billing\/return\?status=success$/)
    // jährlich ist für Team nicht als Preis-ID hinterlegt → klare Meldung
    expect((await req(s, 'POST', '/v1/billing/checkout', { tier: 'team', interval: 'year', seats: 4 })).json().error).toMatch(/keine Stripe-Preis-ID/)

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
    // Portal mit dem Stripe-Kunden
    const p = await req(s, 'POST', '/v1/billing/portal')
    expect(p.json().url).toMatch(/^https:\/\/billing\.stripe\.com\/p\/session\//)
    expect(fake.requests.find((q) => q.path === '/v1/billing_portal/sessions')!.params.customer).toBe(customer)

    // Plätze ändern: Posten-ID aus dem Abo, anteilig sofort abgerechnet
    h!.clock.t += 15 * DAY
    const s2 = await login(h!, 'stripe-team@example.org')
    expect((await req(s2, 'POST', '/v1/billing/seats', { seats: 6 })).statusCode).toBe(200)
    const upd = fake.requests.filter((q) => q.method === 'POST' && q.path === `/v1/subscriptions/${subscription}`).pop()!
    expect(upd.params).toMatchObject({ 'items[0][quantity]': '6', proration_behavior: 'always_invoice' })
    expect(upd.params['items[0][id]']).toMatch(/^si_/)
    await deliver()
    b = (await req(s2, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ seats: 6, limits: { seats: 6 } })
    expect((await req(s2, 'GET', '/v1/billing/invoices')).json()[0]).toMatchObject({ amount: 1000, status: 'paid' }) // 2 × 10 € × 15/30

    // Kündigung zum Periodenende über die API, Ende kommt als deleted
    expect((await req(s2, 'POST', '/v1/billing/cancel')).statusCode).toBe(200)
    expect(fake.requests.filter((q) => q.path === `/v1/subscriptions/${subscription}`).pop()!.params).toEqual({ cancel_at_period_end: 'true' })
    await deliver()
    expect((await req(s2, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'team', cancelAtPeriodEnd: true })
    fake.endPeriod(subscription)
    await deliver()
    expect((await req(s2, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'free', status: 'canceled' })
  })

  it('fehlgeschlagene Verlängerung: Rechnung ohne Konto-Metadaten wird über das Abo zugeordnet, Schonfrist läuft', async () => {
    await start({ BILLING_GRACE_DAYS: '3' })
    const s = await login(h!, 'stripe-fail@example.org')
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro', interval: 'year' })
    expect(fake.requests.at(-1)!.params['line_items[0][price]']).toBe('price_pro_y')
    expect(fake.requests.at(-1)!.params['automatic_tax[enabled]']).toBeUndefined()
    const { subscription } = fake.completeCheckout(new URL(r.json().url).pathname.split('/').pop()!)
    await deliver()
    const sub = fake.subscriptions.get(subscription)!
    sub.metadata = {} // Rechnungen tragen das Konto dann nicht – Zuordnung über provider_ref
    h!.clock.t += 1000
    fake.failRenewal(subscription)
    await deliver()
    const b = (await req(s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'pro', status: 'past_due', interval: 'year' })
    expect(Date.parse(b.graceUntil)).toBe(h!.clock.t + 3 * DAY)
    expect((await req(s, 'GET', '/v1/billing/invoices')).json()[0]).toMatchObject({ status: 'failed' })
  })

  it('Fehler des Anbieters und falscher Schlüssel werden verständlich gemeldet', async () => {
    await start({ STRIPE_SECRET_KEY: 'rk_test_restricted' })
    const s = await login(h!, 'stripe-err@example.org')
    // Nachbau lehnt Schlüssel ohne sk_test_ ab → 502 mit Meldung des Anbieters
    const r = await req(s, 'POST', '/v1/billing/checkout', { tier: 'pro' })
    expect(r.statusCode).toBe(502)
    expect(r.json().error).toBe('Zahlungsanbieter meldet einen Fehler: Invalid API Key provided')
  })
}

describe('Bezahlen – Stripe gegen lokalen Nachbau (SQLite)', () => stripeSuite('sqlite'))
describe.skipIf(!PG_URL)('Bezahlen – Stripe gegen lokalen Nachbau (Postgres)', () => stripeSuite('postgres'))

describe('Bezahlen – Bausteine', () => {
  it('Formular-Kodierung wie Stripe', () => {
    expect(encodeForm({ a: 1, line_items: [{ price: 'p', quantity: 2 }], meta: { x: 'ä b' }, skip: undefined, no: null, t: true })).toBe(
      'a=1&line_items%5B0%5D%5Bprice%5D=p&line_items%5B0%5D%5Bquantity%5D=2&meta%5Bx%5D=%C3%A4%20b&t=true',
    )
  })
  it('Preise: Pro 6 €, Team 10 € je Platz, jährlich 2 Monate gratis; Rabatt konfigurierbar', () => {
    const c = loadBillingConfig({}, { production: false })
    expect(c.plans.find((p) => p.tier === 'pro')).toMatchObject({ priceMonthly: 6, priceYearly: 60, perSeat: false })
    expect(c.plans.find((p) => p.tier === 'team')).toMatchObject({ priceMonthly: 10, priceYearly: 100, perSeat: true })
    expect(c.graceDays).toBe(7)
    expect(c.proration).toBe('always_invoice')
    const c2 = loadBillingConfig({ BILLING_YEARLY_DISCOUNT_PERCENT: '20' }, { production: false })
    expect(c2.plans.find((p) => p.tier === 'pro')!.priceYearly).toBe(57.6)
    expect(yearlyPrice(10, 0)).toBe(120)
    // ausdrücklicher Jahrespreis bleibt, null = auf Anfrage
    const p = parsePlans('[{"tier":"free","limits":{"orgs":false,"devices":1,"storageBytes":1,"shareMembers":0,"links":0,"seats":null}},{"tier":"pro","priceMonthly":5,"priceYearly":null,"limits":{"orgs":false,"devices":null,"storageBytes":null,"shareMembers":null,"links":null,"seats":null}}]', 10)
    expect(p[1].priceYearly).toBeNull()
    expect(() => loadBillingConfig({ BILLING_YEARLY_DISCOUNT_PERCENT: '100' }, { production: false })).toThrow(/DISCOUNT/)
    expect(() => loadBillingConfig({ BILLING_GRACE_DAYS: '1.5' }, { production: false })).toThrow(/GRACE/)
    expect(() => loadBillingConfig({ BILLING_PRORATION: 'later' }, { production: false })).toThrow(/PRORATION/)
  })
  it('Stufen aus Datei (TIERS_FILE), Live-Schlüssel nur mit STRIPE_LIVE', () => {
    const file = '[{"tier":"free","name":"Datei","limits":{"orgs":false,"devices":1,"storageBytes":1,"shareMembers":0,"links":0,"seats":null}}]'
    const c = loadBillingConfig({ TIERS_FILE: '/etc/alraune/tiers.json' }, { production: false, readFile: (p) => (p === '/etc/alraune/tiers.json' ? file : '') })
    expect(c.plans[0].name).toBe('Datei')
    expect(() => loadBillingConfig({ TIERS_FILE: '/fehlt' }, { production: false, readFile: () => { throw new Error('ENOENT') } })).toThrow(/TIERS_FILE/)
    expect(() => loadBillingConfig({ BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_x' }, { production: false })).toThrow(/Testschlüssel/)
    expect(loadBillingConfig({ BILLING_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_LIVE: 'true' }, { production: false }).stripeSecretKey).toBe('sk_live_x')
    expect(loadBillingConfig({ STRIPE_AUTOMATIC_TAX: 'true' }, { production: false }).stripeAutomaticTax).toBe(true)
  })
  it('Signatur: Toleranzgrenze genau 300 s', () => {
    const body = Buffer.from('{}')
    const sig = signPayload('k', body, 1000)
    expect(() => verifySignature('k', body, sig, 1300 * 1000)).not.toThrow()
    expect(() => verifySignature('k', body, sig, 1301 * 1000)).toThrow(/abgelaufen/)
  })
})
