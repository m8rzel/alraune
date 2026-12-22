// Protocol of the scrcpy server (Apache 2.0, https://github.com/Genymobile/scrcpy), fixed version: picture as H.264 and input for
// an Android device. Only the server is used; it runs on the device and is reached through adb, without an open port.
import { randomInt } from 'node:crypto'
import type { Socket } from 'node:net'
import { SIM_TAG, type SimInput } from '@shared/api/simulator'
import type { Adb } from './adb'
import { t } from '@shared/i18n'
import { SimError } from './driver'

export const SCRCPY_VERSION = '5.1'
export const SCRCPY_SHA256 = '7adb82c9634e015df3b34d7eef44a2a0fde4cd2a5d302a886e438e47f15c1739'
export const SCRCPY_FILE = `scrcpy-server-v${SCRCPY_VERSION}`

// ── Picture ──────────────────────────────────────────────────────────────────────────────────────────────────

/** H.264 as the device sends it (start codes) → its parts. */
export function nalUnits(b: Buffer): Buffer[] {
  const out: Buffer[] = []
  let start = -1
  for (let i = b.indexOf('\0\0\u0001', 0, 'latin1'); i >= 0; i = b.indexOf('\0\0\u0001', i + 3, 'latin1')) {
    if (start >= 0) out.push(b.subarray(start, b[i - 1] === 0 ? i - 1 : i))
    start = i + 3
  }
  if (start >= 0) out.push(b.subarray(start))
  return out.filter((n) => n.length)
}

const kind = (nal: Buffer) => nal[0] & 0x1f
const SPS = 7
const PPS = 8

/** Decoder configuration (avcC) from the parameter sets; null = there are none. */
export function avcConfig(b: Buffer): Buffer | null {
  const units = nalUnits(b)
  const sps = units.find((n) => kind(n) === SPS)
  const pps = units.find((n) => kind(n) === PPS)
  if (!sps || !pps || sps.length < 4) return null
  const length = (n: number) => Buffer.from([n >> 8, n & 0xff])
  return Buffer.concat([Buffer.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1]), length(sps.length), sps, Buffer.from([1]), length(pps.length), pps])
}

/** Picture with lengths instead of start codes; parameter sets are in the configuration already. */
export function avcPicture(b: Buffer): Buffer {
  const parts: Buffer[] = []
  for (const n of nalUnits(b)) {
    if (kind(n) === SPS || kind(n) === PPS) continue
    const head = Buffer.alloc(4)
    head.writeUInt32BE(n.length)
    parts.push(head, n)
  }
  return Buffer.concat(parts)
}

const MAX_PACKET = 32 * 1024 * 1024

/** Splits the picture connection: 1 byte sign of life, 4 bytes codec, then packets with a head of 12 bytes. */
export class VideoSplitter {
  private buf: Buffer = Buffer.alloc(0)
  private begun = false

  constructor(
    private onFrame: (tag: number, data: Buffer) => void,
    private onSize: (width: number, height: number) => void
  ) {}

  /** Returns false when the stream is damaged or not H.264. */
  push(chunk: Buffer): boolean {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    if (!this.begun) {
      if (this.buf.length < 4) return true
      if (this.buf.toString('latin1', 0, 4) !== 'h264') return false
      this.begun = true
      this.buf = this.buf.subarray(4)
    }
    while (this.buf.length >= 12) {
      const flags = this.buf[0]
      if (flags & 0x80) {
        this.onSize(this.buf.readUInt32BE(4), this.buf.readUInt32BE(8))
        this.buf = this.buf.subarray(12)
        continue
      }
      const length = this.buf.readUInt32BE(8)
      if (!length || length > MAX_PACKET) return false
      if (this.buf.length < 12 + length) return true
      const data = this.buf.subarray(12, 12 + length)
      if (flags & 0x40) {
        const config = avcConfig(data)
        if (!config) return false
        this.onFrame(SIM_TAG.config, config)
      } else this.onFrame(flags & 0x20 ? SIM_TAG.key : SIM_TAG.delta, avcPicture(data))
      this.buf = this.buf.subarray(12 + length)
    }
    return true
  }
}

