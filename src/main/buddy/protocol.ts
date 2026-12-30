// Line protocol between Alraune and the desk buddy (buddy/PROTOCOL.md). One JSON object per line over USB serial.
// Without Electron and database, so that it can be tested; the device side is buddy/firmware/lib/buddy/session.cpp;
// tests/buddy-firmware.test.ts runs both against each other, tests/buddy-vectors.json pins the calculations.
import type { BuddyNetwork, BuddyPower, BuddySettings, BuddyWifi } from '@shared/api/buddy'
import { ICON_MAX, ICON_MIN } from './look'
import { readSettings } from './settings'
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

export const BUDDY_PROTOCOL = 1
/** Longest line in either direction, without the line break. Longer ones are dropped. */
export const MAX_LINE = 6000

export type Mood = 'sleep' | 'idle' | 'work' | 'cheer' | 'wave'
export type ThreadMark = 'wait' | 'run' | 'done' | 'fail'

/** Messages to the device after the handshake. Only short texts for the display. */
export type ToDevice =
  | { t: 'state'; lang: 'de' | 'en'; now: string; mood: Mood; run: number; wait: number; done: number; threads: { m: ThreadMark; t: string }[] }
  /** left = percent still free (not used up); o = time of the reading, only if it is older. */
  | { t: 'limits'; rows: { a: string; n: string; o?: string; w: { l: string; left: number | null; at: string }[] }[] }
  /** Only for devices that ask for icons (hello.icons): c/f = colours of the initials, i = name of the icon. */
  | { t: 'projects'; list: { k: string; n: string; c?: string; f?: string; i?: string }[] }
  /** Finished icon, RGB565 as base64; without d there is none. Only ever sent on request. */
  | { t: 'icon'; i: string; d?: string }
  /** ro = only shown, "confirm on the Mac". more = further open cards behind this one. */
  | { t: 'card'; k: string; perm: boolean; title: string; text: string; ro: boolean; opts: { k: string; l: string }[]; more: number }
  | { t: 'nocard' }
  | { t: 'voice'; phase: 'listen' | 'think' | 'confirm' | 'sent' | 'error' | 'idle'; k?: string; text?: string; n?: string }
  | { t: 'result'; k: string; ok: boolean; text: string }
  /** Name of this Mac, for the settings on the display. */
  | { t: 'host'; n: string }
  /** For a tone; the device decides whether there is one. */
  | { t: 'event'; e: 'question' | 'done' | 'fail' }
  /** Change some settings; the answer is `settings` with all of them. */
  | ({ t: 'set' } & Partial<BuddySettings>)
  /** Where the device finds this Mac without a cable (wireless.ts); without values: nowhere. */
  | { t: 'net'; host?: string; port?: number; ips?: string[] }
  | { t: 'wifi_scan' }
  /** Join a network, without p with the kept password or none. Only ever sent on the user's click, never kept on the Mac. */
  | { t: 'wifi_add'; n: string; p?: string }
  | { t: 'wifi_forget'; n: string }
  /** Test tone. */
  | { t: 'beep' }
  | { t: 'ping' }
  | { t: 'unpair' }

/** Messages from the device after the handshake, already checked. */
export type FromDevice =
  | { t: 'answer'; k: string; o: string }
  | { t: 'later'; k: string }
  /** Show the cards put off with "later" again. */
  | { t: 'cards' }
  /** The device does not have this icon yet. It asks for one at a time, when it has nothing better to do. */
  | { t: 'icon'; i: string }
  | { t: 'talk'; p: string }
  | { t: 'audio'; d: Buffer }
  | { t: 'talk_end' }
  | { t: 'talk_cancel' }
  | { t: 'talk_send'; k: string }
  | { t: 'pong' }
  /** All settings, after connecting and after every change. */
  | { t: 'settings'; settings: BuddySettings }
  | { t: 'power'; power: BuddyPower }
  | { t: 'wifi'; wifi: BuddyWifi }
  /** Reset on the display: it gives up its key. */
  | { t: 'forget' }

/** Messages before and during the handshake; they carry no content and are not trusted. */
export type Handshake =
  | { t: 'boot' }
  | { t: 'hello'; v: number; id: string; fw: string; board: string; paired: boolean; nh: string; nd: string; p: string; mic: boolean; /** Edge length in pixels; missing = this device shows no icons (firmware before 1.1). */ icons?: number }
  | { t: 'pair_code'; c: string }
  /** It already belongs to a Mac. */
  | { t: 'pair_no' }
  | { t: 'paired'; p: string }

