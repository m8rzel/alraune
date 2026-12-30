// The device side of the protocol in TypeScript, for the tests of the host (the real one is buddy/firmware/lib/buddy).
import { hmac, newNonce, proofs, Signer } from '../src/main/buddy/protocol'

export class FakeBuddy {
  id: string
  key: string | null
  code = String(Math.floor(Math.random() * 1e6)).padStart(6, '0')
  mute = false
  /** Contents received after the handshake. */
  got: Record<string, unknown>[] = []
  raw: string[] = []
  write: (line: string) => void = () => {}
  private nh = ''
  private nd = ''
  private signer: Signer | null = null

  constructor(private readonly o: { id?: string; key?: string; version?: number; mic?: boolean; /** Edge of its icons; missing = firmware before 1.1 */ icons?: number } = {}) {
    this.id = o.id ?? 'a0b1c2d3e4f5'
    this.key = o.key ?? null
  }

  receive(chunk: string): void {
    for (const line of chunk.split('\n').filter(Boolean)) {
      this.raw.push(line)
      if (!this.mute) this.line(JSON.parse(line) as Record<string, string & number>)
    }
  }

  private send(o: object): void {
    this.write(JSON.stringify(o) + '\n')
  }

  private line(m: Record<string, string & number>): void {
    if (m.b !== undefined) {
      const body = this.signer?.open(m as never) as Record<string, unknown> | null
      if (!body) return
      if (body.t === 'ping') this.say({ t: 'pong' })
      if (body.t === 'unpair') this.key = null
      this.got.push(body)
      return
    }
    if (m.t === 'hello') {
      this.nh = m.nh
      this.nd = newNonce()
      this.signer = null
      this.send({ t: 'hello', v: this.o.version ?? 1, id: this.id, fw: '1.0.0', board: 'test', paired: !!this.key, nh: this.nh, nd: this.nd, p: this.key ? proofs.device(this.key, this.nh, this.nd) : '', mic: this.o.mic ?? true, icons: this.o.icons })
    } else if (m.t === 'auth' && this.key && m.p === proofs.host(this.key, this.nh, this.nd)) {
      this.signer = new Signer(proofs.session(this.key, this.nh, this.nd), 'd')
    } else if (m.t === 'pair') {
      this.offerCode()
    } else if (m.t === 'pair_key' && m.p === proofs.pairKey(this.code, this.nh, this.nd, m.k)) {
      this.key = m.k
      this.send({ t: 'paired', p: proofs.paired(this.key!, this.nh, this.nd) })
    }
  }

  offerCode(): void {
    this.send({ t: 'pair_code', c: proofs.code(this.code, this.nh, this.nd) })
  }

  seal(body: object): string {
    return this.signer!.seal(body)
  }

  /** Signed as the session wants it; with a key also without a session (attack). Returns the line. */
  say(body: object, forgedKey?: string): string {
    const signer = this.signer ?? new Signer(hmac(Buffer.from(forgedKey ?? '00', 'hex'), 'x'), 'd')
    const line = signer.seal(body) + '\n'
    this.write(line)
    return line
  }
}
