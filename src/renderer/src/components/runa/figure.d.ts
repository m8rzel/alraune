export type FigureMood = 'idle' | 'beat' | 'sleep' | 'work' | 'think' | 'challenge' | 'need' | 'happy'
export type FigureLeaf = 'work' | 'calm' | 'wait' | 'done'
export type FigureAccessory = 'brille' | 'krawatte' | 'barett' | 'headset' | null
export interface Figure {
  start(): Figure
  stop?: () => void
  setMood(m: FigureMood): void
  setAcc(a: FigureAccessory): void
  setLeaves(l: FigureLeaf[]): void
  /** Lifts one leaf (its index); -1 = none. */
  highlight(i: number): void
}
export function create(canvas: HTMLCanvasElement, opts?: { mood?: FigureMood; leaves?: FigureLeaf[]; acc?: FigureAccessory; cy?: number; zoom?: number }): Figure