export interface Envelope {
  s: number
  b: string
  m: string
}

const HEX = (n: number): RegExp => new RegExp(`^[0-9a-f]{${n}}$`)
const KEY = /^[a-z0-9]{1,16}$/
const isStr = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v)

export const newNonce = (): string => randomBytes(16).toString('hex')
export const newPairingKey = (): string => randomBytes(32).toString('hex')
/** Unguessable one-time handle for a card or a text; never an internal ID. */
export const newHandle = (): string => Array.from({ length: 12 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[randomInt(32)]).join('')

/** HMAC-SHA256 as hex. Keys are the bytes behind the hex text, codes their ASCII digits. */
export const hmac = (key: Buffer, text: string): string => createHmac('sha256', key).update(text, 'utf8').digest('hex')
export const keyBytes = (hex: string): Buffer => Buffer.from(hex, 'hex')
export const same = (a: string, b: string): boolean => a.length === b.length && a.length > 0 && timingSafeEqual(Buffer.from(a), Buffer.from(b))

/** What both sides prove. nh = nonce of the host, nd = nonce of the device: fresh on every connection. */
export const proofs = {
  device: (key: string, nh: string, nd: string): string => hmac(keyBytes(key), `device|${nh}|${nd}`),
  host: (key: string, nh: string, nd: string): string => hmac(keyBytes(key), `host|${nh}|${nd}`),
  session: (key: string, nh: string, nd: string): string => hmac(keyBytes(key), `session|${nh}|${nd}`),
  /** The device commits to the code on its display without sending it. */
  code: (code: string, nh: string, nd: string): string => hmac(Buffer.from(code, 'ascii'), `code|${nh}|${nd}`),
  /** Proves to the device that the code was typed in on the Mac. */
  pairKey: (code: string, nh: string, nd: string, key: string): string => hmac(Buffer.from(code, 'ascii'), `key|${nh}|${nd}|${key}`),
  paired: (key: string, nh: string, nd: string): string => hmac(keyBytes(key), `paired|${nh}|${nd}`)
}

/** Signs one direction of a session: strictly rising counter, so nothing can be replayed or reordered. */
export class Signer {
  private sent = 0
  private seen = 0
  constructor(
    private readonly sessionKey: string,
    private readonly own: 'h' | 'd'
  ) {}

  private mac(dir: 'h' | 'd', s: number, b: string): string {
    return hmac(keyBytes(this.sessionKey), `${dir}|${s}|${b}`).slice(0, 32)
  }

  seal(body: object): string {
    const b = JSON.stringify(body)
    const s = ++this.sent
    return JSON.stringify({ s, b, m: this.mac(this.own, s, b) } satisfies Envelope)
  }

  /** null = forged, repeated or broken. */
  open(e: Envelope): unknown {
    if (!Number.isSafeInteger(e.s) || e.s <= this.seen) return null
    if (!same(this.mac(this.own === 'h' ? 'd' : 'h', e.s, e.b), e.m)) return null
    this.seen = e.s
    try {
      return JSON.parse(e.b)
    } catch {
      return null
    }
  }
}

function object(line: string): Record<string, unknown> | null {
  if (!line.startsWith('{') || line.length > MAX_LINE) return null
  try {
    const o: unknown = JSON.parse(line)
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Line from the device → envelope or handshake message; everything else (boot log, garbage) is null. */
export function parseLine(line: string): Envelope | Handshake | null {
  const o = object(line.trim())
  if (!o) return null
  if (typeof o.s === 'number' && typeof o.b === 'string' && isStr(o.m, HEX(32))) return { s: o.s, b: o.b, m: o.m }
  switch (o.t) {
    case 'boot':
      return { t: 'boot' }
    case 'hello':
      if (typeof o.v !== 'number' || !isStr(o.id, /^[0-9a-f]{12}$/) || !isStr(o.nh, HEX(32)) || !isStr(o.nd, HEX(32)) || !isStr(o.fw, /^[0-9A-Za-z.-]{1,20}$/) || !isStr(o.board, /^[0-9a-z_-]{1,20}$/)) return null
      return { t: 'hello', v: o.v, id: o.id, fw: o.fw, board: o.board, paired: o.paired === true, nh: o.nh, nd: o.nd, p: isStr(o.p, HEX(64)) ? o.p : '', mic: o.mic === true, ...(Number.isInteger(o.icons) && Number(o.icons) >= ICON_MIN && Number(o.icons) <= ICON_MAX ? { icons: Number(o.icons) } : {}) }
    case 'pair_code':
      return isStr(o.c, HEX(64)) ? { t: 'pair_code', c: o.c } : null
    case 'pair_no':
      return { t: 'pair_no' }
    case 'paired':
      return isStr(o.p, HEX(64)) ? { t: 'paired', p: o.p } : null
    default:
      return null
  }
}

/** Name of a network: at most 32 bytes, no control characters. */
export const isNetworkName = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && Buffer.byteLength(v) <= 32 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\ufffd]/u.test(v)
/** WPA passwords as the keyboard of the display can type them, too. */
export const isNetworkPassword = (v: unknown): v is string => typeof v === 'string' && /^[ -~]{8,63}$/.test(v)
const MAX_NETWORKS = 20
const PROBLEMS = ['password', 'missing', 'address', 'failed', 'mac', 'closed', 'apart', 'key'] as const
const RADIO = ['off', 'idle', 'joining', 'online'] as const

function readWifi(o: Record<string, unknown>): BuddyWifi | null {
  const radio = RADIO.find((x) => x === o.st)
  if (!radio || !Array.isArray(o.list)) return null
  const bars = (v: unknown): number => (Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 4 ? Number(v) : 0)
  const networks = o.list.slice(0, MAX_NETWORKS).flatMap((v: unknown): BuddyNetwork[] => {
    const n = (v ?? {}) as Record<string, unknown>
    return isNetworkName(n.n) ? [{ name: n.n, bars: bars(n.q), open: n.open === true, kept: n.kept === true }] : []
  })
  return { radio, name: isNetworkName(o.n) ? o.n : null, bars: bars(o.q), problem: PROBLEMS.find((x) => x === o.why) ?? null, scanning: o.scan === true, networks }
}

/** Signed content from the device. Still untrusted: only known shapes with short, plain values get through. */
export function parseBody(v: unknown): FromDevice | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  switch (o.t) {
    case 'answer':
      return isStr(o.k, KEY) && isStr(o.o, KEY) ? { t: 'answer', k: o.k, o: o.o } : null
    case 'later':
      return isStr(o.k, KEY) ? { t: 'later', k: o.k } : null
    case 'icon':
      return isStr(o.i, HEX(16)) ? { t: 'icon', i: o.i } : null
    case 'talk':
      return isStr(o.p, KEY) ? { t: 'talk', p: o.p } : null
    case 'audio': {
      if (typeof o.d !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(o.d)) return null
      const d = Buffer.from(o.d, 'base64')
      return d.length && d.length % 2 === 0 ? { t: 'audio', d } : null
    }
    case 'talk_send':
      return isStr(o.k, KEY) ? { t: 'talk_send', k: o.k } : null
    case 'settings': {
      const settings = readSettings(o)
      return settings && { t: 'settings', settings }
    }
    case 'wifi': {
      const wifi = readWifi(o)
      return wifi && { t: 'wifi', wifi }
    }
    case 'power': {
      const whole = (v: unknown, max: number): number | null => (Number.isInteger(v) && Number(v) >= 0 && Number(v) <= max ? Number(v) : null)
      return { t: 'power', power: { usb: o.usb === true, battery: typeof o.bat === 'boolean' ? o.bat : null, millivolts: whole(o.mv, 6000), percent: whole(o.pct, 100) } }
    }
    case 'forget':
    case 'cards':
    case 'talk_end':
    case 'talk_cancel':
    case 'pong':
      return { t: o.t }
    default:
      return null
  }
}

/** Splits the serial stream into lines and drops overlong ones completely. */
export class LineReader {
  private buf = ''
  private skipping = false
  push(chunk: string): string[] {
    const out: string[] = []
    for (const [i, part] of chunk.split('\n').entries()) {
      if (i > 0) {
        if (!this.skipping && this.buf) out.push(this.buf)
        this.buf = ''
        this.skipping = false
      }
      if (this.skipping) continue
      this.buf += part
      if (this.buf.length > MAX_LINE) {
        this.buf = ''
        this.skipping = true
      }
    }
    return out
  }
}
