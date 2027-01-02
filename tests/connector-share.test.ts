// "Also add on my other devices": two devices with their own database and their own encryption, connected by the real peer server.
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { type ChildProcess, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { createConnectorReceiver, createConnectorShare, routeTo, type ConnectorReceiver, type ConnectorShare } from '../src/main/handoff/connector-share'
import { openFrom, ownDeviceKey, pairingCode, sealFor } from '../src/main/handoff/pairing'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { parseStatus, type TailnetStatus } from '../src/main/handoff/tailscale'
import { heldBy, confirmKey, noteComputers, noteShownKey, otherComputers, pairedKey, pairings, dropQueued, queueConnector, queuedConnectors, resetComputersForTests, setOutboxSender } from '../src/main/hub/connector-outbox'
import { otherSignIns, refreshConnectorToken, signInConnector, signOutConnector } from '../src/main/hub/connector-oauth'
import { packConnector, receiveConnector } from '../src/main/hub/connector-transfer'
import { checkConnector, connectorSecrets, deleteConnector, getConnector, getConnectorSecret, listConnectors, saveConnector, setConnectorScope, setConnectorSecret, setSecretCipher } from '../src/main/hub/connectors'
import { tempRoot } from './handoff-fixture'

const KEY = 'sk-very-secret-value-1234567890abcdef'
const MINI = { ID: 'n-mini', HostName: 'Mac mini', OS: 'macOS', Online: true, TailscaleIPs: ['127.0.0.1'], UserID: 1 }
const tailnet = (mini: Record<string, unknown> | null = MINI, self: Record<string, unknown> = {}): TailnetStatus =>
  parseStatus({ BackendState: 'Running', Self: { ID: 'n-book', HostName: 'MacBook', TailscaleIPs: ['127.0.0.1'], UserID: 1, ...self }, Peer: mini ? { x: mini } : {}, User: { 1: { LoginName: 'me@example.com' } } })

const cleanup: (() => unknown)[] = []
let root: string
let server: PeerServer | null
let port: number
let status: TailnetStatus
let share: ConnectorShare
let events: { type: string; payload: unknown }[]
let login: string
let approve: boolean
/** What arrived over there, opened; wire = as it was sent */
let bodies: string[]
let wire: string[]
let receiver: ConnectorReceiver

// Each device has its own key: what was encrypted on one cannot be read on the other
function use(device: 'book' | 'mini'): void {
  initContext({ dataDir: join(root, device), deviceName: device })
  setSecretCipher({
    encrypt: (p) => `${device}:${Buffer.from(p).reverse().toString('hex')}`,
    decrypt: (s) => {
      if (!s.startsWith(`${device}:`)) throw new Error('other keychain')
      return Buffer.from(s.slice(device.length + 1), 'hex').reverse().toString()
    }
  })
}
function on<T>(device: 'book' | 'mini', fn: () => T): T {
  use(device)
  try {
    return fn()
  } finally {
    use('book')
  }
}

/** Like on, for something that takes a while */
async function during<T>(device: 'book' | 'mini', fn: () => Promise<T>): Promise<T> {
  use(device)
  try {
    return await fn()
  } finally {
    use('book')
  }
}

const seenOnBook = async (pair = true) => {
  const key = await during('mini', ownDeviceKey)
  noteComputers([{ id: 'n-mini', name: 'Mac mini', running: true, key }])
  if (pair) confirmKey('n-mini', key)
}
const seenOnMini = async (pair = true) => {
  const key = await during('book', ownDeviceKey)
  on('mini', () => {
    noteComputers([{ id: 'n-book', name: 'MacBook', running: true, key }])
    if (pair) confirmKey('n-book', key)
  })
}

async function startMini(): Promise<void> {
  server = await startPeerServer({
    host: '127.0.0.1',
    port,
    repo: on('mini', getRepo),
    dataDir: join(root, 'mini'),
    home: root,
    deviceName: 'Mac mini',
    verifier: async () => (login === 'me@example.com' ? { loginName: login, nodeId: 'n-book', nodeName: 'MacBook' } : null),
    connectors: { key: () => during('mini', receiver.key), receive: (sealed, who) => (wire.push(JSON.stringify(sealed)), during('mini', () => receiver.receive(sealed, who))) }
  })
  port = server.port
}
const stopMini = async () => {
  await server?.close()
  server = null
}

beforeEach(async () => {
  root = tempRoot()
  mkdirSync(join(root, 'book'), { recursive: true })
  mkdirSync(join(root, 'mini'), { recursive: true })
  port = 0
  login = 'me@example.com'
  approve = false
  bodies = []
  wire = []
  receiver = createConnectorReceiver((c, who) => (bodies.push(JSON.stringify(c)), receiveConnector(c, who.nodeName!, approve, who.nodeId!).result), async () => undefined)
  events = []
  status = tailnet()
  resetComputersForTests()
  await startMini()
  await seenOnMini()
  await seenOnBook()
  share = createConnectorShare({ status: async () => status, port: () => port, changed: () => undefined, event: (type, payload) => void events.push({ type, payload }), add: (c, deviceId) => receiveConnector(c, 'Mac mini', false, deviceId).result, timeoutMs: 2000, retryMs: 0 })
})
afterEach(async () => {
  setOutboxSender(null)
  await stopMini()
  while (cleanup.length) await cleanup.pop()!()
  setSecretCipher(null)
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const add = (over: Partial<Parameters<typeof saveConnector>[0]> = {}) => saveConnector({ name: 'crm', transport: 'http', url: 'https://crm.example.com/mcp', headers: [{ key: 'Authorization', value: `Bearer ${KEY}` }], ...over })
const send = (id: string, force = false) => (queueConnector(id, { force }), share.flush(id))
const onMini = () => on('mini', listConnectors)
const pending = (id: string) => getConnector(id).pending

describe('add a connector on the other devices too', () => {
  it('hands over address and key, encrypted anew over there, and it is switched on', async () => {
    const c = add()
    expect(await send(c.id)).toEqual([{ device: 'Mac mini', result: 'added' }])
    const [there] = onMini()
    expect(there).toMatchObject({ name: 'crm', url: 'https://crm.example.com/mcp', enabled: true, handoffFrom: null, origin: { kind: 'device', label: 'MacBook', verified: false } })
    expect(on('mini', () => connectorSecrets(there.id, 'header'))).toEqual({ Authorization: `Bearer ${KEY}` })
    const raw = on('mini', () => getRepo().db.prepare('SELECT value_enc FROM hub_connector_secrets').pluck().all() as string[])
    expect(raw.every((v) => v.startsWith('mini:'))).toBe(true)
    expect(pending(c.id)).toEqual([])
    expect(queuedConnectors()).toEqual([])
  })

  it('checkbox off: nothing is queued, nothing is sent', async () => {
    const c = add()
    expect(await share.flush()).toEqual([])
    expect(pending(c.id)).toEqual([])
    expect(bodies).toEqual([])
    expect(onMini()).toEqual([])
  })

  it('offers only computers the app was seen on, also while they are off', () => {
    noteComputers([{ id: 'n-mini', name: 'Mac mini', running: false }, { id: 'n-phone', name: 'iPhone', running: false }])
    expect(otherComputers()).toEqual([{ id: 'n-mini', name: 'Mac mini' }])
    noteComputers([{ id: 'n-phone', name: 'iPhone', running: false }])
    expect(otherComputers()).toEqual([])
  })

  it('without another computer nothing waits', () => {
    noteComputers([])
    const c = add()
    queueConnector(c.id)
    expect(queuedConnectors()).toEqual([])
  })

  it('device off: shows what is waiting and sends it once it is back', async () => {
    status = tailnet({ ...MINI, Online: false })
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'offline' }])
    // Online, but the app is not running
    await stopMini()
    status = tailnet()
    await share.flush()
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'offline' }])
    await startMini()
    use('book')
    expect(await share.flush()).toEqual([{ device: 'Mac mini', result: 'added' }])
    expect(onMini().map((x) => x.name)).toEqual(['crm'])
    expect(pending(c.id)).toEqual([])
  })

  it('removed before it could be sent: never arrives', async () => {
    status = tailnet({ ...MINI, Online: false })
    const c = add()
    await send(c.id)
    deleteConnector(c.id)
    status = tailnet()
    expect(await share.flush()).toEqual([])
    expect(queuedConnectors()).toEqual([])
    expect(onMini()).toEqual([])
  })

  it('removed while the other computer is being asked: no key leaves', async () => {
    const c = add()
    let asked = 0
    const s = createConnectorShare({ status: async () => (++asked === 2 && deleteConnector(c.id), status), port: () => port, changed: () => undefined, event: () => undefined, add: () => 'added' })
    queueConnector(c.id)
    expect(await s.flush(c.id)).toEqual([])
    expect(asked).toBe(2)
    expect(bodies).toEqual([])
  })

  it('already there by name, by address or by command: nothing is overwritten or doubled', async () => {
    on('mini', () => {
      saveConnector({ name: 'crm', transport: 'http', url: 'https://crm.example.com/mcp', headers: [{ key: 'Authorization', value: 'own' }] })
      saveConnector({ name: 'wiki-old', transport: 'http', url: 'https://wiki.example.com/mcp/' })
      saveConnector({ name: 'time-old', transport: 'stdio', command: 'node', args: ['time.js'] })
      saveConnector({ name: 'db-a', transport: 'stdio', command: 'node', args: ['db.js'], env: [{ key: 'DB', value: 'a' }] })
    })
    const exists = [{ device: 'Mac mini', result: 'exists' }]
    expect(await send(add().id)).toEqual(exists)
    expect(await send(add({ name: 'wiki', url: 'https://wiki.example.com/mcp', headers: [] }).id)).toEqual(exists)
    expect(await send(add({ name: 'time', transport: 'stdio', url: null, command: 'node', args: ['time.js'] }).id)).toEqual(exists)
    expect(onMini()).toHaveLength(4)
    expect(on('mini', () => connectorSecrets(listConnectors().find((c) => c.name === 'crm')!.id, 'header'))).toEqual({ Authorization: 'own' })
    // Same program with another database is another connection
    expect(await send(add({ name: 'db-b', transport: 'stdio', url: null, command: 'node', args: ['db.js'], env: [{ key: 'DB', value: 'b' }] }).id)).toEqual([{ device: 'Mac mini', result: 'added' }])
  })

  it('the answer got lost: sending again does not double it', async () => {
    const c = add()
    const sent = packConnector(c.id, 'n-mini')
    on('mini', () => receiveConnector(sent, 'MacBook', false, 'n-book'))
    expect(await send(c.id)).toEqual([{ device: 'Mac mini', result: 'exists' }])
    expect(onMini()).toHaveLength(1)
  })

  it('a second account goes along as its own connector', async () => {
    await send(add({ account: 'Privat' }).id)
    await send(saveConnector({ name: 'crm-work', transport: 'http', url: 'https://crm.example.com/mcp', account: 'Work', headers: [{ key: 'Authorization', value: 'work' }] }, undefined, 'crm').id)
    expect(onMini().map((c) => [c.name, c.service, c.account])).toEqual([['crm', 'crm', 'Privat'], ['crm-work', 'crm', 'Work']])
  })

  it('OAuth without a sign-in for the other computer: the own one stays here, over there it asks to sign in', async () => {
    const c = add({ headers: [], auth: 'oauth', oauthClientMode: 'own', oauthClientId: 'my-app', oauthClientSecret: 'app-secret' })
    setConnectorSecret(c.id, 'oauth', 'tokens', JSON.stringify({ access_token: 'ACCESS-1', refresh_token: 'REFRESH-1' }))
    setConnectorSecret(c.id, 'oauth', 'client', JSON.stringify({ client_id: 'REGISTERED-1' }))
    expect(getConnector(c.id).oauth?.signedIn).toBe(true)
    await send(c.id)
    expect(bodies.join()).not.toMatch(/ACCESS-1|REFRESH-1|REGISTERED-1/)
    expect(onMini()[0]).toMatchObject({ auth: 'oauth', oauth: { signedIn: false, clientId: 'my-app', hasClientSecret: true } })
    expect(on('mini', () => getRepo().db.prepare("SELECT count(*) FROM hub_connector_secrets WHERE kind = 'oauth'").pluck().get())).toBe(0)
  })

  it('OAuth not signed in here yet: waits for it, or goes without if the user wants', async () => {
    const c = add({ headers: [], auth: 'oauth' })
    getRepo().db.prepare("UPDATE hub_connectors SET status = 'error' WHERE id = ?").run(c.id)
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'signIn' }])
    expect(await send(c.id, true)).toEqual([{ device: 'Mac mini', result: 'added' }])
    expect(onMini()[0].oauth?.signedIn).toBe(false)
  })

  it('local connector: says what is missing over there, starts and installs nothing', async () => {
    const folder = join(root, 'notes')
    mkdirSync(folder)
    const c = add({ name: 'files', transport: 'stdio', url: null, command: 'alraune-no-such-program', args: ['--root', folder, '--port=80'] })
    const sent = on('book', () => packConnector(c.id, 'n-mini'))
    expect(sent.paths).toEqual([folder])
    rmSync(folder, { recursive: true })
    on('mini', () => receiveConnector(sent, 'MacBook', false, 'n-book'))
    const [there] = onMini()
    expect(there.status).toBe('error')
    expect(there.statusDetail).toContain('„alraune-no-such-program“ wurde auf diesem Computer nicht gefunden')
    expect(there.statusDetail).toContain(`Fehlt auf diesem Computer: ${folder}`)
    expect(there.checkedAt).toBeNull()
  })

  it('local connector with everything in place: not checked, the home folder is the one over there', () => {
    const c = add({ name: 'files', transport: 'stdio', url: null, command: 'node', args: ['/Users/else/server.js', '--root=/Users/else/a', '/backup/Users/else/a'], env: [{ key: 'DIRS', value: '/Users/else/a:/Users/elsewhere' }] })
    const sent = { ...packConnector(c.id, 'n-mini'), home: '/Users/else' }
    on('mini', () => receiveConnector(sent, 'MacBook', false, 'n-book'))
    const [there] = onMini()
    expect(there.status).toBe('unknown')
    expect(there.args).toEqual([`${homedir()}/server.js`, `--root=${homedir()}/a`, '/backup/Users/else/a'])
    expect(on('mini', () => connectorSecrets(there.id, 'env'))).toEqual({ DIRS: `${homedir()}/a:/Users/elsewhere` })
  })

  it('older version over there: only a hint, no key is sent; after the update it arrives', async () => {
    await stopMini()
    const asked: string[] = []
    const old = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ app: 'leitstand', version: 5, protocol: 5, deviceName: 'Mac mini' }))
    })
    await new Promise<void>((r) => old.listen(port, '127.0.0.1', r))
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'outdated' }])
    expect(asked).toEqual(['GET /leitstand/hello'])
    await new Promise((r) => old.close(r))
    await startMini()
    use('book')
    expect(await share.flush()).toEqual([{ device: 'Mac mini', result: 'added' }])
  })

  it('does not work here: waits until a check succeeds or the user sends it anyway', async () => {
    const c = add({ url: 'http://127.0.0.1:9/mcp' })
    await checkConnector(c.id)
    expect(getConnector(c.id).status).toBe('error')
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'check' }])
    expect(bodies).toEqual([])
    expect(await send(c.id, true)).toEqual([{ device: 'Mac mini', result: 'added' }])
  })

  it('set up by an agent: a successful check sends it', async () => {
    const fixture = join(__dirname, 'hub-mcp-stdio-fixture.mjs')
    const c = add({ name: 'agent', transport: 'stdio', url: null, command: process.execPath, args: [fixture], env: [{ key: 'HUB_TEST_TOKEN', value: 'geheim-123' }, { key: 'ELECTRON_RUN_AS_NODE', value: '1' }] })
    queueConnector(c.id, { needsOk: true })
    expect(heldBy(c.id, { status: 'unknown', signInMissing: false }, 'n-mini')).toBe('check')
    expect(heldBy(c.id, { status: 'ok', signInMissing: true }, 'n-mini')).toBe('signIn')
    expect(await share.flush()).toEqual([])
    let sent: Promise<unknown> = Promise.resolve()
    setOutboxSender(() => void (sent = share.flush()))
    expect(await checkConnector(c.id)).toMatchObject({ status: 'ok' })
    await sent
    expect(onMini().map((x) => x.name)).toEqual(['agent'])
  })

  it('computer that does not let others control it: arrives with its key, but has to be released there', async () => {
    approve = true
    await send(add().id)
    expect(onMini()[0]).toMatchObject({ enabled: false, handoffFrom: 'MacBook', handoffComplete: true, headers: [{ key: 'Authorization', hasValue: true }] })
  })

  it('keeps "only selected projects" and never widens it', async () => {
    const c = add()
    setConnectorScope(c.id, 'only', [getRepo().createProject({ name: 'Shop', path: root }).id])
    await send(c.id)
    expect(onMini()[0]).toMatchObject({ scope: 'only', onlyIn: [] })
  })

  it('refused over there: tries again later instead of losing it', async () => {
    login = 'someone@else.com'
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'offline' }])
    expect(bodies).toEqual([])
    login = 'me@example.com'
    expect(await share.flush()).toEqual([{ device: 'Mac mini', result: 'added' }])
  })
})

