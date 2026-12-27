// Lists by "last activity": threads that work at the same time keep their order among themselves instead of swapping
// places with every message (as on the desktop, renderer/src/lib/heldOrder.ts).
import { useState } from 'react'

/** Entries in `held` keep the order they had in `shown` among themselves; everything else stays where `wanted` puts it. */
export function keepHeldOrder(wanted: string[], shown: string[], held: ReadonlySet<string>): string[] {
  const present = new Set(wanted)
  const queue = shown.filter((k) => held.has(k) && present.has(k))
  const fixed = new Set(queue)
  let i = 0
  return wanted.map((k) => (fixed.has(k) ? queue[i++] : k))
}

export function useStableOrder<T>(items: T[], keyOf: (x: T) => string, isRunning: (x: T) => boolean): T[] {
  const [shown, setShown] = useState<string[]>([])
  const keys = keepHeldOrder(items.map(keyOf), shown, new Set(items.filter(isRunning).map(keyOf)))
  // Remember what is on the screen (adjustment during render; the second pass gives the same order)
  if (keys.join('\n') !== shown.join('\n')) setShown(keys)
  const byKey = new Map(items.map((x) => [keyOf(x), x]))
  return keys.flatMap((k) => byKey.get(k) ?? [])
}
