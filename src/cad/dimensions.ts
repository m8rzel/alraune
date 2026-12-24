// What gets a dimension in a drawing and where its number stands. Plain numbers without the kernel, so that it can be tested alone.
type Pt = [number, number]

/** A place in a chain of dimensions; near: where its extension line starts, across the chain */
export interface Mark {
  at: number
  near: number
}

/** So many steps in one direction are a pattern and no longer steps */
const CROWD = 14

/** Straight edges along the other axis, the longest first: these are steps, walls and grooves. k: axis of the chain */
export function stepsOf(lines: Pt[][], min: Pt, max: Pt, k: 0 | 1): Mark[] {
  const o = (1 - k) as 0 | 1
  const [size, across] = [max[k] - min[k], max[o] - min[o]]
  const found: (Mark & { long: number })[] = []
  for (const l of lines) {
    // A rim seen from the side is a curve that is drawn as a straight line
    const at = l[0][k]
    if (l.some((p) => Math.abs(p[k] - at) > 1e-3)) continue
    const from = Math.min(...l.map((p) => p[o]))
    const long = Math.max(...l.map((p) => p[o])) - from
    // The rim of a small countersink is not a step
    if (l.length > 2 && long < across * 0.25) continue
    // Too close to an end or to be seen at all
    if (long < 1e-3 || at - min[k] < size * 1e-3 || max[k] - at < size * 1e-3) continue
    const f = found.find((x) => Math.abs(x.at - at) < 0.005)
    if (f) Object.assign(f, { near: Math.min(f.near, from), long: f.long + long })
    else found.push({ at, near: from, long })
  }
  const steps = found.filter((f) => f.long > across * 0.05).sort((a, b) => b.long - a.long)
  // Teeth, ribs and the like: numbers for a random few of them would help nobody
  return steps.length > CROWD ? [] : steps.map(({ at, near }) => ({ at, near }))
}

/** Three or at least five equal holes on a circle: they get a pitch circle instead of coordinates */
export function pitchCircle(centers: { at: Pt; r: number }[]): { at: Pt; r: number } | null {
  const groups = new Map<string, Pt[]>()
  for (const c of centers) groups.set(c.r.toFixed(2), [...(groups.get(c.r.toFixed(2)) ?? []), c.at])
  for (const g of [...groups.values()].sort((a, b) => b.length - a.length)) {
    if (g.length < 3 || g.length === 4) continue
    const at: Pt = [g.reduce((n, p) => n + p[0], 0) / g.length, g.reduce((n, p) => n + p[1], 0) / g.length]
    const r = Math.hypot(g[0][0] - at[0], g[0][1] - at[1])
    if (r > 0.01 && g.every((p) => Math.abs(Math.hypot(p[0] - at[0], p[1] - at[1]) - r) < 0.01)) return { at, r }
  }
  return null
}

export interface Piece {
  from: Mark
  to: Mark
  size: number
  /** So many equal pieces in a row are one dimension: "4× 20 (= 80)" */
  times: number
}

/** The pieces of a chain. open: the last one is left out, it follows from the overall size; of two pieces only the shorter is written. */
export function equalSteps(marks: Mark[], open: boolean): Piece[] {
  const all: Piece[] = marks.slice(1).map((m, i) => ({ from: marks[i], to: m, size: m.at - marks[i].at, times: 1 }))
  if (all.length === 2 && !open) return [all[0].size <= all[1].size ? all[0] : all[1]]
  const list = open && all.length > 1 ? all.slice(0, -1) : all
  const out: Piece[] = []
  for (let i = 0; i < list.length; ) {
    let n = 1
    while (i + n < list.length && Math.abs(list[i + n].size - list[i].size) < 0.005) n++
    if (n >= 3) out.push({ from: list[i].from, to: list[i + n - 1].to, size: list[i].size, times: n })
    else out.push(...list.slice(i, i + n))
    i += n
  }
  return out
}

/** Width of a number in the drawing, mm */
const widthOf = (text: string): number => text.length * 2.15 + 1

/** Every number in the middle of its piece, above the line; where two would touch, below it, otherwise moved aside */
export function placeLabels(pieces: { a: number; b: number; text: string }[]): { at: number; below: boolean; text: string }[] {
  const taken: { from: number; to: number; below: boolean }[] = []
  return [...pieces].sort((x, y) => x.a - y.a).map(({ a, b, text }) => {
    const w = widthOf(text)
    const mid = (a + b) / 2
    const free = (at: number, below: boolean): boolean => !taken.some((t) => t.below === below && at - w / 2 < t.to && at + w / 2 > t.from)
    let best = { at: mid, below: false }
    search: for (let d = 0; d < 40; d += 0.5)
      for (const below of [false, true])
        for (const at of d ? [mid + d, mid - d] : [mid])
          if (free(at, below)) {
            best = { at, below }
            break search
          }
    taken.push({ from: best.at - w / 2, to: best.at + w / 2, below: best.below })
    return { ...best, text }
  })
}
