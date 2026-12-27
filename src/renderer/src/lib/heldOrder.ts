/** Entries in `held` keep the order they had in `shown` among themselves; everything else stays where `wanted` puts it. */
export function keepHeldOrder(wanted: string[], shown: string[], held: ReadonlySet<string>): string[] {
  const present = new Set(wanted)
  const queue = shown.filter((k) => held.has(k) && present.has(k))
  const fixed = new Set(queue)
  let i = 0
  return wanted.map((k) => (fixed.has(k) ? queue[i++] : k))
}
