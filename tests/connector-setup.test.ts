// "Set up with agent": tools only in setup chats, keys hidden from the agent, new targets only with the user's yes.
import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { setBrowserDriver, type BrowserDriver } from '../src/main/browser/driver'
import { looksSecret, maskSecrets, resolveHidden } from '../src/main/browser/secret-mask'
import { setCatalogBase } from '../src/main/hub/connector-catalog'
import { connectorSetupRules } from '../src/main/hub/connector-setup'
import { getConnectorSetup, setConnectorSetup, type ConnectorSetup } from '../src/main/hub/connector-setup-state'
import { getConnector, getConnectorSecret, listConnectors, saveConnector } from '../src/main/hub/connectors'
import { buildThreadMcpServer } from '../src/main/mcp/server'
import { answerDecision } from '../src/main/services/decisions'
import { needsManualSetup } from '../src/shared/connector-setup'

const KEY = 'lin_api_Zk3Tq8WvB1nM5xYd7RfPaL2c'
let projectId: string
let http: Server
let base: string
/** Last Authorization header the MCP server saw. */
let auth: string | undefined

beforeAll(async () => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-setup-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp' }).id
  http = createServer((req, res) => {
    const json = (body: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (req.url?.startsWith('/v0.1/')) {
      const header = { name: 'Authorization', value: 'Bearer {api_key}', isSecret: true, isRequired: true, description: 'API key' }
      const server = { name: 'app.demo/mcp', title: 'Demo', version: '1.0.0', websiteUrl: 'https://demo.app', remotes: [{ type: 'streamable-http', url: `${base}/mcp`, headers: [header] }, { type: 'streamable-http', url: 'https://{tenant}.demo.app/mcp' }] }
      return json({ server, _meta: {} })
    }
    let raw = ''
    req.on('data', (d) => (raw += d)).on('end', () => {
      auth = req.headers.authorization
      if (auth !== `Bearer ${KEY}`) return json({ error: 'no' }, 403)
      const m = JSON.parse(raw || '{}') as { id?: number; method?: string; params?: { protocolVersion?: string } }
      if (m.id === undefined) return res.writeHead(202).end()
      json({ jsonrpc: '2.0', id: m.id, result: m.method === 'initialize' ? { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'demo', version: '1' } } : { tools: [{ name: 'list', inputSchema: { type: 'object' } }] } })
    })
  })
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  setCatalogBase(base)
})
afterAll(() => {
  setBrowserDriver(null)
  http.close()
})
beforeEach(() => {
  getRepo().db.prepare('DELETE FROM hub_connectors').run()
  auth = undefined
})

const thread = (setup?: Partial<ConnectorSetup>) => {
  const t = getRepo().createThread({ projectId, title: 'Setup', harness: 'claude-code' })
  if (setup) setConnectorSetup(t.id, { connectorId: null, catalog: null, title: 'Demo', fields: [], browser: 'builtin', ...setup })
  return t.id
}
const fromCatalog = (optionId: string) => thread({ catalog: { registryName: 'app.demo/mcp', version: '1.0.0', optionId, account: '' } })
async function client(threadId: string) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  const c = new Client({ name: 'test', version: '1' })
  await Promise.all([buildThreadMcpServer({ projectId, threadId }).connect(a), c.connect(b)])
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean }
    return { text: r.content.map((x) => x.text).join('\n'), isError: !!r.isError }
  }
  return { call, tools: async () => (await c.listTools()).tools.map((t) => t.name) }
}
/** Answers the next open card of the thread and returns its question. */
async function answer(threadId: string, option: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const d = getRepo().listThreadDecisions(threadId).find((x) => x.status === 'open')
    if (d) {
      answerDecision(d.id, option)
      return d.question
    }
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error('no card')
}

describe('hiding keys', () => {
  it('recognizes keys, leaves names, addresses and hosts alone', () => {
    for (const s of [KEY, 'GOCSPX-a1B2c3D4e5F6g7H8', 'a3f1c2d4e5b60718293a4b5c6d7e8f90', '3f2b8c1e-1d2c-4b5a-9e8f-7a6b5c4d3e2f', 'abC8Q~xYz1234567890.abcdefGHIJ_klmnop']) expect(looksSecret(s), s).toBe(true)
    for (const s of ['alraune-518607', 'my-long-project-name-518607', 'docs/getting-started/step-2', '924840442832-abc1def.apps.googleusercontent.com', 'marcel@example-company.com', '12345678901234567890123', 'Internationalization']) expect(looksSecret(s), s).toBe(false)
  })

  it('replaces them with placeholders that only the main process resolves', () => {
    const m = maskSecrets('t1', `[e3] textbox "Key" = "${KEY}"\nclient_secret=${KEY}.\n[e4] link "Docs" → https://demo.app/a/3f2b8c1e-1d2c-4b5a-9e8f-7a6b5c4d3e2f?token=abc`)
    expect(m.text).not.toContain(KEY)
    expect(m.text).toContain('[e3] textbox "Key" = "{{hidden-1}}"\nclient_secret={{hidden-1}}.')
    expect(m.text).toContain('3f2b8c1e-1d2c-4b5a-9e8f-7a6b5c4d3e2f?token=hidden')
    expect(resolveHidden('t1', 'Bearer {{hidden-1}}')).toBe(`Bearer ${KEY}`)
    expect(() => resolveHidden('t2', '{{hidden-1}}')).toThrow(/not known/)
    // Cut off by the page: hidden, but not offered as a value
    expect(maskSecrets('t3', `${KEY}…`).text).toBe('(hidden, cut off)')
  })
})

