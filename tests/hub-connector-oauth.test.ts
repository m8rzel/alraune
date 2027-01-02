// OAuth for remote connectors against the local fake authorization server from tests/fixtures/echo-mcp.mjs (--oauth):
// discovery (protected resource + AS metadata), dynamic registration, PKCE, loopback redirect, token in
// encrypted storage, header to the harnesses, refresh before expiry, state check, sign-out.
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { noteComputers, queueConnector } from '../src/main/hub/connector-outbox'
import { needsRefresh, otherSignIns, probeChallenge, readSignIn, refreshConnectorToken, refreshExpiringTokens, setClientMetadataUrl, signInConnector, signOutConnector } from '../src/main/hub/connector-oauth'
import { addConnectorAccount, checkConnector, deleteConnector, getActiveConnectors, getConnector, getConnectorSecret, probeMcpServer, saveConnector, setConnectorSecret } from '../src/main/hub/connectors'

const FIXTURE = resolve(__dirname, 'fixtures/echo-mcp.mjs')
let proc: ChildProcess
let mcpUrl = ''
let base = ''

/** Simulates the browser: open the sign-in page, deliver the redirect (code) to the loopback port. */
async function fakeBrowser(url: string, tamper?: (u: URL) => void): Promise<number> {
  const res = await fetch(url, { redirect: 'manual' })
  const loc = res.headers.get('location')
  if (!loc) throw new Error('keine Weiterleitung')
  const u = new URL(loc)
  tamper?.(u)
  return (await fetch(u)).status
}

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-oauth-')), deviceName: 'Test' })
  proc = spawn(process.execPath, [FIXTURE, '--http', '--oauth', '--token-ttl', '120'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
  const first = await new Promise<string>((r) => proc.stdout!.once('data', (d) => r(String(d).split('\n')[0])))
  mcpUrl = JSON.parse(first).url
  base = mcpUrl.replace(/\/mcp$/, '')
})
afterAll(() => {
  proc?.kill()
})

const stats = async () => (await fetch(base + '/stats')).json() as Promise<{ registrations: number; authorizations: number; tokenCalls: number; refreshes: number }>

