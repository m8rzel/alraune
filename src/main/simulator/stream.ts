// Splits Baguette's `stream --format avcc` output: 4 bytes length (big endian, tag included), 1 byte tag, payload.
const MAX_CHUNK = 64 * 1024 * 1024

export class FrameSplitter {
  private parts: Buffer[] = []
  private size = 0

  constructor(private onFrame: (tag: number, data: Buffer) => void) {}

  /** Returns false when the stream is damaged (the caller restarts it). */
  push(chunk: Buffer): boolean {
    this.parts.push(chunk)
    this.size += chunk.length
    while (this.size >= 5) {
      if (this.parts[0].length < 5) this.parts = [Buffer.concat(this.parts)]
      const length = this.parts[0].readUInt32BE(0)
      if (length < 1 || length > MAX_CHUNK) return false
      if (this.size < 4 + length) return true
      const all = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts)
      this.onFrame(all[4], all.subarray(5, 4 + length))
      const rest = all.subarray(4 + length)
      this.parts = rest.length ? [rest] : []
      this.size = rest.length
    }
    return true
  }
}
