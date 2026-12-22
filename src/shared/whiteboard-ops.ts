// Whiteboard tools of the harness (whiteboard_create, whiteboard_edit, whiteboard_read): create, change,
// remove and arrange elements without the harness having to guess coordinates. Pure, without Electron – testable.
import { DESIGN_BOARD_ID_RE, NOTE_COLORS, type DesignNote, type NoteColor } from './api/hub'
import { FRAME_DEFAULT, FRAME_PAD, LAYOUT_GAP, NOTE_DEFAULT, NOTE_PALETTE, boundsOf, insideFrame, layoutItems, noteRect, type WhiteboardLayout } from './whiteboard'

export type WhiteboardItemKind = 'note' | 'heading' | 'frame' | 'shape' | 'connector'

/** An element as the harness specifies it: position optional (then automatic), frame = ID of the area it goes into. */
export interface WhiteboardItemInput {
  id?: string
  kind: WhiteboardItemKind
  text?: string
  color?: NoteColor
  x?: number
  y?: number
  width?: number
  height?: number
  frame?: string
  from?: string
  to?: string
  shape?: 'rect' | 'ellipse'
}

export interface WhiteboardOps {
  add?: WhiteboardItemInput[]
  /** Partial changes: only the named fields; frame moves the element into another area (null = out of it) */
  update?: (Partial<Omit<WhiteboardItemInput, 'frame'>> & { id: string; frame?: string | null })[]
  remove?: string[]
  /** Layout for new elements without a position (default: grid; grid within an area) */
  layout?: WhiteboardLayout
  columns?: number
  /** Rearrange existing elements: within an area (frame) or the named IDs */
  arrange?: { frame?: string; ids?: string[]; layout: WhiteboardLayout; columns?: number }
}

export class WhiteboardError extends Error {}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)

