// Lists by "last activity": threads that work at the same time keep their order among themselves instead of swapping
// places with every message (as on the desktop, same rule in sidebarOrder.ts).
import { useState } from 'react'
import { keepHeldOrder } from './sidebarOrder'

export { keepHeldOrder }

export function useStableOrder<T>(items: T[], keyOf: (x: T) => string, isRunning: (x: T) => boolean): T[] {
  const [shown, setShown] = useState<string[]>([])
  const keys = keepHeldOrder(items.map(keyOf), shown, new Set(items.filter(isRunning).map(keyOf)))
  // Remember what is on the screen (adjustment during render; the second pass gives the same order)
  if (keys.join('\n') !== shown.join('\n')) setShown(keys)
  const byKey = new Map(items.map((x) => [keyOf(x), x]))
  return keys.flatMap((k) => byKey.get(k) ?? [])
}
