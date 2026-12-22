// Fingers on the simulator → input for the Mac. Pure logic (no React Native), tested in the desktop's test suite.
import type { SimInput, SimOrientation } from '../api/contract'

/** The picture stays in portrait axes; the view turns the whole device instead. */
export const ANGLE: Record<SimOrientation, number> = { portrait: 0, 'landscape-left': 90, 'portrait-upside-down': 180, 'landscape-right': -90 }
const TURN: SimOrientation[] = ['portrait', 'landscape-left', 'portrait-upside-down', 'landscape-right']
export const turned = (o: SimOrientation): SimOrientation => TURN[(TURN.indexOf(o) + 1) % 4]
export const isLandscape = (o: SimOrientation): boolean => o === 'landscape-left' || o === 'landscape-right'

type Point = { x: number; y: number }
type Edge = 'left' | 'top' | 'right' | 'bottom'
/** Wider than on the Mac, because a finger is less precise than a pointer */
export function edgeAt(p: Point, screen: { width: number; height: number }): Edge | undefined {
  if (p.y > screen.height - 18) return 'bottom'
  if (p.y < 12) return 'top'
  if (p.x < 12) return 'left'
  if (p.x > screen.width - 12) return 'right'
  return undefined
}

const MAX_BATCH = 40
/** The Mac lifts a finger it has not heard of for 2 s: a held finger is repeated. */
export const HOLD_MS = 700

/**
 * One request at a time, so the order is kept; movements that wait are merged into the latest one. After an error the rest of
 * the gesture is dropped and never repeated (it could arrive twice); the Mac then lifts the finger itself.
 */
export class InputQueue {
  private waiting: SimInput[] = []
  private busy = false

  constructor(
    private send: (batch: SimInput[]) => Promise<unknown>,
    private onError: (err: unknown) => void
  ) {}

  push(i: SimInput): void {
    const last = this.waiting[this.waiting.length - 1]
    if (last && last.type === i.type && (i.type === 'move' || i.type === 'move2')) this.waiting[this.waiting.length - 1] = i
    else this.waiting.push(i)
    if (!this.busy) void this.run()
  }

  private async run(): Promise<void> {
    this.busy = true
    try {
      while (this.waiting.length) await this.send(this.waiting.splice(0, MAX_BATCH))
    } catch (err) {
      this.waiting = []
      this.onError(err)
    } finally {
      this.busy = false
    }
  }
}

/** Turns the touches of one gesture into input: one finger, or two for a pinch. Points are device points. */
export class Fingers {
  private one: (Point & { edge?: Edge }) | null = null
  private two: { x1: number; y1: number; x2: number; y2: number } | null = null
  /** After a pinch the remaining finger does nothing until all are lifted */
  private done = false

  constructor(
    private screen: { width: number; height: number },
    private push: (i: SimInput) => void
  ) {}

  update(points: Point[]): void {
    if (this.done) return
    const [a, b] = points
    if (b) {
      if (this.one) this.liftOne()
      const p = { x1: a.x, y1: a.y, x2: b.x, y2: b.y }
      this.push({ type: this.two ? 'move2' : 'down2', ...p })
      this.two = p
    } else if (this.two) this.end(true)
    else if (a) {
      const edge = this.one ? this.one.edge : edgeAt(a, this.screen)
      this.push({ type: this.one ? 'move' : 'down', x: a.x, y: a.y, ...(edge ? { edge } : {}) })
      this.one = { x: a.x, y: a.y, edge }
    }
  }

  /** Finger is held still */
  hold(): void {
    if (this.two) this.push({ type: 'move2', ...this.two })
    else if (this.one) this.push({ type: 'move', x: this.one.x, y: this.one.y, ...(this.one.edge ? { edge: this.one.edge } : {}) })
  }

  end(stillTouching = false): void {
    if (this.two) this.push({ type: 'up2', ...this.two })
    this.two = null
    if (this.one) this.liftOne()
    this.done = stillTouching
  }

  private liftOne(): void {
    const o = this.one
    this.one = null
    if (o) this.push({ type: 'up', x: o.x, y: o.y, ...(o.edge ? { edge: o.edge } : {}) })
  }
}
