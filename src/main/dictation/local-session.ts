// One recording with the local speech model: samples in, whole text so far out. Without process and native module
// (the recognizer is passed in), so that it can be tested. Runs in the process of ./worker.ts.
import { SAMPLE_RATE, SampleBuffer, findCut, hasSpeech } from './segmenter'
import { joinSegments } from './transcript'

export type Recognize = (samples: Float32Array) => Promise<string>

/** New intermediate result at the earliest after this much new audio. */
const PARTIAL_SAMPLES = SAMPLE_RATE * 0.5

export class LocalSession {
  private readonly buf = new SampleBuffer()
  private fixed = ''
  private current = ''
  private recognize: Recognize | null = null
  private decodedAt = 0
  private loop: Promise<void> | null = null
  private ending = false
  private failure: unknown = null

  constructor(private readonly onPartial: (wholeText: string) => void) {}

  /** The model is loaded; what was said until then is already in the buffer. */
  ready(recognize: Recognize): void {
    this.recognize = recognize
    this.kick()
  }

  push(pcm16: Buffer): void {
    this.buf.pushPcm16(pcm16)
    this.kick()
  }

  /** Recording is over: recognize the rest and return the whole text. Requires ready(). */
  async finish(): Promise<string> {
    this.ending = true
    await this.loop
    if (this.failure) throw this.failure
    await this.cutLongPieces()
    if (this.buf.length) this.current = await this.decode(this.buf.snapshot())
    return this.text()
  }

  private text(): string {
    return joinSegments(this.fixed, this.current)
  }

  private async decode(samples: Float32Array): Promise<string> {
    if (!hasSpeech(samples)) return ''
    return (await this.recognize!(samples)).trim()
  }

  private async cutLongPieces(): Promise<void> {
    for (;;) {
      const cut = findCut(this.buf.snapshot())
      if (cut === null) return
      const text = await this.decode(this.buf.take(cut))
      this.fixed = joinSegments(this.fixed, text)
      this.current = ''
      this.decodedAt = 0
    }
  }

  /** Only one recognition at a time; while it runs, audio keeps collecting and is included in the next one. */
  private kick(): void {
    if (this.loop || this.ending || this.failure || !this.recognize) return
    if (this.buf.length - this.decodedAt < PARTIAL_SAMPLES) return
    this.loop = this.step()
      .catch((err) => {
        this.failure = err
      })
      .finally(() => {
        this.loop = null
        this.kick()
      })
  }

  private async step(): Promise<void> {
    await this.cutLongPieces()
    if (this.ending) return
    const samples = this.buf.snapshot()
    this.decodedAt = samples.length
    this.current = await this.decode(samples)
    const text = this.text()
    if (text && !this.ending) this.onPartial(text)
  }

  /** Error of the recognition, if there was one. */
  get error(): unknown {
    return this.failure
  }
}
