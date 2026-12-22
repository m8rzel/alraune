// Order of the kinds in the "Create something new" menu (plus next to "Your library"): like the tile row, "Create your
// own" at the end after a divider. Without JSX so the tests can check it directly.

export type KindSlot<T> = { kind: 'separator' } | { kind: 'tile'; tile: T }

export function createKindSlots<T extends { id: string }>(tiles: readonly T[]): KindSlot<T>[] {
  const main = tiles.filter((t) => t.id !== 'custom').map((tile) => ({ kind: 'tile' as const, tile }))
  const custom = tiles.filter((t) => t.id === 'custom').map((tile) => ({ kind: 'tile' as const, tile }))
  return custom.length ? [...main, { kind: 'separator' }, ...custom] : main
}
