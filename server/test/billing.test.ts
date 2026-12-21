// Stufen und Bezahlen (Phase 3): Grenzen nur gehostet, Attrappe → Webhook → Stufe, Idempotenz, Kündigung, Stripe-Signatur.
// Läuft immer gegen SQLite; gegen Postgres nur, wenn ALRAUNE_TEST_PG eine Verbindungs-URL enthält. Keine Netzaufrufe.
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

  /** Konto mit Identität; device() registriert jeweils ein neues Gerät über eine eigene Sitzung */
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
  /** Checkout über die Attrappe bis zum Klick auf „Bezahlen“ */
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

  it('selbst gehostet: keine Grenzen, kein Abo, keine Abo-Seite', async () => {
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
    // LimitChecker prüft selbst gehostet nichts
    const limits = new LimitChecker({ hosted: false, plans: h!.config.billing.plans, store: h!.store })
    await expect(limits.check(a.s.accountId, 'orgs')).resolves.toBeUndefined()
    await expect(limits.check(a.s.accountId, 'links')).resolves.toBeUndefined()
  })

  it('gehostet free: drittes Gerät 402 mit Klartext, bekannte Geräte bleiben', async () => {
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
    // Ungültige Checkouts
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'free' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'gold' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'pro', interval: 'week' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'enterprise' })).statusCode).toBe(400)
    expect((await req(a.s, 'POST', '/v1/billing/portal')).statusCode).toBe(409)
    expect((await req(null, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(401)
  })

  it('Checkout-Attrappe → Webhook → pro → drittes Gerät geht, Live-Meldung billing', async () => {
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
    // dieselbe Stufe nicht doppelt buchen; eine verbrauchte Testseite ist weg
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'pro' })).statusCode).toBe(409)
    // kein zweites Abo neben dem laufenden
    expect((await req(a.s, 'POST', '/v1/billing/checkout', { tier: 'team', interval: 'month' })).statusCode).toBe(409)
    // Abbrechen auf der Zahlungsseite ändert nichts
    const other = await account('pro-abort@example.org')
    const r = await req(other.s, 'POST', '/v1/billing/checkout', { tier: 'team', interval: 'month' })
    const path = new URL(r.json().url).pathname
    const cancel = await h!.app.inject({ method: 'POST', url: path, payload: 'action=cancel', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(cancel.body).toContain('Canceled')
    expect(await tierOf(a.s)).toBe('pro')
    expect(await tierOf(other.s)).toBe('free')
    expect((await h!.app.inject({ method: 'GET', url: path })).statusCode).toBe(404)
  })

  it('Webhook mit falscher, fehlender oder abgelaufener Signatur → 400, nichts geändert', async () => {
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
    // manipulierter Body bei gültiger Signatur des Originals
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
    // dieselbe Ereignis-ID wurde durch die Fehlversuche nicht verbraucht
    expect((await mockWebhook(evt)).json()).toEqual({ received: true, duplicate: false })
    expect(await tierOf(a.s)).toBe('pro')
  })

  it('doppeltes Ereignis wird nur einmal verarbeitet', async () => {
    await start(HOSTED)
    const a = await account('dup@example.org')
    const up = { id: 'evt_up', type: 'checkout.completed', accountId: a.s.accountId, tier: 'pro', status: 'active', providerRef: 'sub_1', renewsAt: null }
    const down = { id: 'evt_down', type: 'subscription.canceled', accountId: a.s.accountId, tier: 'pro', status: 'canceled', providerRef: 'sub_1', renewsAt: null }
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: false })
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: true })
    expect((await mockWebhook(down)).json()).toEqual({ received: true, duplicate: false })
    // Wiederholung des alten Upgrades nach der Kündigung darf nichts zurückdrehen
    expect((await mockWebhook(up)).json()).toEqual({ received: true, duplicate: true })
    expect(await tierOf(a.s)).toBe('free')
    // Ereignis für unbekanntes Konto: angenommen, aber ohne Wirkung
    expect((await mockWebhook({ ...up, id: 'evt_x', accountId: 'gibt-es-nicht' })).statusCode).toBe(200)
  })

  it('Kündigung zum Periodenende → danach free, vorhandene Daten bleiben, nur Neues wird begrenzt', async () => {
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

    // kündigen über das Portal der Attrappe
    const portal = await req(a.s, 'POST', '/v1/billing/portal')
    expect(portal.statusCode).toBe(200)
    const path = new URL(portal.json().url).pathname
    expect((await h!.app.inject({ method: 'GET', url: path })).body).toContain('Cancel at period end')
    const done = await h!.app.inject({ method: 'POST', url: path, payload: 'action=cancel', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
    expect(done.body).toContain('Subscription canceled at period end')
    // bis zum Periodenende gilt Pro weiter
    expect((await req(a.s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'pro', status: 'active', cancelAtPeriodEnd: true })
    h!.clock.t += 31 * 24 * 60 * 60_000
    a.s = await login(h!, 'cancel@example.org') // Anmeldung ist inzwischen abgelaufen
    const b = (await req(a.s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'free', status: 'canceled', renewsAt: null, usage: { devices: 3, storageBytes: 300 }, downgraded: { from: 'pro', reason: 'period_ended' } })
    expect(b.readOnly).toEqual({ storage: true, message: 'Read-only: 300 bytes used, Free allows 100 bytes – reading and export still work. Free up space or upgrade under Billing' })

    // Vorhandenes bleibt lesbar
    expect((await req(a.s, 'GET', '/v1/devices')).json()).toHaveLength(3)
    expect((await req(a.s, 'GET', `/v1/objects/${object}/log`)).json().entries).toHaveLength(1)
    // Neues ist begrenzt: Gerät und Speicher, mit Klartext
    expect((await a.device('Vier')).json()).toEqual({ code: 'limit', error: 'Free allows 2 devices – upgrade under Billing' })
    const over = await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e2', body: 'y' }] })
    expect(over.statusCode).toBe(402)
    expect(over.json()).toEqual({ code: 'limit', error: 'Read-only: 300 bytes used, Free allows 100 bytes – reading and export still work. Free up space or upgrade under Billing' })
    // idempotente Wiederholung eines vorhandenen Eintrags kostet nichts
    expect((await req(a.s, 'POST', `/v1/objects/${object}/log`, { entries: [{ id: 'e1', body: 'x'.repeat(300) }] })).statusCode).toBe(200)

    // Grenzen für die Routen anderer Phasen: Teilen, Organisationen, Links (Zähler kommt von dort)
    const limits = new LimitChecker({ hosted: true, plans: h!.config.billing.plans, store: h!.store, now: () => h!.clock.t })
    await expect(limits.check(a.s.accountId, 'shareMembers', space)).resolves.toBeUndefined()
    const other = await login(h!, 'other@example.org')
    await h!.store.putMember({ spaceId: space, accountId: other.accountId, role: 'editor', sealedKey: 'a1.k', keyVersion: 1 })
    await expect(limits.check(a.s.accountId, 'shareMembers', space)).rejects.toThrow('Free allows sharing with 1 person per space – upgrade under Billing')
    await expect(limits.check(a.s.accountId, 'orgs')).rejects.toBeInstanceOf(LimitError)
    await expect(limits.check(a.s.accountId, 'links')).rejects.toThrow(/No counter/)
    limits.setCounter('links', async () => 3)
    await expect(limits.check(a.s.accountId, 'links')).rejects.toThrow('Free allows 3 links – upgrade under Billing')
    // Speicher des Besitzers gilt auch für schreibende Mitglieder
    const o = await login(h!, 'other@example.org')
    expect((await h!.app.inject({ method: 'POST', url: `/v1/objects/${object}/log`, payload: { entries: [{ id: 'e3', body: 'z' }] }, headers: bearer(o) })).statusCode).toBe(402)
  })

  it('Ereignisse außer der Reihe: updated nach deleted lässt das Abo gekündigt (S-4)', async () => {
    const secret = 'whsec_test_' + rid(8)
    await start({ HOSTED: 'true', BILLING_PROVIDER: 'stripe', STRIPE_WEBHOOK_SECRET: secret })
    const a = await account('order@example.org')
    const T = 1_800_000_000
    const sub = (id: string, type: string, status: string, created: number) => ({
      id,
      type,
      created,
      data: { object: { id: 'sub_ord', status, current_period_end: T + 30 * 86_400, metadata: { accountId: a.s.accountId, tier: 'pro' } } },
    })
    const send = (evt: object) => {
      const body = JSON.stringify(evt)
      const sig = signPayload(secret, body, Math.floor(h!.clock.t / 1000))
      return h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: body, headers: { 'content-type': 'application/json', 'stripe-signature': sig } })
    }
    expect((await send(sub('evt_o1', 'customer.subscription.created', 'active', T))).statusCode).toBe(200)
    expect(await tierOf(a.s)).toBe('pro')
    // deleted (später erzeugt) kommt vor updated (früher erzeugt) an
    expect((await send(sub('evt_o3', 'customer.subscription.deleted', 'canceled', T + 20))).statusCode).toBe(200)
    expect((await send(sub('evt_o2', 'customer.subscription.updated', 'active', T + 10))).json()).toEqual({ received: true, duplicate: false })
    expect((await req(a.s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'free', status: 'canceled' })
    // gleiche Sekunde: ein gekündigtes Abo lebt nicht wieder auf
    expect((await send(sub('evt_o4', 'customer.subscription.updated', 'active', T + 20))).statusCode).toBe(200)
    expect((await req(a.s, 'GET', '/v1/billing')).json()).toMatchObject({ tier: 'free', status: 'canceled' })
    const row = await h!.store.billing.getSubscription(a.s.accountId)
    expect(row).toMatchObject({ status: 'canceled', provider_ref: 'sub_ord' })
    expect(Number(row!.event_at)).toBe((T + 20) * 1000)
    // neueres Ereignis (z. B. neues Abo nach erneutem Checkout) wird wieder angewandt
    expect((await send({ ...sub('evt_o5', 'customer.subscription.created', 'active', T + 30), data: { object: { id: 'sub_neu', status: 'active', metadata: { accountId: a.s.accountId, tier: 'team' } } } })).statusCode).toBe(200)
    expect(await tierOf(a.s)).toBe('team')
  })

  it('Stripe-Gerüst: Webhook mit Stripe-Signatur setzt die Stufe, Checkout ohne Schlüssel 503', async () => {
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
      data: { object: { id: 'sub_123', status: 'active', current_period_end: 1_800_000_000, metadata: { accountId: a.s.accountId, tier: 'team' } } },
    }
    const body = JSON.stringify(evt)
    const send = (sig: string) => h!.app.inject({ method: 'POST', url: '/v1/billing/webhook', payload: body, headers: { 'content-type': 'application/json', 'stripe-signature': sig } })
    expect((await send(signPayload('whsec_falsch', body, Math.floor(h!.clock.t / 1000)))).statusCode).toBe(400)
    expect((await send(signPayload(secret, body, Math.floor(h!.clock.t / 1000)))).json()).toEqual({ received: true, duplicate: false })
    const b = (await req(a.s, 'GET', '/v1/billing')).json()
    expect(b).toMatchObject({ tier: 'team', status: 'active', renewsAt: new Date(1_800_000_000_000).toISOString(), limits: { orgs: true, seats: 10 } })
    // unbekannte Ereignistypen werden angenommen und übergangen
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

describe('Stufen und Bezahlen (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Stufen und Bezahlen (Postgres)', () => suite('postgres'))

describe('Stripe-Signaturprüfung (Testvektor)', () => {
  const secret = 'whsec_vektor'
  const body = Buffer.from('{"id":"evt_v","type":"invoice.paid"}')
  const t = 1_766_052_000 // 2025-12-18T10:00:00Z
  const header = signPayload(secret, body, t)

  it('erzeugt das Stripe-Schema t=…,v1=<hex>', () => {
    expect(header).toMatch(/^t=1766052000,v1=[0-9a-f]{64}$/)
  })
  it('gültig innerhalb der Toleranz, auch mit mehreren v1-Werten', () => {
    expect(() => verifySignature(secret, body, header, t * 1000)).not.toThrow()
    expect(() => verifySignature(secret, body, header, (t + 299) * 1000)).not.toThrow()
    const v1 = header.split('v1=')[1]
    expect(() => verifySignature(secret, body, `t=${t},v1=${'0'.repeat(64)},v1=${v1}`, t * 1000)).not.toThrow()
  })
  it('abgelaufen außerhalb der Toleranz (300 s)', () => {
    expect(() => verifySignature(secret, body, header, (t + 301) * 1000)).toThrow(/expired/)
    expect(() => verifySignature(secret, body, header, (t - 301) * 1000)).toThrow(/expired/)
  })
  it('falsch bei anderem Geheimnis, anderem Body, anderem Zeitstempel oder kaputtem Kopf', () => {
    expect(() => verifySignature('whsec_anders', body, header, t * 1000)).toThrow(/does not match/)
    expect(() => verifySignature(secret, Buffer.from('{"id":"evt_w"}'), header, t * 1000)).toThrow(/does not match/)
    expect(() => verifySignature(secret, body, header.replace(`t=${t}`, `t=${t + 1}`), t * 1000)).toThrow(/does not match/)
    expect(() => verifySignature(secret, body, 'v1=abc', t * 1000)).toThrow(/invalid format/)
    expect(() => verifySignature(secret, body, null, t * 1000)).toThrow(/missing/)
  })
  it('StripeProvider: ohne Webhook-Geheimnis abgelehnt; Ereignisse werden abgebildet', async () => {
    const so = { plans: DEFAULT_PLANS, automaticTax: false, proration: 'always_invoice' as const }
    await expect(new StripeProvider({ secretKey: null, webhookSecret: null, ...so }, () => t * 1000).parseWebhook(body, { 'stripe-signature': header })).rejects.toThrow(
      /not configured/,
    )
    await expect(new StripeProvider({ secretKey: null, webhookSecret: secret, ...so }, () => t * 1000).parseWebhook(body, { 'stripe-signature': header })).resolves.toBeNull()
    expect(
      mapStripeEvent({ id: 'e1', type: 'checkout.session.completed', data: { object: { client_reference_id: 'acc', subscription: 'sub_1', metadata: { tier: 'pro' } } } }),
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
    expect(mapStripeEvent({ id: 'e2', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled', metadata: { accountId: 'acc', tier: 'pro' } } } }))
      .toMatchObject({ type: 'subscription.canceled', status: 'canceled' })
  })
})

describe('Konfiguration der Stufen', () => {
  it('Standard für die Entwicklung', () => {
    const c = loadConfig({})
    expect(c.billing.provider).toBe('mock')
    expect(c.billing.plans).toEqual(DEFAULT_PLANS)
    const free = c.billing.plans.find((p) => p.tier === 'free')!
    expect(free.limits).toEqual({ devices: 2, storageBytes: 1024 ** 3, shareMembers: 3, links: 3, orgs: false, seats: null, fileBytes: 100 * 1024 ** 2 })
    expect(c.billing.plans.find((p) => p.tier === 'team')).toMatchObject({ perSeat: true, limits: { orgs: true, seats: 10 } })
  })
  it('Produktion: ohne Angabe kein Anbieter, Attrappe nur mit Notausgang', () => {
    expect(loadBillingConfig({}, { production: true }).provider).toBe('none')
    expect(() => loadBillingConfig({ BILLING_PROVIDER: 'mock' }, { production: true })).toThrow(/blocked/)
    expect(loadBillingConfig({ BILLING_PROVIDER: 'mock', BILLING_MOCK_UNSAFE: 'true' }, { production: true }).provider).toBe('mock')
    expect(() => loadBillingConfig({ BILLING_PROVIDER: 'paypal' }, { production: false })).toThrow(/BILLING_PROVIDER/)
  })
  it('Produktion mit gehostetem Abo: PUBLIC_URL ist Pflicht', () => {
    const base = { NODE_ENV: 'production', HOSTED: 'true', MAIL_MODE: 'off', BILLING_PROVIDER: 'stripe' }
    expect(() => loadConfig(base)).toThrow(/PUBLIC_URL/)
    expect(loadConfig({ ...base, PUBLIC_URL: 'https://sync.example.org/' }).billing.publicUrl).toBe('https://sync.example.org')
    // ohne Anbieter oder selbst gehostet bleibt es optional
    expect(() => loadConfig({ ...base, BILLING_PROVIDER: 'none' })).not.toThrow()
    expect(() => loadConfig({ NODE_ENV: 'production', MAIL_MODE: 'off', BILLING_PROVIDER: 'stripe' })).not.toThrow()
  })
  it('TIERS_JSON wird geprüft', () => {
    expect(() => parsePlans('kein json')).toThrow(/not valid JSON/)
    expect(() => parsePlans('[]')).toThrow(/non-empty/)
    expect(() => parsePlans('[{"tier":"pro","limits":{"orgs":false,"devices":null,"storageBytes":null,"shareMembers":null,"links":null,"seats":null}}]')).toThrow(/free/)
    expect(() => parsePlans('[{"tier":"free","limits":{"orgs":false,"devices":-1}}]')).toThrow(/devices/)
    expect(() => parsePlans('[{"tier":"free","limits":{"devices":1}}]')).toThrow(/orgs/)
    const p = parsePlans('[{"tier":"free","name":"Gratis","limits":{"orgs":false,"devices":1,"storageBytes":10,"shareMembers":0,"links":0,"seats":null}}]')
    expect(p[0]).toMatchObject({ tier: 'free', name: 'Gratis', currency: 'EUR', priceMonthly: null, limits: { devices: 1 } })
  })
})
