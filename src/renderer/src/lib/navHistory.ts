// Zurück/Vor der App (Titelleiste, ⌘[ ⌘], Wischgeste): Verlauf der Orte – Ansicht, Projekt, Thread, geöffnetes
// Artefakt bzw. Doc, Einstellungsbereich. Ohne React, damit testbar.

export interface NavPlace {
  view: string
  projectId: string | null
  threadId: string | null
  /** z. B. „artifact:<id>“ oder „doc:<id>“ */
  focus: string | null
  section: string | null
}

export interface NavHistory {
  entries: NavPlace[]
  index: number
}

const MAX = 100

export const emptyHistory = (): NavHistory => ({ entries: [], index: -1 })

export function samePlace(a: NavPlace, b: NavPlace): boolean {
  return a.view === b.view && a.projectId === b.projectId && a.threadId === b.threadId && a.focus === b.focus && a.section === b.section
}

/** Neuer Ort: hinter der aktuellen Stelle abschneiden (wie im Browser), gleiche Orte nicht doppelt. */
export function visit(h: NavHistory, place: NavPlace): NavHistory {
  const cur = h.entries[h.index]
  if (cur && samePlace(cur, place)) return h
  const entries = [...h.entries.slice(0, h.index + 1), place].slice(-MAX)
  return { entries, index: entries.length - 1 }
}

export const canBack = (h: NavHistory): boolean => h.index > 0
export const canForward = (h: NavHistory): boolean => h.index < h.entries.length - 1

/** Schritt zurück (-1) oder vor (+1); null, wenn es dort nichts gibt. */
export function step(h: NavHistory, dir: -1 | 1): { history: NavHistory; place: NavPlace } | null {
  const i = h.index + dir
  if (i < 0 || i >= h.entries.length) return null
  return { history: { ...h, index: i }, place: h.entries[i] }
}

/** Orte, die es nicht mehr gibt (gelöschtes Projekt), überspringen: entfernt sie aus dem Verlauf. */
export function prune(h: NavHistory, keep: (p: NavPlace) => boolean): NavHistory {
  const cur = h.entries[h.index]
  const entries = h.entries.filter(keep)
  const index = cur && keep(cur) ? entries.indexOf(cur) : entries.length - 1
  // aufeinanderfolgende Doppelte zusammenlegen
  const out: NavPlace[] = []
  let idx = index
  entries.forEach((e, i) => {
    if (out.length && samePlace(out[out.length - 1], e)) {
      if (i <= index) idx--
      return
    }
    out.push(e)
  })
  const next = { entries: out, index: Math.max(-1, Math.min(idx, out.length - 1)) }
  // unverändert: dieselbe Referenz (kein zusätzliches Rendern)
  return next.index === h.index && out.length === h.entries.length && out.every((e, i) => e === h.entries[i]) ? h : next
}
