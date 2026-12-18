// OIDC-Anmeldung gegen einen Fake-Anbieter im Test: eigener HTTP-Server mit Discovery, JWKS, Autorisierung und
// Token-Endpunkt; id_token selbst signiert (RS256 über node:crypto). Der „Browser“ ist hier inject + fetch ohne Folgen.
import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseOidcConfig } from '../src/config'
import { OIDC_FLOW_TTL_MS } from '../src/oidc'
import { bearer, harness, login, type Harness } from './helpers'

const CLIENT_ID = 'alraune-desktop'
const CLIENT_SECRET = 'nur-fuer-tests'
const PUBLIC_URL = 'http://sync.test'

interface Idp {
  url: string
  /** Ansprüche für das nächste id_token (überschreibt Standardwerte) */
  claims: Record<string, unknown>
  /** Kopf für das nächste id_token */
  header: Record<string, unknown>
  /** mit diesem Schlüssel signieren statt dem veröffentlichten */
  signWith: KeyObject | null
  /** Unterschrift kaputt machen */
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
      // „Benutzer meldet sich an“ – sofort zurück mit Code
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

/** App startet, Browser läuft durch bis zur Bestätigungsseite */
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

async function confirm(h: Harness, html: string, cookie: string | null, answer = 'yes') {
  const f = confirmForm(html)
  return h.app.inject({
    method: 'POST',
    url: '/v1/auth/oidc/confirm',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    payload: new URLSearchParams({ ...f, answer }).toString(),
  })
}

const poll = (h: Harness, p: string) => h.app.inject({ method: 'POST', url: '/v1/auth/oidc/poll', payload: { poll: p } })

describe('OIDC-Anmeldung', () => {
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

  it('/v1/info meldet oidc', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/info' })).json().auth).toEqual(['email', 'oidc'])
  })

  it('ganzer Ablauf: Bestätigung im Browser, Abholen per Einmal-Code, Sitzung wie nach dem E-Mail-Code', async () => {
    const r = await throughProvider(h, idp)
    expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    expect(cb.statusCode).toBe(200)
    expect(cb.headers['x-frame-options']).toBe('DENY')
    expect(cb.body).toContain(r.userCode)
    expect(cb.body).toContain('action="confirm"') // relativ: /v1/auth/oidc/confirm, auch hinter einem Pfad-Präfix
    expect(cb.body).toContain('ada@firma.de')
    // vor der Bestätigung keine Sitzung
    expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    const ok = await confirm(h, cb.body, r.browser.cookie)
    expect(ok.statusCode).toBe(200)
    expect(String(ok.headers['set-cookie'])).toMatch(/Max-Age=0/)
    const done = await poll(h, r.poll)
    expect(done.statusCode).toBe(200)
    const s = done.json()
    expect(s.status).toBe('done')
    expect(s.account.email).toBe('ada@firma.de')
    // die Sitzung taugt wie jede andere
    const me = await h.app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${s.token}` } })
    expect(me.statusCode).toBe(200)
    expect(me.json().email).toBe('ada@firma.de')
    // Einmal-Code verbraucht
    expect((await poll(h, r.poll)).statusCode).toBe(401)
    // Callback nicht wiederholbar
    expect((await callback(h, r.callbackPath, r.browser.cookie)).statusCode).toBe(400)
  })

  it('gleiche E-Mail = dasselbe Konto wie beim E-Mail-Code', async () => {
    const viaMail = await login(h, 'bob@firma.de')
    const r = await throughProvider(h, idp, 'bob@firma.de')
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    await confirm(h, cb.body, r.browser.cookie)
    const s = (await poll(h, r.poll)).json()
    expect(s.account.id).toBe(viaMail.accountId)
    expect((await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer({ ...viaMail, token: s.token }) })).statusCode).toBe(200)
  })

  it('Rücksprung in fremdem Browser (ohne Cookie) wird abgelehnt und beendet den Vorgang', async () => {
    const r = await throughProvider(h, idp)
    expect((await callback(h, r.callbackPath, null)).statusCode).toBe(400)
    const p = await poll(h, r.poll)
    expect(p.statusCode).toBe(401)
    expect(p.json().error).toMatch(/anderen Browser/)
  })

  it('Bestätigen ohne Cookie oder mit falschem Bestätigungswert klappt nicht; Abbrechen beendet', async () => {
    const r = await throughProvider(h, idp)
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    expect((await confirm(h, cb.body, null)).statusCode).toBe(400)
    const wrong = cb.body.replace(/name="confirm" value="[^"]+"/, `name="confirm" value="${randomBytes(32).toString('base64url')}"`)
    expect((await confirm(h, wrong, r.browser.cookie)).statusCode).toBe(400)
    expect((await poll(h, r.poll)).json()).toEqual({ status: 'pending' })
    expect((await confirm(h, cb.body, r.browser.cookie, 'no')).statusCode).toBe(200)
    const p = await poll(h, r.poll)
    expect(p.statusCode).toBe(401)
    expect(p.json().error).toMatch(/abgebrochen/)
  })

  it('Startlink nur einmal nutzbar', async () => {
    const r = await throughProvider(h, idp)
    const again = await h.app.inject({ method: 'GET', url: r.url.slice(PUBLIC_URL.length) })
    expect(again.statusCode).toBe(400)
    expect(again.headers['set-cookie']).toBeUndefined()
  })

  const rejected: [string, () => void, RegExp][] = [
    ['gefälschte Signatur', () => void (idp.tamper = true), /ungültig/],
    ['fremder Schlüssel', () => void (idp.signWith = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey), /ungültig/],
    ['alg none', () => void (idp.header = { alg: 'none' }), /ungültig/],
    ['HS256', () => void (idp.header = { alg: 'HS256' }), /ungültig/],
    ['falscher Aussteller', () => void (idp.claims = { iss: 'https://evil.example' }), /ungültig/],
    ['falsche Zielgruppe', () => void (idp.claims = { aud: 'anderer-client' }), /ungültig/],
    ['mehrere Zielgruppen ohne azp', () => void (idp.claims = { aud: [CLIENT_ID, 'x'] }), /ungültig/],
    ['abgelaufen', () => void (idp.claims = { exp: Math.floor(clock.t / 1000) - 120 }), /ungültig/],
    ['falsche nonce', () => void (idp.claims = { nonce: 'fremd' }), /ungültig/],
    ['unbekannte kid', () => void (idp.header = { kid: 'k2' }), /ungültig/],
    ['E-Mail nicht bestätigt', () => void (idp.claims = { email_verified: false }), /nicht bestätigt/],
    ['ohne E-Mail', () => void (idp.claims = { email: undefined }), /keine E-Mail/],
  ]
  for (const [name, setup, msg] of rejected) {
    it(`abgelehnt: ${name}`, async () => {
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

  it('Domain nicht erlaubt', async () => {
    const r = await throughProvider(h, idp, 'eve@andere.de')
    const cb = await callback(h, r.callbackPath, r.browser.cookie)
    expect(cb.statusCode).toBe(400)
    expect((await poll(h, r.poll)).json().error).toMatch(/nicht zugelassen/)
    expect(await h.store.findAccountByEmail('eve@andere.de')).toBeNull()
  })

  it('Vorgang verfällt', async () => {
    const r = await throughProvider(h, idp)
    h.clock.t += OIDC_FLOW_TTL_MS + 1
    expect((await callback(h, r.callbackPath, r.browser.cookie)).statusCode).toBe(400)
    expect((await poll(h, r.poll)).statusCode).toBe(401)
  })

  it('ungültige Abholcodes', async () => {
    expect((await poll(h, 'kurz')).statusCode).toBe(400)
    expect((await poll(h, randomBytes(32).toString('base64url'))).statusCode).toBe(401)
  })
})

describe('OIDC aus', () => {
  it('ohne OIDC_ISSUER: info nur email, Routen fehlen', async () => {
    const h = await harness('sqlite')
    try {
      expect((await h.app.inject({ method: 'GET', url: '/v1/info' })).json().auth).toEqual(['email'])
      expect((await h.app.inject({ method: 'POST', url: '/v1/auth/oidc/begin' })).statusCode).toBe(404)
    } finally {
      await h.close()
    }
  })
})

describe('OIDC-Konfiguration', () => {
  it('verlangt https, Client-ID und PUBLIC_URL', () => {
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
