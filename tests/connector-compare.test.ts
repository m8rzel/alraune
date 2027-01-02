// Existing connectors of two paired computers: what counts as the same, and bringing over what is missing, both ways. Two devices
// with their own database and encryption; each has a real peer server.
import { mkdirSync, rmSync } from 'node:fs'
import { type ChildProcess, spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { createConnectorAnswers, createConnectorReceiver, createConnectorShare, type ConnectorShare } from '../src/main/handoff/connector-share'
import { ownDeviceKey } from '../src/main/handoff/pairing'
import { startPeerServer, type PeerServer } from '../src/main/handoff/peer-server'
import { parseStatus, type TailnetStatus } from '../src/main/handoff/tailscale'
import { compareLists, listForComparing, type Comparison } from '../src/main/hub/connector-match'
import { confirmKey, dropQueued, dropWanted, isSingleSignIn, noteComputers, pairings, queueConnector, queueFor, queuedConnectors, resetComputersForTests, twinsOf, want, wantedFrom, wantedHere } from '../src/main/hub/connector-outbox'
import { refreshConnectorToken, signInConnector, signInForOther, signOutConnector } from '../src/main/hub/connector-oauth'
import { receiveConnector } from '../src/main/hub/connector-transfer'
import { checkConnector, connectorSecrets, deleteConnector, getConnector, getConnectorSecret, listConnectors, saveConnector, setConnectorInProject, setConnectorScope, setConnectorSecret, setSecretCipher } from '../src/main/hub/connectors'
import { tempRoot } from './handoff-fixture'

type Device = 'book' | 'mini'
const ID = { book: 'n-book', mini: 'n-mini' }
const NAME = { book: 'MacBook', mini: 'Mac mini' }
const KEY = 'sk-very-secret-value-1234567890abcdef'
const MINI = { id: ID.mini, name: NAME.mini }

let root: string
let server: PeerServer | null
let port = 0
let status: Record<Device, TailnetStatus>
let share: ConnectorShare
let open: boolean
/** Questions that reached the Mac mini, opened */
let asked: { ask: string; id?: string }[]
let current: Device = 'book'

const tailnet = (self: Device, online = true): TailnetStatus => {
  const other = self === 'book' ? 'mini' : 'book'
  return parseStatus({ BackendState: 'Running', Self: { ID: ID[self], HostName: NAME[self], TailscaleIPs: ['127.0.0.1'], UserID: 1 }, Peer: { x: { ID: ID[other], HostName: NAME[other], OS: 'macOS', Online: online, TailscaleIPs: ['127.0.0.1'], UserID: 1 } }, User: { 1: { LoginName: 'me@example.com' } } })
}

function use(device: Device): void {
  current = device
  initContext({ dataDir: join(root, device), deviceName: NAME[device] })
  setSecretCipher({
    encrypt: (p) => `${device}:${Buffer.from(p).reverse().toString('hex')}`,
    decrypt: (s) => {
      if (!s.startsWith(`${device}:`)) throw new Error('other keychain')
      return Buffer.from(s.slice(device.length + 1), 'hex').reverse().toString()
    }
  })
}
function on<T>(device: Device, fn: () => T): T {
  const before = current
  use(device)
  try {
    return fn()
  } finally {
    use(before)
  }
}
async function during<T>(device: Device, fn: () => Promise<T>): Promise<T> {
  const before = current
  use(device)
  try {
    return await fn()
  } finally {
    use(before)
  }
}

async function startMini(): Promise<void> {
  const answers = createConnectorAnswers({ status: async () => status.mini, open: () => open, changed: () => undefined, event: () => undefined })
  const receiver = createConnectorReceiver((c, who) => receiveConnector(c, NAME.book, !open, who.nodeId!).result, async () => undefined, (q, who) => (asked.push(q as { ask: string }), answers(q, who)))
  server = await startPeerServer({
    host: '127.0.0.1',
    port,
    repo: on('mini', getRepo),
    dataDir: join(root, 'mini'),
    home: root,
    deviceName: NAME.mini,
    verifier: async () => ({ loginName: 'me@example.com', nodeId: ID.book, nodeName: NAME.book }),
    connectors: { key: () => during('mini', receiver.key), receive: (sealed, who, ask) => during('mini', () => receiver.receive(sealed, who, ask)) }
  })
  port = server.port
}
const stopMini = async () => {
  await server?.close()
  server = null
}
async function pair(): Promise<void> {
  const keys = { book: await during('book', ownDeviceKey), mini: await during('mini', ownDeviceKey) }
  // The MacBook last: which computers are there right now is kept in memory, and the tests look from there
  for (const [d, o] of [['mini', 'book'], ['book', 'mini']] as const)
    on(d, () => {
      noteComputers([{ id: ID[o], name: NAME[o], running: true, key: keys[o] }])
      confirmKey(ID[o], keys[o])
    })
}

beforeEach(async () => {
  root = tempRoot()
  for (const d of ['book', 'mini']) mkdirSync(join(root, d), { recursive: true })
  port = 0
  open = true
  asked = []
  status = { book: tailnet('book'), mini: tailnet('mini') }
  resetComputersForTests()
  use('book')
  await startMini()
  await pair()
  share = createConnectorShare({ status: async () => status.book, port: () => port, changed: () => undefined, event: () => undefined, add: (c, d) => receiveConnector(c, NAME.mini, false, d).result, timeoutMs: 2000, retryMs: 0 })
})
afterEach(async () => {
  await stopMini()
  setSecretCipher(null)
  rmSync(root, { recursive: true, force: true })
})

type Input = Parameters<typeof saveConnector>[0]
const http = (name: string, url: string, key = '', over: Partial<Input> = {}) => saveConnector({ name, transport: 'http', url, headers: key ? [{ key: 'Authorization', value: key }] : [], ...over })
const local = (name: string, command: string, args: string[], env: Record<string, string> = {}) => saveConnector({ name, transport: 'stdio', command, args, env: Object.entries(env).map(([key, value]) => ({ key, value })) })
const names = (device: Device) => on(device, () => listConnectors().map((c) => c.name).sort())
const compare = async (): Promise<Comparison> => {
  const c = await share.compare(ID.mini)
  if (typeof c === 'string') throw new Error(c)
  return c
}
/** As the dialog does it: what it suggests, or everything */
async function bring(all = false): Promise<void> {
  const c = await compare()
  for (const o of c.mine) if (all || !o.maybe) queueFor(o.item.id, MINI, false)
  want(ID.mini, c.theirs.filter((o) => all || !o.maybe).map((o) => o.item))
  await share.flush()
}
const titles = (o: Comparison['mine']) => o.map((x) => x.item.title)
/** Everything about the connectors, as it is in the database */
const dump = (device: Device) =>
  on(device, () => Object.fromEntries(['hub_connectors', 'hub_connector_secrets', 'hub_connector_scopes', 'devices'].map((table) => [table, getRepo().db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all()])))
const rowsOf = (d: ReturnType<typeof dump>, ids: string[]) => Object.values(d).flatMap((rows) => (rows as { id?: string; connector_id?: string }[]).filter((r) => ids.includes(r.connector_id ?? r.id ?? '')))

describe('what counts as the same connector', () => {
  const same = (a: () => unknown, b: () => unknown) => {
    for (const d of ['book', 'mini'] as const) on(d, () => listConnectors().forEach((c) => deleteConnector(c.id)))
    a()
    on('mini', b)
    const c = compareLists(listForComparing('n', ID.mini), on('mini', () => listForComparing('n', ID.book)))
    return c.both ? (c.different.length ? 'different' : 'same') : c.mine[0].maybe ? 'maybe' : 'new'
  }
  it('by address, name, account and access, not by the name alone', () => {
    const u = 'https://crm.example.com/mcp'
    expect(same(() => http('crm', u, 'k1'), () => http('crm', `${u}/`, 'k1'))).toBe('same')
    expect(same(() => http('crm', u, 'k1'), () => http('crm', u, 'k2'))).toBe('different')
    expect(same(() => http('crm', u, 'k1'), () => http('kunden', u, 'k1'))).toBe('same')
    expect(same(() => http('crm', u, 'k1'), () => http('kunden', u, 'k2'))).toBe('maybe')
    expect(same(() => http('crm', u), () => http('crm', 'https://other.example.com/mcp'))).toBe('new')
    expect(same(() => http('crm', `${u}?project=a`), () => http('crm', `${u}?project=b`))).toBe('maybe')
    expect(same(() => http('crm', `${u}?project=a`), () => http('crm-b', `${u}?project=b`))).toBe('new')
  })
  it('accounts: two names are two accounts, a missing one is only a maybe', () => {
    const u = 'https://mail.example.com/mcp'
    const o = { auth: 'oauth' as const }
    expect(same(() => http('mail', u, '', { ...o, account: 'Privat' }), () => http('mail', u, '', { ...o, account: 'Arbeit' }))).toBe('new')
    expect(same(() => http('mail', u, '', { ...o, account: 'Privat' }), () => http('mail-2', u, '', { ...o, account: 'privat' }))).toBe('same')
    expect(same(() => http('mail', u, '', { ...o, account: 'Privat' }), () => http('post', u, '', o))).toBe('maybe')
    expect(same(() => http('mail', u, '', { ...o, account: 'Privat' }), () => http('mail', u, '', o))).toBe('same')
  })
  it('programs: the package counts, not the launcher, the version or the home folder', () => {
    expect(same(() => local('gh', 'npx', ['-y', '@x/github@1.2.3']), () => local('gh', 'npx', ['-y', '@x/github']))).toBe('different')
    expect(same(() => local('gh', 'npx', ['-y', '@x/github']), () => local('gh', 'npx', ['-y', '@x/gitlab']))).toBe('new')
    expect(same(() => local('db', 'node', ['db.js'], { DB: 'a' }), () => local('db2', 'node', ['db.js'], { DB: 'b' }))).toBe('maybe')
    expect(same(() => local('files', 'node', [`${homedir()}/s.js`]), () => local('files', '/opt/homebrew/bin/node', [`${homedir()}/s.js`]))).toBe('same')
    expect(same(() => local('k', 'srv', ['--api-key', KEY]), () => local('k', 'srv', ['--api-key', 'another-key']))).toBe('different')
  })
})

describe('bringing existing connectors over', () => {
  it('only looks until something was chosen; the list has neither addresses nor keys', async () => {
    http('crm', 'https://crm.example.com/mcp', KEY)
    const there = on('mini', () => http('wiki', 'https://wiki.example.com/secret-path', KEY))
    const before = [dump('book'), dump('mini')]
    const c = await compare()
    expect([titles(c.mine), titles(c.theirs)]).toEqual([['crm'], ['wiki']])
    expect(JSON.stringify(c)).not.toMatch(/example\.com|secret-path|sk-very/)
    await share.flush()
    expect([dump('book'), dump('mini')]).toEqual(before)
    expect(asked.map((q) => q.ask)).toEqual(['list'])
    expect(on('mini', () => getConnector(there.id).pending)).toEqual([])
  })

  it('both ways: each gets what it lacks, with keys, projects and switches; run again nothing doubles', async () => {
    const project = getRepo().createProject({ name: 'Shop', path: root })
    const crm = http('crm', 'https://crm.example.com/mcp', KEY)
    setConnectorInProject(crm.id, project.id, false)
    // The same project on both, as after a handoff
    const row = getRepo().db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id) as Record<string, unknown>
    on('mini', () => getRepo().db.prepare(`INSERT INTO projects (${Object.keys(row)}) VALUES (${Object.keys(row).map((k) => `@${k}`)})`).run(row))
    const gh = local('gh', 'node', ['gh.js', '--token', KEY], { MODE: 'x' })
    const wiki = on('mini', () => http('wiki', 'https://wiki.example.com/mcp', 'w'))
    const before = [dump('book'), dump('mini')]
    await bring()
    expect(names('book')).toEqual(['crm', 'gh', 'wiki'])
    expect(names('mini')).toEqual(['crm', 'gh', 'wiki'])
    expect(on('mini', () => listConnectors().find((c) => c.name === 'crm')!.offIn)).toEqual([project.id])
    // What was there is untouched, in every column
    expect(rowsOf(dump('book'), [crm.id, gh.id])).toEqual(rowsOf(before[0], [crm.id, gh.id]))
    expect(rowsOf(dump('mini'), [wiki.id])).toEqual(rowsOf(before[1], [wiki.id]))
    expect(connectorSecrets(listConnectors().find((c) => c.name === 'wiki')!.id, 'header')).toEqual({ Authorization: 'w' })
    const after = [dump('book'), dump('mini')]
    for (let i = 0; i < 2; i++) {
      const c = await compare()
      expect([c.mine, c.theirs, c.both, c.different]).toEqual([[], [], 3, []])
      await bring(true)
    }
    expect([dump('book'), dump('mini')]).toEqual(after)
    // Sent once more although it has long arrived
    queueFor(crm.id, MINI, false)
    want(ID.mini, [{ id: wiki.id, title: 'wiki' }])
    await share.flush()
    expect([dump('book'), dump('mini')]).toEqual(after)
    expect([queuedConnectors(), wantedFrom(ID.mini)]).toEqual([[], []])
  })

  it('the same connector with other values: both stay as they are, it is only mentioned', async () => {
    const a = http('crm', 'https://crm.example.com/mcp', 'book-key')
    setConnectorScope(a.id, 'only', [getRepo().createProject({ name: 'Shop', path: root }).id])
    on('mini', () => http('crm', 'https://crm.example.com/mcp', 'mini-key'))
    const before = [dump('book'), dump('mini')]
    expect(await compare()).toMatchObject({ mine: [], theirs: [], both: 1, different: ['crm'] })
    await bring(true)
    expect([dump('book'), dump('mini')]).toEqual(before)
  })

  it('same name, another server: both computers end up with both, nothing is renamed', async () => {
    const a = http('crm', 'https://a.example.com/mcp', 'a', { account: 'Arbeit' })
    const b = on('mini', () => http('crm', 'https://b.example.com/mcp', 'b', { account: 'Arbeit' }))
    expect((await compare()).mine).toMatchObject([{ nameTaken: true, maybe: null }])
    const before = [dump('book'), dump('mini')]
    await bring()
    for (const d of ['book', 'mini'] as const) {
      expect(names(d)).toEqual(['crm', 'crm-2'])
      expect(on(d, () => listConnectors().map((c) => c.url).sort())).toEqual(['https://a.example.com/mcp', 'https://b.example.com/mcp'])
    }
    expect(rowsOf(dump('book'), [a.id])).toEqual(rowsOf(before[0], [a.id]))
    expect(rowsOf(dump('mini'), [b.id])).toEqual(rowsOf(before[1], [b.id]))
    expect(await compare()).toMatchObject({ mine: [], theirs: [], both: 2 })
  })

  it('changed or renamed after it was brought over: still the same one, no second copy', async () => {
    const a = http('crm', 'https://a.example.com/mcp', 'a')
    await bring()
    saveConnector({ id: a.id, name: 'kunden', transport: 'http', url: 'https://new.example.com/mcp', headers: [{ key: 'Authorization', value: 'c' }] })
    expect(await compare()).toMatchObject({ mine: [], theirs: [], both: 1, different: ['kunden'] })
    // Removed over there: it is offered again, not brought back by itself
    on('mini', () => deleteConnector(listConnectors()[0].id))
    await share.flush()
    expect(names('mini')).toEqual([])
    expect(titles((await compare()).mine)).toEqual(['kunden'])
  })

  it('breaks off in the middle: what was there still works, the rest follows without doubling', async () => {
    for (const n of ['a', 'b', 'c']) http(n, `https://${n}.example.com/mcp`, n)
    const there = on('mini', () => ['x', 'y', 'z'].map((n) => http(n, `https://${n}.example.com/mcp`, n)))
    const before = [dump('book'), dump('mini')]
    const mine = listConnectors().map((c) => c.id)
    const c = await compare()
    for (const o of c.mine) queueFor(o.item.id, MINI, false)
    want(ID.mini, c.theirs.map((o) => o.item))
    // Each connector asks twice where the Mac mini is; it goes off after the second one
    let looks = 0
    const online = status.book
    const flaky = createConnectorShare({ status: async () => (++looks > 4 ? tailnet('book', false) : online), port: () => port, changed: () => undefined, event: () => undefined, add: () => 'added', retryMs: 0 })
    await flaky.flush()
    expect(names('mini')).toHaveLength(5)
    expect(names('book')).toEqual(['a', 'b', 'c'])
    expect(rowsOf(dump('book'), mine)).toEqual(rowsOf(before[0], mine))
    expect(rowsOf(dump('mini'), there.map((x) => x.id))).toEqual(rowsOf(before[1], there.map((x) => x.id)))
    expect(wantedHere()).toEqual([{ device: 'Mac mini', deviceId: ID.mini, titles: ['x', 'y', 'z'] }])
    // The app was restarted meanwhile: what is missing is in the database
    use('book')
    await share.flush()
    expect([names('book'), names('mini')]).toEqual([['a', 'b', 'c', 'x', 'y', 'z'], ['a', 'b', 'c', 'x', 'y', 'z']])
    expect([queuedConnectors(), wantedHere()]).toEqual([[], []])
  })

  it('withdrawn, or removed over there: does not come any more', async () => {
    const x = on('mini', () => http('x', 'https://x.example.com/mcp'))
    want(ID.mini, [{ id: x.id, title: 'x' }])
    dropWanted(ID.mini)
    await share.flush()
    expect(names('book')).toEqual([])
    want(ID.mini, [{ id: 'gone', title: 'gone' }])
    await share.flush()
    expect(wantedHere()).toEqual([])
  })

  it('goes only to the chosen computer', async () => {
    const key = await during('mini', ownDeviceKey)
    noteComputers([{ id: ID.mini, name: NAME.mini, running: true, key }, { id: 'n-third', name: 'iMac', running: true }])
    const a = http('crm', 'https://a.example.com/mcp')
    queueFor(a.id, MINI, false)
    expect(getConnector(a.id).pending!.map((p) => p.deviceId)).toEqual([ID.mini])
    await share.flush()
    expect(queuedConnectors()).toEqual([])
  })

  it('"Control from other computers" off over there: hands nothing out', async () => {
    open = false
    const x = on('mini', () => http('x', 'https://x.example.com/mcp', KEY))
    expect(await share.compare(ID.mini)).toMatchObject({ open: false })
    want(ID.mini, [{ id: x.id, title: 'x' }])
    await share.flush()
    expect(names('book')).toEqual([])
  })

  it('not paired: no list, nothing is handed out', async () => {
    http('crm', 'https://a.example.com/mcp', KEY)
    on('mini', () => getRepo().deleteSetting('connectors.computers'))
    expect(await share.compare(ID.mini)).toBe('unpairedThere')
    expect(asked).toEqual([])
    getRepo().deleteSetting('connectors.computers')
    noteComputers([{ id: ID.mini, name: NAME.mini, running: true }])
    expect(await share.compare(ID.mini)).toBe('unpaired')
  })
})

