import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node-pty'
import { describe, expect, it, vi } from 'vitest'
import { hmac, LineReader, MAX_LINE, newHandle, parseBody, parseLine, proofs, Signer, type FromDevice } from '../src/main/buddy/protocol'
import { BuddySession, SILENCE_MS, type LinkState, type PairedBuddy } from '../src/main/buddy/session'
import { openPort, parseIoreg, startWriter } from '../src/main/buddy/port'
import { deviceText } from '../src/main/buddy/text'
import { FakeBuddy } from './buddy-device'

function setup(o: { paired?: PairedBuddy; device?: ConstructorParameters<typeof FakeBuddy>[0]; save?: () => void } = {}) {
  let paired = o.paired ?? null
  let now = 1_000_000
  const states: LinkState[] = []
  const messages: FromDevice[] = []
  const device = new FakeBuddy(o.device)
  const session: BuddySession = new BuddySession({
    write: (l) => device.receive(l),
    paired: () => paired,
    savePaired: (b) => {
      o.save?.()
      paired = b
    },
    onState: (s) => states.push(s),
    onMessage: (m) => messages.push(m),
    now: () => now
  })
  device.write = (l) => session.receive(l)
  return { device, session, states, messages, paired: () => paired, forward: (ms: number) => (now += ms) }
}
const KEY = 'ab'.repeat(32)
const ID = 'a0b1c2d3e4f5'

describe('Buddy protocol', () => {
  it('still calculates what paired devices expect', () => {
    const v = JSON.parse(readFileSync(join(__dirname, 'buddy-vectors.json'), 'utf8')) as Record<string, string>
    expect(proofs.device(v.key, v.nh, v.nd)).toBe(v.device)
    expect(proofs.host(v.key, v.nh, v.nd)).toBe(v.host)
    expect(proofs.session(v.key, v.nh, v.nd)).toBe(v.session)
    expect(proofs.code(v.code, v.nh, v.nd)).toBe(v.commit)
    expect(proofs.pairKey(v.code, v.nh, v.nd, v.key)).toBe(v.pairKey)
    expect(proofs.paired(v.key, v.nh, v.nd)).toBe(v.paired)
    expect(new Signer(v.session, 'h').seal({ t: 'ping', x: 'ä„“€' })).toBe(v.sealed)
  })

  it('drops overlong lines completely and keeps the ones around them', () => {
    const r = new LineReader()
    expect(r.push('{"t":"boot"}\n' + 'x'.repeat(MAX_LINE + 5))).toEqual(['{"t":"boot"}'])
    expect(r.push('rest{"t":"boot"}\nab')).toEqual([])
    expect(r.push('c\n')).toEqual(['abc'])
  })

  it.each([
    'I (31) boot: ESP-IDF v5',
    '{',
    '[]',
    'null',
    '{"t":"run","cmd":"ls"}',
    '{"t":"hello","v":1}',
    '{"s":1,"b":{},"m":"00"}',
    '{"t":"hello","v":1,"id":"../../etc","fw":"1","board":"x","nh":"","nd":""}'
  ])('ignores the line %s', (line) => expect(parseLine(line)).toBeNull())

  it.each([
    [{ t: 'answer', k: 'abc', o: 'def' }, true],
    [{ t: 'answer', k: 'abc' }, false],
    [{ t: 'answer', k: { $ne: 1 }, o: 'def' }, false],
    [{ t: 'answer', k: 'a'.repeat(17), o: 'def' }, false],
    [{ t: 'audio', d: 'AAAA' }, false], // 3 bytes: half a sample
    [{ t: 'audio', d: 'AAAAAA==' }, true],
    [{ t: 'audio', d: 'not base64!' }, false],
    [{ t: 'merge', k: 'abc' }, false],
    [null, false],
    ['answer', false]
  ])('only lets known shapes through: %j', (body, ok) => expect(parseBody(body) !== null).toBe(ok))

  it('gives out handles that do not repeat', () => {
    expect(new Set(Array.from({ length: 500 }, newHandle)).size).toBe(500)
  })
})

