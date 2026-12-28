/** Position of a row in a vertical list. */
export interface RowBox {
  top: number
  height: number
}

/** Where the row `from` lands when it is dragged by `dy`: it passes a neighbor as soon as its edge crosses that neighbor's middle. */
export function dropIndex(rows: RowBox[], from: number, dy: number): number {
  const top = rows[from].top + dy
  const bottom = top + rows[from].height
  const mid = (r: RowBox) => r.top + r.height / 2
  let to = from
  while (to < rows.length - 1 && bottom > mid(rows[to + 1])) to++
  while (to > 0 && to <= from && top < mid(rows[to - 1])) to--
  return to
}

/** The list with the entry at `from` moved to `to`. */
export function moveEntry<T>(list: T[], from: number, to: number): T[] {
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
