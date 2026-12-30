// The desk buddy without a cable, over real TLS on this computer: who gets in, what ends a connection, change between the ways.
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect as connectTls, type ConnectionOptions, type TLSSocket } from 'node:tls'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BuddyService, MIN_CARD_MS, type BuddyDeps } from '../src/main/buddy/service'
import { AIR_CIPHERS, AirServer, airIdentity, airSecret, homeAddresses, isHomeAddress } from '../src/main/buddy/wireless'
import { getRepo, initContext } from '../src/main/context'
import { setSecretCipher } from '../src/main/hub/connectors'
import { createDecision, waitForDecision } from '../src/main/services/decisions'
import { FakeBuddy } from './buddy-device'
// @ts-expect-error plain JavaScript, shared with the viewer
import { program, SimDevice } from '../buddy/sim/device.mjs'

const SERIAL = 'A0:B1:C2:D3:E4:F5'
const SETTINGS = { t: 'settings', vol: 40, mute: false, tq: true, td: false, te: true, quiet: true, qf: 44, qt: 16, bright: 85, off: 10, cable: true, wifi: true, lang: 'mac' }
const PASSWORD = 'ganz-geheim-123'

let dataDir: string
let service: BuddyService
let device: { receive: (chunk: string) => void; plug: (write: (chunk: string) => void) => void }
let pull: (() => void) | null
let plugged: boolean
const open: { destroy: () => void }[] = []

const until = <T>(what: () => T): Promise<NonNullable<T>> =>
  vi.waitFor(() => {
    const v = what()
    if (!v) throw new Error('not yet')
    return v
  }, { timeout: 4000, interval: 10 })
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** The regular round of the service, without waiting five seconds for it. */
const round = (): Promise<void> => (service as unknown as { onTick: () => Promise<void> }).onTick()

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'buddy-air-'))
  initContext({ dataDir, deviceName: 'Test' })
  setSecretCipher({ encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) } as never)
  plugged = true
  pull = null
  service = new BuddyService({
    supported: true,
    listPorts: async () => (plugged ? [{ path: '/dev/cu.usbmodem101', serial: SERIAL }] : []),
    openPort: (_path, on) => {
      device.plug(on.data)
      pull = on.close
      return { write: (l) => device.receive(l), close: on.close }
    },
    locked: () => false,
    hostName: () => 'Testrechner',
    network: async () => ({ host: 'Testrechner', ips: ['192.168.0.2'] }),
    sidebar: () => ({ order: [], tasked: [], symbols: {}, images: {} }),
    projectImage: () => null,
    startVoice: () => ({ push: () => {}, stop: () => {}, kill: () => {} }),
    sendToCoordinator: () => {}
  } satisfies BuddyDeps)
})
afterEach(() => {
  service.stop()
  open.splice(0).forEach((s) => s.destroy())
  setSecretCipher(null)
})

/** Like the device: resolves with the socket once the handshake is through. */
function dial(key: string, o: { identity?: string; port?: number } = {}): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const s = connectTls({
      host: '127.0.0.1',
      port: o.port ?? getRepo().getSetting<number>('buddy.wirelessPort', 0),
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
      ciphers: AIR_CIPHERS,
      checkServerIdentity: () => undefined,
      pskCallback: () => ({ psk: Buffer.from(airSecret(key), 'hex'), identity: o.identity ?? airIdentity(key) })
    } as unknown as ConnectionOptions)
    open.push(s)
    s.setEncoding('utf8')
    s.once('secureConnect', () => resolve(s))
    s.once('error', reject)
  })
}

/** Paired with the cable, wireless on and listening. */
async function paired(): Promise<FakeBuddy> {
  const fake = new FakeBuddy()
  device = { receive: (l) => fake.receive(l), plug: (write) => (fake.write = write) }
  service.setEnabled(true)
  await wait(0)
  await service.pair(SERIAL)
  service.enterCode(fake.code)
  expect(service.status()).toMatchObject({ link: 'connected', way: 'cable' })
  fake.say(SETTINGS)
  service.setWireless(true)
  await until(() => fake.got.some((m) => m.t === 'net' && m.port))
  return fake
}
function unplug(): void {
  plugged = false
  pull!()
}
/** The same device (same key), now over the network. */
async function overAir(fake: FakeBuddy): Promise<{ air: FakeBuddy; socket: TLSSocket }> {
  const air = new FakeBuddy({ id: fake.id, key: fake.key! })
  const socket = await dial(fake.key!)
  air.write = (l) => void socket.write(l)
  socket.on('data', (d) => air.receive(String(d)))
  return { air, socket }
}
const closed = (s: TLSSocket): Promise<boolean> => until(() => s.destroyed || s.readableEnded || s.closed)