describe('Pairing and connection', () => {
  it('pairs with the code from the display and is connected afterwards', () => {
    const s = setup()
    s.session.hello()
    expect(s.session.state).toBe('unpaired')
    expect(s.session.send({ t: 'ping' })).toBe(false)
    s.session.startPairing()
    expect(s.session.state).toBe('code')
    expect(s.session.enterCode(s.device.code)).toBe('ok')
    expect(s.session.state).toBe('connected')
    expect(s.paired()!.key).toBe(s.device.key)
    s.session.send({ t: 'nocard' })
    expect(s.device.got).toEqual([{ t: 'nocard' }])
    s.device.say({ t: 'later', k: 'abc' })
    expect(s.messages).toEqual([{ t: 'later', k: 'abc' }])
  })

  it('without the click in the settings no code and no key', () => {
    const s = setup()
    s.session.hello()
    s.device.offerCode()
    expect(s.session.state).toBe('unpaired')
    expect(s.session.enterCode(s.device.code)).toBe('expired')
    expect(s.device.key).toBeNull()
  })

  it('never sends the key after a wrong code and stops after five tries', () => {
    const s = setup()
    s.session.hello()
    s.session.startPairing()
    const wrong = s.device.code === '000000' ? '000001' : '000000'
    for (let i = 0; i < 4; i++) expect(s.session.enterCode(wrong)).toBe('wrong')
    expect(s.session.enterCode(wrong)).toBe('expired')
    expect(s.session.enterCode(s.device.code)).toBe('expired')
    expect(s.device.raw.some((l) => l.includes('pair_key'))).toBe(false)
  })

  it('the code expires', () => {
    const s = setup()
    s.session.hello()
    s.session.startPairing()
    s.forward(121_000)
    expect(s.session.enterCode(s.device.code)).toBe('expired')
  })

  it('does not count as paired if the key cannot be stored', () => {
    const s = setup({
      save: () => {
        throw new Error('no keychain')
      }
    })
    s.session.hello()
    s.session.startPairing()
    s.session.enterCode(s.device.code)
    expect(s.paired()).toBeNull()
    expect(s.session.state).not.toBe('connected')
  })

  it('a foreign device gets nothing and controls nothing', () => {
    for (const device of [{ id: '000000000001', key: KEY }, { id: ID, key: 'cd'.repeat(32) }, { id: ID }]) {
      const s = setup({ paired: { id: ID, key: KEY }, device })
      s.session.hello()
      expect(s.session.state).toBe(device.key ? 'foreign' : 'forgotten')
      expect(s.session.send({ t: 'nocard' })).toBe(false)
      expect(s.session.startPairing()).toBe(false)
      s.device.say({ t: 'answer', k: 'abc', o: 'def' }, KEY)
      s.session.receive('{"t":"answer","k":"abc","o":"def"}\n')
      expect(s.messages).toEqual([])
      expect(s.device.got).toEqual([])
      expect(s.device.raw.every((l) => l.includes('"hello"'))).toBe(true)
    }
  })

  it('a recorded, changed or unsigned message has no effect', () => {
    const s = setup({ paired: { id: ID, key: KEY }, device: { id: ID, key: KEY } })
    s.session.hello()
    expect(s.session.state).toBe('connected')
    const line = s.device.say({ t: 'later', k: 'abc' })
    expect(s.messages).toHaveLength(1)
    s.session.receive(line) // replay
    expect(s.messages).toHaveLength(1)
    expect(s.session.state).toBe('connected') // starts over with fresh nonces
    s.session.receive(line) // and the old line does not fit the new session either
    expect(s.messages).toHaveLength(1)
    const e = JSON.parse(s.device.seal({ t: 'later', k: 'abc' })) as { b: string }
    e.b = e.b.replace('abc', 'xyz')
    s.session.receive(JSON.stringify(e) + '\n')
    s.session.receive('{"t":"later","k":"abc"}\n')
    expect(s.messages).toHaveLength(1)
  })

  it('a message of the Mac is not accepted as one of the device', () => {
    const own = new Signer(KEY, 'h')
    const line = parseLine(own.seal({ t: 'later', k: 'abc' }))
    expect(new Signer(KEY, 'h').open(line as never)).toBeNull()
    expect(new Signer(KEY, 'd').open(line as never)).toEqual({ t: 'later', k: 'abc' })
  })

  it('reports a device with another protocol version', () => {
    const s = setup({ paired: { id: ID, key: KEY }, device: { id: ID, key: KEY, version: 2 } })
    s.session.hello()
    expect(s.session.state).toBe('version')
    expect(s.session.send({ t: 'nocard' })).toBe(false)
  })

  it('starts over when the device falls silent', () => {
    const s = setup({ paired: { id: ID, key: KEY }, device: { id: ID, key: KEY } })
    s.session.hello()
    s.device.mute = true
    s.forward(SILENCE_MS + 1)
    s.session.tick()
    expect(s.session.state).toBe('waiting')
    expect(s.session.send({ t: 'nocard' })).toBe(false)
  })
})

describe('USB search', () => {
  const device = (vendor: number, product: number, serial: string, path: string): string =>
    `+-o Hub@1  <class IOUSBHostDevice, id 0x1>\n  | {\n  |   "idVendor" = 1\n  | }\n+-o Thing@2  <class IOUSBHostDevice, id 0x2>\n    {\n      "idProduct" = ${product}\n      "USB Serial Number" = "${serial}"\n      "idVendor" = ${vendor}\n    }\n  +-o IOSerialBSDClient  <class IOSerialBSDClient>\n      {\n        "IOCalloutDevice" = "${path}"\n      }\n`
  it('finds only the USB unit of the chip and ignores other serial devices', () => {
    expect(parseIoreg(device(0x303a, 0x1001, 'A0:B1:C2:D3:E4:F5', '/dev/cu.usbmodem101'))).toEqual([{ path: '/dev/cu.usbmodem101', serial: 'A0:B1:C2:D3:E4:F5' }])
    expect(parseIoreg(device(0x1a86, 0x55d4, 'A0:B1:C2:D3:E4:F5', '/dev/cu.wchusbserial1'))).toEqual([])
    expect(parseIoreg(device(0x303a, 0x1001, 'A0:B1:C2:D3:E4:F5', '/tmp/evil'))).toEqual([])
    expect(parseIoreg('')).toEqual([])
  })
})