describe('setup chat', () => {
  it('tools and rules exist only there', async () => {
    const other = thread()
    expect((await (await client(other)).tools()).filter((n) => n.startsWith('connector_setup'))).toEqual([])
    expect(connectorSetupRules(other)).toBe('')
    const id = fromCatalog('remote:0')
    expect((await (await client(id)).tools()).filter((n) => n.startsWith('connector_setup'))).toHaveLength(3)
    expect(connectorSetupRules(id)).toContain('"Demo"')
  })

  it('browser: the agent sees a placeholder, no screenshot while a key is visible; saving adds the catalog entry', async () => {
    const id = fromCatalog('remote:0')
    const page = { url: `${base}/keys`, title: 'Keys' }
    setBrowserDriver({ open: async () => page, has: () => true, state: () => page, evaluate: async () => ({ ...page, text: `Your new key: ${KEY}`, elements: [], moreElements: 0 }), takeBlocked: () => null, close: () => {} } as unknown as BrowserDriver)
    const c = await client(id)
    const opened = c.call('browser_open', { url: page.url })
    await answer(id, 'o1')
    await opened
    const snap = await c.call('browser_snapshot')
    expect(snap.text).toContain('Your new key: {{hidden-1}}')
    expect(snap.text).not.toContain(KEY)
    expect(await c.call('browser_screenshot')).toMatchObject({ isError: true, text: expect.stringContaining('No screenshot') })

    expect((await c.call('connector_setup_status')).text).toContain('Bearer {api_key}')
    const saved = await c.call('connector_setup_save', { values: [{ name: 'Authorization', value: '{{hidden-1}}' }] })
    expect(saved).toMatchObject({ isError: false, text: expect.stringContaining('Check: connected') })
    expect(saved.text).not.toContain(KEY)
    expect(auth).toBe(`Bearer ${KEY}`)
    expect(listConnectors()).toMatchObject([{ status: 'ok', origin: { kind: 'registry', label: 'app.demo/mcp' } }])
    expect(getConnectorSetup(id)?.connectorId).toBe(listConnectors()[0].id)
    // Messages of the chat never contain the key either
    expect(JSON.stringify(getRepo().listMessages(projectId, id))).not.toContain(KEY)
  })

  it('own OAuth client: stored with its secret, other values stay', async () => {
    const con = saveConnector({ name: 'crm', transport: 'http', url: `${base}/mcp`, auth: 'oauth', headers: [{ key: 'X-Version', value: '7' }] })
    const c = await client(thread({ connectorId: con.id }))
    const r = await c.call('connector_setup_save', { oauth_client_id: 'app-1', oauth_client_secret: 'shh-secret' })
    expect(r.text).toContain('connector_setup_sign_in')
    expect(r.text).not.toContain('shh-secret')
    expect(getConnector(con.id)).toMatchObject({ headers: [{ key: 'X-Version', hasValue: true }], oauth: { clientId: 'app-1', clientMode: 'own', hasClientSecret: true } })
    expect(getConnectorSecret(con.id, 'client', 'secret')).toBe('shh-secret')
  })

  it('new address: only with a yes, and stored values do not go to another server', async () => {
    const con = saveConnector({ name: 'crm', transport: 'http', url: `${base}/mcp`, headers: [{ key: 'Authorization', value: 'Bearer old' }] })
    const id = thread({ connectorId: con.id })
    const c = await client(id)
    const other = base.replace('127.0.0.1', 'localhost') + '/mcp'
    const denied = c.call('connector_setup_save', { url: other })
    expect(await answer(id, 'o2')).toContain(other)
    expect(await denied).toMatchObject({ isError: true })
    expect(getConnector(con.id).url).toBe(`${base}/mcp`)
    const allowed = c.call('connector_setup_save', { url: other })
    await answer(id, 'o1')
    await allowed
    expect(getConnector(con.id)).toMatchObject({ url: other, headers: [] })
    expect(auth).toBeUndefined()
  })

  it('catalog entry with placeholders in the address: added with the confirmed address', async () => {
    const id = fromCatalog('remote:1')
    const c = await client(id)
    expect(await c.call('connector_setup_save', { values: [] })).toMatchObject({ isError: true })
    const r = c.call('connector_setup_save', { url: `${base}/mcp`, values: [{ name: 'Authorization', value: `Bearer ${KEY}` }] })
    await answer(id, 'o1')
    expect((await r).text).toContain('Check: connected')
    expect(listConnectors()).toMatchObject([{ name: 'demo', url: `${base}/mcp`, origin: { kind: 'manual' } }])
  })

  it('the button shows where something has to be entered by hand', () => {
    const c = { headers: [], env: [], status: 'ok' as const, auth: 'none' as const }
    expect(needsManualSetup(c)).toBe(false)
    expect(needsManualSetup({ ...c, status: 'error' })).toBe(true)
    expect(needsManualSetup({ ...c, env: [{ key: 'API_KEY', hasValue: false }] })).toBe(true)
    // Not signed in yet: "Sign in" is enough; a failed sign-in (no automatic registration) needs an own client
    const oauth = { signedIn: false, expiresAt: null, hasRefreshToken: false, issuer: null, clientId: null, clientMode: 'auto' as const, hasClientSecret: false, redirectUrl: null, error: null }
    expect(needsManualSetup({ ...c, status: 'error', auth: 'oauth', oauth })).toBe(false)
    expect(needsManualSetup({ ...c, status: 'error', auth: 'oauth', oauth: { ...oauth, error: 'x' } })).toBe(true)
  })
})
