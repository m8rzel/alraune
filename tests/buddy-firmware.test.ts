// The real C++ core of the device (buddy/firmware, env sim) against the real host session. Skipped until it has been built:
// cd buddy/firmware && pio run -e sim -e sim240
import { createHmac } from 'node:crypto'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it as base, vi } from 'vitest'
import type { FromDevice, ToDevice } from '../src/main/buddy/protocol'
import { BuddySession, type PairedBuddy } from '../src/main/buddy/session'
// @ts-expect-error plain JavaScript, shared with the viewer
import { program, SimDevice, SIZES } from '../buddy/sim/device.mjs'

const wait = (ms = 60): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** Waits for a state instead of a fixed time; nothing here retries, so a real hang still fails. */
const until = (what: () => boolean): Promise<void> => vi.waitFor(() => expect(what()).toBe(true), { timeout: 2000, interval: 10 })
const devices: { close: () => void }[] = []
afterEach(() => devices.splice(0).forEach((d) => d.close()))

async function connectTo(target: string, o: { mic?: boolean; pair?: boolean; keyFile?: string } = {}) {
  const device = new SimDevice({ mic: o.mic, target, keyFile: o.keyFile })
  devices.push(device)
  let paired: PairedBuddy | null = null
  /** What the user did, and what the device reports by itself. */
  const got: FromDevice[] = []
  const reports: FromDevice[] = []
  const raw: string[] = []
  const session = new BuddySession({ write: (l) => device.write(l), paired: () => paired, savePaired: (b) => (paired = b), onState: () => {}, onMessage: (m) => (m.t === 'settings' || m.t === 'power' || m.t === 'wifi' ? reports : got).push(m) })
  device.onLine = (l: string) => (raw.push(l), session.receive(l))
  session.hello()
  await until(() => session.state === 'unpaired')
  if (o.pair !== false) {
    session.startPairing()
    await until(() => session.state === 'code')
    const s = session as unknown as { pairing: { commit: string }; nh: string }
    // The test reads the display the hard way: it tries all codes against the commitment
    let code = ''
    const text = `code|${s.nh}|${session.device!.nd}`
    for (let i = 0; !code; i++) {
      const c = String(i).padStart(6, '0')
      if (createHmac('sha256', c).update(text).digest('hex') === s.pairing.commit) code = c
    }
    expect(session.enterCode(code)).toBe('ok')
    await until(() => session.state === 'connected')
  }
  const send = async (m: ToDevice): Promise<void> => {
    session.send(m)
    await wait(30)
  }
  return { device, session, got, reports, raw, send, paired: () => paired as PairedBuddy | null }
}
const CARD: ToDevice = { t: 'card', k: 'karte1', perm: true, title: 'Befehl ausführen', text: 'npm test', ro: false, opts: [{ k: 'ja', l: 'Einmal erlauben' }, { k: 'nein', l: 'Ablehnen' }], more: 0 }

