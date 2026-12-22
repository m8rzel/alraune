// Selection in the board across a reload (e.g. after merging with a concurrent change).
// Based on the layer list from the board (pre-order with depth). For each selected element we remember the id
// (data-ls-id), the path to it (position among siblings including tag) and tag/text. Saved ids are stable;
// ids assigned only in the editor (auto, not yet saved or created by a script) are reassigned in order on reload
// and may then refer to a different element – for them only path and text count.

export interface BoardNode {
  id: string
  tag: string
  depth: number
  /** Visible text (leaves only) */
  text?: string
  /** Id assigned only in the editor (not from the saved source) */
  auto?: boolean
}

/** One step in the path: n-th child (in the layer list) with this tag */
export interface PathStep {
  index: number
  tag: string
}

export interface SavedTarget {
  id: string
  /** Id comes from the saved source */
  stable: boolean
  path: PathStep[]
  tag: string
  depth: number
  text: string
}

/** Remembered selection: the first element is the main element, further ones come from the multi-selection */
export interface SavedSelection {
  targets: SavedTarget[]
  /** Stable ids before the reload: an element that already existed is never the replacement for one that disappeared */
  known: string[]
}

/** Path (position among siblings including tag) to an element of the layer list; null = not in the list */
export function pathOf(tree: BoardNode[], id: string): PathStep[] | null {
  const stack: PathStep[] = []
  const counts: number[] = []
  for (const n of tree) {
    stack.length = n.depth
    counts.length = n.depth + 1
    counts[n.depth] = (counts[n.depth] ?? -1) + 1
    stack.push({ index: counts[n.depth], tag: n.tag })
    if (n.id === id) return stack.slice()
  }
  return null
}

/** Element for a path; only if the tag also matches at every step */
export function nodeAt(tree: BoardNode[], path: PathStep[]): BoardNode | null {
  if (!path.length) return null
  let start = 0
  let end = tree.length
  for (let depth = 0; depth < path.length; depth++) {
    const step = path[depth]
    let seen = -1
    let hit = -1
    for (let i = start; i < end; i++) {
      if (tree[i].depth < depth) break
      if (tree[i].depth !== depth) continue
      seen++
      if (seen === step.index) {
        hit = i
        break
      }
    }
    if (hit < 0 || tree[hit].tag !== step.tag) return null
    if (depth === path.length - 1) return tree[hit]
    // Children: the following entries with greater depth
    start = hit + 1
    end = start
    while (end < tree.length && tree[end].depth > depth) end++
  }
  return null
}

/** Remember the selection before the reload; 'body' (the page) is only remembered via its id */
export function captureSelection(tree: BoardNode[], selected: string | null, multi: string[]): SavedSelection | null {
  const ids = multi.length > 1 ? multi : selected ? [selected] : []
  const targets: SavedTarget[] = []
  for (const id of ids) {
    if (targets.some((t) => t.id === id)) continue
    const n = tree.find((x) => x.id === id)
    targets.push({ id, stable: id === 'body' || (!!n && !n.auto), path: pathOf(tree, id) ?? [], tag: n?.tag ?? '', depth: n?.depth ?? -1, text: n?.text ?? '' })
  }
  return targets.length ? { targets, known: tree.filter((n) => !n.auto).map((n) => n.id) } : null
}

/**
 * Find the remembered selection again in the new state: stable id, otherwise path, otherwise uniquely identical text (same
 * tag, same depth). Whatever no longer exists is dropped; the order (main element first) stays.
 */
export function resolveSelection(tree: BoardNode[], saved: SavedSelection | null): string[] {
  if (!saved) return []
  const known = new Set(saved.known)
  // Replacement only from elements that had no stable id before (deleted → no sibling moves up)
  const free = (n: BoardNode | null | undefined): n is BoardNode => !!n && !known.has(n.id)
  const out: string[] = []
  for (const t of saved.targets) {
    let id: string | null = null
    if (t.id === 'body') id = 'body'
    else if (t.stable && tree.some((n) => !n.auto && n.id === t.id)) id = t.id
    else {
      const at = nodeAt(tree, t.path)
      if (free(at) && (!t.text || at.text === t.text)) id = at.id
      else if (t.text) {
        const same = tree.filter((n) => free(n) && n.tag === t.tag && n.depth === t.depth && n.text === t.text)
        if (same.length === 1) id = same[0].id
      }
    }
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}