describe('only to own devices, only through the tailnet', () => {
  it('no way to devices of others, tagged ones, without Tailscale or without a clear owner', () => {
    expect(routeTo(tailnet(), 'n-mini')).toEqual({ from: '127.0.0.1', to: '127.0.0.1' })
    expect(routeTo(tailnet({ ...MINI, UserID: 2 }), 'n-mini')).toBeNull()
    expect(routeTo(tailnet({ ...MINI, UserID: undefined }), 'n-mini')).toBeNull()
    expect(routeTo(tailnet(MINI, { UserID: undefined }), 'n-mini')).toBeNull()
    expect(routeTo(tailnet(null), 'n-mini')).toBeNull()
    expect(routeTo({ ...tailnet(), backendState: 'Stopped' }, 'n-mini')).toBeNull()
    expect(routeTo({ ...tailnet(), selfLogin: 'tagged-devices' }, 'n-mini')).toBeNull()
  })

  it('without the own Tailscale address nothing leaves this computer', async () => {
    status = tailnet(MINI, { TailscaleIPs: ['100.64.0.9'] })
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(bodies).toEqual([])
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'offline' }])
  })

  it('no secret in a database, an event or a log on either side', async () => {
    const log = (['log', 'warn', 'error', 'info', 'debug'] as const).map((k) => vi.spyOn(console, k))
    await send(add().id)
    await send(add({ name: 'local', transport: 'stdio', url: null, command: 'node', args: ['x.js', '--header', `Authorization: Bearer ${KEY}`, `--url=postgres://me:${KEY}@db/x`, '--api-key', KEY, `${KEY}==`], env: [{ key: 'TOKEN', value: KEY }] }).id)
    // Something goes wrong over there, and the error repeats the value
    receiver = { key: receiver.key, receive: async () => { throw new Error(`broken: ${KEY}`) } }
    const broken = add({ name: 'broken', url: 'https://b.example.com/mcp' })
    expect(await send(broken.id)).toEqual([])
    expect(pending(broken.id)).toMatchObject([{ reason: 'failed' }])
    const local = onMini().find((c) => c.name === 'local')!
    expect(local.args).toEqual(['x.js', '--header', '${CONNECTOR_ARG_1}', '--url=${CONNECTOR_ARG_2}', '--api-key', '${CONNECTOR_ARG_3}', '${CONNECTOR_ARG_4}'])
    expect(on('mini', () => connectorSecrets(local.id, 'env'))).toMatchObject({ CONNECTOR_ARG_1: `Authorization: Bearer ${KEY}`, CONNECTOR_ARG_3: KEY, TOKEN: KEY })
    on('mini', () => getRepo().db.pragma('wal_checkpoint(TRUNCATE)'))
    const files = (readdirSync(join(root, 'mini'), { recursive: true }) as string[]).map((f) => join(root, 'mini', f))
    const text = files.map((f) => { try { return readFileSync(f, 'latin1') } catch { return '' } }).join('')
    expect(text).toContain('crm.example.com')
    expect(text).not.toContain(KEY)
    for (const device of ['book', 'mini'] as const) expect(on(device, () => JSON.stringify(getRepo().db.prepare('SELECT * FROM events').all()) + JSON.stringify(getRepo().db.prepare('SELECT * FROM settings').all()))).not.toContain(KEY)
    expect(JSON.stringify(events)).not.toContain(KEY)
    expect(wire).toHaveLength(3)
    expect(wire.join()).not.toMatch(/crm|example/)
    expect(JSON.stringify(log.map((s) => s.mock.calls))).not.toContain(KEY)
  })

  it('refuses malformed connectors without repeating them', () => {
    for (const bad of [null, {}, { name: KEY }, { ...packConnector(add().id, 'n-mini'), headers: { a: 1 } }, { ...packConnector(add({ name: 'b' }).id, 'n-mini'), client: undefined }])
      expect(() => on('mini', () => receiveConnector(bad, 'MacBook', false, 'n-book'))).toThrow('Der Connector kam unvollständig an.')
    expect(onMini()).toEqual([])
  })
})

