// OIDC sign-in against a fake provider in the test: own HTTP server with discovery, JWKS, authorization and
// token endpoint; id_token self-signed (RS256 via node:crypto). The "browser" here is inject + fetch without redirects.
import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig, parseOidcConfig } from '../src/config'
import { buildApp } from '../src/app'
import { OIDC_FLOW_TTL_MS, OIDC_MAX_CODE_ATTEMPTS } from '../src/oidc'
import { bearer, harness, login, PG_URL, type Harness } from './helpers'

const CLIENT_ID = 'alraune-desktop'
const CLIENT_SECRET = 'nur-fuer-tests'
const PUBLIC_URL = 'http://sync.test'

interface Idp {
  url: string
  /** Claims for the next id_token (overrides default values) */
  claims: Record<string, unknown>
  /** Header for the next id_token */
  header: Record<string, unknown>
  /** sign with this key instead of the published one */
  signWith: KeyObject | null
  /** break the signature */
  tamper: boolean
  requests: string[]
  close(): Promise<void>
}

const b64u = (v: unknown): string => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')

async function fakeIdp(now: () => number): Promise<Idp> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' }
  const codes = new Map<string, { nonce: string; challenge: string; redirect: string; email: string }>()
  const idp: Idp = { url: '', claims: {}, header: {}, signWith: null, tamper: false, requests: [], close: async () => {} }
  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url!, idp.url)
    idp.requests.push(`${req.method} ${u.pathname}`)
    const json = (status: number, body: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (u.pathname === '/.well-known/openid-configuration')
      return json(200, {
        issuer: idp.url,
        authorization_endpoint: `${idp.url}/authorize`,
        token_endpoint: `${idp.url}/token`,
        jwks_uri: `${idp.url}/jwks`,
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
      })
    if (u.pathname === '/jwks') return json(200, { keys: [jwk] })
    if (u.pathname === '/authorize') {
      // "user signs in" – immediately back with a code
      const p = u.searchParams
      if (p.get('response_type') !== 'code' || p.get('client_id') !== CLIENT_ID || p.get('code_challenge_method') !== 'S256') return json(400, { error: 'invalid_request' })
      const code = randomBytes(16).toString('hex')
      codes.set(code, { nonce: p.get('nonce')!, challenge: p.get('code_challenge')!, redirect: p.get('redirect_uri')!, email: p.get('login_hint') ?? 'ada@firma.de' })
      const back = new URL(p.get('redirect_uri')!)
      back.searchParams.set('code', code)
      back.searchParams.set('state', p.get('state')!)
      return void res.writeHead(302, { location: back.toString() }).end()
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      let raw = ''
      for await (const c of req) raw += c
      const f = new URLSearchParams(raw)
      const basic = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`
      if (req.headers.authorization !== basic) return json(401, { error: 'invalid_client' })
      const c = codes.get(f.get('code') ?? '')
      codes.delete(f.get('code') ?? '')
      if (!c || f.get('grant_type') !== 'authorization_code' || f.get('redirect_uri') !== c.redirect) return json(400, { error: 'invalid_grant' })
      if (createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.challenge) return json(400, { error: 'invalid_grant' })
      const t = Math.floor(now() / 1000)
      const header = { alg: 'RS256', typ: 'JWT', kid: 'k1', ...idp.header }
      const claims = { iss: idp.url, sub: 'user-42', aud: CLIENT_ID, exp: t + 300, iat: t, nonce: c.nonce, email: c.email, email_verified: true, ...idp.claims }
      const input = `${b64u(header)}.${b64u(claims)}`
      let sig = createSign('RSA-SHA256').update(input).sign(idp.signWith ?? privateKey).toString('base64url')
      if (idp.tamper) sig = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)
      return json(200, { access_token: 'at', token_type: 'Bearer', id_token: `${input}.${sig}` })
    }
    json(404, { error: 'not_found' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  idp.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  idp.close = () => new Promise<void>((r) => server.close(() => r()))
  return idp
}

interface Browser {
  cookie: string | null
}

/** App starts, browser runs through up to the confirmation page */
async function throughProvider(h: Harness, idp: Idp, email = 'ada@firma.de') {
  const begin = await h.app.inject({ method: 'POST', url: '/v1/auth/oidc/begin' })
  expect(begin.statusCode).toBe(200)
  const b = begin.json() as { url: string; poll: string; userCode: string }
  expect(b.url.startsWith(`${PUBLIC_URL}/v1/auth/oidc/start?flow=`)).toBe(true)
  expect(b.userCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  const browser: Browser = { cookie: null }
  const start = await h.app.inject({ method: 'GET', url: b.url.slice(PUBLIC_URL.length) })
  expect(start.statusCode).toBe(302)
  const setCookie = String(start.headers['set-cookie'])
  expect(setCookie).toMatch(/HttpOnly/)
  expect(setCookie).toMatch(/SameSite=Lax/)
  expect(setCookie).toMatch(/Path=\/v1\/auth\/oidc(;|$)/)
  browser.cookie = setCookie.split(';')[0]
  const authorize = new URL(String(start.headers.location))
  expect(authorize.origin).toBe(idp.url)
  expect(authorize.searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/v1/auth/oidc/callback`)
  authorize.searchParams.set('login_hint', email)
  const atIdp = await fetch(authorize, { redirect: 'manual' })
  expect(atIdp.status).toBe(302)
  const back = new URL(atIdp.headers.get('location')!)
  return { ...b, browser, callbackPath: back.pathname + back.search }
}