describe('Texts for the display', () => {
  it.each([
    ['Fix login bug', 'Fix login bug', true],
    ['Lies /Users/x/geheim.txt bitte', 'Lies […] bitte', false],
    ['Ändere src/main/index.ts', 'Ändere […]', false],
    ['~/.ssh/id_rsa anzeigen', '[…] anzeigen', false],
    ['Nimm sk-abcdefghijklmnop1234', 'Nimm •••', false],
    ['Ordner src/main/buddy aufräumen', 'Ordner […] aufräumen', false],
    ['Users/x/Projekte/geheim', '[…]', false],
    ['C:/Users/x/y lesen', '[…] lesen', false],
    ['/Users/m/Library/Application Support/A/data', '[…]', false],
    ['Übersicht/Größe/Maße.txt', '[…]', false],
    ['Passwort: hunter2', '•••', false],
    ['password=Sommer2026! setzen', '••• setzen', false],
    ['Bearer abc123def456ghi789', '•••', false],
    ['OPENAI_API_KEY=abc setzen', 'OPENAI_API_••• setzen', false],
    ['apiKey: abc', 'api•••', false],
    ['src\\main\\a.ts und \\\\srv\\x', '[…] und […]', false],
    ['https://a:geheim@example.com', 'https://•••example.com', false],
    ['Ja/Nein am 30/12/2026', 'Ja/Nein am 30/12/2026', true],
    ['https://example.com/a/b', 'https://example.com/a/b', true],
    ['🚀 Fertig', 'Fertig', true],
    ['Er\u202elaub', 'Er?laub', false],
    ['Lange'.repeat(20), 'LangeLangeLangeLangeLangeLangeLangeLang…', false]
  ])('%s', (raw, text, exact) => expect(deviceText(raw, 40)).toEqual({ text, exact }))
})

it('hmac is plain HMAC-SHA256 (RFC 4231, case 2)', () => {
  expect(hmac(Buffer.from('Jefe'), 'what do ya want for nothing?')).toBe('5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843')
})

it('endless texts do not block the app', () => {
  const start = performance.now()
  for (const part of ['1--', 'a-', 'a:', 'a/', '/a b', 'key ', 'a\\']) expect(deviceText('://' + part.repeat(50_000), 100_000).exact).toBe(false)
  expect(performance.now() - start).toBeLessThan(1000)
})

describe('Writing to the port', () => {
  type Done = (err: NodeJS.ErrnoException | null, n: number) => void
  const setup = () => {
    const calls: { data: string; done: Done }[] = []
    let closed = 0
    let failed = 0
    const io = { write: (_fd: number, b: Buffer, from: number, n: number, _p: null, done: Done) => void calls.push({ data: b.subarray(from, from + n).toString(), done }), close: () => void closed++ }
    return { calls, w: startWriter(99, () => failed++, io as never), count: () => ({ closed, failed }) }
  }
  const again = Object.assign(new Error('busy'), { code: 'EAGAIN' })

  it('closes once if the device goes away while a write waits to be repeated', async () => {
    const s = setup()
    s.w.write('a')
    s.calls[0].done(again, 0)
    s.w.end()
    s.w.end()
    await new Promise((r) => setTimeout(r, 30))
    expect(s.count().closed).toBe(1)
    expect(s.calls).toHaveLength(1)
  })

  it('closes only after a write that is still running, and repeats what did not get out', async () => {
    const s = setup()
    s.w.write('ab')
    s.calls[0].done(again, 0)
    await new Promise((r) => setTimeout(r, 30))
    s.calls[1].done(null, 1)
    expect(s.calls.map((c) => c.data)).toEqual(['ab', 'ab', 'b'])
    s.w.end()
    expect(s.count().closed).toBe(0)
    s.calls[2].done(null, 1)
    expect(s.count()).toEqual({ closed: 1, failed: 0 })
  })
})

it.skipIf(process.platform !== 'darwin')('a closed port is free again: no descriptor stays open', async () => {
  // A terminal stands in for the serial port
  const term = spawn('/bin/sh', ['-c', 'tty; read x; sleep 20'], {})
  let path = ''
  term.onData((d) => (path ||= /\/dev\/ttys\d+/.exec(d)?.[0] ?? ''))
  await vi.waitFor(() => expect(path).not.toBe(''), { timeout: 5000 })
  try {
    const open = () => execFileSync('/usr/sbin/lsof', ['-a', '-p', String(process.pid), '-d', '0-9999']).toString().split('\n').filter((l) => l.trimEnd().endsWith(path)).length
    const before = open()
    let closed = 0
    const port = openPort(path, { data: () => {}, close: () => closed++ })
    expect(open()).toBeGreaterThan(before)
    port.close()
    await vi.waitFor(() => expect(open()).toBe(before), { timeout: 3000 })
    expect(closed).toBe(1)
  } finally {
    term.kill()
  }
})