describe('only to paired computers', () => {
  const who = { loginName: 'me@example.com', nodeId: 'n-book', nodeName: 'MacBook' }
  const arrived = [{ device: 'Mac mini', result: 'added' }]

  it('not paired yet: the same Tailscale account is not enough, both have to confirm the same code', async () => {
    for (const d of ['book', 'mini'] as const) on(d, () => getRepo().deleteSetting('connectors.computers'))
    await seenOnMini(false)
    await seenOnBook(false)
    expect(pairings()).toEqual([{ id: 'n-mini', state: 'open' }])
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toMatchObject([{ reason: 'unpaired', deviceId: 'n-mini' }])
    expect(wire).toEqual([])
    const [book, mini] = [await ownDeviceKey(), await during('mini', ownDeviceKey)]
    const code = await pairingCode(mini)
    expect(await during('mini', () => pairingCode(book))).toBe(code)
    expect(code).toMatch(/^(\d{5} ){11}\d{5}$/)
    confirmKey('n-mini', mini)
    expect(await share.flush()).toEqual([])
    expect(pending(c.id)).toMatchObject([{ reason: 'unpairedThere' }])
    expect(bodies).toEqual([])
    on('mini', () => confirmKey('n-book', book))
    expect(await share.flush()).toEqual(arrived)
  })

  it('another program or a computer set up anew under the same address gets nothing until paired again', async () => {
    on('mini', () => getRepo().deleteSetting('devices.key'))
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toMatchObject([{ reason: 'unpaired' }])
    expect(wire).toEqual([])
    expect(pairings()).toEqual([{ id: 'n-mini', state: 'changed' }])
    await seenOnBook()
    expect(await share.flush()).toEqual(arrived)
  })

  it('the other computer only takes it from the one it is paired with', async () => {
    getRepo().deleteSetting('devices.key')
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toMatchObject([{ reason: 'unpairedThere' }])
    expect(bodies).toEqual([])
    await seenOnMini()
    await seenOnBook()
    expect(await share.flush()).toEqual(arrived)
  })

  it('never met: looks who is there, takes nothing', async () => {
    const { sealed } = await sealFor(await during('mini', ownDeviceKey), { x: 1 })
    let looked = 0
    const fresh = createConnectorReceiver(() => { throw new Error('taken') }, async () => ++looked)
    expect(await during('mini', () => fresh.receive(sealed, { ...who, nodeId: 'n-other' }))).toBeNull()
    expect(looked).toBe(1)
  })

  it('a forged answer does not end the waiting', async () => {
    receiver = { key: receiver.key, receive: async () => Buffer.from('{"result":"added"}').toString('base64') }
    const c = add()
    expect(await send(c.id)).toEqual([])
    expect(pending(c.id)).toMatchObject([{ reason: 'failed' }])
  })

  it('changed on the way or sealed for someone else: cannot be opened', async () => {
    const book = await ownDeviceKey()
    const mini = await during('mini', ownDeviceKey)
    const { sealed } = await sealFor(mini, { a: 1 })
    const openThere = (from: string, x: unknown) => during('mini', () => openFrom(from, x))
    expect((await openThere(book, sealed)).value).toEqual({ a: 1 })
    await expect(openThere(mini, sealed)).rejects.toThrow()
    await expect(openThere(book, { ...sealed, box: (await sealFor(mini, { a: 2 })).sealed.box })).rejects.toThrow()
    await expect(openThere(book, null)).rejects.toThrow()
    await expect(openFrom(book, sealed)).rejects.toThrow()
  })

  it('asked for its key twice at once: only one is created', async () => {
    getRepo().deleteSetting('devices.key')
    const [a, b] = await Promise.all([ownDeviceKey(), ownDeviceKey()])
    expect(a).toBe(b)
    noteShownKey('n-mini', 'nonsense')
    expect(pairedKey('n-mini')).not.toBeNull()
  })

  it('no longer an own computer: what waits for it is gone', async () => {
    status = tailnet({ ...MINI, Online: false })
    const c = add()
    await send(c.id)
    noteComputers([])
    expect(queuedConnectors()).toEqual([])
  })
})

