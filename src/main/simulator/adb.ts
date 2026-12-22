// Talks to the running adb server directly (its documented host protocol over the loopback port) instead of calling the adb
// program: a client of another version would end the server and with it Android Studio's debugger, and `adb forward` would open a
// port through which every local process could operate the device. The program is only used to start a server if none is running.
import { spawn } from 'node:child_process'
import { createConnection, type Socket } from 'node:net'
import type { Readable } from 'node:stream'
import { t } from '@shared/i18n'
import { SimError } from './driver'

const TIMEOUT_MS = 20_000
const MAX_OUTPUT = 64 * 1024 * 1024

export const adbPort = (env: NodeJS.ProcessEnv = process.env): number => {
  const p = Number(env.ANDROID_ADB_SERVER_PORT)
  return Number.isInteger(p) && p > 0 && p < 65_536 ? p : 5037
}

/** Request of the host protocol: length as four hex digits, then the text. */
export function adbRequest(service: string): Buffer {
  const body = Buffer.from(service)
  if (body.length > 0xffff) throw new SimError('The command is too long.')
  return Buffer.concat([Buffer.from(body.length.toString(16).padStart(4, '0')), body])
}

/** Takes the output apart that a "shell,v2" service sends: 1 byte kind (1 stdout, 2 stderr, 3 exit code), 4 bytes length (LE). */
export class ShellOutput {
  readonly out: Buffer[] = []
  readonly err: Buffer[] = []
  code: number | null = null
  private buf: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    while (this.buf.length >= 5) {
      const end = 5 + this.buf.readUInt32LE(1)
      if (this.buf.length < end) return
      const data = this.buf.subarray(5, end)
      if (this.buf[0] === 1) this.out.push(data)
      else if (this.buf[0] === 2) this.err.push(data)
      else if (this.buf[0] === 3) this.code = data[0] ?? 0
      this.buf = this.buf.subarray(end)
    }
  }
}

function readExactly(s: Socket, n: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const off = () => {
      s.off('readable', look)
      s.off('end', fail)
      s.off('error', fail)
      s.off('close', fail)
    }
    const look = () => {
      const b = s.read(n) as Buffer | null
      if (!b || b.length < n) return
      off()
      resolve(b)
    }
    const fail = (e?: unknown) => {
      off()
      reject(e instanceof Error ? e : new SimError(t('The connection to the device was closed.')))
    }
    s.on('readable', look)
    s.on('end', fail)
    s.on('error', fail)
    s.on('close', fail)
    look()
  })
}

export interface ShellResult {
  out: Buffer
  err: string
  code: number
}

export class Adb {
  private starting: Promise<void> | null = null

  /** program: path of adb, or null without an SDK */
  constructor(
    private program: () => string | null,
    private port: () => number = adbPort
  ) {}

  private connect(): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = createConnection({ host: '127.0.0.1', port: this.port() })
      s.once('error', reject)
      s.once('connect', () => {
        s.off('error', reject)
        s.on('error', () => undefined)
        s.setNoDelay(true)
        resolve(s)
      })
    })
  }

  private start(): Promise<void> {
    return (this.starting ??= new Promise<void>((resolve, reject) => {
      const bin = this.program()
      if (!bin) return reject(new SimError(t('adb was not found.')))
      // Without pipes: the server outlives this call and would keep them open
      const child = spawn(bin, ['start-server'], { stdio: 'ignore', windowsHide: true })
      const timer = setTimeout(() => child.kill(), TIMEOUT_MS)
      child.on('error', reject)
      child.on('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    }).finally(() => (this.starting = null)))
  }

  private async server(): Promise<Socket> {
    try {
      return await this.connect()
    } catch {
      await this.start()
      return this.connect()
    }
  }

  /** Connection to a service on exactly this device; afterwards the socket carries its data. */
  async open(serial: string, service: string): Promise<Socket> {
    const s = await this.server()
    const timer = setTimeout(() => s.destroy(), TIMEOUT_MS)
    try {
      for (const request of [`host:transport:${serial}`, service]) {
        s.write(adbRequest(request))
        const status = (await readExactly(s, 4)).toString('latin1')
        if (status === 'OKAY') continue
        const length = parseInt((await readExactly(s, 4)).toString('latin1'), 16)
        throw new SimError((await readExactly(s, length)).toString('utf8'))
      }
      return s
    } catch (err) {
      s.destroy()
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  /** The command is one line for the shell of the device: every foreign value in it must be quoted by the caller. */
  async shell(serial: string, command: string, opts: { timeout?: number } = {}): Promise<ShellResult> {
    const s = await this.open(serial, `shell,v2,raw:${command}`)
    return new Promise((resolve, reject) => {
      const o = new ShellOutput()
      let size = 0
      const timer = setTimeout(() => {
        s.destroy()
        reject(new SimError(t('The device did not answer in time.')))
      }, opts.timeout ?? TIMEOUT_MS)
      const done = () => {
        clearTimeout(timer)
        s.destroy()
        if (o.code === null) reject(new SimError(t('The connection to the device was closed.')))
        else resolve({ out: Buffer.concat(o.out), err: Buffer.concat(o.err).toString('utf8').trim(), code: o.code })
      }
      s.on('data', (d: Buffer) => {
        size += d.length
        o.push(d)
        if (size > MAX_OUTPUT || o.code !== null) done()
      })
      s.on('close', done)
      s.on('end', done)
      s.resume()
    })
  }

  /** Like shell(), but an error if the command fails. */
  async run(serial: string, command: string, opts?: { timeout?: number }): Promise<Buffer> {
    const r = await this.shell(serial, command, opts)
    if (r.code !== 0) throw new SimError(r.err.split('\n').slice(-4).join(' ') || r.out.toString('utf8').trim().split('\n').slice(-4).join(' ') || `The command failed (${r.code}).`)
    return r.out
  }

  /** Sends data into a command that reads exactly this many bytes; answers with its output. */
  async feed(serial: string, command: string, source: Buffer | (() => Readable), timeout = 180_000): Promise<string> {
    const s = await this.open(serial, `exec:${command}`)
    const data = Buffer.isBuffer(source) ? source : source()
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = []
      const timer = setTimeout(() => {
        s.destroy()
        reject(new SimError(t('The device did not answer in time.')))
      }, timeout)
      const done = () => {
        clearTimeout(timer)
        if (!Buffer.isBuffer(data)) data.destroy()
        s.destroy()
        resolve(Buffer.concat(parts).toString('utf8').trim())
      }
      s.on('data', (d: Buffer) => void parts.push(d))
      s.on('end', done)
      s.on('close', done)
      s.resume()
      if (Buffer.isBuffer(data)) s.write(data)
      else {
        data.on('error', (e) => {
          clearTimeout(timer)
          s.destroy()
          reject(e)
        })
        data.pipe(s, { end: false })
      }
    })
  }
}
