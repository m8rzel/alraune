// Opt-in: the whole payment flow against the real Stripe sandbox, with webhooks Stripe really sends ("stripe listen", needs
// the Stripe CLI). Only runs with STRIPE_SANDBOX_KEY (test key; see README "Test mode") plus TIERS_JSON and the two portal
// configurations. Creates one customer of its own and deletes it at the end; nothing else in the account is changed.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { StripeApi, type StripeParams } from '../src/billing/stripe-api'
import { bearer, harness, login, type Harness, type Session } from './helpers'

const KEY = process.env.STRIPE_SANDBOX_KEY ?? ''

describe.skipIf(!/^(sk|rk)_test_/.test(KEY))('Billing – real Stripe sandbox', () => {
  let h: Harness
  let listen: ChildProcess
  let s: Session
  let customer: string | null = null
  const api = new StripeApi(KEY)
  const env = { ...process.env, STRIPE_API_KEY: KEY }
  const req = (method: 'GET' | 'POST', url: string, payload?: object) => h.app.inject({ method, url, payload, headers: bearer(s) })
  const billing = async () => (await req('GET', '/v1/billing')).json()
  const until = async (match: object) => {
    await expect.poll(billing, { timeout: 25_000, interval: 300 }).toMatchObject(match)
  }
  /** Pays the hosted checkout page with a test card – the way "stripe trigger" does it */
  const pay = async (url: string, cents: number) => {
    const session = new URL(url).pathname.split('/').pop()!
    const pm = await api.request<{ id: string }>('POST', '/v1/payment_methods', { type: 'card', card: { token: 'tok_visa' }, billing_details: { name: 'Alraune Test', email: s.email, address: { country: 'DE', postal_code: '10115' } } })
    await api.request('POST', `/v1/payment_pages/${session}/confirm`, { payment_method: pm.id, expected_amount: cents })
    // remember it right away, so that it is deleted even if a later step fails
    customer = (await api.request<{ customer: string }>('GET', `/v1/checkout/sessions/${session}`)).customer
  }

  beforeAll(async () => {
    const secret = execFileSync('stripe', ['listen', '--print-secret'], { env, encoding: 'utf8' }).trim()
    h = await harness(
      'sqlite',
      {
        HOSTED: 'true',
        BILLING_PROVIDER: 'stripe',
        STRIPE_SECRET_KEY: KEY,
        STRIPE_WEBHOOK_SECRET: secret,
        PUBLIC_URL: 'https://cloud.example.org',
        TIERS_JSON: process.env.TIERS_JSON ?? '',
        STRIPE_PORTAL_CONFIGURATION: process.env.STRIPE_PORTAL_CONFIGURATION ?? '',
        STRIPE_PORTAL_CONFIGURATION_SEATS: process.env.STRIPE_PORTAL_CONFIGURATION_SEATS ?? '',
      },
      { now: () => Date.now() },
    )
    await h.app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = h.app.server.address() as AddressInfo
    listen = spawn('stripe', ['listen', '--all-snapshot', '--forward-to', `http://127.0.0.1:${port}/v1/billing/webhook`], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    await new Promise<void>((ok, fail) => {
      listen.stderr!.on('data', (d) => String(d).includes('Ready') && ok())
      listen.on('exit', () => fail(new Error('stripe listen ended')))
    })
    s = await login(h, `alraune-sandbox-${Date.now()}@example.org`)
  }, 40_000)

  afterAll(async () => {
    // deleting the customer also ends its subscriptions
    if (customer) await api.request('DELETE', `/v1/customers/${customer}`)
    listen?.kill()
    await h?.close()
  })

  it('purchase, seats, cancellation, purchase as a returning customer, failed payment', { timeout: 110_000 }, async () => {
    const team = await req('POST', '/v1/billing/checkout', { tier: 'team', interval: 'month', seats: 2 })
    expect(team.json().url).toMatch(/^https:\/\/checkout\.stripe\.com\//)
    await pay(team.json().url, 2000)
    await until({ tier: 'team', status: 'active', seats: 2, interval: 'month', cancelAtPeriodEnd: false })
    const row = (await h.store.billing.getSubscription(s.accountId))!
    expect(row.provider_customer).toBe(customer)
    // from "subscription created", which may arrive after "checkout completed"
    await until({ renewsAt: expect.any(String) })
    await expect.poll(async () => (await req('GET', '/v1/billing/invoices')).json(), { timeout: 20_000 }).toEqual([expect.objectContaining({ status: 'paid', amount: 2000, currency: 'EUR' })])
    expect((await req('POST', '/v1/billing/portal')).json().url).toMatch(/^https:\/\/billing\.stripe\.com\//)

    // back and forth within a minute: every step counts
    for (const seats of [3, 2, 3]) {
      expect((await req('POST', '/v1/billing/seats', { seats })).statusCode).toBe(200)
      await until({ seats })
    }

    expect((await req('POST', '/v1/billing/cancel')).statusCode).toBe(200)
    await until({ tier: 'team', cancelAtPeriodEnd: true })
    expect((await req('POST', '/v1/billing/resume')).statusCode).toBe(200)
    await until({ cancelAtPeriodEnd: false })
    // end of the subscription
    await api.request('DELETE', `/v1/subscriptions/${row.provider_ref}`)
    await until({ tier: 'free', status: 'canceled' })

    // Pro with the same Stripe customer
    const pro = await req('POST', '/v1/billing/checkout', { tier: 'pro', interval: 'year' })
    await pay(pro.json().url, 6000)
    await until({ tier: 'pro', status: 'active', interval: 'year' })
    const second = (await h.store.billing.getSubscription(s.accountId))!
    expect(second.provider_customer).toBe(customer)
    expect((await req('POST', '/v1/billing/portal')).json().url).toMatch(/^https:\/\/billing\.stripe\.com\//)

    // the card fails with the next invoice → grace period
    const bad = await api.request<{ id: string }>('POST', '/v1/payment_methods', { type: 'card', card: { token: 'tok_chargeCustomerFail' } })
    await api.request('POST', `/v1/payment_methods/${bad.id}/attach`, { customer })
    const sub = await api.request<{ items: { data: { id: string }[] } }>('POST', `/v1/subscriptions/${second.provider_ref}`, { default_payment_method: bad.id })
    const change: StripeParams = { items: [{ id: sub.items.data[0].id, quantity: 2 }], proration_behavior: 'always_invoice' }
    await api.request('POST', `/v1/subscriptions/${second.provider_ref}`, change)
    await until({ tier: 'pro', status: 'past_due' })
    expect((await billing()).graceUntil).toBeTruthy()
  })
})
