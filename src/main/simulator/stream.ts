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

const BLANK_LINE = Buffer.from('\r\n\r\n')
const MAX_HEAD = 8 * 1024

/** Takes the pictures out of Baguette's `stream --format mjpeg` output (HTTP answer with multipart parts). */
export class JpegSplitter {
  private buf: Buffer = Buffer.alloc(0)
  /** Bytes of the current picture; null = reading a head */
  private length: number | null = null

  constructor(private onImage: (jpg: Buffer) => void) {}

  /** Returns false when the stream is damaged. */
  push(chunk: Buffer): boolean {
    this.buf = Buffer.concat([this.buf, chunk])
    for (;;) {
      if (this.length === null) {
        const end = this.buf.indexOf(BLANK_LINE)
        if (end < 0) return this.buf.length <= MAX_HEAD
        // The very first head (of the HTTP answer) runs into the head of the first picture or has no length
        const m = /content-length:\s*(\d+)/i.exec(this.buf.toString('latin1', 0, end))
        this.buf = this.buf.subarray(end + BLANK_LINE.length)
        if (!m) continue
        this.length = Number(m[1])
        if (this.length < 1 || this.length > MAX_CHUNK) return false
      }
      if (this.buf.length < this.length) return true
      this.onImage(this.buf.subarray(0, this.length))
      this.buf = this.buf.subarray(this.length)
      this.length = null
    }
  }
}