// ── Input ────────────────────────────────────────────────────────────────────────────────────────────────────

const ACTION = { down: 0, up: 1, move: 2 } as const
type Action = keyof typeof ACTION
interface Size {
  width: number
  height: number
}

/** Finger in pixels of the picture; the server places it correctly on a turned screen. */
export function touchMessage(action: Action, finger: number, p: { x: number; y: number }, picture: Size): Buffer {
  const b = Buffer.alloc(32)
  b[0] = 2
  b[1] = ACTION[action]
  b.writeBigInt64BE(BigInt(finger), 2)
  b.writeInt32BE(Math.round(p.x), 10)
  b.writeInt32BE(Math.round(p.y), 14)
  b.writeUInt16BE(picture.width, 18)
  b.writeUInt16BE(picture.height, 20)
  b.writeUInt16BE(action === 'up' ? 0 : 0xffff, 22)
  return b
}
export function keyMessages(keycode: number, meta = 0): Buffer {
  return Buffer.concat(
    [0, 1].map((action) => {
      const b = Buffer.alloc(14)
      b[1] = action
      b.writeInt32BE(keycode, 2)
      b.writeInt32BE(meta, 10)
      return b
    })
  )
}
const withLength = (head: Buffer, text: string) => {
  const body = Buffer.from(text)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  return Buffer.concat([head, length, body])
}
export const textMessage = (text: string): Buffer => withLength(Buffer.from([1]), text)
/** Sets the clipboard of the device and pastes it there */
export function pasteMessage(sequence: number, text: string): Buffer {
  const head = Buffer.alloc(10)
  head[0] = 9
  head.writeBigInt64BE(BigInt(sequence), 1)
  head[9] = 1
  return withLength(head, text)
}
const RESET_VIDEO = Buffer.from([17])

/** android.view.KeyEvent */
export const BUTTONS: Record<string, number> = { home: 3, back: 4, 'volume-up': 24, 'volume-down': 25, power: 26, lock: 26, 'app-switcher': 187 }
const KEYS: Record<string, number> = {
  Enter: 66, Escape: 111, Backspace: 67, Delete: 112, Tab: 61, Space: 62, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, Home: 122, End: 123, PageUp: 92, PageDown: 93,
  Comma: 55, Period: 56, Backquote: 68, Minus: 69, Equal: 70, BracketLeft: 71, BracketRight: 72, Backslash: 73, Semicolon: 74, Quote: 75, Slash: 76
}
export function keycodeOf(code: string): number | null {
  if (/^Key[A-Z]$/.test(code)) return 29 + code.charCodeAt(3) - 65
  if (/^Digit\d$/.test(code)) return 7 + Number(code[5])
  return KEYS[code] ?? null
}
const META: Record<string, number> = { shift: 0x41, option: 0x12, control: 0x3000, command: 0x3000 }
export const metaOf = (modifiers: string[]): number => modifiers.reduce((m, x) => m | (META[x] ?? 0), 0)

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const MOVE_MS = 16
/** Without viewers and input the server on the device ends after this time */
const IDLE_MS = 30_000
const CONNECT_MS = 15_000
const ACK_MS = 3_000
const KEYFRAME_MS = 400

export interface Viewer {
  frame: (tag: number, data: Buffer) => void
  end: () => void
}

/** One running server on a device: picture for any number of viewers, and input. */
export class ScrcpyLink {
  private viewers = new Set<Viewer>()
  private video: Socket | null = null
  private control: Socket | null = null
  private server: Socket | null = null
  private picture: Size | null = null
  private config: Buffer | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private idle: NodeJS.Timeout | undefined
  private acks = new Map<number, () => void>()
  private sequence = 0
  private asked = 0
  private asking: NodeJS.Timeout | undefined
  private sizeKnown!: () => void
  private readonly size = new Promise<void>((r) => (this.sizeKnown = r))
  private readonly ready: Promise<void>
  closed = false

