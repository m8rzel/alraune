// The real C++ core of the device (buddy/firmware, env sim) against the real host session. Skipped until it has been built:
// cd buddy/firmware && pio run -e sim -e sim240
import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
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

async function connectTo(target: string, o: { mic?: boolean; pair?: boolean } = {}) {
  const device = new SimDevice({ mic: o.mic, target })
  devices.push(device)
  let paired: PairedBuddy | null = null
  const got: FromDevice[] = []
  const raw: string[] = []
  const session = new BuddySession({ write: (l) => device.write(l), paired: () => paired, savePaired: (b) => (paired = b), onState: () => {}, onMessage: (m) => got.push(m) })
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
  return { device, session, got, raw, send, paired: () => paired as PairedBuddy | null }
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
    expect(p.session.state).toBe('foreign')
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