describe('OAuth: signed in here for both computers', () => {
  let proc: ChildProcess
  let url = ''
  let base = ''
  const control = (o: Record<string, unknown>) => fetch(`${base}/control`, { method: 'POST', body: JSON.stringify(o) })
  const numbers = async () => (await fetch(`${base}/stats`)).json() as Promise<{ registrations: number; authorizations: number }>
  const browser = async (u: string) => {
    const back = (await fetch(u, { redirect: 'manual' })).headers.get('location')
    await fetch(back!)
  }

  beforeAll(async () => {
    proc = spawn(process.execPath, [join(__dirname, 'fixtures/echo-mcp.mjs'), '--http', '--oauth'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
    url = JSON.parse(await new Promise<string>((r) => proc.stdout!.once('data', (d) => r(String(d).split('\n')[0])))).url
    base = url.replace(/\/mcp$/, '')
  })
  afterAll(() => void proc?.kill())
  beforeEach(async () => {
    await control({ refresh: true, single: false })
    setOutboxSender(() => void (sent = share.flush()))
  })
  let sent: Promise<unknown> = Promise.resolve()

  const oauth = (over = {}) => add({ name: 'mail', url, headers: [], auth: 'oauth', ...over })
  const signIn = async (id: string, open: (u: string) => unknown = browser, timeoutMs = 3000) => {
    const view = await signInConnector(id, { open: async (u) => void (await open(u)), timeoutMs })
    await otherSignIns(id)
    await sent
    return view
  }
  const tokens = (id: string) => JSON.parse(getConnectorSecret(id, 'oauth', 'tokens')!) as { access_token: string; refresh_token?: string }
  const slots = (id: string) => getRepo().db.prepare("SELECT key FROM hub_connector_secrets WHERE connector_id = ? AND kind = 'oauth' ORDER BY key").pluck().all(id)
  const works = async (token: string) => (await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })).status !== 401

  it('one session in the browser, each computer with its own client and tokens, and both renew on their own', async () => {
    const before = await numbers()
    const c = oauth()
    await send(c.id)
    await signIn(c.id)
    const [there] = onMini()
    expect(there).toMatchObject({ name: 'mail', enabled: true, oauth: { signedIn: true, hasRefreshToken: true, error: null } })
    expect(pending(c.id)).toEqual([])
    const after = await numbers()
    expect([after.registrations - before.registrations, after.authorizations - before.authorizations]).toEqual([2, 2])
    // Nothing of the second sign-in stays here
    expect(slots(c.id)).toEqual(['client', 'tokens'])
    const client = (device: 'book' | 'mini', id: string) => on(device, () => JSON.parse(getConnectorSecret(id, 'oauth', 'client')!).client_id as string)
    expect(client('mini', there.id)).not.toBe(client('book', c.id))
    for (let i = 0; i < 3; i++) {
      const [a, b] = [tokens(c.id).access_token, on('mini', () => tokens(there.id).access_token)]
      await refreshConnectorToken(c.id)
      await during('mini', () => refreshConnectorToken(there.id))
      const [x, y] = [tokens(c.id).access_token, on('mini', () => tokens(there.id).access_token)]
      expect(new Set([a, b, x, y]).size).toBe(4)
      expect([await works(x), await works(y)]).toEqual([true, true])
    }
    expect((await during('mini', () => checkConnector(there.id))).status).toBe('ok')
    expect(JSON.stringify(events) + JSON.stringify(getRepo().db.prepare('SELECT * FROM events').all())).not.toContain('at_')
  })

  it('other computer off: the sign-in waits encrypted and is deleted once it has arrived', async () => {
    status = tailnet({ ...MINI, Online: false })
    const c = oauth()
    await send(c.id)
    await signIn(c.id)
    expect(pending(c.id)).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'offline' }])
    expect(slots(c.id)).toEqual(['client', 'client@n-mini', 'tokens', 'tokens@n-mini'])
    const raw = getRepo().db.prepare("SELECT value_enc FROM hub_connector_secrets WHERE kind = 'oauth'").pluck().all() as string[]
    expect(raw.every((v) => v.startsWith('book:') && !v.includes('rt_'))).toBe(true)
    // This computer renews its own meanwhile
    await refreshConnectorToken(c.id)
    status = tailnet()
    expect(await share.flush()).toEqual([{ device: 'Mac mini', result: 'added' }])
    expect(slots(c.id)).toEqual(['client', 'tokens'])
    const [there] = onMini()
    await during('mini', () => refreshConnectorToken(there.id))
    expect([await works(tokens(c.id).access_token), await works(on('mini', () => tokens(there.id).access_token))]).toEqual([true, true])
  })

  it('removed, no longer wanted or signed out while it waits: the sign-in for the other computer is deleted', async () => {
    status = tailnet({ ...MINI, Online: false })
    const all = () => getRepo().db.prepare("SELECT count(*) FROM hub_connector_secrets WHERE key LIKE '%@%'").pluck().get()
    for (const end of [deleteConnector, dropQueued, signOutConnector, () => noteComputers([])]) {
      noteComputers([{ id: 'n-mini', name: 'Mac mini', running: true }])
      const c = oauth({ name: 'mail' })
      await send(c.id)
      await signIn(c.id)
      expect(all()).toBe(2)
      end(c.id)
      expect(all()).toBe(0)
      if (end !== deleteConnector) deleteConnector(c.id)
    }
  })

  it('second sign-in not finished: this computer stays signed in, the other one asks', async () => {
    const c = oauth()
    await send(c.id)
    let opened = 0
    await signIn(c.id, (u) => (++opened === 1 ? browser(u) : undefined), 400)
    expect(opened).toBe(2)
    expect(getConnector(c.id)).toMatchObject({ status: 'ok', oauth: { signedIn: true, error: null }, pending: [] })
    expect(slots(c.id)).toEqual(['client', 'tokens'])
    expect(onMini()[0]).toMatchObject({ name: 'mail', oauth: { signedIn: false } })
  })

  it('waits while the second page is open; "without signing in" and removing end it at once', async () => {
    for (const end of ['force', 'remove'] as const) {
      const c = oauth({ name: `mail-${end}` })
      await send(c.id)
      let opened = 0
      const view = await signInConnector(c.id, { open: async (u) => void (++opened === 1 && (await browser(u))), timeoutMs: 60_000 })
      expect(view.pending).toEqual([{ device: 'Mac mini', deviceId: 'n-mini', reason: 'confirm' }])
      expect(await share.flush()).toEqual([])
      if (end === 'remove') deleteConnector(c.id)
      else expect(await send(c.id, true)).toEqual([{ device: 'Mac mini', result: 'added' }])
      await otherSignIns(c.id)
    }
    expect(onMini().map((x) => [x.name, x.oauth?.signedIn])).toEqual([['mail-force', false]])
  })

  it('"sign in again" while the second page is open: nothing leaves without a sign-in, the new round counts', async () => {
    const c = oauth()
    await send(c.id)
    let opened = 0
    await signInConnector(c.id, { open: async (u) => void (++opened === 1 && (await browser(u))), timeoutMs: 60_000 })
    let early: unknown[] = []
    await signIn(c.id, async (u) => {
      await sent
      early = [...early, ...bodies]
      await browser(u)
    })
    expect(early).toEqual([])
    expect(onMini()[0].oauth?.signedIn).toBe(true)
    expect(bodies).toHaveLength(1)
  })

  it('signed in anew while one is waiting: the waiting one from before is not sent', async () => {
    status = tailnet({ ...MINI, Online: false })
    const c = oauth()
    await send(c.id)
    await signIn(c.id)
    expect(slots(c.id)).toContain('tokens@n-mini')
    let opened = 0
    await signIn(c.id, (u) => (++opened === 1 ? browser(u) : undefined), 400)
    expect(slots(c.id)).toEqual(['client', 'tokens'])
    status = tailnet()
    await share.flush()
    expect(onMini()[0].oauth?.signedIn).toBe(false)
  })

  it('other computer leaves the tailnet while the second page is open: no sign-in for it stays behind', async () => {
    const c = oauth()
    await send(c.id)
    let opened = 0
    await signIn(c.id, async (u) => {
      if (++opened === 2) noteComputers([])
      await browser(u)
    })
    expect(slots(c.id)).toEqual(['client', 'tokens'])
    expect(bodies).toEqual([])
  })

  it('provider ends the first sign-in with the second: this computer keeps the one that works, the other one asks', async () => {
    await control({ single: true })
    const c = oauth()
    await send(c.id)
    await signIn(c.id)
    expect(getConnector(c.id)).toMatchObject({ status: 'ok', oauth: { signedIn: true, error: null } })
    expect(slots(c.id)).toEqual(['client', 'tokens'])
    await refreshConnectorToken(c.id)
    expect(await works(tokens(c.id).access_token)).toBe(true)
    expect(onMini()[0]).toMatchObject({ name: 'mail', oauth: { signedIn: false } })
  })

  it('tokens that do not renew themselves are used on both, without a second page', async () => {
    await control({ refresh: false })
    const before = await numbers()
    const c = oauth()
    await send(c.id)
    await signIn(c.id)
    expect((await numbers()).authorizations - before.authorizations).toBe(1)
    const [there] = onMini()
    expect(there.oauth).toMatchObject({ signedIn: true, hasRefreshToken: false })
    expect(on('mini', () => tokens(there.id).access_token)).toBe(tokens(c.id).access_token)
  })

  it('checkbox off: one sign-in, nothing for others', async () => {
    const before = await numbers()
    const c = oauth()
    await signIn(c.id)
    expect((await numbers()).authorizations - before.authorizations).toBe(1)
    expect(slots(c.id)).toEqual(['client', 'tokens'])
    expect(onMini()).toEqual([])
  })
})