describe('Addresses', () => {
  it('only home networks and this Mac get in', () => {
    for (const ip of ['192.168.1.20', '10.0.0.4', '172.16.0.1', '172.31.255.1', '169.254.3.4', '127.0.0.1']) expect(isHomeAddress(ip)).toBe(true)
    for (const ip of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '100.64.0.1', '', '10.0.0', '10.0.0.256', '::1', 'x.y.z.w']) expect(isHomeAddress(ip)).toBe(false)
  })
  it('tells the device its own addresses, but none of a VPN', () => {
    const a = (address: string, family = 'IPv4', internal = false): never => ({ address, family, internal }) as never
    expect(homeAddresses({ lo0: [a('127.0.0.1', 'IPv4', true)], en0: [a('fe80::1', 'IPv6'), a('192.168.0.7')], en7: [a('10.1.1.1')], utun3: [a('10.8.0.2')], bridge100: [a('192.168.64.1')] })).toEqual(['192.168.0.7', '10.1.1.1'])
  })
})

describe('Without a cable', () => {
  it('is off by default: nothing listens, and the device is told so', async () => {
    const fake = new FakeBuddy()
    device = { receive: (l) => fake.receive(l), plug: (write) => (fake.write = write) }
    service.setEnabled(true)
    await wait(0)
    await service.pair(SERIAL)
    service.enterCode(fake.code)
    await round()
    expect(service.status().wireless).toBe(false)
    expect(getRepo().getSetting('buddy.wirelessPort', null)).toBeNull()
    expect(fake.got.filter((m) => m.t === 'net')).toEqual([{ t: 'net' }])
  })

  it('switching on says where the Mac is and switches on the Wi-Fi; the port stays the same', async () => {
    const fake = await paired()
    const port = getRepo().getSetting<number>('buddy.wirelessPort', 0)
    expect(fake.got).toContainEqual({ t: 'net', host: 'Testrechner', ips: ['192.168.0.2'], port })
    expect(fake.got).toContainEqual({ t: 'set', wifi: true })
    service.setWireless(false)
    await wait(260)
    await expect(dial(fake.key!, { port })).rejects.toThrow()
    expect(fake.got.at(-1)).toEqual({ t: 'net' })
    service.setWireless(true)
    await until(() => fake.got.at(-1)!.port === port)
  })

  it('cable out: connects again by itself without pairing and answers a card', async () => {
    const fake = await paired()
    unplug()
    expect(service.status()).toMatchObject({ link: 'none', way: null, settings: null })
    const { air } = await overAir(fake)
    await until(() => service.status().way === 'air')
    const projectId = getRepo().createProject({ name: 'Demo', path: '/tmp/demo' }).id
    const d = createDecision({ projectId, question: 'Links?', options: [{ id: 'o1', label: 'Ja' }, { id: 'o2', label: 'Nein' }] })
    void waitForDecision(d.id)
    const card = await until(() => air.got.find((m) => m.t === 'card') as { k: string; opts: { k: string }[] } | undefined)
    await wait(MIN_CARD_MS + 20)
    air.say({ t: 'answer', k: card.k, o: card.opts[0].k })
    await until(() => getRepo().getDecision(d.id)!.status !== 'open')
    expect(getRepo().getDecision(d.id)!.answer).toBe('o1')
  })

  it('the cable wins: plugged in again it takes over and the other connection ends', async () => {
    const fake = await paired()
    unplug()
    const { air, socket } = await overAir(fake)
    await until(() => service.status().way === 'air')
    plugged = true
    fake.got = []
    await round()
    await until(() => service.status().way === 'cable')
    await closed(socket)
    expect(fake.got.some((m) => m.t === 'state')).toBe(true)
    air.got = []
    // As long as the cable is in, nobody gets a conversation without it
    await dial(fake.key!).then(closed, () => {})
    expect(air.got).toEqual([])
    expect(service.status().way).toBe('cable')
  })

  it('something on the cable that does not know the key leaves the connection alone', async () => {
    const fake = await paired()
    unplug()
    await overAir(fake)
    await until(() => service.status().way === 'air')
    const stranger = new FakeBuddy({ id: fake.id, key: 'ab'.repeat(32) })
    device = { receive: (l) => stranger.receive(l), plug: (write) => (stranger.write = write) }
    plugged = true
    await round()
    await wait(50)
    expect(stranger.raw.length).toBeGreaterThan(0)
    expect(service.status()).toMatchObject({ link: 'connected', way: 'air' })
    expect(stranger.got).toEqual([])
  })

  it('refuses a wrong key, an unknown name and plain text', async () => {
    const fake = await paired()
    unplug()
    await expect(dial('cd'.repeat(32), { identity: airIdentity(fake.key!) })).rejects.toThrow()
    await expect(dial('cd'.repeat(32))).rejects.toThrow()
    const plain = createConnection(getRepo().getSetting<number>('buddy.wirelessPort', 0), '127.0.0.1')
    open.push(plain)
    let heard = ''
    plain.on('data', (d) => (heard += d.toString('latin1')))
    plain.on('error', () => {})
    plain.write(JSON.stringify({ t: 'boot' }) + '\n')
    await until(() => plain.destroyed)
    expect(heard).not.toContain('hello')
    expect(service.status()).toMatchObject({ link: 'none', way: null })
  })

  it('switched off while it is still starting: nothing stays open', async () => {
    const server = new AirServer({ key: () => null, onDevice: () => {} })
    const port = 45_123
    const started = server.listen(port)
    server.close()
    await Promise.race([started, wait(100)])
    await expect(dial('ab'.repeat(32), { port })).rejects.toThrow('ECONNREFUSED')
  })

  it('a port taken for good is given up for another one', async () => {
    const fake = await paired()
    const port = getRepo().getSetting<number>('buddy.wirelessPort', 0)
    service.setWireless(false)
    await wait(260)
    const taken = createServer().listen(port, '0.0.0.0')
    open.push({ destroy: () => taken.close() })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    service.setWireless(true)
    for (let i = 0; i < 14; i++) {
      await round()
      await wait(5)
    }
    await until(() => fake.got.some((m) => m.t === 'net' && m.port && m.port !== port))
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('strangers who only keep the line busy do not lock the device out', async () => {
    const fake = await paired()
    unplug()
    const port = getRepo().getSetting<number>('buddy.wirelessPort', 0)
    const idle = Array.from({ length: 12 }, () => {
      const s = createConnection(port, '127.0.0.1')
      s.on('error', () => {})
      open.push(s)
      return s
    })
    await until(() => idle.filter((s) => s.destroyed).length === 10)
    // A second later the next ones may try; the two that still wait do not stand in the way
    await wait(1000)
    await overAir(fake)
    await until(() => service.status().way === 'air')
  })

  it('no ticket lets an earlier connection back in without the key', async () => {
    const fake = await paired()
    unplug()
    const { socket } = await overAir(fake)
    let tickets = 0
    socket.on('session', () => tickets++)
    await until(() => service.status().way === 'air')
    expect(socket.getTLSTicket()).toBeUndefined()
    expect(tickets).toBe(0)
  })

  it('a repeated or forged message ends the connection and has no effect', async () => {
    const fake = await paired()
    unplug()
    const { air, socket } = await overAir(fake)
    await until(() => service.status().way === 'air')
    // The Mac is ready a moment before its proof has reached the device
    await until(() => air.got.length)
    const line = air.say(SETTINGS)
    await until(() => service.status().settings)
    socket.write(line)
    await closed(socket)
    expect(service.status()).toMatchObject({ way: null, settings: null })
    // The device simply calls again
    const next = await overAir(fake)
    await until(() => service.status().way === 'air')
    // A recording from the old connection is worth nothing in the new one
    next.socket.write(line)
    await closed(next.socket)
  })

  it('silence ends it: nothing old counts as connected', async () => {
    const fake = await paired()
    unplug()
    const { air, socket } = await overAir(fake)
    await until(() => service.status().way === 'air')
    air.mute = true
    ;(service as unknown as { air: { session: { lastSeen: number } } }).air.session.lastSeen -= 17_000
    await round()
    expect(service.status()).toMatchObject({ link: 'none', way: null })
    await closed(socket)
  })

  it('no pairing without the cable, even inside the encrypted connection', async () => {
    const fake = await paired()
    const before = getRepo().getSetting<unknown>('buddy.paired', null)
    unplug()
    const stranger = new FakeBuddy({ id: 'ffffffffffff' })
    const socket = await dial(fake.key!)
    stranger.write = (l) => void socket.write(l)
    socket.on('data', (d) => stranger.receive(String(d)))
    await until(() => stranger.raw.length > 0)
    await service.pair(SERIAL)
    stranger.offerCode()
    await wait(80)
    expect(stranger.raw.join('')).not.toContain('"pair"')
    expect(service.status()).toMatchObject({ link: 'none', way: null })
    expect(getRepo().getSetting<unknown>('buddy.paired', null)).toEqual(before)
  })

  it('removing the buddy while it is away locks it out at once', async () => {
    const fake = await paired()
    unplug()
    const port = getRepo().getSetting<number>('buddy.wirelessPort', 0)
    service.unpair()
    await expect(dial(fake.key!, { port })).rejects.toThrow()
    await round()
    await expect(dial(fake.key!, { port })).rejects.toThrow()
  })

  it('input that comes right after forgetting has no effect any more', async () => {
    const fake = await paired()
    unplug()
    const { air } = await overAir(fake)
    await until(() => service.status().way === 'air')
    const projectId = getRepo().createProject({ name: 'Demo', path: '/tmp/demo' }).id
    const d = createDecision({ projectId, question: 'Links?', options: [{ id: 'o1', label: 'Ja' }, { id: 'o2', label: 'Nein' }] })
    void waitForDecision(d.id)
    const card = await until(() => air.got.find((m) => m.t === 'card') as { k: string; opts: { k: string }[] } | undefined)
    await wait(MIN_CARD_MS + 20)
    // A device with other software that ignores being unpaired
    service.unpair()
    air.say({ t: 'answer', k: card.k, o: card.opts[0].k })
    await wait(150)
    expect(getRepo().getDecision(d.id)!.status).toBe('open')
  })

  it('removing it while connected tells it and ends the connection', async () => {
    const fake = await paired()
    unplug()
    const { air, socket } = await overAir(fake)
    await until(() => service.status().way === 'air' && air.got.length)
    service.unpair()
    await closed(socket)
    expect(air.got.at(-1)).toEqual({ t: 'unpair' })
    expect(service.status()).toMatchObject({ link: 'none', paired: null })
  })
})

describe('Networks of the device', () => {
  const WIFI = { t: 'wifi', st: 'online', n: 'Heimnetz', q: 3, scan: false, list: [{ n: 'Heimnetz', q: 3, open: false, kept: true }, { n: 'Café', q: 1, open: true, kept: false }] }

  it('shows what it reports, but only valid names and values', async () => {
    const fake = await paired()
    fake.say({ ...WIFI, why: 'constructor', list: [...WIFI.list, { n: 'a\nb', q: 2 }, { n: 'ü'.repeat(17), q: 2 }, { n: 'x', q: 99 }, null, ...Array.from({ length: 40 }, (_, i) => ({ n: `n${i}`, q: 1 }))] })
    const w = service.status().wifi!
    expect(w).toMatchObject({ radio: 'online', name: 'Heimnetz', bars: 3, problem: null, scanning: false })
    expect(w.networks.slice(0, 3)).toEqual([{ name: 'Heimnetz', bars: 3, open: false, kept: true }, { name: 'Café', bars: 1, open: true, kept: false }, { name: 'x', bars: 0, open: false, kept: false }])
    expect(w.networks.length).toBeLessThanOrEqual(20)
    fake.say({ ...WIFI, st: 'toString' })
    expect(service.status().wifi).toEqual(w)
  })

  it('passes a password on and leaves no trace of it', async () => {
    const logs = (['log', 'warn', 'error', 'info'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}))
    const fake = await paired()
    fake.say(WIFI)
    service.wifiJoin('Neues Netz', PASSWORD)
    expect(fake.got.at(-1)).toEqual({ t: 'wifi_add', n: 'Neues Netz', p: PASSWORD })
    service.wifiJoin('Café', undefined)
    expect(fake.got.at(-1)).toEqual({ t: 'wifi_add', n: 'Café' })
    expect(() => service.wifiJoin('Neues Netz', 'kurz')).toThrow()
    expect(() => service.wifiJoin('Neues Netz', `${PASSWORD}ü`)).toThrow(expect.not.objectContaining({ message: expect.stringContaining(PASSWORD) }))
    expect(() => service.wifiJoin('a\u0000b', PASSWORD)).toThrow()
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(PASSWORD)
    logs.forEach((l) => l.mockRestore())
    expect(JSON.stringify(service.status())).not.toContain(PASSWORD)
    for (const f of readdirSync(dataDir, { recursive: true, withFileTypes: true })) if (f.isFile()) expect(readFileSync(join(f.parentPath, f.name)).includes(PASSWORD)).toBe(false)
  })
})

describe('The real device core', () => {
  it.skipIf(!existsSync(program('sim')))('pairs with the cable, joins a network, loses the cable and goes on without it', async () => {
    const keyFile = join(dataDir, 'device')
    const sim = new SimDevice({ keyFile })
    open.push({ destroy: () => sim.close() })
    let commit = ''
    let hello: { nh: string; nd: string } | null = null
    let toMac: (l: string) => void = () => {}
    sim.onLine = (l: string) => {
      const m = JSON.parse(l)
      if (m.t === 'pair_code') commit = m.c
      if (m.t === 'hello') hello = m
      toMac(l)
    }
    device = { receive: (l) => sim.write(l), plug: (write) => (toMac = write) }
    service.setEnabled(true)
    await wait(0)
    await service.pair(SERIAL)
    await until(() => commit)
    const { proofs } = await import('../src/main/buddy/protocol')
    let code = ''
    for (let i = 0; !code; i++) {
      const c = String(i).padStart(6, '0')
      if (proofs.code(c, hello!.nh, hello!.nd) === commit) code = c
    }
    service.enterCode(code)
    await until(() => service.status().settings)
    service.setWireless(true)
    await until(() => service.status().settings?.wifi)
    await until(() => service.status().wifi?.networks.some((n) => n.name === 'Heimnetz'))
    service.wifiJoin('Heimnetz', 'geheim123')
    await until(() => service.status().wifi?.radio === 'online')
    // With the cable in, it wants no second connection
    await vi.waitFor(async () => expect((await sim.tls()).address).toBeTruthy(), { timeout: 3000 })
    expect((await sim.tls()).wanted).toBe(false)

    sim.power(4100, true)
    plugged = false
    sim.power(3900, false)
    pull!()
    const tls = await vi.waitFor(async () => {
      const v = await sim.tls()
      expect(v.wanted).toBe(true)
      return v
    }, { timeout: 3000 })
    expect(tls.address).toMatchObject({ host: 'Testrechner', port: getRepo().getSetting('buddy.wirelessPort', 0) })
    const key = getRepo().getSetting<{ key: string }>('buddy.paired', null as never).key.slice(4)
    expect([tls.identity, tls.key]).toEqual([airIdentity(key), airSecret(key)])
    const socket = await dial(key)
    sim.onAirLine = (l: string) => void socket.write(l)
    socket.on('data', (d) => sim.writeAir(String(d)))
    socket.on('close', () => sim.airClosed())
    await until(() => service.status().way === 'air' && service.status().settings && service.status().wifi)

    service.unpair()
    await closed(socket)
    await vi.waitFor(async () => expect((await sim.tls()).wanted).toBe(false), { timeout: 3000 })
  })
})