  constructor(
    private adb: Adb,
    private serial: string,
    /** Path of the server on the device */
    jar: Promise<string>,
    options: Record<string, string | number>,
    private onClose: (link: ScrcpyLink) => void
  ) {
    this.ready = this.open(jar, options)
    this.ready.catch(() => this.close())
    this.touchIdle()
  }

  private async open(jar: Promise<string>, options: Record<string, string | number>): Promise<void> {
    const path = await jar
    const scid = randomInt(1, 0x7fffffff).toString(16).padStart(8, '0')
    const all = { scid, log_level: 'warn', tunnel_forward: 'true', audio: 'false', clipboard_autosync: 'false', cleanup: 'false', send_device_meta: 'false', keep_active: 'true', capture_orientation: '@0', ...options }
    const args = Object.entries(all).map(([k, v]) => `${k}=${v}`)
    const server = await this.adb.open(this.serial, `shell,v2,raw:CLASSPATH=${path} app_process / com.genymobile.scrcpy.Server ${SCRCPY_VERSION} ${args.join(' ')}`)
    if (this.closed) return void server.destroy()
    this.server = server
    server.on('data', () => undefined)
    server.on('close', () => this.close())
    server.resume()
    // The server needs a moment until it listens; its first byte says that somebody is there
    const until = Date.now() + CONNECT_MS
    const splitter = new VideoSplitter(
      (tag, data) => this.frame(tag, data),
      (width, height) => {
        this.picture = { width, height }
        this.sizeKnown()
      }
    )
    for (;;) {
      if (this.closed) throw new SimError(t('The connection to the device was closed.'))
      const s = await this.adb.open(this.serial, `localabstract:scrcpy_${scid}`).catch(() => null)
      const first = s && (await firstByte(s, until - Date.now()))
      if (s && first) {
        this.video = s
        s.on('close', () => this.close())
        const feed = (d: Buffer) => void (d.length && !splitter.push(d) && this.close())
        feed(first.subarray(1))
        s.on('data', feed)
        s.resume()
        break
      }
      s?.destroy()
      if (Date.now() > until) throw new SimError(t('The picture of the device could not be opened.'))
      await wait(100)
    }
    const control = await this.adb.open(this.serial, `localabstract:scrcpy_${scid}`)
    if (this.closed) return void control.destroy()
    this.control = control
    control.on('close', () => this.close())
    control.on('data', (d: Buffer) => this.answer(d))
    control.resume()
    await Promise.race([this.size, wait(CONNECT_MS)])
  }

  /** Confirmation that the clipboard was set. Other messages do not come with these options. */
  private answer(d: Buffer): void {
    for (let i = 0; i + 9 <= d.length && d[i] === 1; i += 9) {
      const n = Number(d.readBigInt64BE(i + 1))
      this.acks.get(n)?.()
      this.acks.delete(n)
    }
  }

  private frame(tag: number, data: Buffer): void {
    if (tag === SIM_TAG.config) this.config = data
    for (const v of this.viewers) v.frame(tag, data)
  }

  private touchIdle(): void {
    clearTimeout(this.idle)
    if (this.viewers.size) return
    this.idle = setTimeout(() => this.close(), IDLE_MS)
    this.idle.unref?.()
  }

  watch(v: Viewer): void {
    this.viewers.add(v)
    this.touchIdle()
    if (!this.config) return
    v.frame(SIM_TAG.config, this.config)
    this.keyframe()
  }
  unwatch(v: Viewer): void {
    this.viewers.delete(v)
    this.touchIdle()
  }

