// Runs the device program (buddy/firmware, env sim) and talks to it: protocol lines, touch, pictures.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

/** Display sizes by build target. Touch coordinates are always units: 240 wide, `units` high. */
export const SIZES = { sim: { width: 320, height: 480, units: 360 }, sim240: { width: 240, height: 320, units: 320 } }
export const program = (target = 'sim') => join(dirname(fileURLToPath(import.meta.url)), `../firmware/.pio/build/${target}/program`)

export class SimDevice {
  /** Protocol lines of the device, with line break. */
  onLine = () => {}
  onExit = () => {}
  /** The same over the connection without a cable. */
  onAirLine = () => {}
  #waiting = []

  constructor({ keyFile, mic = true, target = 'sim' } = {}) {
    this.size = SIZES[target]
    if (!existsSync(program(target))) throw new Error(`Build the simulator first: cd buddy/firmware && pio run -e ${target}`)
    this.child = spawn(program(target), [], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...(keyFile ? { BUDDY_KEY_FILE: keyFile } : {}), ...(mic ? {} : { BUDDY_NO_MIC: '1' }) } })
    this.child.on('exit', () => this.onExit())
    this.child.stdin.on('error', () => {})
    createInterface({ input: this.child.stdout }).on('line', (l) => {
      if (l.startsWith('#')) this.#waiting.shift()?.(l)
      else if (l.startsWith('~')) this.onAirLine(l.slice(1) + '\n')
      else this.onLine(l + '\n')
    })
  }

  write(lines) {
    // Only the simulator itself may use its control lines
    for (const l of String(lines).split('\n')) if (l && !l.startsWith('#') && !l.startsWith('~')) this.child.stdin.write(l + '\n')
  }
  writeAir(lines) {
    for (const l of String(lines).split('\n')) if (l) this.child.stdin.write(`~${l}\n`)
  }
  airClosed() {
    this.child.stdin.write('#air 0\n')
  }
  /** What the board would do now without a cable: does it want a connection, as whom, with which secret, where to. */
  async tls() {
    const [, wanted, identity, key, ...rest] = (await this.#ask('#tls')).split(' ')
    return { wanted: wanted === '1', identity, key, address: rest.join(' ') ? JSON.parse(rest.join(' ')) : null }
  }
  touch(kind, x, y) {
    this.child.stdin.write(`#touch ${kind} ${Math.round(x)} ${Math.round(y)}\n`)
  }
  async tap(x, y) {
    await this.frame() // the picture decides what is there to be tapped
    this.touch('down', x, y)
    this.touch('up', x, y)
    await this.frame()
  }
  skip(ms) {
    this.child.stdin.write(`#skip ${ms}\n`)
  }
  /** Reading of the battery; usb = cable to a computer. */
  /** What stands in the way of a connection without a cable (wlan.h). */
  problem(code) {
    this.child.stdin.write(`#problem ${code}\n`)
  }
  power(mv, usb) {
    this.child.stdin.write(`#power ${mv} ${usb ? 1 : 0}\n`)
  }
  /** Restarts so far and the tones played since the last call: q(uestion), d(one), e(rror), t(est) with the volume. */
  async state() {
    const [, restarts, ...tones] = (await this.#ask('#state')).split(' ')
    return { restarts: Number(restarts), tones }
  }
  #ask(command) {
    return new Promise((resolve) => {
      this.#waiting.push(resolve)
      this.child.stdin.write(command + '\n')
    })
  }
  async light() {
    const [r, g, b, brightness] = (await this.#ask('#light')).split(' ').slice(1).map(Number)
    return { r, g, b, brightness }
  }
  /** RGB565, little-endian. */
  async frame() {
    return Buffer.from((await this.#ask('#frame')).slice(7), 'base64')
  }
  async png(scale = 1) {
    return toPng(await this.frame(), this.size, scale)
  }
  close() {
    this.child.kill()
  }
}

function crc(buf) {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc(body), body.length + 4)
  return out
}
/** Several frames side by side as one PNG. */
export function toPng(frames, { width: WIDTH, height: HEIGHT }, scale = 1, gap = 0, background = [255, 255, 255]) {
  const list = Array.isArray(frames) ? frames : [frames]
  const w = (WIDTH * list.length + gap * (list.length + 1)) * scale
  const h = (HEIGHT + 2 * gap) * scale
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = Math.floor(x / scale) - gap
      const sy = Math.floor(y / scale) - gap
      const i = Math.floor(sx / (WIDTH + gap))
      const fx = sx - i * (WIDTH + gap)
      const o = y * (w * 3 + 1) + 1 + x * 3
      if (sx < 0 || i >= list.length || fx >= WIDTH || sy < 0 || sy >= HEIGHT) {
        raw.set(background, o)
        continue
      }
      const v = list[i].readUInt16LE((sy * WIDTH + fx) * 2)
      raw[o] = ((v >> 11) * 255) / 31
      raw[o + 1] = (((v >> 5) & 63) * 255) / 63
      raw[o + 2] = ((v & 31) * 255) / 31
    }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
