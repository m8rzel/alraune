// Reihenfolge der Arten im Menü „Etwas Neues erstellen“ (Plus neben „Deine Bibliothek“): wie die Kachelreihe, „Eigenes
// erstellen“ nach einer Trennlinie am Ende. Ohne JSX, damit die Tests sie direkt prüfen können.

export type KindSlot<T> = { kind: 'separator' } | { kind: 'tile'; tile: T }

export function createKindSlots<T extends { id: string }>(tiles: readonly T[]): KindSlot<T>[] {
  const main = tiles.filter((t) => t.id !== 'custom').map((tile) => ({ kind: 'tile' as const, tile }))
  const custom = tiles.filter((t) => t.id === 'custom').map((tile) => ({ kind: 'tile' as const, tile }))
  return custom.length ? [...main, { kind: 'separator' }, ...custom] : main
}