async function callback(h: Harness, path: string, cookie: string | null) {
  return h.app.inject({ method: 'GET', url: path, headers: cookie ? { cookie } : {} })
}

function confirmForm(html: string): { flow: string; confirm: string } {
  const flow = /name="flow" value="([^"]+)"/.exec(html)![1]
  const confirm = /name="confirm" value="([^"]+)"/.exec(html)![1]
  return { flow, confirm }
}

async function confirm(h: Harness, html: string, cookie: string | null, code: string | null, answer = 'yes', app = h.app) {
  const f = confirmForm(html)
  return app.inject({
    method: 'POST',
    url: '/v1/auth/oidc/confirm',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    payload: new URLSearchParams({ ...f, answer, ...(code === null ? {} : { code }) }).toString(),
  })
}

/** a different code in the same alphabet */
const otherCode = (c: string): string => c.replace(/^./, (x) => (x === 'A' ? 'B' : 'A'))

const poll = (h: Harness, p: string) => h.app.inject({ method: 'POST', url: '/v1/auth/oidc/poll', payload: { poll: p } })
const cancel = (h: Harness, p: unknown) => h.app.inject({ method: 'POST', url: '/v1/auth/oidc/cancel', payload: { poll: p } })

describe('OIDC sign-in', () => {
  let h: Harness
  let idp: Idp
  const clock = { t: Date.parse('2026-12-18T10:00:00Z') }
  beforeAll(async () => {
    idp = await fakeIdp(() => clock.t)
  })
  afterAll(async () => idp.close())
  beforeEach(async () => {
    idp.claims = {}
    idp.header = {}
    idp.signWith = null
    idp.tamper = false
    h = await harness('sqlite', {
      OIDC_ISSUER: idp.url,
      OIDC_CLIENT_ID: CLIENT_ID,
      OIDC_CLIENT_SECRET: CLIENT_SECRET,
      OIDC_ALLOWED_DOMAINS: 'firma.de',
      PUBLIC_URL,
    })
    clock.t = h.clock.t
  })
  afterEach(async () => h.close())

  it('/v1/info reports oidc', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/info' })).json().auth).toEqual(['email', 'oidc'])
  })

  it('whole flow: type the code from the app in the browser, fetch via one-time code, session as after the email code', async () => {
    const r = await throughProvider(h, idp)
    expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    expect(cb.statusCode).toBe(200)
    expect(cb.headers['x-frame-options']).toBe('DENY')
    // the page does not reveal the code – the person must type it from their own app
    expect(cb.body).not.toContain(r.userCode)
    expect(cb.body).not.toContain(r.userCode.replace('-', ''))
    expect(cb.body).toContain('name="code"')
    expect(cb.body).toContain('action="confirm"') // relative: /v1/auth/oidc/confirm, also behind a path prefix
    expect(cb.body).toContain('ada@firma.de')
    // no session before the input
    expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    const ok = await confirm(h, cb.body, r.browser.cookie, r.userCode)
    expect(ok.statusCode).toBe(200)
    expect(String(ok.headers['set-cookie'])).toMatch(/Max-Age=0/)
    const done = await poll(h, r.poll)
    expect(done.statusCode).toBe(200)
    const s = done.json()
    expect(s.status).toBe('done')
    expect(s.account.email).toBe('ada@firma.de')
    // the session works like any other
    const me = await h.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${s.token}` } })
    expect(me.statusCode).toBe(200)
    expect(me.json().email).toBe('ada@firma.de')
    // one-time code used up
    expect((await poll(h, r.poll)).statusCode).toBe(401)
    // callback not repeatable
    expect((await callback(h, r.callbackPath, r.browser.cookie)).statusCode).toBe(400)
  })

  it('same email = the same account as with the email code', async () => {
    const viaMail = await login(h, 'bob@firma.de')
    const r = await throughProvider(h, idp, 'bob@firma.de')
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    await confirm(h, cb.body, r.browser.cookie, r.userCode)
    const s = (await poll(h, r.poll)).json()
    expect(s.account.id).toBe(viaMail.accountId)
    expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer({ ...viaMail, token: s.token }) })).statusCode).toBe(200)
  })

  it('redirect in a foreign browser (without cookie) is rejected and ends the flow', async () => {
    const r = await throughProvider(h, idp)
    expect((await callback(h, r.callbackPath, null)).statusCode).toBe(400)
    const p = await poll(h, r.poll)
    expect(p.statusCode).toBe(401)
    expect(p.json().error).toMatch(/different browser/)
  })

  it('confirming without cookie or with a wrong confirmation value fails; cancel ends', async () => {
    const r = await throughProvider(h, idp)
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    expect((await confirm(h, cb.body, null, r.userCode)).statusCode).toBe(400)
    const wrong = cb.body.replace(/name="confirm" value="[^"]+"/, `name="confirm" value="${randomBytes(32).toString('base64url')}"`)
    expect((await confirm(h, wrong, r.browser.cookie, r.userCode)).statusCode).toBe(400)
    expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    expect((await confirm(h, cb.body, r.browser.cookie, null, 'no')).statusCode).toBe(200)
    const p = await poll(h, r.poll)
    expect(p.statusCode).toBe(401)
    expect(p.json().error).toMatch(/canceled/)
  })

  it('slipped-in link: just clicking "Sign in app" (without code) unlocks nothing', async () => {
    // attacker starts in HIS app and sends the link; the victim signs in at the provider and clicks
    const attacker = await throughProvider(h, idp, 'opfer@firma.de')
    const cb = await callback(h, attacker.callbackPath, attacker.browser.cookie)
    const click = await confirm(h, cb.body, attacker.browser.cookie, null)
    expect(click.statusCode).toBe(400)
    expect(click.body).toMatch(/Incorrect code/)
    expect((await poll(h, attacker.poll)).json()).toEqual({ status: 'pending' })
    expect(await h.store.findAccountByEmail('opfer@firma.de')).toBeNull()
  })

  it('wrong code: limited attempts, then the flow is ended', async () => {
    const r = await throughProvider(h, idp)
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    for (let i = 1; i < OIDC_MAX_CODE_ATTEMPTS; i++) {
      const res = await confirm(h, cb.body, r.browser.cookie, otherCode(r.userCode))
      expect(res.statusCode).toBe(400)
      expect(res.body).toContain(`${OIDC_MAX_CODE_ATTEMPTS - i} attempt`)
      expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    }
    const last = await confirm(h, cb.body, r.browser.cookie, otherCode(r.userCode))
    expect(last.statusCode).toBe(400)
    expect(last.body).toMatch(/too many times/)
    // even the correct code does not help anymore now
    expect((await confirm(h, cb.body, r.browser.cookie, r.userCode)).statusCode).toBe(400)
    const p = await poll(h, r.poll)
    expect(p.statusCode).toBe(401)
    expect(p.json().error).toMatch(/too many times/)
  })

  it('code entry is insensitive to lowercase, spaces and a missing hyphen', async () => {
    const r = await throughProvider(h, idp)
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    const typed = ` ${r.userCode.replace('-', ' ').toLowerCase()} `
    expect((await confirm(h, cb.body, r.browser.cookie, typed)).statusCode).toBe(200)
    expect((await poll(h, r.poll)).json().status).toBe('done')
  })

  it('code expired: input after expiry fails', async () => {
    const r = await throughProvider(h, idp)
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    h.clock.t += OIDC_FLOW_TTL_MS + 1
    expect((await confirm(h, cb.body, r.browser.cookie, r.userCode)).statusCode).toBe(400)
    expect((await poll(h, r.poll)).statusCode).toBe(401)
  })

  it('start link usable only once', async () => {
    const r = await throughProvider(h, idp)
    const again = await h.app.inject({ method: 'GET', url: r.url.slice(PUBLIC_URL.length) })
    expect(again.statusCode).toBe(400)
    expect(again.headers['set-cookie']).toBeUndefined()
  })

  const rejected: [string, () => void, RegExp][] = [
    ['gefälschte Signatur', () => void (idp.tamper = true), /invalid/],
    ['fremder Schlüssel', () => void (idp.signWith = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey), /invalid/],
    ['alg none', () => void (idp.header = { alg: 'none' }), /invalid/],
    ['HS256', () => void (idp.header = { alg: 'HS256' }), /invalid/],
    ['falscher Aussteller', () => void (idp.claims = { iss: 'https://evil.example' }), /invalid/],
    ['falsche Zielgruppe', () => void (idp.claims = { aud: 'anderer-client' }), /invalid/],
    ['mehrere Zielgruppen ohne azp', () => void (idp.claims = { aud: [CLIENT_ID, 'x'] }), /invalid/],
    ['abgelaufen', () => void (idp.claims = { exp: Math.floor(clock.t / 1000) - 120 }), /invalid/],
    ['falsche nonce', () => void (idp.claims = { nonce: 'fremd' }), /invalid/],
    ['unbekannte kid', () => void (idp.header = { kid: 'k2' }), /invalid/],
    ['E-Mail nicht bestätigt', () => void (idp.claims = { email_verified: false }), /not verified/],
    ['ohne E-Mail', () => void (idp.claims = { email: undefined }), /does not provide an email/],
  ]
  for (const [name, setup, msg] of rejected) {
    it(`rejected: ${name}`, async () => {
      setup()
      const r = await throughProvider(h, idp)
      const cb = await callback(h, r.callbackPath, r.browser.cookie)
      expect(cb.statusCode).toBe(400)
      expect(cb.body).not.toContain('name="confirm"')
      const p = await poll(h, r.poll)
      expect(p.statusCode).toBe(401)
      expect(p.json().error).toMatch(msg)
    })
  }

  it('domain not allowed', async () => {
    const r = await throughProvider(h, idp, 'eve@andere.de')
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    expect(cb.statusCode).toBe(400)
    expect((await poll(h, r.poll)).json().error).toMatch(/not allowed/)
    expect(await h.store.findAccountByEmail('eve@andere.de')).toBeNull()
  })

  it('flow expires', async () => {
    const r = await throughProvider(h, idp)
    h.clock.t += OIDC_FLOW_TTL_MS + 1
    expect((await callback(h, r.callbackPath, r.browser.cookie)).statusCode).toBe(400)
    expect((await poll(h, r.poll)).statusCode).toBe(401)
  })

  it('invalid poll codes', async () => {
    expect((await poll(h, 'kurz')).statusCode).toBe(400)
    expect((await poll(h, randomBytes(32).toString('base64url'))).statusCode).toBe(401)
  })
})

describe('OIDC off', () => {
  it('without OIDC_ISSUER: info only email, routes missing', async () => {
    const h = await harness('sqlite')
    try {
      expect((await h.app.inject({ method: 'GET', url: '/v1/info' })).json().auth).toEqual(['email'])
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/oidc/begin' })).statusCode).toBe(404)
    } finally {
      await h.close()
    }
  })
})

describe('OIDC configuration', () => {
  it('OIDC_TRUST_UNVERIFIED_EMAIL only together with OIDC_ALLOWED_DOMAINS', () => {
    const base = { OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'c', OIDC_TRUST_UNVERIFIED_EMAIL: 'true' }
    expect(() => parseOidcConfig(base, 'https://s')).toThrow(/OIDC_ALLOWED_DOMAINS/)
    expect(() => parseOidcConfig({ ...base, OIDC_ALLOWED_DOMAINS: ' , ' }, 'https://s')).toThrow(/OIDC_ALLOWED_DOMAINS/)
    expect(parseOidcConfig({ ...base, OIDC_ALLOWED_DOMAINS: 'firma.de' }, 'https://s')).toMatchObject({ trustUnverifiedEmail: true, allowedDomains: ['firma.de'] })
    // the server start aborts with this message (loadConfig throws)
    expect(() => loadConfig({ ...base, PUBLIC_URL: 'https://s.example' })).toThrow(/OIDC_TRUST_UNVERIFIED_EMAIL=true requires OIDC_ALLOWED_DOMAINS/)
  })

  it('requires https, client ID and PUBLIC_URL', () => {
    expect(() => parseOidcConfig({ OIDC_ISSUER: 'http://idp.example', OIDC_CLIENT_ID: 'c' }, 'https://s')).toThrow(/https/)
    expect(() => parseOidcConfig({ OIDC_ISSUER: 'https://idp.example' }, 'https://s')).toThrow(/OIDC_CLIENT_ID/)
    expect(() => parseOidcConfig({ OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'c' }, null)).toThrow(/PUBLIC_URL/)
    expect(() => parseOidcConfig({ OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'c', OIDC_SCOPES: 'email' }, 'https://s')).toThrow(/openid/)
    expect(parseOidcConfig({}, null)).toBeNull()
    expect(parseOidcConfig({ OIDC_ISSUER: 'https://idp.example', OIDC_CLIENT_ID: 'c', OIDC_ALLOWED_DOMAINS: '@Firma.de, b.org' }, 'https://s')).toMatchObject({
      allowedDomains: ['firma.de', 'b.org'],
      redirectUri: 'https://s/v1/auth/oidc/callback',
      clientSecret: null,
      trustUnverifiedEmail: false,
    })
  })
})

// Pending sign-ins live in the database: a restart (new app instance on the same database) in the middle of the
// flow loses nothing; cleanup() clears away expired ones.
function restartSuite(kind: 'sqlite' | 'postgres') {
  let h: Harness
  let idp: Idp
  beforeAll(async () => {
    idp = await fakeIdp(() => h?.clock.t ?? Date.now())
  })
  afterAll(async () => idp.close())
  beforeEach(async () => {
    h = await harness(kind, { OIDC_ISSUER: idp.url, OIDC_CLIENT_ID: CLIENT_ID, OIDC_CLIENT_SECRET: CLIENT_SECRET, OIDC_ALLOWED_DOMAINS: 'firma.de', PUBLIC_URL })
  })
  afterEach(async () => h.close())

  const restart = async () => {
    await h.app.close()
    h.app = await buildApp({ config: h.config, store: h.store, mailer: h.mailer, now: () => h.clock.t })
  }

  it('restart between every step loses nothing', async () => {
    const r = await throughProvider(h, idp)
    await restart()
    expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    await restart()
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    expect(cb.statusCode).toBe(200)
    await restart()
    // a wrong attempt also counts across the restart
    expect((await confirm(h, cb.body, r.browser.cookie, otherCode(r.userCode))).statusCode).toBe(400)
    await restart()
    expect((await confirm(h, cb.body, r.browser.cookie, r.userCode)).statusCode).toBe(200)
    await restart()
    const done = await poll(h, r.poll)
    expect(done.json().status).toBe('done')
    expect(done.json().account.email).toBe('ada@firma.de')
    expect((await poll(h, r.poll)).statusCode).toBe(401)
  })

  it('failed attempts survive the restart', async () => {
    const r = await throughProvider(h, idp)
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    for (let i = 0; i < OIDC_MAX_CODE_ATTEMPTS - 1; i++) await confirm(h, cb.body, r.browser.cookie, otherCode(r.userCode))
    await restart()
    expect((await confirm(h, cb.body, r.browser.cookie, otherCode(r.userCode))).body).toMatch(/too many times/)
    expect((await poll(h, r.poll)).statusCode).toBe(401)
  })

  it('cancel from the app: the flow is gone – start link, redirect, confirm and poll lead nowhere', async () => {
    // a) before opening the start link
    const b = (await h.app.inject({ method: 'POST', url: '/v1/auth/oidc/begin' })).json() as { url: string; poll: string }
    expect(await h.store.countOidcFlows(h.clock.t)).toBe(1)
    const c = await cancel(h, b.poll)
    expect(c.statusCode).toBe(200)
    expect(c.json()).toEqual({ ok: true })
    expect(await h.store.countOidcFlows(0)).toBe(0)
    const start = await h.app.inject({ method: 'GET', url: b.url.slice(PUBLIC_URL.length) })
    expect(start.statusCode).toBe(400)
    expect(start.body).toMatch(/expired or is unknown/)
    expect((await poll(h, b.poll)).statusCode).toBe(401)

    // b) browser was already at the provider: the redirect afterwards no longer gives a confirmation page
    const r = await throughProvider(h, idp)
    await restart()
    expect((await cancel(h, r.poll)).statusCode).toBe(200)
    expect((await callback(h, r.callbackPath, r.browser.cookie)).statusCode).toBe(400)
    expect((await poll(h, r.poll)).statusCode).toBe(401)

    // c) confirmation page open, then canceled: typing the correct code unlocks nothing
    const r2 = await throughProvider(h, idp, 'eve@firma.de')
    const cb = await callback(h, r2.callbackPath, r2.browser.cookie)
    expect(cb.statusCode).toBe(200)
    await cancel(h, r2.poll)
    expect((await confirm(h, cb.body, r2.browser.cookie, r2.userCode)).statusCode).toBe(400)
    expect((await poll(h, r2.poll)).statusCode).toBe(401)
    expect(await h.store.findAccountByEmail('eve@firma.de')).toBeNull()

    // unknown or duplicate: same response; broken values: 400
    expect((await cancel(h, r2.poll)).json()).toEqual({ ok: true })
    expect((await cancel(h, randomBytes(32).toString('base64url'))).json()).toEqual({ ok: true })
    expect((await cancel(h, 'kurz')).statusCode).toBe(400)
    expect((await cancel(h, 42)).statusCode).toBe(400)
  })

  it('cancel only affects the own flow', async () => {
    const mine = (await h.app.inject({ method: 'POST', url: '/v1/auth/oidc/begin' })).json() as { poll: string }
    const other = await throughProvider(h, idp)
    await cancel(h, mine.poll)
    const cb = await callback(h, other.callbackPath, other.browser.cookie)
    expect(cb.statusCode).toBe(200)
    expect((await confirm(h, cb.body, other.browser.cookie, other.userCode)).statusCode).toBe(200)
    expect((await poll(h, other.poll)).json().status).toBe('done')
  })

  it('cleanup() clears expired flows from the database', async () => {
    const r = await throughProvider(h, idp)
    expect(await h.store.countOidcFlows(h.clock.t)).toBe(1)
    h.clock.t += OIDC_FLOW_TTL_MS + 1
    await h.store.cleanup(h.clock.t)
    // not there anymore even with the old clock: the row is deleted, not just expired
    expect(await h.store.countOidcFlows(0)).toBe(0)
    expect((await poll(h, r.poll)).statusCode).toBe(401)
  })
}

describe('OIDC flows persistent (SQLite)', () => restartSuite('sqlite'))
describe.skipIf(!PG_URL)('OIDC flows persistent (Postgres)', () => restartSuite('postgres'))