describe('update from a version before pairing', () => {
  it('connectors, devices and settings are the same afterwards, and devices keep working unpaired', async () => {
    const repo = getRepo()
    for (const k of ['connectors.computers', 'devices.key']) repo.deleteSetting(k)
    repo.upsertDevice({ id: ID.mini, name: NAME.mini, hostname: 'mini', os: 'macOS', tailscaleIp: '127.0.0.1', online: true, leitstandRunning: true, isSelf: false, lastSeen: null })
    repo.upsertDevice({ id: 'n-phone', name: 'iPhone', hostname: 'phone', os: 'iOS', tailscaleIp: '127.0.0.2', online: true, leitstandRunning: false, isSelf: false, lastSeen: null })
    repo.setSetting('remote.enabled', true)
    http('crm', 'https://crm.example.com/mcp', KEY)
    const mail = http('mail', 'https://mail.example.com/mcp', '', { auth: 'oauth' })
    setConnectorSecret(mail.id, 'oauth', 'tokens', JSON.stringify({ access_token: 'a', refresh_token: 'r' }))
    const all = () => [dump('book'), repo.db.prepare('SELECT * FROM settings ORDER BY key').all(), repo.db.pragma('user_version')]
    const before = all()
    use('book')
    // Older version over there: shows no key, so there is nothing to pair and nothing is offered
    expect(all()).toEqual(before)
    noteComputers([{ id: ID.mini, name: NAME.mini, running: true }, { id: 'n-phone', name: 'iPhone', running: false }])
    expect(pairings()).toEqual([])
    await share.flush()
    expect(dump('book')).toEqual(before[0])
    // Greeting and handoff answer a computer that is not paired as before
    const get = (path: string) => fetch(`http://127.0.0.1:${port}/leitstand/${path}`, { headers: { 'x-leitstand': '1' } })
    const hello = (await (await get('hello')).json()) as Record<string, unknown>
    expect(hello).toMatchObject({ app: 'leitstand', version: 5, protocol: 5, deviceName: NAME.mini })
    expect((await get('handoff/lock?projectId=none')).status).toBe(200)
  })
})

