// Google services as connectors: shipped client only for Google's own hosts, minimal permissions, lasting sign-in.
// The whole sign-in runs against a fake Google (fetch is intercepted), nothing reaches the real one.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { installFromCatalog, searchCatalog } from '../src/main/hub/connector-catalog'
import { refreshConnectorToken, signInConnector } from '../src/main/hub/connector-oauth'
import { getConnector, getConnectorSecret, saveConnector } from '../src/main/hub/connectors'
import { builtInClient, googleCatalog, googleScope, requestOfflineAccess, setGoogleClientSecret } from '../src/main/hub/google-connectors'

const GMAIL = 'https://gmailmcp.googleapis.com/mcp/v1'
const realFetch = globalThis.fetch
const tokenCalls: URLSearchParams[] = []
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Answers like Google: tools without a sign-in, metadata with every scope, no registration, refresh token only once. */
async function fakeGoogle(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const u = new URL(input instanceof Request ? input.url : String(input))
  if (u.hostname === '127.0.0.1') return realFetch(input, init)
  if (u.hostname === 'registry.modelcontextprotocol.io') return json({ servers: [], metadata: {} })
  if (u.pathname.startsWith('/.well-known/oauth-protected-resource') && u.hostname === 'gmailmcp.googleapis.com')
    return json({ resource: GMAIL, authorization_servers: ['https://accounts.google.com/'], scopes_supported: ['https://mail.google.com/', 'https://www.googleapis.com/auth/gmail.modify'] })
  if (u.pathname.startsWith('/.well-known/') && u.hostname === 'accounts.google.com')
    return json({
      issuer: 'https://accounts.google.com',
      authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      token_endpoint: 'https://oauth2.googleapis.com/token',
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic']
    })
  if (u.href === 'https://oauth2.googleapis.com/token') {
    const p = new URLSearchParams(String(init?.body))
    // The SDK may send the client as a header (client_secret_basic) or in the body
    const basic = /^Basic (.+)$/.exec(new Headers(init?.headers).get('authorization') ?? '')?.[1]
    if (basic) p.set('client_secret', decodeURIComponent(Buffer.from(basic, 'base64').toString().split(':')[1]))
    tokenCalls.push(p)
    return json({ access_token: `at_${tokenCalls.length}`, token_type: 'Bearer', expires_in: 3600, ...(p.get('grant_type') === 'authorization_code' ? { refresh_token: 'rt_1' } : {}) })
  }
  if (u.href === GMAIL && init?.method === 'POST') {
    const m = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { protocolVersion?: string } }
    if (m.id === undefined) return new Response(null, { status: 202 })
    return json({ jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'gmail', version: '1' } } : { tools: [{ name: 'search_threads', inputSchema: { type: 'object' } }] } })
  }
  return new Response('not found', { status: 404 })
}

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-google-')), deviceName: 'Test' })
  getRepo()
})
beforeEach(() => {
  setGoogleClientSecret('test-secret')
  tokenCalls.length = 0
  vi.stubGlobal('fetch', vi.fn(fakeGoogle))
})
afterEach(() => {
  vi.unstubAllGlobals()
  setGoogleClientSecret('')
})

/** The user agrees in the browser: straight back to the loopback address. */
async function agree(url: string): Promise<URL> {
  const u = new URL(url)
  const back = new URL(u.searchParams.get('redirect_uri')!)
  back.searchParams.set('code', 'c1')
  back.searchParams.set('state', u.searchParams.get('state')!)
  await realFetch(back)
  return u
}

describe('Google connectors', () => {
  it('shipped client and permissions only for the exact Google hosts over https', () => {
    expect(builtInClient(GMAIL)?.client_secret).toBe('test-secret')
    for (const bad of ['http://gmailmcp.googleapis.com/mcp/v1', 'https://gmailmcp.googleapis.com.evil.dev/mcp', 'https://gmailmcp.googleapis.com:8443/mcp', 'https://storage.googleapis.com/x', 'nonsense', null]) {
      expect(builtInClient(bad)).toBeUndefined()
      expect(googleScope(bad)).toBeUndefined()
    }
    expect(googleScope(GMAIL)).toBe('https://www.googleapis.com/auth/gmail.modify')
  })

  it('offline access only at Google, an existing prompt stays', () => {
    const g = new URL('https://accounts.google.com/o/oauth2/v2/auth?prompt=select_account')
    requestOfflineAccess(g)
    expect(g.searchParams.get('access_type')).toBe('offline')
    expect(g.searchParams.get('prompt')).toBe('select_account consent')
    const other = new URL('https://example.com/authorize')
    requestOfflineAccess(other)
    expect(other.search).toBe('')
  })

  it('catalog: suggestions and search; nothing in builds without the secret', async () => {
    expect(googleCatalog().map((e) => e.title)).toEqual(['Gmail', 'Google Calendar', 'Google Drive'])
    expect((await searchCatalog('sheets')).entries.map((e) => e.name)).toEqual(['com.google/google-sheets'])
    expect(googleCatalog('google')).toHaveLength(8)
    setGoogleClientSecret('')
    expect(googleCatalog('google')).toEqual([])
    expect(builtInClient(GMAIL)).toBeUndefined()
  })

  it('install and sign in: shipped client, minimal permissions, stays signed in after refreshing', async () => {
    const { connector, needsSignIn } = await installFromCatalog({ registryName: 'com.google/gmail', optionId: 'remote:0', values: {}, account: 'Privat' })
    expect(needsSignIn).toBe(true)
    expect(connector).toMatchObject({ url: GMAIL, auth: 'oauth', account: 'Privat' })
    let opened!: URL
    const v = await signInConnector(connector.id, { open: async (url) => void (opened = await agree(url)) })
    expect(opened.searchParams.get('client_id')).toBe(builtInClient(GMAIL)!.client_id)
    expect(opened.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.modify')
    expect(opened.searchParams.get('access_type')).toBe('offline')
    expect(opened.searchParams.get('prompt')).toBe('consent select_account')
    expect(v.oauth).toMatchObject({ signedIn: true, hasRefreshToken: true, clientId: null, error: null })
    expect(tokenCalls[0].get('client_secret')).toBe('test-secret')
    // The shipped secret is never stored with the connector
    expect(getConnectorSecret(connector.id, 'oauth', 'client')).not.toContain('test-secret')

    await refreshConnectorToken(connector.id)
    expect(tokenCalls[1].get('grant_type')).toBe('refresh_token')
    expect(tokenCalls[1].get('refresh_token')).toBe('rt_1')
    // Google sends no new refresh token: the old one stays
    expect(getConnector(connector.id).oauth).toMatchObject({ signedIn: true, hasRefreshToken: true, error: null })
  })

  it('an own client ID takes precedence over the shipped one', async () => {
    const c = saveConnector({ name: 'gmail-own', transport: 'http', url: GMAIL, auth: 'oauth', oauthClientId: 'mine', oauthClientSecret: 'my-secret' })
    let opened!: URL
    await signInConnector(c.id, { open: async (url) => void (opened = await agree(url)) })
    expect(opened.searchParams.get('client_id')).toBe('mine')
    expect(opened.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:33418/callback')
    expect(tokenCalls[0].get('client_secret')).toBe('my-secret')
  })
})
