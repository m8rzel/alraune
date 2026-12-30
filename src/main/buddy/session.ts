// One connection to a desk buddy: handshake, pairing, signed messages. Knows neither the serial port nor the database.
// Until both sides have proven the pairing key, the device gets no content and nothing it says has an effect.
import {
  BUDDY_PROTOCOL,
  LineReader,
  MAX_LINE,
  newNonce,
  newPairingKey,
  parseBody,
  parseLine,
  proofs,
  same,
  Signer,
  type FromDevice,
  type Handshake,
  type ToDevice
} from './protocol'

export interface PairedBuddy {
  id: string
  key: string
}

export type LinkState =
  | 'waiting' // port open, no answer yet
  | 'unpaired' // a buddy without the right key; can be paired
  | 'code' // shows its code, waits for the input on the Mac
  | 'connected'
  | 'foreign' // another device than the paired one, or it could not prove the key
  | 'version' // other protocol version
  | 'taken' // belongs to another Mac; can only be paired after a reset on its display
  | 'forgotten' // the paired device was reset and no longer knows this Mac
  | 'nokey' // this Mac cannot read its stored key

export interface SessionOptions {
  write: (line: string) => void
  /** The paired device; null = none yet. Throws if the stored key cannot be read. */
  paired: () => PairedBuddy | null
  /** Keep the key. Throws if it cannot be stored safely; then the pairing does not count. */
  savePaired: (b: PairedBuddy) => void
  onState: (s: LinkState) => void
  onMessage: (m: FromDevice) => void
  now?: () => number
  /** Without a cable: end the connection when something is wrong with it, instead of starting over on it. The device calls again. */
  over?: () => void
  /** Language of the texts the device writes itself. */
  lang?: () => 'de' | 'en'
}

const CODE_TRIES = 5
const CODE_MS = 120_000
/** No valid message for this long: the connection counts as gone. */
export const SILENCE_MS = 40_000
/** The same without a cable, where the Mac calls every five seconds (kAirSilenceMs on the device). */
export const AIR_SILENCE_MS = 16_000

export class BuddySession {
  state: LinkState = 'waiting'
  device: Extract<Handshake, { t: 'hello' }> | null = null
  private nh = ''
  private signer: Signer | null = null
  private readonly lines = new LineReader()
  private pairing: { commit: string; tries: number; until: number } | null = null
  private pendingKey: string | null = null
  private wantsCode = false
  private lastSeen = 0
  private readonly now: () => number

  constructor(private readonly o: SessionOptions) {
    this.now = o.now ?? Date.now
  }

  private set(s: LinkState): void {
    if (this.state === s) return
    this.state = s
    this.o.onState(s)
  }

  private raw(o: object): void {
    this.o.write(JSON.stringify(o) + '\n')
  }

  /** Opens (or reopens) the conversation. Everything from before is void. */
  hello(): void {
    this.signer = null
    this.device = null
    this.pairing = null
    this.pendingKey = null
    this.nh = newNonce()
    this.set('waiting')
    this.raw({ t: 'hello', v: BUDDY_PROTOCOL, nh: this.nh, lang: this.o.lang?.() ?? 'en' })
  }

  private restart(): void {
    if (this.o.over) this.o.over()
    else this.hello()
  }

  receive(chunk: string): void {
    for (const line of this.lines.push(chunk)) this.line(line)
  }

  private line(line: string): void {
    const m = parseLine(line)
    if (!m) return
    if ('b' in m) {
      if (!this.signer) return
      const opened = this.signer.open(m)
      // Forged or repeated: do not go on guessing, start over
      if (opened === null) return this.restart()
      this.lastSeen = this.now()
      const body = parseBody(opened)
      if (body) this.o.onMessage(body)
      return
    }
    switch (m.t) {
      case 'boot':
        return this.hello()
      case 'hello':
        return this.greeted(m)
      case 'pair_code':
        if (!this.wantsCode || !this.device || this.signer) return
        this.wantsCode = false
        this.pairing = { commit: m.c, tries: 0, until: this.now() + CODE_MS }
        return this.set('code')
      case 'pair_no':
        if (!this.wantsCode || !this.device || this.signer) return
        this.wantsCode = false
        return this.set('taken')
      case 'paired': {
        const key = this.pendingKey
        this.pendingKey = null
        if (!key || !this.device || !same(m.p, proofs.paired(key, this.nh, this.device.nd))) return
        try {
          this.o.savePaired({ id: this.device.id, key })
        } catch (err) {
          // Without a safely stored key it does not count as paired
          console.warn('[buddy] pairing not saved:', (err as Error).message)
        }
        return this.hello()
      }
    }
  }

  private greeted(m: Extract<Handshake, { t: 'hello' }>): void {
    // Exactly one answer per question: a second one could only try out other values
    if (this.device || m.nh !== this.nh) return
    this.device = m
    if (m.v !== BUDDY_PROTOCOL) return this.set('version')
    let known: PairedBuddy | null
    try {
      known = this.o.paired()
    } catch (err) {
      console.warn('[buddy] stored key not readable:', (err as Error).message)
      return this.set('nokey')
    }
    if (!known) return this.set('unpaired')
    // Unproven, so it is only said and nothing deleted
    if (m.id === known.id && !m.paired) return this.set('forgotten')
    if (m.id !== known.id || !m.paired || !same(m.p, proofs.device(known.key, this.nh, m.nd))) return this.set('foreign')
    this.raw({ t: 'auth', p: proofs.host(known.key, this.nh, m.nd) })
    this.signer = new Signer(proofs.session(known.key, this.nh, m.nd), 'h')
    this.lastSeen = this.now()
    this.set('connected')
  }

  /** Asks the device to show a code. Only on the user's click. */
  startPairing(): boolean {
    if (this.o.over || !this.device || !['unpaired', 'code', 'taken'].includes(this.state)) return false
    this.pairing = null
    this.wantsCode = true
    this.raw({ t: 'pair' })
    return true
  }

  /** The code the user read off the display. The key only leaves the Mac if the device committed to exactly this code. */
  enterCode(code: string): 'ok' | 'wrong' | 'expired' {
    const p = this.pairing
    const d = this.device
    if (!p || !d || this.now() > p.until) {
      this.cancelPairing()
      return 'expired'
    }
    if (!/^\d{6}$/.test(code) || !same(p.commit, proofs.code(code, this.nh, d.nd))) {
      if (++p.tries < CODE_TRIES) return 'wrong'
      this.cancelPairing()
      return 'expired'
    }
    this.pairing = null
    const key = newPairingKey()
    this.pendingKey = key
    this.raw({ t: 'pair_key', k: key, p: proofs.pairKey(code, this.nh, d.nd, key) })
    return 'ok'
  }

  cancelPairing(): void {
    this.pairing = null
    this.wantsCode = false
    if (this.device && !this.signer) this.raw({ t: 'pair_stop' })
    if (this.state === 'code' || this.state === 'taken') this.set('unpaired')
  }

  /** false = not connected; the message is gone. */
  send(m: ToDevice): boolean {
    if (!this.signer) return false
    const line = this.signer.seal(m)
    if (line.length > MAX_LINE) return false
    this.o.write(line + '\n')
    return true
  }

  /** Call regularly: notices silence and a code that has run out. */
  tick(): void {
    if (this.pairing && this.now() > this.pairing.until) this.cancelPairing()
    if (this.signer && this.now() - this.lastSeen > (this.o.over ? AIR_SILENCE_MS : SILENCE_MS)) this.restart()
    else if (this.state === 'waiting') this.hello()
  }
}
