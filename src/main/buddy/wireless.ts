// The desk buddy without a cable: the Mac listens in the home network, the device calls. TLS with a secret both sides made from the
// pairing key (ECDHE-PSK: encrypted, both sides proven, old recordings stay unreadable even if the key gets out later). Inside
// runs the same signed conversation as on the cable (session.ts). Pairing itself only works with the cable.
import { createServer, type Server, type Socket } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { constants, randomInt } from 'node:crypto'
import { createServer as createTls, type Server as TlsServer, type TLSSocket } from 'node:tls'
import type { Port } from './port'
import { hmac, keyBytes } from './protocol'

/** What the device needs to find this Mac again. */
export interface AirAddress {
  host: string
  port: number
  ips: string[]
}

export const airIdentity = (key: string): string => hmac(keyBytes(key), 'tls-id').slice(0, 32)
export const airSecret = (key: string): string => hmac(keyBytes(key), 'tls-psk')

/** The only suites with ECDHE and a shared secret that Electron (BoringSSL) and the device (Mbed TLS) have in common. OpenSSL, where the tests run, wants to be asked. */
export const AIR_CIPHERS = 'ECDHE-PSK-AES256-CBC-SHA:ECDHE-PSK-AES128-CBC-SHA' + (process.versions.electron ? '' : ':@SECLEVEL=0')
const HANDSHAKE_MS = 10_000
/** Connections that have not proven themselves yet, together and from one address. There is one device; if it gets tight the oldest has to go. */
const MAX_PENDING = 8
const MAX_PENDING_EACH = 2
/** New connections per second from one address. */
const MAX_RATE = 5
/** Time for the last lines to get out when a connection ends. */
const LINGER_MS = 500
/** More than this unsent: the device no longer reads. */
const MAX_UNSENT = 256 * 1024

/** Addresses of a home network, and this Mac itself. Anything else has no business here. */
export function isHomeAddress(ip: string): boolean {
  const [a, b, ...rest] = ip.split('.').map(Number)
  if (rest.length !== 2 || [a, b, ...rest].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
}

/** Own addresses in the home network, without VPN and virtual interfaces: only there the device is let in. */
export function homeAddresses(all: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  return Object.entries(all)
    .filter(([name]) => /^en\d+$/.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isHomeAddress(a.address))
    .map((a) => a.address)
}

/** Below the range from which systems take ports for outgoing connections. */
export const newAirPort = (): number => randomInt(20_000, 45_000)

export interface AirOptions {
  /** Pairing key; null = nobody gets in. Asked anew for every connection. */
  key: () => string | null
  /** A device that knows the key. */
  onDevice: (open: (on: { data: (chunk: string) => void; close: () => void }) => Port) => void
}

const nameOf = (s: Socket): string => `${s.remoteAddress}:${s.remotePort}`

export class AirServer {
  private readonly tls: TlsServer
  private readonly net: Server
  private readonly sockets = new Set<Socket>()
  /** Not proven yet, by the address of the other side. */
  private readonly waiting = new Map<string, Socket>()
  /** Connections in the current second, by address. */
  private readonly rate = new Map<string, number>()
  private rateAt = 0
  private stopped = false

  constructor(private readonly o: AirOptions) {
    this.tls = createTls({
      minVersion: 'TLSv1.2',
      maxVersion: 'TLSv1.2',
      ciphers: AIR_CIPHERS,
      handshakeTimeout: HANDSHAKE_MS,
      // No short cut past the callback below with a ticket from an earlier connection
      secureOptions: constants.SSL_OP_NO_TICKET,
      pskCallback: (_socket, identity) => {
        const key = this.o.key()
        return key && identity === airIdentity(key) ? keyBytes(airSecret(key)) : null
      }
    })
    this.tls.on('secureConnection', (s) => {
      this.waiting.delete(nameOf(s))
      this.o.onDevice((on) => airPort(s, on))
    })
    // Strangers and broken handshakes: nothing to say about them, and nothing to log over and over
    this.tls.on('tlsClientError', (_err, s) => s.destroy())
    this.net = createServer((s) => this.accept(s))
  }

  private accept(s: Socket): void {
    const here = s.localAddress ?? ''
    const from = s.remoteAddress ?? ''
    if (Date.now() - this.rateAt >= 1000) {
      this.rate.clear()
      this.rateAt = Date.now()
    }
    const count = (this.rate.get(from) ?? 0) + 1
    this.rate.set(from, count)
    if (count > MAX_RATE || !isHomeAddress(from) || (!here.startsWith('127.') && !homeAddresses().includes(here))) return void s.destroy()
    // Maps keep the order: the first one waits longest
    const same = [...this.waiting.values()].filter((x) => x.remoteAddress === from)
    const oldest = same.length >= MAX_PENDING_EACH ? same[0] : this.waiting.size >= MAX_PENDING ? [...this.waiting.values()][0] : null
    if (oldest) this.drop(oldest)
    // The address is gone once the socket is closed
    const name = nameOf(s)
    this.waiting.set(name, s)
    this.sockets.add(s)
    const timer = setTimeout(() => this.waiting.get(name) === s && s.destroy(), HANDSHAKE_MS + 1000)
    s.on('close', () => {
      clearTimeout(timer)
      if (this.waiting.get(name) === s) this.waiting.delete(name)
      this.sockets.delete(s)
    })
    s.on('error', () => s.destroy())
    s.setNoDelay(true)
    this.tls.emit('connection', s)
  }

  private drop(s: Socket): void {
    for (const [name, x] of this.waiting) if (x === s) this.waiting.delete(name)
    s.destroy()
  }

  listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.net.once('error', reject)
      this.net.listen(port, '0.0.0.0', () => {
        this.net.off('error', reject)
        this.net.on('error', (err) => console.warn('[buddy] wireless:', err.message))
        this.net.unref()
        // Stopped before it had really started: then stop() came too early for Node to close anything
        if (this.stopped) this.net.close()
        resolve()
      })
    })
  }

  /** Takes no new connections; the open one stays. */
  stop(): void {
    this.stopped = true
    this.net.close()
    for (const s of this.waiting.values()) s.destroy()
  }

  close(): void {
    this.stop()
    for (const s of this.sockets) s.destroy()
  }
}

function airPort(s: TLSSocket, on: { data: (chunk: string) => void; close: () => void }): Port {
  s.setEncoding('utf8')
  s.on('data', (d) => on.data(String(d)))
  s.on('error', () => s.destroy())
  s.on('close', () => on.close())
  return {
    write: (data) => {
      if (s.destroyed) return
      if (s.writableLength > MAX_UNSENT) s.destroy()
      else s.write(data)
    },
    // Destroyed at once, the other side could lose what was just sent, for example that it was forgotten
    close: () => {
      if (s.destroyed) return
      s.end()
      setTimeout(() => s.destroy(), LINGER_MS).unref()
    }
  }
}