describe('sign-ins: the one that is there stays', () => {
  let proc: ChildProcess
  let url = ''
  const control = (o: Record<string, unknown>) => fetch(url.replace(/\/mcp$/, '/control'), { method: 'POST', body: JSON.stringify(o) })
  const authorizations = async () => ((await (await fetch(url.replace(/\/mcp$/, '/stats'))).json()) as { authorizations: number }).authorizations
  const browser = async (u: string) => void (await fetch((await fetch(u, { redirect: 'manual' })).headers.get('location')!))
  const works = async (device: Device, id: string) => (await during(device, async () => (await refreshConnectorToken(id).catch(() => undefined), checkConnector(id)))).status === 'ok'
  const signedIn = (device: Device, id: string) => on(device, () => getConnector(id).oauth!.signedIn)

  beforeAll(async () => {
    proc = spawn(process.execPath, [join(__dirname, 'fixtures/echo-mcp.mjs'), '--http', '--oauth'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] })
    url = JSON.parse(await new Promise<string>((r) => proc.stdout!.once('data', (d) => r(String(d).split('\n')[0])))).url
  })
  afterAll(() => void proc?.kill())
  beforeEach(() => control({ refresh: true, single: false }))

  const mail = async (device: Device) => {
    const c = on(device, () => http('mail', url, '', { auth: 'oauth' }))
    await during(device, () => signInConnector(c.id, { open: browser }))
    return c
  }

  it('sending: waits for the sign-in, the other one gets its own, the one here is still valid', async () => {
    const c = await mail('book')
    queueFor(c.id, MINI, true)
    await share.flush()
    expect(getConnector(c.id).pending).toMatchObject([{ reason: 'ask' }])
    expect(names('mini')).toEqual([])
    expect(await signInForOther(c.id, MINI, { open: browser })).toBe('signedIn')
    await share.flush()
    const [there] = on('mini', listConnectors)
    expect([await works('book', c.id), await works('mini', there.id), await works('book', c.id)]).toEqual([true, true, true])
  })

  it('closed in the browser: keeps waiting, the sign-in here stays', async () => {
    const c = await mail('book')
    queueFor(c.id, MINI, true)
    await expect(signInForOther(c.id, MINI, { open: () => undefined, timeoutMs: 200 })).rejects.toThrow()
    await share.flush()
    expect(getConnector(c.id).pending).toMatchObject([{ reason: 'ask' }])
    expect(await works('book', c.id)).toBe(true)
  })

  it('the access here had just run out: renewed, not taken for ended', async () => {
    const c = await mail('book')
    queueFor(c.id, MINI, true)
    await signInForOther(c.id, MINI, {
      open: async (u) => {
        const t = JSON.parse(getConnectorSecret(c.id, 'oauth', 'tokens')!)
        setConnectorSecret(c.id, 'oauth', 'tokens', JSON.stringify({ ...t, access_token: 'run-out', expires_at: Date.now() - 1000 }))
        await browser(u)
      }
    })
    await share.flush()
    expect(isSingleSignIn(url)).toBe(false)
    expect([await works('book', c.id), signedIn('mini', on('mini', listConnectors)[0].id)]).toEqual([true, true])
  })

  it('provider keeps only one: this computer stays signed in, and from then on no second one is started', async () => {
    await control({ single: true })
    const c = await mail('book')
    queueFor(c.id, MINI, true)
    expect(await signInForOther(c.id, MINI, { open: browser })).toBe('single')
    await share.flush()
    expect(await works('book', c.id)).toBe(true)
    expect(signedIn('mini', on('mini', listConnectors)[0].id)).toBe(false)
    expect(listForComparing('n', ID.mini)[0].single).toBe(true)
    const before = await authorizations()
    on('mini', () => deleteConnector(listConnectors()[0].id))
    queueFor(c.id, MINI, true)
    expect(await signInForOther(c.id, MINI, { open: browser })).toBe('single')
    expect(await authorizations()).toBe(before)
  })

  const fetched = async () => {
    const there = await mail('mini')
    await bring()
    const [here] = listConnectors()
    expect(here.oauth!.signedIn).toBe(false)
    expect(twinsOf(here.id)).toEqual({ [ID.mini]: there.id })
    return { there, here }
  }

  it('fetching: signed in here with an own one, the one over there is still valid', async () => {
    const { there, here } = await fetched()
    expect(await share.signInBeside(here.id, ID.mini, there.id, () => signInConnector(here.id, { open: browser }))).toBe('signedIn')
    expect([await works('book', here.id), await works('mini', there.id), await works('book', here.id)]).toEqual([true, true, true])
  })

  it('fetching, provider keeps only one: the other computer gets it back, here "Sign in" stays', async () => {
    const { there, here } = await fetched()
    await control({ single: true })
    expect(await share.signInBeside(here.id, ID.mini, there.id, () => signInConnector(here.id, { open: browser }))).toBe('moved')
    expect(await works('mini', there.id)).toBe(true)
    expect(signedIn('book', here.id)).toBe(false)
    expect([isSingleSignIn(url), on('mini', () => isSingleSignIn(url))]).toEqual([true, true])
  })

  it('fetching, other computer with remote control off: its sign-in is protected all the same', async () => {
    const { there, here } = await fetched()
    await control({ single: true })
    open = false
    expect(await share.signInBeside(here.id, ID.mini, there.id, () => signInConnector(here.id, { open: browser }))).toBe('moved')
    expect(await works('mini', there.id)).toBe(true)
  })

  it('fetching, other computer off: nothing is started without asking', async () => {
    const { there, here } = await fetched()
    status.book = tailnet('book', false)
    const before = await authorizations()
    expect(await share.signInBeside(here.id, ID.mini, there.id, () => signInConnector(here.id, { open: browser }))).toBe('unreachable')
    expect(await authorizations()).toBe(before)
  })

  it('withdrawn while it is being checked, and the provider has ended the first: this computer still takes the new one', async () => {
    await control({ single: true })
    for (const withdraw of [dropQueued, (id: string) => queueConnector(id, { force: true })]) {
      const c = await mail('book')
      queueFor(c.id, MINI, true)
      await signInForOther(c.id, MINI, { open: async (u) => {
        const back = (await fetch(u, { redirect: 'manual' })).headers.get('location')!
        await fetch(back)
        // Here the code is being exchanged
        setTimeout(() => withdraw(c.id), 5)
      } }).catch(() => undefined)
      expect(await works('book', c.id)).toBe(true)
      expect(getRepo().db.prepare("SELECT count(*) FROM hub_connector_secrets WHERE key LIKE '%@%'").pluck().get()).toBe(0)
      deleteConnector(c.id)
      getRepo().deleteSetting('connectors.singleSignIn')
    }
  })

  it('"without signing in" while it is being checked: no unchecked sign-in goes along, whatever the provider does', async () => {
    for (const single of [true, false]) {
      await control({ single })
      const c = await mail('book')
      queueFor(c.id, MINI, true)
      let sent: Promise<unknown> = Promise.resolve()
      await signInForOther(c.id, MINI, { open: async (u) => {
        await browser(u)
        const poll = setInterval(() => {
          // From the moment the second one is stored here
          if (!getConnectorSecret(c.id, 'oauth', `tokens@${ID.mini}`)) return
          clearInterval(poll)
          queueConnector(c.id, { force: true })
          sent = share.flush(c.id)
        }, 1)
      } }).catch(() => undefined)
      await sent
      await share.flush()
      const [there] = on('mini', listConnectors)
      expect(signedIn('mini', there.id)).toBe(false)
      expect(await works('book', c.id)).toBe(true)
      on('mini', () => deleteConnector(there.id))
      deleteConnector(c.id)
      getRepo().deleteSetting('connectors.singleSignIn')
    }
  })

  it('signed out while it is being checked: stays signed out', async () => {
    await control({ single: true })
    const c = await mail('book')
    queueFor(c.id, MINI, true)
    // With the first request of the check, not after a fixed time: a fast computer would be done before
    const real = globalThis.fetch
    let armed = false
    let signedOut = 0
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (armed && String(init?.body ?? '').includes('grant_type=refresh_token')) (armed = false), signedOut++, signOutConnector(c.id)
      return real(input, init)
    })
    try {
      await signInForOther(c.id, MINI, { open: async (u) => void (await browser(u), (armed = true)) }).catch(() => undefined)
    } finally {
      spy.mockRestore()
    }
    expect(signedOut).toBe(1)
    expect(signedIn('book', c.id)).toBe(false)
  })

  it('a renewal does not get through once: the second sign-in is not given up', async () => {
    const c = await mail('book')
    queueFor(c.id, MINI, true)
    const real = globalThis.fetch
    let failed = 0
    let armed = false
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (armed && !failed && String(init?.body ?? '').includes('grant_type=refresh_token')) return ++failed, new Response('busy', { status: 503 })
      return real(input, init)
    })
    try {
      expect(await signInForOther(c.id, MINI, { open: async (u) => void (await browser(u), (armed = true)) })).toBe('signedIn')
    } finally {
      spy.mockRestore()
    }
    expect(failed).toBe(1)
    await share.flush()
    expect([await works('book', c.id), signedIn('mini', on('mini', listConnectors)[0].id)]).toEqual([true, true])
  })

  it('fetching, the other computer does not see this one: counts as no answer', async () => {
    const { there, here } = await fetched()
    status.mini = tailnet('mini', false)
    expect(await share.signInBeside(here.id, ID.mini, there.id, () => signInConnector(here.id, { open: browser }))).toBe('unreachable')
  })
})
