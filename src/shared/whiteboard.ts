// Whiteboard: reine Rechnungen für Leinwand, Werkzeuge und Vorschau – ohne Electron und ohne DOM, damit testbar.
// Ein Whiteboard ist ein Design im Modus „whiteboard“: keine Boards, nur Notizen, Texte, Formen, Bereiche und Verbinder.
import type { DesignNote, NoteColor } from './api/hub'

/** Hintergrund, Rand und Schrift je Farbe – hell; in dunkel mischt die Leinwand mit dem Hintergrund (noteColorCss). */
/** label: English, shown with t(label). */
export const NOTE_PALETTE: Record<NoteColor, { bg: string; border: string; label: string }> = {
  yellow: { bg: '#fff1a8', border: '#e8c84a', label: 'Yellow' },
  orange: { bg: '#ffd8a8', border: '#f0a04b', label: 'Orange' },
  green: { bg: '#c9efc4', border: '#6cc062', label: 'Green' },
  blue: { bg: '#cfe3ff', border: '#6fa2ef', label: 'Blue' },
  purple: { bg: '#e2d6ff', border: '#9d84e8', label: 'Purple' },
  pink: { bg: '#ffd3e6', border: '#ec7fae', label: 'Pink' },
  gray: { bg: '#e6e6ea', border: '#a8a8b3', label: 'Gray' }
}

export const NOTE_DEFAULT = { width: 240, height: 140 } as const
export const FRAME_DEFAULT = { width: 640, height: 420 } as const
/** Abstand zwischen Elementen bei automatischer Anordnung und Innenabstand eines Bereichs (Platz für die Überschrift oben) */
export const LAYOUT_GAP = 40
export const FRAME_PAD = { x: 32, top: 64, bottom: 32 } as const

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Rahmen eines Elements auf der Leinwand; Verbinder haben keinen. */
export function noteRect(n: DesignNote): Rect | null {
  if (n.kind === 'connector') return null
  const h = n.height ?? (n.kind === 'heading' ? 60 : n.kind === 'frame' ? FRAME_DEFAULT.height : n.kind === 'note' ? NOTE_DEFAULT.height : n.width)
  return { x: n.x, y: n.y, w: n.width, h }
}

const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })

/** Punkt, an dem die Linie vom Mittelpunkt in Richtung (dx, dy) den Rand des Rechtecks verlässt. */
function edgePoint(r: Rect, dx: number, dy: number): { x: number; y: number } {
  const c = center(r)
  if (dx === 0 && dy === 0) return c
  const sx = dx === 0 ? Infinity : r.w / 2 / Math.abs(dx)
  const sy = dy === 0 ? Infinity : r.h / 2 / Math.abs(dy)
  const s = Math.min(sx, sy)
  return { x: c.x + dx * s, y: c.y + dy * s }
}

/** Linie eines Verbinders: von Rand zu Rand der beiden Elemente, mit Mitte für die Beschriftung. */
export function connectorLine(from: Rect, to: Rect): { x1: number; y1: number; x2: number; y2: number; mx: number; my: number } {
  const a = center(from)
  const b = center(to)
  const p = edgePoint(from, b.x - a.x, b.y - a.y)
  const q = edgePoint(to, a.x - b.x, a.y - b.y)
  return { x1: p.x, y1: p.y, x2: q.x, y2: q.y, mx: (p.x + q.x) / 2, my: (p.y + q.y) / 2 }
}

/** Elemente, die ganz in einem Bereich liegen (wandern beim Verschieben des Bereichs mit). */
export function insideFrame(frame: DesignNote, notes: DesignNote[]): string[] {
  const f = noteRect(frame)
  if (!f) return []
  return notes
    .filter((n) => n.id !== frame.id && n.kind !== 'connector' && n.group === frame.group)
    .filter((n) => {
      const r = noteRect(n)!
      return r.x >= f.x && r.y >= f.y && r.x + r.w <= f.x + f.w && r.y + r.h <= f.y + f.h
    })
    .map((n) => n.id)
}

/**
 * Fläche, die ein Element auf der Leinwand höchstens einnimmt: Notizzettel und Texte ohne feste Höhe wachsen mit
 * ihrem Text, deshalb hier großzügig nach Textlänge geschätzt (lieber zu viel zeichnen als abgeschnitten).
 */
