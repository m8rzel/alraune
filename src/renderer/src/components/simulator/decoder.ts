// H.264 (avcC) of the simulator → canvas, via WebCodecs. Reports when a complete picture is needed.
import { codecOf, SIM_TAG } from '@shared/api/simulator'

const MAX_QUEUE = 10

export class ScreenDecoder {
  private decoder: VideoDecoder | null = null
  private config: Uint8Array | null = null
  private waitKey = true
  private count = 0
  private closed = false
  private painted = false
  private asked = 0

  constructor(
    private canvas: HTMLCanvasElement,
    private needKeyframe: () => void,
    private onFirst: () => void
  ) {}

  push(tag: number, data: Uint8Array): void {
    if (this.closed) return
    if (tag === SIM_TAG.config) {
      this.config = data.slice()
      this.open()
    } else if (tag === SIM_TAG.still) {
      if (!this.painted) void this.still(data)
    } else if (tag === SIM_TAG.key || tag === SIM_TAG.delta) this.chunk(tag === SIM_TAG.key, data)
  }

  close(): void {
    this.closed = true
    this.reset()
  }

  private reset(): void {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.decoder = null
    this.waitKey = true
  }

  private open(): void {
    this.reset()
    if (!this.config) return
    const d = new VideoDecoder({
      output: (f) => {
        if (!this.closed) this.paint(f, f.displayWidth, f.displayHeight)
        f.close()
      },
      error: () => {
        if (this.decoder !== d || this.closed) return
        this.open()
        this.needKeyframe()
      }
    })
    d.configure({ codec: codecOf(this.config), description: this.config, optimizeForLatency: true })
    this.decoder = d
  }

  private chunk(key: boolean, data: Uint8Array): void {
    const d = this.decoder
    if (!d) return
    if (this.waitKey && !key) {
      // The complete picture was missed (e.g. it came before the configuration): ask again, but not at every picture
      const now = performance.now()
      if (now - this.asked > 400) {
        this.asked = now
        this.needKeyframe()
      }
      return
    }
    if (!key && d.decodeQueueSize > MAX_QUEUE) {
      // Too slow: skip to the next complete picture instead of falling further behind
      this.waitKey = true
      this.needKeyframe()
      return
    }
    this.waitKey = false
    d.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: this.count++ * 16_667, data }))
  }

  private async still(data: Uint8Array): Promise<void> {
    const bmp = await createImageBitmap(new Blob([data.slice()], { type: 'image/jpeg' })).catch(() => null)
    if (bmp && !this.painted && !this.closed) this.paint(bmp, bmp.width, bmp.height)
    bmp?.close()
  }

  private paint(src: CanvasImageSource, w: number, h: number): void {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    this.canvas.getContext('2d', { alpha: false })?.drawImage(src, 0, 0, w, h)
    if (!this.painted) this.onFirst()
    this.painted = true
  }
}