  /** At most one request per KEYFRAME_MS. A wish in between is kept: on a still screen nothing else would ever bring a picture. */
  keyframe(): void {
    if (this.closed || this.asking) return
    this.asking = setTimeout(async () => {
      await this.ready.catch(() => undefined)
      this.asking = undefined
      if (this.closed) return
      this.asked = Date.now()
      this.control?.write(RESET_VIDEO)
    }, Math.max(0, this.asked + KEYFRAME_MS - Date.now()))
    this.asking.unref?.()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.idle)
    clearTimeout(this.asking)
    this.sizeKnown()
    for (const s of [this.control, this.video, this.server]) s?.destroy()
    for (const done of this.acks.values()) done()
    this.onClose(this)
    for (const v of [...this.viewers]) v.end()
    this.viewers.clear()
  }

  /** In the order of the calls. Coordinates in points of `screen`. */
  input(screen: Size, i: SimInput | { type: 'tap'; x: number; y: number; seconds?: number }): Promise<void> {
    return this.inTurn(() => this.perform(screen, i))
  }
  paste(text: string): Promise<void> {
    return this.inTurn(() => this.pasteNow(text))
  }

  private inTurn(work: () => Promise<void>): Promise<void> {
    this.touchIdle()
    const job = this.queue.then(async () => {
      await this.ready
      await work()
    })
    this.queue = job.catch(() => undefined)
    return job
  }

  private write(b: Buffer): void {
    if (this.closed || !this.control) throw new SimError(t('The connection to the device was closed.'))
    this.control.write(b)
  }

  private async pasteNow(text: string): Promise<void> {
    const n = ++this.sequence
    const done = new Promise<void>((r) => this.acks.set(n, r))
    this.write(pasteMessage(n, text))
    await Promise.race([done, wait(ACK_MS)])
    this.acks.delete(n)
  }

  private async perform(screen: Size, i: SimInput | { type: 'tap'; x: number; y: number; seconds?: number }): Promise<void> {
    const picture = this.picture
    if (!picture) throw new SimError(t('The picture of the device could not be opened.'))
    const px = (x: number, y: number) => ({ x: Math.min(picture.width - 1, (x / screen.width) * picture.width), y: Math.min(picture.height - 1, (y / screen.height) * picture.height) })
    const touch = (a: Action, finger: number, x: number, y: number) => this.write(touchMessage(a, finger, px(x, y), picture))
    switch (i.type) {
      case 'tap':
        touch('down', 1, i.x, i.y)
        await wait((i.seconds ?? 0.05) * 1000)
        return touch('up', 1, i.x, i.y)
      case 'down':
      case 'move':
      case 'up':
        return touch(i.type, 1, i.x, i.y)
      case 'down2':
      case 'move2':
      case 'up2': {
        const a = i.type.slice(0, -1) as Action
        touch(a, 1, i.x1, i.y1)
        return touch(a, 2, i.x2, i.y2)
      }
      case 'swipe': {
        const steps = Math.max(2, Math.round((i.seconds * 1000) / MOVE_MS))
        touch('down', 1, i.x, i.y)
        const begun = Date.now()
        for (let n = 1; n <= steps; n++) {
          await wait(begun + n * MOVE_MS - Date.now())
          touch('move', 1, i.x + ((i.x2 - i.x) * n) / steps, i.y + ((i.y2 - i.y) * n) / steps)
        }
        return touch('up', 1, i.x2, i.y2)
      }
      case 'button': {
        const code = BUTTONS[i.name]
        if (!code) throw new SimError(`This device has no button "${i.name}".`)
        return this.write(keyMessages(code))
      }
      case 'key': {
        const shortcut = i.modifiers.some((m) => m === 'command' || m === 'control')
        // The character as typed, not the position of the key: the device assumes a US keyboard
        if (i.text && !shortcut) return /^[\x20-\x7e]+$/.test(i.text) ? this.write(textMessage(i.text)) : this.pasteNow(i.text)
        const code = keycodeOf(i.code)
        if (code !== null) this.write(keyMessages(code, metaOf(i.modifiers)))
        return
      }
      default:
        throw new SimError('Unknown input')
    }
  }
}

function firstByte(s: Socket, ms: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const done = (b: Buffer | null) => {
      clearTimeout(timer)
      s.off('data', data)
      s.off('close', none)
      s.off('end', none)
      if (b) s.pause()
      resolve(b)
    }
    const data = (d: Buffer) => done(d)
    const none = () => done(null)
    const timer = setTimeout(none, Math.max(0, ms))
    s.on('data', data)
    s.on('close', none)
    s.on('end', none)
    s.resume()
  })
}
