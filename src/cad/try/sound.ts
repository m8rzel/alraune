// Sounds made on the spot: knocks sound deeper the heavier the thing is, a part that is pushed on clicks.
export class Sound {
  on = true
  private ctx: AudioContext | null = null
  private last = 0

  /** Browsers allow sound only after a click or tap */
  wake(): void {
    try {
      this.ctx ??= new AudioContext()
      if (this.ctx.state === 'suspended') void this.ctx.resume()
    } catch {
      /* no sound on this device */
    }
  }

  knock(speed: number, mass: number): void {
    const c = this.ctx
    if (!c || !this.on || c.currentTime - this.last < 0.07) return
    this.last = c.currentTime
    const loud = Math.min(0.5, (speed / 2500) * (0.25 + Math.min(1, mass)))
    const f = Math.max(75, 420 * Math.pow(Math.max(0.01, mass), -0.32) * 0.45)
    this.tone(f, 0.14, loud, 0)
    this.noise(f * 5, 0.05, loud * 0.7, 0)
  }

  click(): void {
    if (!this.ctx || !this.on) return
    this.noise(2600, 0.018, 0.4, 0)
    this.noise(1700, 0.03, 0.5, 0.045)
    this.tone(260, 0.05, 0.16, 0.045)
  }

  private out(loud: number, length: number, wait: number): { gain: GainNode; at: number } {
    const c = this.ctx!
    const gain = c.createGain()
    const at = c.currentTime + wait
    gain.gain.setValueAtTime(Math.max(0.0002, loud), at)
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length)
    gain.connect(c.destination)
    return { gain, at }
  }
  private tone(f: number, length: number, loud: number, wait: number): void {
    const { gain, at } = this.out(loud, length, wait)
    const o = this.ctx!.createOscillator()
    o.frequency.setValueAtTime(f * 1.25, at)
    o.frequency.exponentialRampToValueAtTime(f, at + length)
    o.connect(gain)
    o.start(at)
    o.stop(at + length)
  }
  private noise(f: number, length: number, loud: number, wait: number): void {
    const c = this.ctx!
    const { gain, at } = this.out(loud, length, wait)
    const b = c.createBuffer(1, Math.ceil(c.sampleRate * length), c.sampleRate)
    const d = b.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
    const s = c.createBufferSource()
    s.buffer = b
    const filter = c.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = f
    filter.Q.value = 0.8
    s.connect(filter).connect(gain)
    s.start(at)
  }
}