describe('Connector OAuth', () => {
  it('without sign-in: 401 with notice', async () => {
    const c = saveConnector({ name: 'oauth-ohne', transport: 'http', url: mcpUrl })
    const r = await checkConnector(c.id)
    expect(r.status).toBe('error')
    expect(r.statusDetail).toMatch(/Anmeldung/)
  })

  it('sign-in: discovery, registration, PKCE, token encrypted, header to the harnesses', async () => {
    const c = saveConnector({ name: 'oauth-echo', transport: 'http', url: mcpUrl, auth: 'oauth' })
    expect(c.auth).toBe('oauth')
    expect(c.oauth?.signedIn).toBe(false)
    let opened = ''
    const v = await signInConnector(c.id, {
      open: async (url) => {
        opened = url
        await fakeBrowser(url)
      }
    })
    const u = new URL(opened)
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(u.searchParams.get('resource')).toBe(mcpUrl)
    expect(v.status).toBe('ok')
    expect(v.tools.sort()).toEqual(['leitstand_echo', 'leitstand_write'])
    expect(v.oauth).toMatchObject({ signedIn: true, hasRefreshToken: true, error: null })
    expect(Date.parse(v.oauth!.expiresAt!)).toBeGreaterThan(Date.now())
    expect((await stats()).registrations).toBe(1)

    // Token only encrypted (test encoding), never in hub_connectors or in the view
    const spec = getActiveConnectors().find((x) => x.name === 'oauth-echo')!
    const token = spec.headers!.Authorization.replace('Bearer ', '')
    expect(token).toMatch(/^at_/)
    expect(JSON.stringify(getRepo().db.prepare('SELECT * FROM hub_connectors').all())).not.toContain(token)
    const enc = getRepo().db.prepare("SELECT value_enc FROM hub_connector_secrets WHERE kind = 'oauth'").all() as { value_enc: string }[]
    expect(enc.length).toBe(2) // tokens + client
    expect(enc.map((x) => x.value_enc).join()).not.toContain(token)
    expect(JSON.stringify(getConnector(c.id))).not.toContain(token)
    // The header acts like a static header
    expect(await probeMcpServer(spec)).toContain('leitstand_echo')
  })

  it('refresh before expiry (refresh token), new tokens apply', async () => {
    const id = getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }
    const before = getActiveConnectors().find((x) => x.name === 'oauth-echo')!.headers!.Authorization
    // 120 s lifetime: with a 10 s buffer not yet due, with the default buffer (5 min) it is
    expect(needsRefresh(id.id, 10_000)).toBe(false)
    expect(needsRefresh(id.id)).toBe(true)
    await refreshExpiringTokens()
    const after = getActiveConnectors().find((x) => x.name === 'oauth-echo')!
    expect(after.headers!.Authorization).not.toBe(before)
    expect((await stats()).refreshes).toBe(1)
    expect(await probeMcpServer(after)).toContain('leitstand_echo')
    expect(getConnector(id.id).oauth?.error).toBeNull()
  })

  it('simultaneous refresh runs only once per connector', async () => {
    const id = (getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }).id
    const before = (await stats()).refreshes
    // Without a lock the second call would send the already used refresh token → invalid_grant → sign-out
    await Promise.all([refreshConnectorToken(id), refreshConnectorToken(id), refreshConnectorToken(id)])
    expect((await stats()).refreshes).toBe(before + 1)
    expect(getConnector(id).oauth).toMatchObject({ signedIn: true, error: null })
    expect(await probeMcpServer(getActiveConnectors().find((x) => x.name === 'oauth-echo')!)).toContain('leitstand_echo')
  })

  it('re-sign-in: cancelling keeps the old tokens, success replaces them', async () => {
    const id = (getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }).id
    const header = () => getActiveConnectors().find((x) => x.name === 'oauth-echo')!.headers!.Authorization
    const old = header()
    // Browser closed (no redirect) → timeout
    await expect(signInConnector(id, { open: async () => undefined, timeoutMs: 300 })).rejects.toThrow(/Zeitlimit/)
    expect(header()).toBe(old)
    expect(getConnector(id).oauth?.signedIn).toBe(true)
    // Foreign state → rejected, timeout, old sign-in stays
    await expect(signInConnector(id, { open: async (url) => void (await fakeBrowser(url, (u) => u.searchParams.set('state', 'fremd'))), timeoutMs: 500 })).rejects.toThrow(/state/)
    expect(header()).toBe(old)
    expect(await probeMcpServer(getActiveConnectors().find((x) => x.name === 'oauth-echo')!)).toContain('leitstand_echo')
    // Successful re-sign-in replaces
    const v = await signInConnector(id, { open: async (url) => void (await fakeBrowser(url)) })
    expect(v.status).toBe('ok')
    expect(header()).not.toBe(old)
    expect(v.oauth).toMatchObject({ signedIn: true, error: null })
  })

  it('two accounts of one service: separate sign-ins, signing one out leaves the other', async () => {
    const open = async (url: string) => void (await fakeBrowser(url))
    const a = saveConnector({ name: 'post', transport: 'http', url: mcpUrl, auth: 'oauth' })
    await signInConnector(a.id, { open })
    const b = addConnectorAccount({ id: a.id, account: 'Arbeit', currentAccount: 'Privat' })
    expect(b.oauth?.signedIn).toBe(false)
    expect((await signInConnector(b.id, { open })).status).toBe('ok')
    const header = (name: string) => getActiveConnectors().find((x) => x.name === name)?.headers?.Authorization
    expect(header('post')).toMatch(/^Bearer at_/)
    expect(header('post-arbeit')).toMatch(/^Bearer at_/)
    expect(header('post')).not.toBe(header('post-arbeit'))
    // Refreshing and signing out only concern the one account
    const keep = header('post')
    await refreshConnectorToken(b.id)
    signOutConnector(b.id)
    expect(header('post')).toBe(keep)
    expect(await probeMcpServer(getActiveConnectors().find((x) => x.name === 'post')!)).toContain('leitstand_echo')
    deleteConnector(a.id)
    deleteConnector(b.id)
  })

  it('redirect with wrong state or without code: 400, keep waiting; only the correct state finishes', async () => {
    const c = saveConnector({ name: 'oauth-wait', transport: 'http', url: mcpUrl, auth: 'oauth' })
    const statuses: number[] = []
    const v = await signInConnector(c.id, {
      open: async (url) => {
        const callback = new URL(new URL(url).searchParams.get('redirect_uri')!)
        statuses.push((await fetch(`${callback}?code=x&state=fremd`)).status) // foreign state
        statuses.push((await fetch(`${callback}?error=access_denied`)).status) // error without state does not abort
        callback.searchParams.set('state', new URL(url).searchParams.get('state')!)
        statuses.push((await fetch(callback)).status) // correct state, but no code
        statuses.push(await fakeBrowser(url)) // real redirect
      },
      timeoutMs: 5000
    })
    expect(statuses).toEqual([400, 400, 400, 200])
    expect(v.oauth).toMatchObject({ signedIn: true, error: null })
  })

  it('wrong state is rejected, error without code in the text', async () => {
    const c = saveConnector({ name: 'oauth-state', transport: 'http', url: mcpUrl, auth: 'oauth' })
    await expect(signInConnector(c.id, { open: async (url) => void (await fakeBrowser(url, (u) => u.searchParams.set('state', 'fremd'))), timeoutMs: 500 })).rejects.toThrow(/state/)
    expect(getConnector(c.id).oauth?.signedIn).toBe(false)
    expect(getConnector(c.id).oauth?.error).toMatch(/state/)
  })

  it('sign-out deletes token and client; refresh without refresh token requires a new sign-in', async () => {
    const id = (getRepo().db.prepare("SELECT id FROM hub_connectors WHERE name = 'oauth-echo'").get() as { id: string }).id
    const v = signOutConnector(id)
    expect(v.oauth?.signedIn).toBe(false)
    expect(getRepo().db.prepare("SELECT COUNT(*) AS n FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth'").get(id)).toEqual({ n: 0 })
    expect(getActiveConnectors().find((x) => x.name === 'oauth-echo')?.headers).toBeUndefined()
    // URL change or OAuth off also deletes
    saveConnector({ id, name: 'oauth-echo', transport: 'http', url: mcpUrl, auth: 'none' })
    expect(getConnector(id).auth).toBe('none')
    expect(getConnector(id).oauth).toBeUndefined()
  })

  it('own client ID: fixed redirect, no registration', async () => {
    const c = saveConnector({ name: 'oauth-own', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'mein-client' })
    expect(c.oauth?.clientId).toBe('mein-client')
    expect(c.oauth?.redirectUrl).toBe('http://127.0.0.1:33418/callback')
    let opened = ''
    // The fake server does not know the client → it rejects (400); important: no registration happened
    const regBefore = (await stats()).registrations
    await expect(
      signInConnector(c.id, {
        open: async (url) => {
          opened = url
          await fakeBrowser(url).catch(() => undefined)
        },
        timeoutMs: 1500
      })
    ).rejects.toThrow()
    expect(new URL(opened).searchParams.get('client_id')).toBe('mein-client')
    expect(new URL(opened).searchParams.get('redirect_uri')).toBe('http://127.0.0.1:33418/callback')
    expect((await stats()).registrations).toBe(regBefore)
  })

  // Here and not in connector-share.test.ts: only one file at a time can use the fixed port
  it('own client and another computer: same client, fixed port twice in a row, separate tokens that renew on their own', async () => {
    await fetch(`${base}/control`, { method: 'POST', body: JSON.stringify({ clients: { mine: { redirect_uris: ['http://127.0.0.1:33418/callback'], secret: 's3' } } }) })
    noteComputers([{ id: 'n-mini', name: 'Mac mini', running: true }])
    const c = saveConnector({ name: 'oauth-two', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'own', oauthClientId: 'mine', oauthClientSecret: 's3' })
    queueConnector(c.id)
    const regBefore = (await stats()).registrations
    await signInConnector(c.id, { open: async (url) => void (await fakeBrowser(url)), timeoutMs: 5000 })
    await otherSignIns(c.id)
    expect((await stats()).registrations).toBe(regBefore)
    const token = (slot = '') => readSignIn(c.id, slot)!.tokens.access_token
    const before = [token(), token('@n-mini')]
    await refreshConnectorToken(c.id, '@n-mini')
    await refreshConnectorToken(c.id)
    expect(new Set([...before, token(), token('@n-mini')]).size).toBe(4)
    expect((await checkConnector(c.id)).status).toBe('ok')
    deleteConnector(c.id)
    noteComputers([])
  })

  it('order per specification: 401 with WWW-Authenticate names the metadata; foreign http addresses do not count', async () => {
    const c = await probeChallenge(mcpUrl)
    expect(c.resourceMetadataUrl?.href).toBe(`${base}/.well-known/oauth-protected-resource/mcp`)
    const fake = (header: string) => (async () => new Response('{}', { status: 401, headers: { 'WWW-Authenticate': header } })) as unknown as typeof fetch
    expect(await probeChallenge('https://mcp.example.com/mcp', fake('Bearer resource_metadata="http://boese.example/meta", scope="files:read files:write"'))).toEqual({ scope: 'files:read files:write' })
    expect((await probeChallenge('https://mcp.example.com/mcp', fake('Bearer resource_metadata="https://auth.example.com/meta"'))).resourceMetadataUrl?.href).toBe('https://auth.example.com/meta')
    expect(await probeChallenge('https://mcp.example.com/mcp', (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)).toEqual({})
  })

  it('client secret for own client ID: encrypted, never visible, goes away with the client ID', () => {
    const c = saveConnector({ name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'vertraulich', oauthClientSecret: 's3cr3t-wert' })
    expect(c.oauth?.hasClientSecret).toBe(true)
    expect(JSON.stringify(c)).not.toContain('s3cr3t-wert')
    const enc = getRepo().db.prepare("SELECT value_enc FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'client'").get(c.id) as { value_enc: string }
    expect(enc.value_enc).not.toContain('s3cr3t-wert')
    // leave empty = keep
    expect(saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'vertraulich' }).oauth?.hasClientSecret).toBe(true)
    // different client ID: old secret no longer fits
    expect(saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer' }).oauth?.hasClientSecret).toBe(false)
    saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer', oauthClientSecret: 'zwei' })
    // explicitly delete, likewise without OAuth
    expect(saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer', oauthClientSecret: null }).oauth?.hasClientSecret).toBe(false)
    saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'anderer', oauthClientSecret: 'drei' })
    saveConnector({ id: c.id, name: 'oauth-secret', transport: 'http', url: mcpUrl, auth: 'none' })
    expect(getRepo().db.prepare("SELECT 1 FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'client'").get(c.id)).toBeUndefined()
  })

  // ---------- Registration in specification order (test authorization server controllable via /control) ----------
  const control = async (c: Record<string, unknown>) => (await fetch(base + '/control', { method: 'POST', body: JSON.stringify(c) })).json()
  const signIn = (id: string) => signInConnector(id, { open: async (url) => void (await fakeBrowser(url)), timeoutMs: 5000 })

  it('dynamic registration registers as a native app', async () => {
    const c = saveConnector({ name: 'oauth-native', transport: 'http', url: mcpUrl, auth: 'oauth' })
    expect((await signIn(c.id)).oauth?.signedIn).toBe(true)
    expect(await (await fetch(base + '/last-registration')).json()).toMatchObject({ application_type: 'native', token_endpoint_auth_method: 'none' })
  })

  it('own confidential client: secret at token exchange, no registration, secret not stored twice', async () => {
    await control({ clients: { 'firmen-client': { redirect_uris: ['http://127.0.0.1:33418/callback'], secret: 'firmen-geheim' } } })
    const c = saveConnector({ name: 'oauth-firma', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'firmen-client', oauthClientSecret: 'firmen-geheim' })
    expect(c.oauth?.clientMode).toBe('own')
    const reg = (await stats()).registrations
    expect((await signIn(c.id)).oauth?.signedIn).toBe(true)
    expect((await stats()).registrations).toBe(reg)
    // bound to the issuer, without a secret copy
    const stored = JSON.parse(getConnectorSecret(c.id, 'oauth', 'client') ?? '{}')
    expect(stored).toEqual({ client_id: 'firmen-client', issuer: base })
    // Legacy data with a secret copy in the binding: removed on the next read
    setConnectorSecret(c.id, 'oauth', 'client', JSON.stringify({ client_id: 'firmen-client', client_secret: 'alt-kopie', issuer: base }))
    await refreshConnectorToken(c.id)
    expect(JSON.parse(getConnectorSecret(c.id, 'oauth', 'client') ?? '{}')).toEqual({ client_id: 'firmen-client', issuer: base })
    // wrong secret → the provider rejects, message without the secret
    saveConnector({ id: c.id, name: 'oauth-firma', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'firmen-client', oauthClientSecret: 'falsch-xyz' })
    const err = await signIn(c.id).catch((e: Error) => e.message)
    expect(String(err)).not.toContain('falsch-xyz')
    expect(getConnector(c.id).oauth?.error).toBeTruthy()
  })

  it('published identity: only with a configured address and if the server accepts it; otherwise registration', async () => {
    expect(() => setClientMetadataUrl('http://example.com/client.json')).toThrow(/https/)
    expect(() => setClientMetadataUrl('https://example.com/')).toThrow(/Pfad/)
    // without address: skipped, registration happens
    await control({ cimd: true })
    const a = saveConnector({ name: 'oauth-cimd', transport: 'http', url: mcpUrl, auth: 'oauth' })
    let reg = (await stats()).registrations
    await signIn(a.id)
    expect((await stats()).registrations).toBe(reg + 1)
    // with address: the address is the client ID, no registration
    setClientMetadataUrl('https://alraune.example/client.json')
    const b = saveConnector({ name: 'oauth-cimd2', transport: 'http', url: mcpUrl, auth: 'oauth' })
    reg = (await stats()).registrations
    let opened = ''
    await signInConnector(b.id, { open: async (url) => ((opened = url), void (await fakeBrowser(url))), timeoutMs: 5000 })
    expect(new URL(opened).searchParams.get('client_id')).toBe('https://alraune.example/client.json')
    expect((await stats()).registrations).toBe(reg)
    // "Register automatically" skips the published identity
    const d = saveConnector({ name: 'oauth-dcr', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'dynamic' })
    expect(d.oauth?.clientMode).toBe('dynamic')
    await signIn(d.id)
    expect((await stats()).registrations).toBe(reg + 1)
    // "Published identity" forced, server does not accept it → clear message, no registration
    await control({ cimd: false })
    try {
      const e = saveConnector({ name: 'oauth-pub', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'published' })
      const r2 = (await stats()).registrations
      await expect(signIn(e.id)).rejects.toThrow(/nimmt keine veröffentlichte Identität an/)
      expect((await stats()).registrations).toBe(r2)
      // Address cleared: b's stored identity no longer applies, normal registration happens
      setClientMetadataUrl('')
      await expect(signIn(e.id)).rejects.toThrow(/keine Adresse eingestellt/)
      await control({ cimd: true })
      let o2 = ''
      await signInConnector(b.id, { open: async (url) => ((o2 = url), void (await fakeBrowser(url))), timeoutMs: 5000 })
      expect(new URL(o2).searchParams.get('client_id')).not.toBe('https://alraune.example/client.json')
    } finally {
      setClientMetadataUrl('')
      await control({ cimd: false })
    }
  })

  it('without registration at the provider and without own data: asks for an own client ID', async () => {
    await control({ dcr: false })
    try {
      const c = saveConnector({ name: 'oauth-nodcr', transport: 'http', url: mcpUrl, auth: 'oauth' })
      await expect(signIn(c.id)).rejects.toThrow(/eigenen Client mit Client-ID/)
    } finally {
      await control({ dcr: true })
    }
  })

  it('issuer change: refresh requires a new sign-in, new sign-in registers with the new issuer', async () => {
    const c = saveConnector({ name: 'oauth-wechsel', transport: 'http', url: mcpUrl, auth: 'oauth' })
    await signIn(c.id)
    expect(getConnector(c.id).oauth?.issuer).toBe(base)
    await control({ as: 'as2' })
    try {
      await expect(refreshConnectorToken(c.id)).rejects.toThrow(/neu anmelden/)
      const reg = (await stats()).registrations
      const v = await signIn(c.id)
      expect(v.oauth?.signedIn).toBe(true)
      expect(v.oauth?.issuer).toBe(`${base}/as2`)
      expect((await stats()).registrations).toBe(reg + 1)
      // own client, bound to the old issuer: do not replace silently
      await control({ as: '', clients: { 'gebunden': { redirect_uris: ['http://127.0.0.1:33418/callback'] } } })
      const o = saveConnector({ name: 'oauth-gebunden', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientId: 'gebunden' })
      await signIn(o.id)
      await control({ as: 'as2' })
      const regBefore = (await stats()).registrations
      await expect(signIn(o.id)).rejects.toThrow(/anderen Anmeldedienst/)
      // no orphaned registration at the new provider
      expect((await stats()).registrations).toBe(regBefore)
      // published identity: valid for every issuer – after the change "sign in again" works directly
      await control({ as: '', cimd: true })
      setClientMetadataUrl('https://alraune.example/client.json')
      const p = saveConnector({ name: 'oauth-pub-wechsel', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'published' })
      await signIn(p.id)
      await control({ as: 'as2' })
      const r3 = (await stats()).registrations
      expect((await signIn(p.id)).oauth?.issuer).toBe(`${base}/as2`)
      expect((await stats()).registrations).toBe(r3)
      // Refresh then works without a new sign-in
      await refreshConnectorToken(p.id)
      expect(getConnector(p.id).oauth?.signedIn).toBe(true)
    } finally {
      setClientMetadataUrl('')
      await control({ as: '', cimd: false })
    }
  })

  it('headers: with OAuth no own Authorization', () => {
    const h = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `X-K${i}`, value: 'v' }))
    // Limit only in the dialog: imports with more headers stay savable
    expect(saveConnector({ name: 'k5', transport: 'http', url: mcpUrl, headers: h(5) }).headers).toHaveLength(5)
    expect(() => saveConnector({ name: 'k-auth', transport: 'http', url: mcpUrl, auth: 'oauth', headers: [{ key: 'authorization', value: 'Bearer x' }] })).toThrow(/Authorization/)
    expect(() => saveConnector({ name: 'k-own', transport: 'http', url: mcpUrl, auth: 'oauth', oauthClientMode: 'own' })).toThrow(/Client-ID/)
  })
})