describe.for(['sim', 'sim240'])('Device core, %s', (target) => {
  const it = base.skipIf(!existsSync(program(target)))
  const connect = (o?: Parameters<typeof connectTo>[1]) => connectTo(target, o)
  // The buttons sit at the lower edge of either display
  const more = SIZES[target].units - 320
  const ALLOW = [120, 212 + more] as const
  const DENY = [120, 258 + more] as const
  const LATER = [120, 296 + more] as const
  it('pairs, answers a card once and sends "later"', async () => {
    const s = await connect()
    await s.send(CARD)
    await s.device.tap(...ALLOW)
    await s.device.tap(...DENY)
    await wait()
    expect(s.got).toEqual([{ t: 'answer', k: 'karte1', o: 'ja' }])
    await s.send({ ...CARD, k: 'karte2' } as ToDevice)
    await s.device.tap(...LATER)
    await wait()
    expect(s.got.at(-1)).toEqual({ t: 'later', k: 'karte2' })
  })

  it('brings a card put off back from the start page and the list', async () => {
    const s = await connect()
    await s.send({ t: 'state', lang: 'de', now: '12:00', mood: 'wave', run: 0, wait: 1, done: 0, threads: [{ m: 'wait', t: 'Menü' }] })
    await s.device.tap(120, 194 + more)
    await s.device.tap(90, 295 + more)
    await s.device.tap(120, 60)
    await wait()
    expect(s.got).toEqual([{ t: 'cards' }, { t: 'cards' }])
    await s.send({ t: 'state', lang: 'de', now: '12:00', mood: 'work', run: 1, wait: 0, done: 0, threads: [{ m: 'run', t: 'Menü' }] })
    await s.device.tap(120, 60)
    expect(s.got).toHaveLength(2)
  })

  describe('settings', () => {
    const settings = (got: FromDevice[]) => got.filter((m) => m.t === 'settings').map((m) => m.settings)
    const state = (now = '12:00'): ToDevice => ({ t: 'state', lang: 'de', now, mood: 'idle', run: 0, wait: 0, done: 0, threads: [] })
    const row = (s: Awaited<ReturnType<typeof connect>>, i: number, x = 120) => s.device.tap(x, 66 + i * 50)
    const MINUS = 134
    const PLUS = 211

    it('reports them after connecting; both sides change them and the last one counts', async () => {
      const s = await connect()
      await wait()
      expect(settings(s.reports)).toEqual([{ vol: 40, mute: false, tq: true, td: false, te: true, quiet: true, qf: 44, qt: 16, bright: 85, off: 10, cable: true, wifi: false, lang: 'mac' }])
      await s.device.tap(220, 18)
      await row(s, 0)
      await row(s, 0, PLUS)
      await row(s, 1)
      await wait()
      expect(settings(s.reports).at(-1)).toMatchObject({ vol: 50, mute: true })
      await s.send({ t: 'set', vol: 20, mute: false })
      await wait()
      expect(settings(s.reports).at(-1)).toMatchObject({ vol: 20, mute: false })
      await row(s, 0, MINUS)
      await wait()
      expect(settings(s.reports).at(-1)).toMatchObject({ vol: 10 })
    })

    it('ignores values out of range and keeps the rest', async () => {
      const s = await connect()
      await s.send({ t: 'set', vol: 400, bright: 0, off: 7, qf: 48, lang: 'fr', td: true } as unknown as ToDevice)
      await wait()
      expect(settings(s.reports).at(-1)).toMatchObject({ vol: 40, bright: 85, off: 10, qf: 44, lang: 'mac', td: true })
    })

    it('keeps them and the pairing over a restart', async () => {
      const keyFile = join(mkdtempSync(join(tmpdir(), 'buddy-')), 'key')
      const s = await connect({ keyFile })
      await s.send({ t: 'set', vol: 70, lang: 'en' })
      s.device.skip(3000)
      await wait(150)
      s.device.close()
      const device = new SimDevice({ target, keyFile })
      devices.push(device)
      const got: FromDevice[] = []
      const session = new BuddySession({ write: (l) => device.write(l), paired: s.paired, savePaired: () => {}, onState: () => {}, onMessage: (m) => got.push(m) })
      device.onLine = (l: string) => session.receive(l)
      session.hello()
      await until(() => settings(got).length > 0)
      expect(settings(got)[0]).toMatchObject({ vol: 70, lang: 'en' })
    })

    it('plays a tone only for what is switched on, not in quiet hours and not again and again', async () => {
      const s = await connect()
      await s.send(state())
      const tones = async (...e: ('question' | 'done' | 'fail')[]) => {
        for (const x of e) await s.send({ t: 'event', e: x })
        return (await s.device.state()).tones
      }
      expect(await tones('done')).toEqual([])
      expect(await tones('fail', 'question')).toEqual(['e40'])
      s.device.skip(2000)
      expect(await tones('question', 'question', 'fail')).toEqual(['q40'])
      s.device.skip(11_000)
      await s.send(state('23:30'))
      expect(await tones('question')).toEqual([])
      await s.send(state('07:59'))
      expect(await tones('question')).toEqual([])
      await s.send(state('08:00'))
      expect(await tones('question')).toEqual(['q40'])
      s.device.skip(11_000)
      await s.send({ t: 'set', mute: true })
      expect(await tones('question')).toEqual([])
      await s.send({ t: 'beep' })
      expect((await s.device.state()).tones).toEqual([])
      await s.send({ t: 'set', mute: false })
      await s.send({ t: 'beep' })
      expect((await s.device.state()).tones).toEqual(['t40'])
    })

    it('stays quiet while it listens', async () => {
      const s = await connect()
      await s.send(state())
      await s.send({ t: 'projects', list: [{ k: 'p1', n: 'Webshop' }] })
      await s.device.tap(210, 295 + more)
      await s.device.tap(120, 158 + more / 2)
      await s.send({ t: 'voice', phase: 'listen' })
      await s.send({ t: 'event', e: 'question' })
      expect((await s.device.state()).tones).toEqual([])
    })

    it('shows a question over an open page and drops the confirmation of a reset', async () => {
      const s = await connect()
      await s.device.tap(220, 18)
      await row(s, 2)
      await s.device.tap(120, 284)
      s.device.skip(1000)
      await s.send(CARD)
      await s.device.tap(...ALLOW)
      await s.send({ t: 'nocard' })
      await wait()
      expect(s.got.some((m) => m.t === 'answer')).toBe(true)
      await s.device.tap(120, 236 + more)
      await wait()
      expect(s.got.some((m) => m.t === 'forget')).toBe(false)
    })

    it('forgets the Mac only after the question, and tells it', async () => {
      const s = await connect()
      await s.device.tap(220, 18)
      await row(s, 2)
      await s.device.tap(120, 284)
      const RED = [120, 236 + more] as const
      await s.device.tap(...RED)
      await wait()
      expect(s.got.some((m) => m.t === 'forget')).toBe(false)
      s.device.skip(1000)
      await s.device.tap(...RED)
      s.device.skip(1000)
      await wait()
      expect(s.got.at(-1)).toEqual({ t: 'forget' })
      expect((await s.device.state()).restarts).toBe(1)
      s.session.hello()
      await until(() => s.session.state === 'forgotten')
    })

    it('goes dark without a cable, wakes for a question and swallows the first tap', async () => {
      const s = await connect()
      await s.send(state())
      s.device.power(3900, false)
      const bright = async () => (await s.device.light()).brightness
      expect(await bright()).toBe(85)
      // Kept alive by the Mac like in real life, ten minutes without a touch
      const sleep = async () => {
        for (let i = 0; i < 21; i++) {
          s.device.skip(30_000)
          s.session.send({ t: 'ping' })
        }
        await wait(100)
        expect(await bright()).toBe(0)
      }
      await sleep()
      // The battery is nearly empty; a second question waits behind the first
      s.device.power(3100, false)
      expect(await bright()).toBe(85)
      await sleep()
      await s.send({ t: 'event', e: 'question' })
      expect(await bright()).toBe(85)
      await sleep()
      await s.send({ ...state(), mood: 'cheer' } as ToDevice)
      expect(await bright()).toBe(0)
      await s.device.tap(220, 18)
      expect(await bright()).toBe(85)
      await s.send(CARD)
      expect(await bright()).toBe(100)
    })

    it('can be used when it is set dark, and stays on with the cable', async () => {
      const s = await connect()
      await s.send({ t: 'set', bright: 10 })
      s.device.power(4100, true)
      await s.device.tap(220, 18)
      await row(s, 1)
      await row(s, 0, PLUS)
      await wait()
      expect(settings(s.reports).at(-1)).toMatchObject({ bright: 20 })
      for (let i = 0; i < 24; i++) {
        s.device.skip(30_000)
        s.session.send({ t: 'ping' })
      }
      await wait(100)
      expect((await s.device.light()).brightness).toBeGreaterThan(0)
    })

    it('smooths the battery, claims no level on the cable and notices a missing one', async () => {
      const s = await connect()
      const power = () => s.reports.filter((m) => m.t === 'power').map((m) => m.power)
      s.device.power(3920, false)
      await wait()
      expect(power().at(-1)).toEqual({ usb: false, battery: true, millivolts: 3920, percent: 70 })
      const n = power().length
      for (const mv of [3900, 3940, 3890, 3930]) s.device.power(mv, false)
      await wait()
      expect(power()).toHaveLength(n)
      s.device.power(4180, true)
      await wait()
      expect(power().at(-1)).toEqual({ usb: true, battery: true, millivolts: 4180, percent: null })
      s.device.power(300, true)
      await wait()
      expect(power().at(-1)).toEqual({ usb: true, battery: false, millivolts: null, percent: null })
    })
  })

  describe('Wi-Fi', () => {
    const wifi = (s: { reports: FromDevice[] }) => s.reports.flatMap((m) => (m.t === 'wifi' ? [m.wifi] : [])).at(-1)
    const ADDRESS = { t: 'net', host: 'Testrechner', port: 23456, ips: ['192.168.0.2'] } as ToDevice

    it('is off by default and then does nothing', async () => {
      const s = await connect()
      await s.send(ADDRESS)
      await s.send({ t: 'wifi_scan' })
      await s.send({ t: 'wifi_add', n: 'Heimnetz', p: 'geheim123' })
      await wait()
      expect(wifi(s)?.radio ?? 'off').toBe('off')
      s.device.power(4100, true)
      s.device.power(3900, false)
      expect((await s.device.tls()).wanted).toBe(false)
    })

    it('keeps a network only once it worked, and says why it does not', async () => {
      const s = await connect()
      await s.send({ t: 'set', wifi: true })
      await until(() => !!wifi(s)?.networks.length)
      await s.send({ t: 'wifi_add', n: 'Heimnetz', p: 'falsches1' })
      await until(() => wifi(s)?.problem === 'password')
      expect(wifi(s)!.networks.find((n) => n.name === 'Heimnetz')).toMatchObject({ kept: false })
      await s.send({ t: 'wifi_add', n: 'Heimnetz', p: 'geheim123' })
      await until(() => wifi(s)?.radio === 'online')
      expect(wifi(s)!.networks.find((n) => n.name === 'Heimnetz')).toMatchObject({ kept: true })
      await s.send({ t: 'wifi_forget', n: 'Heimnetz' })
      await until(() => wifi(s)?.radio === 'idle')
      expect(wifi(s)!.networks.find((n) => n.name === 'Heimnetz')).toMatchObject({ kept: false })
      expect(s.raw.join('')).not.toContain('geheim123')
    })

    it('calls nobody whose address is not usable, and stops when the Mac takes it back', async () => {
      const s = await connect()
      await s.send({ t: 'set', wifi: true })
      s.device.power(4100, true)
      for (const bad of [{ host: 'a.b', port: 23456 }, { host: 'Testrechner', port: 80 }, { host: 'x"\n', port: 23456 }]) {
        await s.send({ t: 'net', ...bad, ips: [] })
        expect((await s.device.tls()).address).toBeNull()
      }
      await s.send(ADDRESS)
      expect((await s.device.tls()).address).toEqual({ host: 'Testrechner', port: 23456, ips: ['192.168.0.2'] })
      await s.send({ t: 'net' })
      s.device.power(3900, false)
      expect(await s.device.tls()).toMatchObject({ wanted: false, address: null })
    })

    it('says what stands in the way, and greets the Mac again when the cable is back', async () => {
      const s = await connect()
      await s.send({ t: 'set', wifi: true })
      s.device.problem('apart')
      await until(() => wifi(s)?.problem === 'apart')
      s.device.power(4100, true)
      s.device.power(3900, false)
      s.device.power(4100, true)
      await until(() => s.raw.filter((l) => l.includes('"boot"')).length === 2 && s.session.state === 'connected')
    })

    it('is not paired over the air, and a paired one only again after a reset', async () => {
      const s = await connect()
      const air: string[] = []
      s.device.onAirLine = (l: string) => air.push(l)
      const hello = JSON.stringify({ t: 'hello', v: 1, nh: 'ab'.repeat(16), lang: 'de' })
      s.device.writeAir(hello)
      await until(() => air.length === 1)
      s.device.writeAir(JSON.stringify({ t: 'pair' }))
      await wait()
      expect(air).toHaveLength(1)
      // The conversation over the cable goes on
      await s.send(CARD)
      expect((await s.device.light()).r).toBeGreaterThan(0)
      // Another Mac on the cable asks for a code
      s.device.write(hello)
      s.device.write(JSON.stringify({ t: 'pair' }))
      await until(() => s.raw.some((l) => l.includes('pair_no')))
      expect(s.raw.filter((l) => l.includes('pair_code'))).toHaveLength(1)
    })

    it('an unpaired one does not even greet over the air', async () => {
      const s = await connect({ pair: false })
      const air: string[] = []
      s.device.onAirLine = (l: string) => air.push(l)
      s.device.writeAir(JSON.stringify({ t: 'hello', v: 1, nh: 'ab'.repeat(16), lang: 'de' }))
      await wait()
      expect(air).toEqual([])
    })

    it('cable out: the card is gone at once and a tap answers nothing', async () => {
      const s = await connect()
      s.device.power(4100, true)
      await s.send(CARD)
      s.device.power(3900, false)
      expect((await s.device.light()).r).toBe(0)
      await s.device.tap(...ALLOW)
      await wait()
      expect(s.got).toEqual([])
    })
  })

  it('shows long options on two lines and offers none it cannot show to the end', async () => {
    const s = await connect()
    const opts = [{ k: 'a', l: 'Bestehende Tests anpassen (Var. A)' }, { k: 'b', l: 'Bestehende Tests anpassen (Var. B)' }]
    await s.send({ ...CARD, perm: false, opts } as ToDevice)
    const two = await s.device.frame()
    await s.send({ ...CARD, perm: false, opts: [opts[0], { k: 'b', l: opts[0].l }] } as ToDevice)
    expect(two.equals(await s.device.frame())).toBe(false)
    await s.send({ ...CARD, k: 'karte3', perm: false, opts: [{ k: 'a', l: 'Wort '.repeat(20).trim() }, opts[1]] } as ToDevice)
    for (let y = 70; y < 260 + more; y += 15) await s.device.tap(120, y)
    expect(s.got.filter((m) => m.t === 'answer')).toEqual([])
  })

  it('a card that is only shown has nothing to approve', async () => {
    const s = await connect()
    await s.send({ ...CARD, ro: true, opts: [] } as ToDevice)
    for (let y = 70; y < 260 + more; y += 15) await s.device.tap(120, y)
    expect(s.got.filter((m) => m.t === 'answer')).toEqual([])
  })

  it('a finger already down when the card appears approves nothing', async () => {
    const s = await connect()
    await s.device.frame()
    s.device.touch('down', ...ALLOW)
    await s.send(CARD)
    await s.device.frame()
    s.device.touch('up', ...ALLOW)
    await wait()
    expect(s.got).toEqual([])
  })

  it('lights up for a card and dims when nothing happens', async () => {
    const s = await connect()
    expect(await s.device.light()).toMatchObject({ r: 0, g: 0, b: 0 })
    await s.send(CARD)
    const l = await s.device.light()
    expect(l.r).toBeGreaterThan(0)
    expect(l.brightness).toBe(100)
  })

  it('accepts nothing unsigned, forged or repeated', async () => {
    const s = await connect()
    const before = Buffer.from(await s.device.light().then(() => JSON.stringify(s.session.state)))
    const b = JSON.stringify(CARD)
    s.device.write(b + '\n')
    s.device.write(JSON.stringify({ s: 99, b, m: createHmac('sha256', 'falsch').update(b).digest('hex').slice(0, 32) }) + '\n')
    await wait()
    expect((await s.device.light()).r).toBe(0)
    expect(before.toString()).toBe('"connected"')
    // Recorded line of the Mac, played again after the card is gone
    const lines: string[] = []
    const write = s.device.write.bind(s.device)
    s.device.write = (l: string) => (lines.push(l), write(l))
    await s.send(CARD)
    await s.send({ t: 'nocard' })
    write(lines[0])
    await wait()
    expect((await s.device.light()).r).toBe(0)
  })

  it('clears card and titles when the Mac falls silent', async () => {
    const s = await connect()
    await s.send(CARD)
    expect((await s.device.light()).r).toBeGreaterThan(0)
    s.device.onLine = () => {}
    s.device.skip(41_000)
    await wait()
    expect((await s.device.light()).r).toBe(0)
    await s.device.tap(...ALLOW)
    expect(s.got).toEqual([])
  })

  it('shows a code only when asked and forgets the key on "unpair"', async () => {
    const s = await connect({ pair: false })
    expect(s.session.state).toBe('unpaired')
    expect(s.raw.join('')).not.toContain('pair_code')
    const p = await connect()
    await p.send({ t: 'unpair' })
    p.session.hello()
    await wait()
    expect(p.session.device!.paired).toBe(false)
    expect(p.session.state).toBe('forgotten')
  })

  // Strip of projects on the tab for speaking; icons of plain colour, so that they are easy to tell apart
  const NAMES = ['1', '2', '3', '4', '5', '6', '7', '8'].map((x) => x.repeat(16))
  const list = NAMES.map((i, n) => ({ k: `p${n}`, n: `Projekt ${n}`, c: '203040', f: 'ffffff', i }))
  const pixels = (s: { session: BuddySession }, value: number): string => Buffer.alloc(s.session.device!.icons! ** 2 * 2, value).toString('base64')
  const asked = (s: { got: FromDevice[] }): string[] => s.got.flatMap((m) => (m.t === 'icon' ? [m.i] : []))
  const openTalk = (s: Awaited<ReturnType<typeof connectTo>>): Promise<void> => s.device.tap(210, 295 + more)

  it('asks for one icon at a time and keeps what it has', async () => {
    const s = await connect()
    await s.send({ t: 'projects', list })
    await until(() => asked(s).length === 1)
    await wait(300)
    expect(asked(s)).toHaveLength(1)
    for (let i = 0; i < NAMES.length; i++) {
      await until(() => asked(s).length === i + 1)
      await s.send({ t: 'icon', i: asked(s)[i], d: pixels(s, i * 20) })
    }
    expect([...asked(s)].sort()).toEqual(NAMES)
    // Known ones are not asked for again, a changed one is
    await s.send({ t: 'projects', list: list.map((p, i) => (i === 3 ? { ...p, i: '9'.repeat(16) } : p)) } as ToDevice)
    await wait(300)
    expect(asked(s)).toHaveLength(NAMES.length + 1)
  })

  it('a question comes first: no icons while a card is open', async () => {
    const s = await connect()
    await s.send(CARD)
    await s.send({ t: 'projects', list })
    await wait(300)
    expect(asked(s)).toEqual([])
    await s.device.tap(...ALLOW)
    await s.send({ t: 'nocard' })
    await until(() => asked(s).length === 1)
    expect(s.got[0]).toEqual({ t: 'answer', k: 'karte1', o: 'ja' })
  })

  it('draws the icon once it is there, and initials without one or with an unusable one', async () => {
    const s = await connect()
    await openTalk(s)
    await s.send({ t: 'projects', list: [list[0]] })
    await until(() => asked(s).length === 1)
    const letters = await s.device.frame()
    await s.send({ t: 'icon', i: asked(s)[0], d: 'AAAA' })
    expect((await s.device.frame()).equals(letters)).toBe(true)
    const t = await connect()
    await openTalk(t)
    await t.send({ t: 'projects', list: [list[0]] })
    await until(() => asked(t).length === 1)
    await t.send({ t: 'icon', i: asked(t)[0], d: pixels(t, 0xff) })
    expect((await t.device.frame()).equals(letters)).toBe(false)
  })

  it('the strip stays where it was slid to when the list comes again', async () => {
    const s = await connect()
    await openTalk(s)
    const plain = Array.from({ length: 12 }, (_, i) => ({ k: `p${i}`, n: `Projekt ${i}`, c: '203040', f: 'ffffff' }))
    await s.send({ t: 'projects', list: plain })
    const start = await s.device.frame()
    s.device.touch('down', 200, 58)
    for (let i = 1; i <= 8; i++) s.device.touch('move', 200 - i * 20, 58)
    s.device.touch('up', 40, 58)
    const slid = await s.device.frame()
    expect(slid.equals(start)).toBe(false)
    await s.send({ t: 'projects', list: plain })
    expect((await s.device.frame()).equals(slid)).toBe(true)
    // The chosen one was in view and moves to the front: the strip follows, as if it had been there from the start
    await s.device.tap(120, 58)
    const chosen = await s.device.frame()
    await s.send({ t: 'projects', list: [...plain].reverse() })
    await s.send({ t: 'projects', list: plain })
    expect((await s.device.frame()).equals(chosen)).toBe(true)
    // Shorter now: back to where there are tiles
    await s.send({ t: 'projects', list: plain.slice(0, 3) })
    const few = await s.device.frame()
    const fresh = await connect()
    await openTalk(fresh)
    await fresh.send({ t: 'projects', list: plain.slice(0, 3) })
    expect((await fresh.device.frame()).equals(few)).toBe(true)
  })

  it('an app without icons (0.1.139): initials, no requests, speaking works', async () => {
    const s = await connect()
    await openTalk(s)
    await s.send({ t: 'projects', list: [{ k: 'p0', n: 'Webshop' }, { k: 'p1', n: 'Verein' }] })
    await wait(300)
    expect(asked(s)).toEqual([])
    await s.device.tap(120, 158 + more / 2)
    await wait()
    expect(s.got.find((m) => m.t === 'talk')).toEqual({ t: 'talk', p: 'p0' })
  })

  it('records only while speaking and sends the text only after the tap on "send"', async () => {
    const s = await connect()
    await s.send({ t: 'projects', list: [{ k: 'p1', n: 'Demo' }] })
    await s.device.tap(210, 295 + more)
    expect(s.got).toEqual([])
    await s.device.tap(120, 158 + more / 2)
    await s.send({ t: 'voice', phase: 'listen' })
    await wait(200)
    await s.device.tap(120, 158 + more / 2)
    await wait()
    expect(s.got[0]).toEqual({ t: 'talk', p: 'p1' })
    expect(s.got.at(-1)).toEqual({ t: 'talk_end' })
    const n = s.got.length
    expect(n).toBeGreaterThan(3)
    await wait(200)
    expect(s.got).toHaveLength(n)
    await s.send({ t: 'voice', phase: 'confirm', k: 'text1', text: 'Bau einen Kalender', n: 'Demo' })
    expect(s.got).toHaveLength(n)
    await s.device.tap(175, 240 + more)
    await wait()
    expect(s.got.at(-1)).toEqual({ t: 'talk_send', k: 'text1' })
  })

  it('without a microphone it only asks the Mac to record', async () => {
    const s = await connect({ mic: false })
    expect(s.session.device!.mic).toBe(false)
    await s.send({ t: 'projects', list: [{ k: 'p1', n: 'Demo' }] })
    await s.device.tap(210, 295 + more)
    await s.device.tap(120, 158 + more / 2)
    await s.send({ t: 'voice', phase: 'listen' })
    await wait(200)
    expect(s.got).toEqual([{ t: 'talk', p: 'p1' }])
  })
})
