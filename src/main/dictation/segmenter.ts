// Audio of a dictation for the local speech model: collects samples and decides where a long recording is cut.
// The model reads whole pieces, not a stream. Short dictations stay in one piece (most context, no false full stop at a
// pause for thought); long ones are cut at the quietest point so that no word is split.

export const SAMPLE_RATE = 16_000
/** From this length on, a cut is looked for … */
const SOFT_SECONDS = 14
/** … and at this length it is made at the quietest point, even without a real pause. */
const HARD_SECONDS = 26
/** Never cut earlier than this. */
const MIN_SECONDS = 6
const FRAME = SAMPLE_RATE / 50 // 20 ms
const PAUSE_FRAMES = 15 // 300 ms
/** Below this (RMS) a recording counts as silence. */
const SILENCE_RMS = 0.0025

function frameEnergies(a: Float32Array): Float64Array {
  const n = Math.floor(a.length / FRAME)
  const out = new Float64Array(n)
  for (let f = 0; f < n; f++) {
    let sum = 0
    for (let i = f * FRAME; i < (f + 1) * FRAME; i++) sum += a[i] * a[i]
    out[f] = sum / FRAME
  }
  return out
}

/** Is there anything audible in it at all? Three frames (60 ms) above the threshold are enough. */
export function hasSpeech(a: Float32Array): boolean {
  let loud = 0
  for (const e of frameEnergies(a)) if (Math.sqrt(e) > SILENCE_RMS && ++loud >= 3) return true
  return false
}

/** Sample index at which the recording should be cut now, or null (keep collecting). */
export function findCut(a: Float32Array): number | null {
  if (a.length < SOFT_SECONDS * SAMPLE_RATE) return null
  const e = frameEnergies(a)
  const from = Math.floor((MIN_SECONDS * SAMPLE_RATE) / FRAME)
  let window = 0
  let best = Infinity
  let at = -1
  let total = 0
  for (let f = 0; f < e.length; f++) {
    total += e[f]
    window += e[f]
    if (f >= PAUSE_FRAMES) window -= e[f - PAUSE_FRAMES]
    // "<=": with equally quiet points the later one wins, so the piece keeps as much context as possible
    if (f - PAUSE_FRAMES + 1 >= from && window <= best) {
      best = window
      at = f
    }
  }
  if (at < 0) return null
  const quiet = Math.sqrt(Math.max(0, best) / PAUSE_FRAMES)
  const average = Math.sqrt(total / e.length)
  const isPause = quiet < Math.max(SILENCE_RMS, average * 0.15)
  if (!isPause && a.length < HARD_SECONDS * SAMPLE_RATE) return null
  return Math.round((at - PAUSE_FRAMES / 2 + 1) * FRAME)
}

/** Growing sample buffer. */
export class SampleBuffer {
  private data = new Float32Array(SAMPLE_RATE * 30)
  private used = 0

  get length(): number {
    return this.used
  }

  /** 16-bit little-endian mono samples. */
  pushPcm16(b: Buffer): void {
    const n = b.length >> 1
    if (this.used + n > this.data.length) {
      const bigger = new Float32Array(Math.max(this.data.length * 2, this.used + n))
      bigger.set(this.data.subarray(0, this.used))
      this.data = bigger
    }
    for (let i = 0; i < n; i++) this.data[this.used + i] = b.readInt16LE(i * 2) / 32768
    this.used += n
  }

  /** Copy of the current content. */
  snapshot(): Float32Array {
    return this.data.slice(0, this.used)
  }

  /** Removes the first n samples and returns them. */
  take(n: number): Float32Array {
    const head = this.data.slice(0, n)
    this.data.copyWithin(0, n, this.used)
    this.used -= n
    return head
  }
}
