// Auswahl im Board über ein Neuladen hinweg (z. B. nach dem Zusammenführen mit einer gleichzeitigen Änderung).
// Grundlage ist die Ebenen-Liste aus dem Board (Vorordnung mit Tiefe). Gemerkt wird je gewähltem Element die Kennung
// (data-ls-id), der Pfad dorthin (Position unter Geschwistern samt Tag) und Tag/Text. Gespeicherte Kennungen sind stabil;
// erst im Editor vergebene (auto, noch nicht gespeichert oder von einem Skript erzeugt) werden beim Neuladen der Reihe
// nach neu vergeben und können dann ein anderes Element meinen – für sie zählen nur Pfad und Text.

export interface BoardNode {
  id: string
  tag: string
  depth: number
  /** Sichtbarer Text (nur Blätter) */
  text?: string
  /** Kennung erst im Editor vergeben (nicht aus dem gespeicherten Quelltext) */
  auto?: boolean
}

/** Ein Schritt im Pfad: n-tes Kind (in der Ebenen-Liste) mit diesem Tag */
export interface PathStep {
  index: number
  tag: string
}

export interface SavedTarget {
  id: string
  /** Kennung stammt aus dem gespeicherten Quelltext */
  stable: boolean
  path: PathStep[]
  tag: string
  depth: number
  text: string
}

/** Gemerkte Auswahl: erstes Element ist das Hauptelement, weitere stammen aus der Mehrfachauswahl */
export interface SavedSelection {
  targets: SavedTarget[]
  /** Stabile Kennungen vor dem Neuladen: ein Element, das es schon gab, ist nie der Ersatz für ein verschwundenes */
  known: string[]
}

/** Pfad (Position unter Geschwistern samt Tag) zu einem Element der Ebenen-Liste; null = nicht in der Liste */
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

/** Element zu einem Pfad; nur, wenn an jeder Stelle auch das Tag passt */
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
    // Kinder: die folgenden Einträge mit größerer Tiefe
    start = hit + 1
    end = start
    while (end < tree.length && tree[end].depth > depth) end++
  }
  return null
}

/** Auswahl vor dem Neuladen merken; 'body' (die Seite) wird nur über die Kennung gemerkt */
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
 * Gemerkte Auswahl im neuen Stand wiederfinden: stabile Kennung, sonst Pfad, sonst eindeutig gleicher Text (gleiches
 * Tag, gleiche Tiefe). Was es nicht mehr gibt, fällt weg; die Reihenfolge (Hauptelement zuerst) bleibt.
 */
export function resolveSelection(tree: BoardNode[], saved: SavedSelection | null): string[] {
  if (!saved) return []
  const known = new Set(saved.known)
  // Ersatz nur aus Elementen, die vorher keine stabile Kennung hatten (gelöscht → kein Geschwister rückt nach)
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