function freshId(kind: WhiteboardItemKind, text: string, taken: Set<string>): string {
  const prefix = { note: 'n', heading: 'h', frame: 'b', shape: 's', connector: 'v' }[kind]
  const base = `${prefix}-${slug(text) || kind}`.replace(/-+$/, '')
  let id = base
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`
  return id
}

/** Height of a sticky note by text length (the canvas lets it grow in the same way) */
export function estimateNoteHeight(text: string, width: number): number {
  const perLine = Math.max(8, Math.floor((width - 32) / 9.5))
  const lines = text.split('\n').reduce((s, l) => s + Math.max(1, Math.ceil(l.length / perLine)), 0)
  return Math.max(NOTE_DEFAULT.height, Math.min(1200, 32 + lines * 24))
}

function sizeOf(it: WhiteboardItemInput): { w: number; h: number } {
  const text = it.text ?? ''
  switch (it.kind) {
    case 'frame':
      return { w: it.width ?? FRAME_DEFAULT.width, h: it.height ?? FRAME_DEFAULT.height }
    case 'heading':
      return { w: it.width ?? Math.max(200, Math.min(1200, text.length * 22)), h: it.height ?? 60 }
    case 'shape':
      return { w: it.width ?? 200, h: it.height ?? 120 }
    default: {
      const w = it.width ?? NOTE_DEFAULT.width
      return { w, h: it.height ?? estimateNoteHeight(text, w) }
    }
  }
}

function checkColor(c: unknown, id: string): NoteColor | undefined {
  if (c === undefined || c === null) return undefined
  if (typeof c !== 'string' || !NOTE_COLORS.includes(c as NoteColor)) throw new WhiteboardError(`${id}: color ${String(c)} does not exist (${NOTE_COLORS.join(', ')})`)
  return c as NoteColor
}

/** Bottom edge of an area's content (that is where new elements go) */
function frameContentBottom(frame: DesignNote, notes: DesignNote[]): number {
  const inside = insideFrame(frame, notes)
    .map((id) => notes.find((n) => n.id === id)!)
    .map(noteRect)
    .filter((r) => !!r)
  return inside.length ? Math.max(...inside.map((r) => r!.y + r!.h)) + LAYOUT_GAP : frame.y + FRAME_PAD.top
}

/** Enlarge an area so that its children fit inside */
function growFrame(frame: DesignNote, children: DesignNote[]): void {
  const rs = children.map(noteRect).filter((r) => !!r)
  if (!rs.length) return
  const right = Math.max(...rs.map((r) => r!.x + r!.w)) + FRAME_PAD.x
  const bottom = Math.max(...rs.map((r) => r!.y + r!.h)) + FRAME_PAD.bottom
  frame.width = Math.max(frame.width, right - frame.x)
  frame.height = Math.max(frame.height ?? FRAME_DEFAULT.height, bottom - frame.y)
}

function arrangeIn(target: DesignNote[], layout: WhiteboardLayout, origin: { x: number; y: number }, edges: { from: string; to: string }[], columns?: number): void {
  const pos = layoutItems(
    target.map((n) => ({ id: n.id, w: noteRect(n)!.w, h: noteRect(n)!.h })),
    layout,
    origin,
    edges,
    columns
  )
  for (const n of target) {
    const p = pos.get(n.id)
    if (p) {
      n.x = Math.round(p.x)
      n.y = Math.round(p.y)
    }
  }
}

/**
 * Applies changes and returns the complete new element list (for design.json) plus the IDs of new elements.
 * Errors (unknown ID, connector into nowhere, wrong color) as WhiteboardError with an understandable message.
 */
export function applyWhiteboardOps(current: DesignNote[], ops: WhiteboardOps): { notes: DesignNote[]; added: string[] } {
  const notes: DesignNote[] = current.map((n) => ({ ...n }))
  const byId = () => new Map(notes.map((n) => [n.id, n]))
  const taken = new Set(notes.map((n) => n.id))
  const edgesOf = () => notes.filter((n) => n.kind === 'connector').map((n) => ({ from: n.from!, to: n.to! }))

  // Remove (including connectors pointing to removed elements)
  if (ops.remove?.length) {
    const map = byId()
    for (const id of ops.remove) if (!map.has(id)) throw new WhiteboardError(`Element ${id} does not exist`)
    const gone = new Set(ops.remove)
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i]
      if (gone.has(n.id) || (n.kind === 'connector' && (gone.has(n.from!) || gone.has(n.to!)))) notes.splice(i, 1)
    }
  }

  // Change
  for (const u of ops.update ?? []) {
    const n = byId().get(u.id)
    if (!n) throw new WhiteboardError(`Element ${u.id} does not exist`)
    if (u.text !== undefined) n.text = String(u.text).slice(0, 2000)
    if (u.color !== undefined) {
      if (n.kind !== 'note' && n.kind !== 'frame') throw new WhiteboardError(`${u.id}: color only for notes and frames`)
      n.color = checkColor(u.color, u.id)
    }
    if (u.width !== undefined) n.width = Math.round(u.width)
    if (u.height !== undefined) n.height = Math.round(u.height)
    if ((u.x === undefined) !== (u.y === undefined)) throw new WhiteboardError(`${u.id}: x and y only together`)
    if (u.x !== undefined && u.y !== undefined) {
      // Area: content moves along
      if (n.kind === 'frame') {
        const dx = Math.round(u.x) - n.x
        const dy = Math.round(u.y) - n.y
        for (const id of insideFrame(n, notes)) {
          const c = byId().get(id)!
          c.x += dx
          c.y += dy
        }
      }
      n.x = Math.round(u.x)
      n.y = Math.round(u.y)
    }
    if (u.from !== undefined || u.to !== undefined) {
      if (n.kind !== 'connector') throw new WhiteboardError(`${u.id}: from/to only for connectors`)
      if (u.from !== undefined) n.from = u.from
      if (u.to !== undefined) n.to = u.to
    }
    if (u.frame !== undefined) {
      if (n.kind === 'connector' || n.kind === 'frame') throw new WhiteboardError(`${u.id}: only notes, texts and shapes go into a frame`)
      if (u.frame === null) {
        const b = boundsOf(notes.filter((x) => x.id !== n.id))
        n.x = b ? b.x : 0
        n.y = b ? b.y + b.h + LAYOUT_GAP * 2 : 0
      } else {
        const f = byId().get(u.frame)
        if (!f || f.kind !== 'frame') throw new WhiteboardError(`Frame ${u.frame} does not exist`)
        n.x = f.x + FRAME_PAD.x
        n.y = frameContentBottom(f, notes.filter((x) => x.id !== n.id))
        growFrame(f, [...insideFrame(f, notes).map((id) => byId().get(id)!), n])
      }
    }
  }

  // Add
  const added: string[] = []
  const inputs = ops.add ?? []
  const created = new Map<string, { note: DesignNote; input: WhiteboardItemInput }>()
  for (const it of inputs) {
    if (!it || !['note', 'heading', 'frame', 'shape', 'connector'].includes(it.kind)) throw new WhiteboardError(`kind must be note, heading, frame, shape or connector`)
    if (it.id !== undefined && (!DESIGN_BOARD_ID_RE.test(it.id) || taken.has(it.id))) throw new WhiteboardError(`ID ${it.id} is invalid or already taken (a-z, 0-9, -)`)
    const id = it.id ?? freshId(it.kind, it.text ?? '', taken)
    taken.add(id)
    const { w, h } = sizeOf(it)
    const note: DesignNote = { id, group: null, kind: it.kind, text: (it.text ?? '').slice(0, 2000), x: 0, y: 0, width: it.kind === 'connector' ? 0 : Math.round(w) }
    if (it.kind !== 'connector') note.height = Math.round(h)
    if (it.kind === 'heading') delete note.height
    if (it.kind === 'shape') note.shape = it.shape === 'ellipse' ? 'ellipse' : 'rect'
    const color = checkColor(it.color, id)
    if (color) {
      if (it.kind !== 'note' && it.kind !== 'frame') throw new WhiteboardError(`${id}: color only for notes and frames`)
      note.color = color
    }
    if (it.kind === 'connector') {
      if (!it.from || !it.to) throw new WhiteboardError(`Connector ${id}: specify from and to`)
      note.from = it.from
      note.to = it.to
    }
    if (it.x !== undefined && it.y !== undefined) {
      note.x = Math.round(it.x)
      note.y = Math.round(it.y)
    }
    created.set(id, { note, input: it })
    added.push(id)
  }
  const isPlaced = (e: { input: WhiteboardItemInput }) => e.input.x !== undefined && e.input.y !== undefined
  const allEdges = [...edgesOf(), ...[...created.values()].filter((e) => e.note.kind === 'connector').map((e) => ({ from: e.note.from!, to: e.note.to! }))]

  // 1. First lay out children per area (new or existing) relatively, then resize new areas
  const childrenOf = new Map<string, DesignNote[]>()
  for (const e of created.values()) {
    if (!e.input.frame) continue
    if (e.note.kind === 'frame' || e.note.kind === 'connector') throw new WhiteboardError(`${e.note.id}: only notes, texts and shapes go into a frame`)
    const f = created.get(e.input.frame)?.note ?? byId().get(e.input.frame)
    if (!f || f.kind !== 'frame') throw new WhiteboardError(`Frame ${e.input.frame} does not exist`)
    if (!isPlaced(e)) childrenOf.set(f.id, [...(childrenOf.get(f.id) ?? []), e.note])
  }
  for (const [fid, kids] of childrenOf) {
    // Columns within the area: at most 3 side by side, otherwise grid
    arrangeIn(kids, ops.layout === 'tree' || ops.layout === 'row' ? ops.layout : 'grid', { x: 0, y: 0 }, allEdges, ops.columns ?? Math.min(3, Math.max(1, Math.ceil(Math.sqrt(kids.length)))))
    const fe = created.get(fid)
    if (fe && fe.input.width === undefined && fe.input.height === undefined) {
      const b = boundsOf(kids)!
      fe.note.width = Math.max(FRAME_DEFAULT.width / 2, b.w + FRAME_PAD.x * 2)
      fe.note.height = Math.max(200, b.h + FRAME_PAD.top + FRAME_PAD.bottom)
    }
  }

  // 2. New areas without a position side by side to the right of the existing ones
  const existing = boundsOf(notes)
  const newFrames = [...created.values()].filter((e) => e.note.kind === 'frame' && !isPlaced(e)).map((e) => e.note)
  if (newFrames.length) {
    const origin = existing ? { x: existing.x + existing.w + LAYOUT_GAP * 3, y: existing.y } : { x: 0, y: 0 }
    arrangeIn(newFrames, ops.layout === 'grid' || ops.layout === 'columns' ? ops.layout : 'row', origin, allEdges, ops.columns)
  }

  // 3. Place children in their area
  for (const [fid, kids] of childrenOf) {
    const f = created.get(fid)?.note ?? byId().get(fid)!
    const top = created.has(fid) ? f.y + FRAME_PAD.top : frameContentBottom(f, notes)
    for (const k of kids) {
      k.x += f.x + FRAME_PAD.x
      k.y += top
    }
    if (!created.has(fid)) growFrame(f, [...insideFrame(f, notes).map((id) => byId().get(id)!), ...kids])
  }

  // 4. Free elements without a position: below everything else, in the requested layout
  const free = [...created.values()].filter((e) => e.note.kind !== 'connector' && e.note.kind !== 'frame' && !e.input.frame && !isPlaced(e)).map((e) => e.note)
  if (free.length) {
    const all = boundsOf([...notes, ...[...created.values()].map((e) => e.note).filter((n) => !free.includes(n) && n.kind !== 'connector')])
    const origin = all ? { x: all.x, y: all.y + all.h + LAYOUT_GAP * 2 } : { x: 0, y: 0 }
    arrangeIn(free, ops.layout ?? 'grid', origin, allEdges, ops.columns)
  }

  notes.push(...[...created.values()].map((e) => e.note))

  // Rearrange existing elements
  if (ops.arrange) {
    const a = ops.arrange
    const map = byId()
    let target: DesignNote[]
    let origin: { x: number; y: number }
    let frame: DesignNote | undefined
    if (a.frame) {
      frame = map.get(a.frame)
      if (!frame || frame.kind !== 'frame') throw new WhiteboardError(`Frame ${a.frame} does not exist`)
      target = insideFrame(frame, notes).map((id) => map.get(id)!)
      origin = { x: frame.x + FRAME_PAD.x, y: frame.y + FRAME_PAD.top }
    } else {
      const ids = a.ids ?? []
      for (const id of ids) if (!map.has(id)) throw new WhiteboardError(`Element ${id} does not exist`)
      target = ids.map((id) => map.get(id)!).filter((n) => n.kind !== 'connector')
      const b = boundsOf(target)
      origin = b ? { x: b.x, y: b.y } : { x: 0, y: 0 }
    }
    arrangeIn(target, a.layout, origin, edgesOf(), a.columns)
    if (frame) growFrame(frame, target)
  }

  // Check connectors
  const ids = new Set(notes.filter((n) => n.kind !== 'connector').map((n) => n.id))
  for (const n of notes) {
    if (n.kind !== 'connector') continue
    if (!ids.has(n.from!) || !ids.has(n.to!)) throw new WhiteboardError(`Connector ${n.id}: ${!ids.has(n.from!) ? n.from : n.to} does not exist`)
    if (n.from === n.to) throw new WhiteboardError(`Connector ${n.id}: start and end are the same element`)
  }
  return { notes, added }
}

/** At most this many entries are listed by whiteboard_read (the rest stays stored and is just not output) */
export const READ_MAX_ITEMS = 1500

/** Readable list for the harness: areas with content, free elements, connectors – with IDs for further work. */
export function whiteboardReadText(title: string, artifactId: string, version: number, notes: DesignNote[]): string {
  const lines = [`# ${title} (${artifactId}) – Whiteboard, Version ${version}`, '']
  if (!notes.length) return [...lines, 'Empty. Create elements with whiteboard_edit (add).'].join('\n')
  const kindLabel: Record<DesignNote['kind'], string> = { note: 'Note', heading: 'Heading', shape: 'Shape', drawing: 'Drawing', frame: 'Frame', connector: 'Connector' }
  const colorLabel = (c?: NoteColor) => (c ? ` · ${NOTE_PALETTE[c].label.toLowerCase()} (${c})` : '')
  const line = (n: DesignNote, indent = '') => {
    const r = noteRect(n)
    return `${indent}- ${n.id} · ${kindLabel[n.kind]}${n.shape ? ` (${n.shape})` : ''}${colorLabel(n.color)} · “${n.text.replace(/\s+/g, ' ').slice(0, 200)}”${r ? ` · ${r.x},${r.y} ${r.w}×${r.h}` : ''}`
  }
  const byId = new Map(notes.map((n) => [n.id, n]))
  // Large boards: the output to the harness is truncated (with a note) – everything always stays stored
  let listed = 0
  const push = (s: string) => {
    if (listed++ < READ_MAX_ITEMS) lines.push(s)
  }
  const frames = notes.filter((n) => n.kind === 'frame')
  const inFrame = new Set<string>()
  for (const f of frames) {
    push(line(f))
    for (const id of insideFrame(f, notes)) {
      const c = byId.get(id)!
      if (c.kind === 'frame') continue
      inFrame.add(id)
      push(line(c, '  '))
    }
  }
  const rest = notes.filter((n) => n.kind !== 'frame' && n.kind !== 'connector' && !inFrame.has(n.id))
  if (rest.length && listed < READ_MAX_ITEMS) lines.push('', 'Outside frames:')
  for (const n of rest) push(line(n))
  const conns = notes.filter((n) => n.kind === 'connector')
  if (conns.length && listed < READ_MAX_ITEMS) lines.push('', 'Connectors:')
  for (const c of conns) push(`- ${c.id} · ${c.from} → ${c.to}${c.text ? ` · “${c.text}”` : ''}`)
  if (listed > READ_MAX_ITEMS)
    lines.push('', `Truncated: ${listed - READ_MAX_ITEMS} of ${listed} entries not listed. The whiteboard itself is complete; whiteboard_edit changes only what you name and leaves the rest unchanged.`)
  lines.push('', 'Change with whiteboard_edit: add, update (only the named fields), remove, arrange. Omit the position = arranged automatically.')
  return lines.join('\n')
}