export function drawBounds(n: DesignNote, r: Rect | null = noteRect(n)): Rect | null {
  if (!r || n.height !== undefined || (n.kind !== 'note' && n.kind !== 'heading')) return r
  const charW = n.kind === 'heading' ? 24 : 10
  const lineH = n.kind === 'heading' ? 50 : 26
  const perLine = Math.max(4, Math.floor((r.w - (n.kind === 'note' ? 32 : 0)) / charW))
  const lines = n.text.split('\n').reduce((s, l) => s + Math.max(1, Math.ceil(l.length / perLine)), 0)
  return { ...r, h: Math.max(r.h, (n.kind === 'note' ? 40 : 0) + lines * lineH) }
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y

/**
 * Welche Elemente die Leinwand zeichnen muss: alles, was den sichtbaren Ausschnitt (plus Rand, Anteil der
 * Ausschnittsgröße je Seite) berührt, dazu immer die in keep genannten (Auswahl, gezogene, bearbeitete). Verbinder
 * erscheinen, wenn die Hülle ihrer beiden Enden den Ausschnitt berührt oder ein Ende in keep steht.
 * rectOf liefert den aktuellen Rahmen (z. B. mit laufendem Ziehen); Standard ist noteRect.
 */
export function cullNotes(
  notes: DesignNote[],
  view: Rect,
  opts: { margin?: number; keep?: ReadonlySet<string>; rectOf?: (n: DesignNote) => Rect | null } = {}
): Set<string> {
  const m = opts.margin ?? 0.5
  const area: Rect = { x: view.x - view.w * m, y: view.y - view.h * m, w: view.w * (1 + 2 * m), h: view.h * (1 + 2 * m) }
  const keep = opts.keep ?? new Set<string>()
  const rectOf = opts.rectOf ?? noteRect
  const out = new Set<string>()
  const rects = new Map<string, Rect>()
  for (const n of notes) {
    if (n.kind === 'connector') continue
    const r = drawBounds(n, rectOf(n))
    if (!r) continue
    rects.set(n.id, r)
    if (keep.has(n.id) || overlaps(r, area)) out.add(n.id)
  }
  for (const n of notes) {
    if (n.kind !== 'connector' || !n.from || !n.to) continue
    const a = rects.get(n.from)
    const b = rects.get(n.to)
    if (!a || !b) continue
    if (keep.has(n.id) || keep.has(n.from) || keep.has(n.to)) {
      out.add(n.id)
      continue
    }
    const x = Math.min(a.x, b.x)
    const y = Math.min(a.y, b.y)
    const hull = { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
    if (overlaps(hull, area)) out.add(n.id)
  }
  return out
}

export type WhiteboardLayout = 'grid' | 'columns' | 'row' | 'tree'

/**
 * Lage für Elemente ohne Koordinaten: Raster, Spalten (je Bereich bzw. Gruppe eine Spalte), Reihe oder Baum
 * (Wurzeln oben, Kinder über Verbinder darunter). Gibt die Positionen der übergebenen Elemente zurück.
 */
export function layoutItems(
  items: { id: string; w: number; h: number }[],
  kind: WhiteboardLayout,
  origin: { x: number; y: number },
  edges: { from: string; to: string }[] = [],
  columns?: number
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  if (!items.length) return out
  if (kind === 'row') {
    let x = origin.x
    for (const it of items) {
      out.set(it.id, { x, y: origin.y })
      x += it.w + LAYOUT_GAP
    }
    return out
  }
  if (kind === 'columns') {
    // Spalten = übergebene Reihenfolge, je Spalte untereinander; columns gibt die Zahl der Spalten vor
    const n = Math.max(1, columns ?? Math.ceil(Math.sqrt(items.length)))
    const per = Math.ceil(items.length / n)
    let x = origin.x
    for (let c = 0; c < n; c++) {
      const col = items.slice(c * per, (c + 1) * per)
      let y = origin.y
      for (const it of col) {
        out.set(it.id, { x, y })
        y += it.h + LAYOUT_GAP
      }
      x += Math.max(0, ...col.map((i) => i.w)) + LAYOUT_GAP
    }
    return out
  }
  if (kind === 'tree') {
    const ids = new Set(items.map((i) => i.id))
    const kids = new Map<string, string[]>()
    const hasParent = new Set<string>()
    for (const e of edges) {
      if (!ids.has(e.from) || !ids.has(e.to) || hasParent.has(e.to) || e.from === e.to) continue
      kids.set(e.from, [...(kids.get(e.from) ?? []), e.to])
      hasParent.add(e.to)
    }
    const byId = new Map(items.map((i) => [i.id, i]))
    const roots = items.filter((i) => !hasParent.has(i.id))
    const levelH: number[] = []
    const depthOf = new Map<string, number>()
    const walkDepth = (id: string, d: number, seen: Set<string>) => {
      if (seen.has(id)) return
      seen.add(id)
      depthOf.set(id, d)
      levelH[d] = Math.max(levelH[d] ?? 0, byId.get(id)!.h)
      for (const k of kids.get(id) ?? []) walkDepth(k, d + 1, seen)
    }
    const seen = new Set<string>()
    for (const r of roots) walkDepth(r.id, 0, seen)
    // Zyklen ohne Wurzel: übrige als eigene Wurzeln
    for (const i of items) if (!seen.has(i.id)) walkDepth(i.id, 0, seen)
    const levelY: number[] = []
    let y = origin.y
    for (let d = 0; d < levelH.length; d++) {
      levelY[d] = y
      y += (levelH[d] ?? 0) + LAYOUT_GAP * 2
    }
    // Breite eines Teilbaums = Summe der Kinder, mindestens die eigene
    const widthOf = new Map<string, number>()
    const subW = (id: string, guard: Set<string>): number => {
      if (guard.has(id)) return byId.get(id)!.w
      guard.add(id)
      const ks = (kids.get(id) ?? []).filter((k) => depthOf.get(k) === (depthOf.get(id) ?? 0) + 1)
      const sum = ks.reduce((s, k) => s + subW(k, guard), 0) + Math.max(0, ks.length - 1) * LAYOUT_GAP
      const w = Math.max(byId.get(id)!.w, sum)
      widthOf.set(id, w)
      return w
    }
    const place = (id: string, left: number, guard: Set<string>) => {
      if (guard.has(id)) return
      guard.add(id)
      const it = byId.get(id)!
      const w = widthOf.get(id) ?? it.w
      out.set(id, { x: Math.round(left + (w - it.w) / 2), y: levelY[depthOf.get(id) ?? 0] })
      let x = left
      for (const k of (kids.get(id) ?? []).filter((k) => depthOf.get(k) === (depthOf.get(id) ?? 0) + 1)) {
        place(k, x, guard)
        x += (widthOf.get(k) ?? byId.get(k)!.w) + LAYOUT_GAP
      }
    }
    let left = origin.x
    const placed = new Set<string>()
    for (const i of items) {
      if (depthOf.get(i.id) !== 0 || placed.has(i.id)) continue
      subW(i.id, new Set())
      place(i.id, left, placed)
      left += (widthOf.get(i.id) ?? i.w) + LAYOUT_GAP * 2
    }
    return out
  }
  // Raster: etwa quadratisch, Zeilenhöhe = höchstes Element der Zeile
  const n = Math.max(1, columns ?? Math.ceil(Math.sqrt(items.length)))
  const colW = Math.max(...items.map((i) => i.w))
  let y = origin.y
  for (let r = 0; r * n < items.length; r++) {
    const row = items.slice(r * n, (r + 1) * n)
    row.forEach((it, c) => out.set(it.id, { x: origin.x + c * (colW + LAYOUT_GAP), y }))
    y += Math.max(...row.map((i) => i.h)) + LAYOUT_GAP
  }
  return out
}

/** Treffer der Suche (⌘F) über Texte von Notizen, Überschriften, Bereichen und Beschriftungen – in Leinwand-Reihenfolge. */
export function searchNotes(notes: DesignNote[], query: string): string[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  return notes.filter((n) => n.text.toLowerCase().includes(q)).map((n) => n.id)
}

/** Umgebendes Rechteck aller Elemente (für Vorschau und „Einpassen“). */
export function boundsOf(notes: DesignNote[]): Rect | null {
  const rs = notes.map(noteRect).filter((r): r is Rect => !!r)
  if (!rs.length) return null
  const x = Math.min(...rs.map((r) => r.x))
  const y = Math.min(...rs.map((r) => r.y))
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Statische Ansicht eines Whiteboards (index.html des Designs, Vorschaubild, Export): ein SVG ohne Skripte.
 * Formen und Zeichnungen erscheinen vereinfacht als Rahmen bzw. Linienzug.
 */
export function whiteboardHtml(title: string, notes: DesignNote[]): string {
  const b = boundsOf(notes) ?? { x: 0, y: 0, w: 800, h: 500 }
  const pad = 40
  const vb = `${b.x - pad} ${b.y - pad} ${b.w + pad * 2} ${b.h + pad * 2}`
  const rects = new Map(notes.map((n) => [n.id, noteRect(n)]))
  const parts: string[] = []
  const order = (n: DesignNote) => (n.kind === 'frame' ? 0 : n.kind === 'connector' ? 2 : 1)
  for (const n of [...notes].sort((a, c) => order(a) - order(c))) {
    const r = rects.get(n.id)
    const col = NOTE_PALETTE[n.color ?? 'yellow']
    if (n.kind === 'frame' && r) {
      parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="16" fill="${n.color ? col.bg : '#f4f4f6'}" fill-opacity="0.55" stroke="${n.color ? col.border : '#c8c8d0'}" stroke-width="2"/>`)
      parts.push(`<text x="${r.x + 24}" y="${r.y + 40}" font-size="24" font-weight="600" fill="#26262b">${esc(n.text)}</text>`)
    } else if (n.kind === 'note' && r) {
      parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="8" fill="${col.bg}" stroke="${col.border}"/>`)
      parts.push(`<foreignObject x="${r.x + 14}" y="${r.y + 12}" width="${r.w - 28}" height="${r.h - 24}"><div xmlns="http://www.w3.org/1999/xhtml" style="font:17px/1.35 -apple-system,system-ui,sans-serif;color:#1d1d21;white-space:pre-wrap;overflow:hidden;height:100%">${esc(n.text)}</div></foreignObject>`)
    } else if (n.kind === 'heading' && r) {
      parts.push(`<text x="${r.x}" y="${r.y + 40}" font-size="40" font-weight="600" fill="#1d1d21">${esc(n.text)}</text>`)
    } else if (n.kind === 'shape' && r) {
      const stroke = n.stroke ?? '#3f3f46'
      const fill = n.fill ?? 'none'
      if (n.shape === 'ellipse') parts.push(`<ellipse cx="${r.x + r.w / 2}" cy="${r.y + r.h / 2}" rx="${r.w / 2}" ry="${r.h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`)
      else if (n.shape !== 'arrow') parts.push(`<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="2"/>`)
      if (n.text) parts.push(`<text x="${r.x + r.w / 2}" y="${r.y + r.h / 2 + 6}" text-anchor="middle" font-size="18" fill="#1d1d21">${esc(n.text)}</text>`)
    } else if (n.kind === 'drawing' && n.points?.length) {
      const pts = []
      for (let i = 0; i + 1 < n.points.length; i += 2) pts.push(`${n.x + n.points[i]},${n.y + n.points[i + 1]}`)
      parts.push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${n.stroke ?? '#3f3f46'}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`)
    } else if (n.kind === 'connector' && n.from && n.to) {
      const a = rects.get(n.from)
      const c = rects.get(n.to)
      if (!a || !c) continue
      const l = connectorLine(a, c)
      parts.push(`<line x1="${l.x1}" y1="${l.y1}" x2="${l.x2}" y2="${l.y2}" stroke="#6b6b75" stroke-width="2.5" marker-end="url(#ah)"/>`)
      if (n.text) parts.push(`<text x="${l.mx}" y="${l.my - 8}" text-anchor="middle" font-size="15" fill="#4a4a52" paint-order="stroke" stroke="#ffffff" stroke-width="5">${esc(n.text)}</text>`)
    }
  }
  return `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>html,body{margin:0;height:100%;background:#fafafa}svg{display:block;width:100%;height:100%;font-family:-apple-system,system-ui,sans-serif}</style></head>
<body><svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" preserveAspectRatio="xMidYMid meet"><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#6b6b75"/></marker></defs>${parts.join('')}</svg></body></html>
`
}

// ---------- Kommentar-Pins an Elementen ----------
// Ein Pin auf einem Element merkt sich im (signierten) Feld anchor die Element-ID und die Stelle relativ zum Rahmen des
// Elements: `<id>@<rx>,<ry>` mit rx/ry in Zehntausendsteln der Breite/Höhe (0 = links/oben, 10000 = rechts/unten).
// x/y des Pins bleiben die Stelle beim Setzen (absolut) – für ältere Geräte, die Harness und als Rückfall, wenn das
// Element fehlt. Angezeigt wird der Pin an „aktuelle Lage des Elements + Versatz“, skaliert mit seiner Größe; das
// Verschieben eines Elements ändert den Kommentar also nicht. Anker ohne `@…` (ältere Pins) bleiben absolut.

/** Teile eines Element-Ankers; rx/ry fehlen bei älteren Pins (nur ID) */
export interface PinAnchor {
  id: string
  rx: number | null
  ry: number | null
}

const PIN_ANCHOR_RE = /^([A-Za-z0-9_-]{1,64})(?:@(-?\d{1,5}),(-?\d{1,5}))?$/
/** Spielraum außerhalb des Rahmens (Text-Notizen können höher sein als ihr gespeicherter Rahmen) */
const REL_MIN = -10000
const REL_MAX = 20000

export function parsePinAnchor(anchor: string | null | undefined): PinAnchor | null {
  const m = typeof anchor === 'string' ? PIN_ANCHOR_RE.exec(anchor) : null
  if (!m) return null
  if (m[2] === undefined) return { id: m[1], rx: null, ry: null }
  const rx = Number(m[2])
  const ry = Number(m[3])
  if (rx < REL_MIN || rx > REL_MAX || ry < REL_MIN || ry > REL_MAX) return { id: m[1], rx: null, ry: null }
  return { id: m[1], rx, ry }
}

/** Nur die Element-ID eines Ankers (für Texte an die Harness); sonst der Anker unverändert */
export const pinAnchorId = (anchor: string | null | undefined): string | null => parsePinAnchor(anchor)?.id ?? anchor ?? null

/** Anker für einen Pin an Stelle (x, y) auf einem Element; ohne Rahmen (Verbinder) nur die ID */
export function pinAnchorFor(n: DesignNote, x: number, y: number): string {
  const r = noteRect(n)
  if (!r || !(r.w > 0) || !(r.h > 0)) return n.id
  const rel = (v: number, o: number, size: number) => Math.round(Math.max(REL_MIN, Math.min(REL_MAX, ((v - o) / size) * 10000)))
  return `${n.id}@${rel(x, r.x, r.w)},${rel(y, r.y, r.h)}`
}

/**
 * Wo ein Whiteboard-Pin steht: attached = am Element (wandert mit), detached = Element fehlt (letzte bekannte Stelle,
 * gedämpft anzeigen), free = auf der leeren Fläche oder älterer Pin ohne Versatz (absolut).
 */
export function whiteboardPinPosition(
  pin: { x: number; y: number; anchor?: string | null },
  /** Aktueller Rahmen eines Elements; undefined = gibt es nicht (mehr), null = ohne Rahmen (Verbinder) */
  rectOf: (id: string) => Rect | null | undefined
): { x: number; y: number; state: 'attached' | 'detached' | 'free' } {
  const a = parsePinAnchor(pin.anchor)
  if (!a) return { x: pin.x, y: pin.y, state: 'free' }
  const r = rectOf(a.id)
  if (r === undefined) return { x: pin.x, y: pin.y, state: 'detached' }
  if (!r || a.rx === null || a.ry === null) return { x: pin.x, y: pin.y, state: 'free' }
  return { x: r.x + (a.rx / 10000) * r.w, y: r.y + (a.ry / 10000) * r.h, state: 'attached' }
}

/** Rahmen-Suche für whiteboardPinPosition aus einer Liste von Elementen */
export function noteRectLookup(notes: DesignNote[]): (id: string) => Rect | null | undefined {
  const byId = new Map(notes.map((n) => [n.id, n]))
  return (id) => {
    const n = byId.get(id)
    return n ? noteRect(n) : undefined
  }
}
