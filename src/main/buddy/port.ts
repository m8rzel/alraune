// Finds the desk buddy on USB (macOS, read-only via ioreg) and opens its serial port without a native module.
import { execFile } from 'node:child_process'
import { close, closeSync, constants, openSync, write } from 'node:fs'
import { connect } from 'node:net'
import { ReadStream } from 'node:tty'

export interface UsbPort {
  path: string
  serial: string
}

export interface Port {
  write: (data: string) => void
  close: () => void
}

/** USB-Serial/JTAG unit built into the ESP32-S3. Every such board has these IDs, so they only narrow the search. */
const VENDOR = 0x303a
const PRODUCT = 0x1001

/** Output of `ioreg -r -c IOUSBHostDevice -l -w0`: properties of a device come before its serial interface further below. */
export function parseIoreg(text: string): UsbPort[] {
  const out: UsbPort[] = []
  let vendor = 0
  let product = 0
  let serial = ''
  for (const line of text.split('\n')) {
    if (/\+-o .*<class IOUSBHostDevice[,>]/.test(line)) {
      vendor = product = 0
      serial = ''
      continue
    }
    const m = /"(idVendor|idProduct|USB Serial Number|IOCalloutDevice)" = (?:"([^"]*)"|(\d+))/.exec(line)
    if (!m) continue
    if (m[1] === 'idVendor') vendor = Number(m[3])
    else if (m[1] === 'idProduct') product = Number(m[3])
    else if (m[1] === 'USB Serial Number') serial = m[2] ?? ''
    else if (vendor === VENDOR && product === PRODUCT && /^[0-9A-Fa-f:]{12,17}$/.test(serial) && /^\/dev\/cu\.[\w.-]+$/.test(m[2] ?? '') && !out.some((p) => p.path === m[2])) out.push({ path: m[2]!, serial })
  }
  return out
}

export function listPorts(): Promise<UsbPort[]> {
  if (process.platform !== 'darwin') return Promise.resolve([])
  return new Promise((resolve) => {
    execFile('/usr/sbin/ioreg', ['-r', '-c', 'IOUSBHostDevice', '-l', '-w0'], { timeout: 5000, maxBuffer: 32 * 1024 * 1024 }, (err, out) => resolve(err ? [] : parseIoreg(out)))
  })
}

/** More than this unsent: the device no longer reads. */
const MAX_QUEUE = 256 * 1024

/** Writes one chunk after the other and closes the descriptor exactly once: its number may belong to something else right after. */
export function startWriter(fd: number, onError: () => void, io: { write: typeof write; close: typeof close } = { write, close }): { write: (data: string) => boolean; end: () => void } {
  let queue = Buffer.alloc(0)
  let writing = false
  let ended = false
  let retry: ReturnType<typeof setTimeout> | null = null
  const pump = (): void => {
    retry = null
    if (writing || ended || !queue.length) return
    writing = true
    io.write(fd, queue, 0, Math.min(queue.length, 1024), null, (err, n) => {
      writing = false
      // Ended in the meantime: the descriptor was still needed for this chunk
      if (ended) return io.close(fd, () => {})
      if (err && err.code !== 'EAGAIN') return onError()
      if (!err) {
        queue = queue.subarray(n)
        return pump()
      }
      retry = setTimeout(pump, 10)
    })
  }
  return {
    /** false = the device no longer reads. */
    write: (data) => {
      if (ended) return true
      if (queue.length > MAX_QUEUE) return false
      queue = Buffer.concat([queue, Buffer.from(data, 'utf8')])
      if (!retry) pump()
      return true
    },
    end: () => {
      if (ended) return
      ended = true
      if (retry) clearTimeout(retry)
      if (!writing) io.close(fd, () => {})
    }
  }
}

/** Opens the port in raw mode. onClose comes exactly once, also after close(). */
export function openPort(path: string, on: { data: (chunk: string) => void; close: () => void }): Port {
  if (path.startsWith('unix:')) return openSocket(path.slice(5), on)
  // Two descriptors: libuv reads the terminal, writing goes past it so that a stuck device never blocks the app
  const flags = constants.O_RDWR | constants.O_NOCTTY | constants.O_NONBLOCK
  const fd = openSync(path, flags)
  let input: ReadStream
  try {
    input = new ReadStream(fd)
  } catch (err) {
    closeSync(fd)
    throw err
  }
  // libuv opens a terminal once more for itself and leaves the descriptor it was given open: the port would stay taken after close()
  const own = (input as unknown as { _handle?: { fd?: number } })._handle?.fd
  if (own !== undefined && own >= 0 && own !== fd) closeSync(fd)
  let out: number
  try {
    input.setRawMode(true)
    out = openSync(path, flags)
  } catch (err) {
    input.destroy()
    throw err
  }
  let closed = false
  const finish = (): void => {
    if (closed) return
    closed = true
    input.destroy()
    writer.end()
    on.close()
  }
  const writer = startWriter(out, finish)
  input.setEncoding('utf8')
  input.on('data', (d) => on.data(String(d)))
  input.on('error', finish)
  input.on('end', finish)
  input.on('close', finish)
  return {
    write: (data) => {
      if (!closed && !writer.write(data)) finish()
    },
    close: finish
  }
}

/** Simulator instead of a device (buddy/README.md), only in a test instance: see service.ts. */
function openSocket(path: string, on: { data: (chunk: string) => void; close: () => void }): Port {
  const s = connect(path)
  s.setEncoding('utf8')
  s.on('data', (d) => on.data(String(d)))
  s.on('error', () => {})
  s.on('close', () => on.close())
  return { write: (d) => void s.write(d), close: () => s.destroy() }
}
