import { keyBelongsElsewhere } from '../../lib/keys'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ArrowUpRight, Circle, Frame, Hand, Lock, Heading, Maximize2, MessageSquarePlus, MousePointer2, Pencil, Search, Spline, Square, SquareDashed, StickyNote, ChevronDown, Group, Trash2, Ungroup, X } from 'lucide-react'
import { NOTE_COLORS, WHITEBOARD_PIN_BOARD, type ArtifactComment, type DesignBoard, type DesignNote, type DesignShape, type NoteColor } from '@shared/api/hub'
import { FRAME_DEFAULT, NOTE_PALETTE, connectorLine, cullNotes, insideFrame, noteRect, searchNotes, whiteboardPinPosition, type Rect } from '@shared/whiteboard'
import { CommentCard, CommentComposer, PinDot, type SendTo } from './DesignComments'
import { ZoomBar } from '../ZoomBar'
import { MenuButton, useContextMenu, type MenuEntry } from '../Menu'
import { useZoomKeys } from '../../lib/useZoom'
import { camOf, keepCam, wheelFactor, type Cam } from '../../lib/zoom'
import { t } from '@shared/i18n'

export type CanvasSel = { kind: 'board' | 'note'; id: string } | null
type Tool = 'select' | 'hand' | 'note' | 'heading' | 'comment' | 'shape' | 'pen' | 'board' | 'frame' | 'connect'
/** Shape or pen line currently being drawn (world coordinates), not yet saved */
type Sketch = { kind: 'shape' | 'pen' | 'board'; shape: DesignShape; pts: number[] }
const SHAPE_ICON: Record<DesignShape, ReactNode> = { rect: <Square size={14} />, ellipse: <Circle size={14} />, arrow: <ArrowUpRight size={14} /> }
// English labels; translated where shown
export const SHAPE_LABEL: Record<DesignShape, string> = { rect: 'Rectangle', ellipse: 'Ellipse', arrow: 'Arrow' }
type Box = { x: number; y: number; w: number; h: number }

const MIN_Z = 0.04
const MAX_Z = 3
const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z))

/**
 * Canvas of a group: all boards side by side, plus sticky notes and headings – like a page in Claude Design.
 * Pan with the hand, space bar or scrolling, zoom with Cmd/Ctrl + scroll; arrange boards and notes by dragging.
 */
export function DesignCanvas({
  artifactId,
  version,
  current,
  boards,
  positions,
  notes,
  selected,
  focus,
  leading,
  trailing,
  onSelect,
  onOpen,
  onAddBoard,
  onDrawBoard,
  onCluster,
  boardMenu,
  onMove,
  onArrange,
  onNotes,
  comments,
  numbers,
  showResolved,
  sendTo,
  onComment,
  onCommentsChanged,
  editBoard,
  toolbarSlot,
  stageSlot,
  onStopEdit,
  whiteboard = false,
  findRequest = 0,
  viewOnly = false,
  commentable
}: {
  artifactId: string
  version: number
  current: boolean
  boards: DesignBoard[]
  positions: Map<string, { x: number; y: number }>
  notes: DesignNote[]
  selected: CanvasSel
  /** Board the view should jump to (changes with every click in the list) */
  focus: { id: string; n: number } | null
  leading: ReactNode
  trailing: ReactNode
  onSelect: (s: CanvasSel) => void
  /** Double click: edit the board in place; at = position in the board */
  onOpen: (boardId: string, at?: { x: number; y: number }) => void
  /** "Artboard" tool without dragging: new board via the dialog (missing in older versions) */
  onAddBoard?: () => void
  /** "Artboard" tool dragged out: empty board at this position in this size */
  onDrawBoard?: (box: { x: number; y: number; width: number; height: number }) => void
  /** ⌘G / ⇧⌘G: combine selected boards and elements into a group or ungroup them (cluster null) */
  onCluster?: (items: { boards: string[]; notes: string[] }, cluster: string | null) => void
  /** Right-click on a board; the canvas adds "Comment" itself */
  boardMenu: (b: DesignBoard) => MenuEntry[]
  onMove: (moves: { id: string; x: number; y: number }[]) => void
  /** Boards and elements moved together: one change, one version */
  onArrange?: (moves: { id: string; x: number; y: number }[], notes: DesignNote[]) => void
  onNotes: (next: DesignNote[]) => void
  /** Comments of the design (those with a pin are shown on their board) */
  comments: ArtifactComment[]
  numbers: Map<string, number>
  showResolved: boolean
  /** "to the thread …" / "to the project chat" */
  sendTo: SendTo
  /** Whiteboard: board = WHITEBOARD_PIN_BOARD, x/y on the canvas, anchor/target = clicked element */
  onComment: (board: string, x: number, y: number, text: string, draft: boolean, anchor?: string | null, target?: string | null) => Promise<boolean>
  onCommentsChanged: () => void
  /** Board currently being edited in place: the editor hooks into stageSlot and toolbarSlot */
  editBoard?: string | null
  toolbarSlot?: (el: HTMLDivElement | null) => void
  stageSlot?: (el: HTMLDivElement | null) => void
  /** Click next to the edited board or Esc on the canvas */
  onStopEdit?: () => void
  /** Whiteboard: no boards, only elements; color bar, empty state with keyboard shortcuts */
  whiteboard?: boolean
  /** Commenting allowed even when editing is not ("Comment only"); default: like current */
  commentable?: boolean
  /** ⌘F in the design (counts up): open the search field on the canvas */
  findRequest?: number
  /** Design on another computer: no tools, dragging pans, a click opens the board */
  viewOnly?: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const canvasId = boards[0]?.group ?? ''
  // Same place as before when the tab was only in the background
  const kept = useRef(camOf(artifactId, canvasId))
  const [cam, setCam] = useState<Cam>(kept.current ?? { x: 40, y: 60, z: 0.25 })
  const [tool, setTool] = useState<Tool>('select')
  const [space, setSpace] = useState(false)
  /** Drag in progress: all parts moved along (b:<id> or n:<id>), offset and snapped guides */
  const [drag, setDrag] = useState<{ keys: Set<string>; dx: number; dy: number; gx?: number; gy?: number } | null>(null)
  /** Selection rectangle when dragging over the empty area (world coordinates) */
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  /** Further selected parts besides `selected` (shift-click, selection rectangle, group) */
  const [extra, setExtra] = useState<string[]>([])
  const [editing, setEditing] = useState<string | null>(null)
  const [shape, setShape] = useState<DesignShape>('rect')
  const [sketch, setSketch] = useState<Sketch | null>(null)
  const [composer, setComposer] = useState<{ board: string; x: number; y: number; sx: number; sy: number; anchor?: string | null; target?: string | null } | null>(null)
  const [card, setCard] = useState<{ id: string; sx: number; sy: number } | null>(null)
  /** Connect: first clicked element (start) */
  const [connectFrom, setConnectFrom] = useState<string | null>(null)
  /** Area is currently being resized at the corner */
  const [resize, setResize] = useState<{ id: string; w: number; h: number } | null>(null)
  /** Whiteboard: last seen position per pin on an element (fallback when the element is deleted) */
  const pinSeen = useRef(new Map<string, { x: number; y: number }>())
  /** Search (⌘F): text and position of the current match (-1 = none jumped to yet) */
  const [find, setFind] = useState<{ q: string; at: number } | null>(null)
  const findInput = useRef<HTMLInputElement>(null)
  const markerId = `ah${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const readOnly = !current
  const canComment = commentable ?? current
  useEffect(() => {
    if (tool !== 'connect') setConnectFrom(null)
  }, [tool])

  // ---------- Whiteboard elements: frames, connectors, colors ----------
  /** Current frame of an element, including an ongoing drag or resize */
  const liveRect = (n: DesignNote): Rect | null => {
    const r = noteRect(n)
    if (!r) return null
    const d = drag?.keys.has(keyOf('note', n.id)) ? drag : null
    const s = resize?.id === n.id ? resize : null
    return { x: r.x + (d?.dx ?? 0), y: r.y + (d?.dy ?? 0), w: s?.w ?? r.w, h: s?.h ?? r.h }
  }
  /** Remove elements, plus all connectors pointing at one of them */
  const removeNotes = (ids: Set<string>) =>
    notes.filter((n) => !ids.has(n.id) && !(n.kind === 'connector' && ((n.from && ids.has(n.from)) || (n.to && ids.has(n.to)))))
  /** Color of the selected notes and areas; null = no color (area neutral, note yellow) */
  const setColor = (c: NoteColor | null) => {
    if (readOnly) return
    const ids = new Set([...selSet].filter((k) => k[0] === 'n').map((k) => k.slice(2)))
    onNotes(
      notes.map((n) => {
        if (!ids.has(n.id) || (n.kind !== 'note' && n.kind !== 'frame')) return n
        if (c) return { ...n, color: c }
        const { color: _old, ...rest } = n
        return rest
      })
    )
  }
  const canEdit = (n: DesignNote | undefined) => !!n && (isTextNote(n) || n.kind === 'frame' || n.kind === 'connector')

  // ---------- Multi-selection and groups ----------
  const keyOf = (kind: 'board' | 'note', id: string) => `${kind === 'board' ? 'b' : 'n'}:${id}`
  const primaryKey = selected ? keyOf(selected.kind, selected.id) : null
  const selSet = new Set([...(primaryKey ? [primaryKey] : []), ...extra])
  const clusterOf = (key: string) => (key[0] === 'b' ? boards.find((b) => b.id === key.slice(2))?.cluster : notes.find((n) => n.id === key.slice(2))?.cluster)
  const withCluster = (key: string) => {
    const c = clusterOf(key)
    if (!c) return [key]
    return [...boards.filter((b) => b.cluster === c).map((b) => keyOf('board', b.id)), ...notes.filter((n) => n.cluster === c).map((n) => keyOf('note', n.id))]
  }
  // Selection from outside (layers, arrow keys): the multi-selection no longer applies, only the part's group
  const ownSelect = useRef(false)
  useEffect(() => {
    if (ownSelect.current) ownSelect.current = false
    else setExtra(primaryKey ? withCluster(primaryKey).filter((k) => k !== primaryKey) : [])
  }, [primaryKey])
  const applySel = (keys: string[], first?: string) => {
    const uniq = [...new Set(keys)]
    const p = first && uniq.includes(first) ? first : uniq[0]
    setExtra(uniq.filter((k) => k !== p))
    if ((p ?? null) === primaryKey) return
    ownSelect.current = true
    onSelect(p ? { kind: p[0] === 'b' ? 'board' : 'note', id: p.slice(2) } : null)
  }
  /** Click on a part: selects it together with its group; with shift adds it or removes it again */
  const pick = (kind: 'board' | 'note', id: string, shift: boolean) => {
    const key = keyOf(kind, id)
    const group = withCluster(key)
    if (!shift || !primaryKey) return applySel(group, key)
    const next = new Set(selSet)
    const had = next.has(key)
    for (const g of group) had ? next.delete(g) : next.add(g)
    applySel([...next], next.has(primaryKey) ? primaryKey : undefined)
  }
  const boxOf = (key: string): Box | null => {
    if (key[0] === 'b') {
      const b = boards.find((x) => x.id === key.slice(2))
      const p = b && positions.get(b.id)
      return b && p ? { x: p.x, y: p.y, w: b.width, h: b.height } : null
    }
    const n = notes.find((x) => x.id === key.slice(2))
    return n ? noteRect(n) : null
  }
  const groupSelection = (cluster: string | null) => {
    if (!onCluster || readOnly) return
    const keys = [...selSet]
    if (cluster && keys.length < 2) return
    const items = { boards: keys.filter((k) => k[0] === 'b').map((k) => k.slice(2)), notes: keys.filter((k) => k[0] === 'n').map((k) => k.slice(2)) }
    if (!cluster) {
      // Ungroup: all parts of the affected groups
      const cs = new Set(keys.map(clusterOf).filter(Boolean))
      if (!cs.size) return
      items.boards = boards.filter((b) => b.cluster && cs.has(b.cluster)).map((b) => b.id)
      items.notes = notes.filter((n) => n.cluster && cs.has(n.cluster)).map((n) => n.id)
    }
    onCluster(items, cluster)
  }
  // Right-click on a board: the viewer's menu plus "Comment"
  const menuFor = useRef<DesignBoard | null>(null)
  const ctx = useContextMenu(() => {
    const b = menuFor.current
    if (!b) return []
    const comment: MenuEntry = {
      id: 'comment',
      label: t('Comment', undefined, 'verb'),
      icon: <MessageSquarePlus size={14} />,
      disabled: !canComment,
      onSelect: () => {
        setTool('comment')
        requestAnimationFrame(() => host.current?.focus()) // Esc should end the tool, not the page
      }
    }
    const items = boardMenu(b)
    if (viewOnly) return items
    const at = items.findIndex((e) => 'id' in e && e.id === 'chat')
    return at < 0 ? [...items, { kind: 'separator' }, comment] : [...items.slice(0, at + 1), comment, ...items.slice(at + 1)]
  }, 220)
  const boardContext = (e: React.MouseEvent, b: DesignBoard) => {
    menuFor.current = b
    onSelect({ kind: 'board', id: b.id })
    ctx.onContextMenu(e)
  }
  // Right-click on an element: color (note, area), edit, delete
  const noteMenuFor = useRef<DesignNote | null>(null)
  const noteCtx = useContextMenu(() => {
    const n = noteMenuFor.current
    if (!n) return []
    const items: MenuEntry[] = []
    if (n.kind === 'note' || n.kind === 'frame') {
      const now = n.color ?? (n.kind === 'note' ? 'yellow' : null)
      items.push({ kind: 'label', label: t('Color') })
      if (n.kind === 'frame') items.push({ id: 'c-none', label: t('Neutral'), icon: <ColorDot color={null} />, checked: now === null, disabled: readOnly, onSelect: () => setColor(null) })
      for (const c of NOTE_COLORS) items.push({ id: `c-${c}`, label: t(NOTE_PALETTE[c].label), icon: <ColorDot color={c} />, checked: now === c, disabled: readOnly, onSelect: () => setColor(c) })
      items.push({ kind: 'separator' })
    }
    if (canEdit(n))
      items.push({
        id: 'edit',
        label: n.kind === 'frame' ? t('Rename') : n.kind === 'connector' ? t('Label', undefined, 'connector') : t('Edit', undefined, 'open editor'),
        icon: <Pencil size={14} />,
        shortcut: '↩',
        disabled: readOnly,
        onSelect: () => setEditing(n.id)
      })
    items.push({
      id: 'del',
      label: t('Delete'),
      icon: <Trash2 size={14} />,
      danger: true,
      disabled: readOnly,
      onSelect: () => {
        onNotes(removeNotes(new Set([...selSet].filter((k) => k[0] === 'n').map((k) => k.slice(2)).concat(n.id))))
        applySel([])
      }
    })
    return items
  }, 200)
  const noteContext = (e: React.MouseEvent, n: DesignNote) => {
    noteMenuFor.current = n
    if (!selSet.has(keyOf('note', n.id))) pick('note', n.id, false)
    noteCtx.onContextMenu(e)
  }
  const fitted = useRef(false)

  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  const boxes = useCallback((): Box[] => {
    const out: Box[] = boards.map((b) => {
      const p = positions.get(b.id) ?? { x: 0, y: 0 }
      return { x: p.x, y: p.y, w: b.width, h: b.height }
    })
    for (const n of notes) {
      const r = noteRect(n) // Connectors have no frame of their own
      if (r) out.push(r)
    }
    return out
  }, [boards, positions, notes])

  const fitTo = useCallback(
    (bs: Box[]) => {
      if (!bs.length || !size.w) return
      const minX = Math.min(...bs.map((b) => b.x))
      const minY = Math.min(...bs.map((b) => b.y)) - 40
      const maxX = Math.max(...bs.map((b) => b.x + b.w))
      const maxY = Math.max(...bs.map((b) => b.y + b.h))
      const z = clampZ(Math.min(1, (size.w - 96) / (maxX - minX), (size.h - 96) / (maxY - minY)))
      setCam({ z, x: (size.w - (maxX - minX) * z) / 2 - minX * z, y: (size.h - (maxY - minY) * z) / 2 - minY * z })
    },
    [size.w, size.h]
  )
  const fitAll = useCallback(() => fitTo(boxes()), [fitTo, boxes])

  // On first display and when switching the canvas, fit everything
  const key = boards.map((b) => b.id).join(',')
  useEffect(() => {
    fitted.current = false
  }, [key.split(',')[0]])
  useEffect(() => {
    if (fitted.current || !size.w) return
    fitted.current = true
    if (kept.current) return void (kept.current = undefined)
    // Empty whiteboard: 100 %, so new notes come out at a readable size
    if (whiteboard && !boxes().length) return setCam({ x: 80, y: 80, z: 1 })
    fitAll()
  }, [size.w, fitAll])
  useEffect(() => {
    if (fitted.current && !kept.current) keepCam(artifactId, canvasId, cam)
  }, [cam, artifactId, canvasId])
  useEffect(() => {
    if (!focus) return
    const b = boards.find((x) => x.id === focus.id)
    const p = b && positions.get(b.id)
    if (b && p) return fitTo([{ x: p.x, y: p.y, w: b.width, h: b.height }])
    // Note or heading from the layers: zoom in with some surroundings (fitTo never goes above 100 %)
    const n = notes.find((x) => x.id === focus.id)
    if (n) jumpTo(n.id)
  }, [focus?.n])

  /** Camera onto an element (with some surroundings); connectors via their center. fitTo never goes above 100 %. */
  const jumpTo = (id: string) => {
    const n = notes.find((x) => x.id === id)
    if (!n) return
    let r = noteRect(n)
    if (!r && n.kind === 'connector') {
      const a = notes.find((x) => x.id === n.from)
      const b = notes.find((x) => x.id === n.to)
      const ra = a && noteRect(a)
      const rb = b && noteRect(b)
      if (ra && rb) {
        const l = connectorLine(ra, rb)
        r = { x: l.mx, y: l.my, w: 0, h: 0 }
      }
    }
    if (r) fitTo([{ x: r.x - 160, y: r.y - 120, w: r.w + 320, h: r.h + 240 }])
  }

  // ---------- Search (⌘F) ----------
  useEffect(() => {
    if (!findRequest) return
    setFind((f) => f ?? { q: '', at: -1 })
    // twice: on first open the field only exists after the next render
    const focus = () => {
      findInput.current?.focus()
      findInput.current?.select()
    }
    requestAnimationFrame(() => requestAnimationFrame(focus))
  }, [findRequest])
  const hits = find ? searchNotes(notes, find.q) : []
  const stepFind = (d: 1 | -1) => {
    if (!find || !hits.length) return
    const at = find.at < 0 ? (d > 0 ? 0 : hits.length - 1) : (find.at + d + hits.length) % hits.length
    setFind({ ...find, at })
    applySel([keyOf('note', hits[at])])
    jumpTo(hits[at])
  }
  const closeFind = () => {
    setFind(null)
    host.current?.focus()
  }

  const zoomAt = (factor: number, sx = size.w / 2, sy = size.h / 2) =>
    setCam((c) => {
      const z = clampZ(c.z * factor)
      const k = z / c.z
      return { z, x: sx - (sx - c.x) * k, y: sy - (sy - c.y) * k }
    })

  // Scrolling pans, Cmd/Ctrl + scroll (and pinch zoom) zooms around the pointer
  useEffect(() => {
    const el = host.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect()
        zoomAt(wheelFactor(e.deltaY), e.clientX - r.left, e.clientY - r.top)
      } else setCam((c) => ({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY }))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const toWorld = (clientX: number, clientY: number) => {
    const r = host.current!.getBoundingClientRect()
    return { x: (clientX - r.left - cam.x) / cam.z, y: (clientY - r.top - cam.y) / cam.z }
  }

  const panning = tool === 'hand' || space
  const startPan = (e: React.PointerEvent, onClick?: () => void) => {
    let moved = false
    const start = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y }
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      if (!moved && onClick && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 3) return
      moved = true
      setCam((c) => ({ ...c, x: start.cx + ev.clientX - start.x, y: start.cy + ev.clientY - start.y }))
    }
    const up = () => {
      if (!moved) onClick?.()
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  /** Whiteboard: pin at the position on the canvas; on an element it remembers its ID and text (for the harness) */
  const pinOnWhiteboard = (e: React.PointerEvent, noteId: string | null) => {
    host.current?.focus()
    if (!canComment) return
    const w = toWorld(e.clientX, e.clientY)
    const n = noteId ? notes.find((x) => x.id === noteId) : undefined
    const text = n?.text.replace(/\s+/g, ' ').trim().slice(0, 80) || null
    setCard(null)
    setComposer({ board: WHITEBOARD_PIN_BOARD, x: Math.round(w.x), y: Math.round(w.y), sx: e.clientX, sy: e.clientY, anchor: n?.id ?? null, target: text })
  }

  const onBackground = (e: React.PointerEvent) => {
    host.current?.focus()
    if (e.button === 1 || panning) return startPan(e)
    if (e.button !== 0) return
    if (viewOnly) return startPan(e, () => applySel([]))
    if ((tool === 'shape' || tool === 'pen' || tool === 'board') && !readOnly) return startSketch(e)
    if (tool === 'comment' && whiteboard) {
      e.preventDefault()
      return pinOnWhiteboard(e, null)
    }
    if ((tool === 'note' || tool === 'heading') && !readOnly) {
      e.preventDefault() // no mousedown afterwards that pulls focus from the new text field back to the canvas
      const p = toWorld(e.clientX, e.clientY)
      const id = `n${Date.now().toString(36)}`
      const n: DesignNote = { id, group: boards[0]?.group ?? null, kind: tool, text: tool === 'heading' ? t('Heading') : '', x: Math.round(p.x), y: Math.round(p.y), width: tool === 'heading' ? 600 : 240 }
      onNotes([...notes, n])
      onSelect({ kind: 'note', id })
      setEditing(id)
      setTool('select')
      return
    }
    if (tool === 'frame' && !readOnly) {
      e.preventDefault()
      const p = toWorld(e.clientX, e.clientY)
      const id = `n${Date.now().toString(36)}`
      const n: DesignNote = { id, group: boards[0]?.group ?? null, kind: 'frame', text: t('Section'), x: Math.round(p.x), y: Math.round(p.y), width: FRAME_DEFAULT.width, height: FRAME_DEFAULT.height }
      onNotes([...notes, n])
      onSelect({ kind: 'note', id })
      setEditing(id)
      setTool('select')
      return
    }
    // Connect: a click into empty space forgets the start
    if (tool === 'connect') return setConnectFrom(null)
    if (tool === 'select') return startMarquee(e)
    applySel([])
  }

  /** Selection rectangle: everything it touches is selected (with shift added to the selection) */
  const startMarquee = (e: React.PointerEvent) => {
    const el = host.current!
    el.setPointerCapture(e.pointerId)
    const a = toWorld(e.clientX, e.clientY)
    const sx = e.clientX
    const sy = e.clientY
    const shift = e.shiftKey
    let moved = false
    let box = { x0: a.x, y0: a.y, x1: a.x, y1: a.y }
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return
      moved = true
      const b = toWorld(ev.clientX, ev.clientY)
      box = { ...box, x1: b.x, y1: b.y }
      setMarquee(box)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setMarquee(null)
      if (!moved) return shift ? undefined : applySel([])
      const x0 = Math.min(box.x0, box.x1)
      const x1 = Math.max(box.x0, box.x1)
      const y0 = Math.min(box.y0, box.y1)
      const y1 = Math.max(box.y0, box.y1)
      const hit = [...boards.map((b) => keyOf('board', b.id)), ...notes.map((n) => keyOf('note', n.id))].filter((k) => {
        const r = boxOf(k)
        return r && r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0
      })
      const all = hit.flatMap(withCluster)
      applySel(shift ? [...selSet, ...all] : all, shift && primaryKey ? primaryKey : undefined)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** Drag out a shape or draw with the pen; on release it becomes an element of the canvas. */
  const startSketch = (e: React.PointerEvent) => {
    e.preventDefault()
    const el = host.current!
    el.setPointerCapture(e.pointerId)
    const a = toWorld(e.clientX, e.clientY)
    let cur: Sketch = { kind: tool === 'pen' ? 'pen' : tool === 'board' ? 'board' : 'shape', shape, pts: [a.x, a.y, a.x, a.y] }
    setSketch(cur)
    const move = (ev: PointerEvent) => {
      const b = toWorld(ev.clientX, ev.clientY)
      cur = cur.kind === 'pen' ? { ...cur, pts: [...cur.pts, b.x, b.y] } : { ...cur, pts: [a.x, a.y, b.x, b.y] }
      setSketch(cur)
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setSketch(null)
      if (ev.type === 'pointercancel') return
      if (cur.kind === 'board') {
        setTool('select')
        const [x0, y0, x1, y1] = cur.pts
        const w = Math.abs(x1 - x0)
        const h = Math.abs(y1 - y0)
        // only clicked: dialog with templates and sizes
        if (Math.hypot(w * cam.z, h * cam.z) < 8) return onAddBoard?.()
        return onDrawBoard?.({ x: Math.round(Math.min(x0, x1)), y: Math.round(Math.min(y0, y1)), width: Math.max(40, Math.min(MAX_SIZE, Math.round(w))), height: Math.max(40, Math.min(MAX_SIZE, Math.round(h))) })
      }
      const n = sketchToNote(cur, `n${Date.now().toString(36)}`, boards[0]?.group ?? null)
      if (!n) return
      onNotes([...notes, n])
      onSelect({ kind: 'note', id: n.id })
      if (cur.kind === 'shape') setTool('select') // the pen stays active for further strokes
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** Dragging a board or a note; without movement it is a click (selection). */
  const startDrag = (e: React.PointerEvent, kind: 'board' | 'note', id: string) => {
    if (tool === 'comment' && e.button === 0 && !space) {
      e.stopPropagation()
      e.preventDefault()
      if (whiteboard) return pinOnWhiteboard(e, kind === 'note' ? id : null)
      const b = kind === 'board' ? boards.find((x) => x.id === id) : null
      const p = b && positions.get(b.id)
      if (!b || !p || !canComment) return
      const w = toWorld(e.clientX, e.clientY)
      setCard(null)
      setComposer({ board: b.id, x: Math.round(Math.min(b.width, Math.max(0, w.x - p.x))), y: Math.round(Math.max(0, w.y - p.y)), sx: e.clientX, sy: e.clientY })
      return
    }
    if (tool === 'connect' && e.button === 0 && !space) {
      // Connect: click the start first, then the target; boards and connectors don't count
      e.stopPropagation()
      e.preventDefault()
      host.current?.focus()
      const n = kind === 'note' ? notes.find((x) => x.id === id) : undefined
      if (readOnly || !n || n.kind === 'connector') return
      if (!connectFrom || connectFrom === id || !notes.some((x) => x.id === connectFrom)) return setConnectFrom(id)
      const c: DesignNote = { id: `n${Date.now().toString(36)}`, group: boards[0]?.group ?? null, kind: 'connector', text: '', x: 0, y: 0, width: 0, from: connectFrom, to: id }
      onNotes([...notes, c])
      setConnectFrom(null)
      applySel([keyOf('note', c.id)])
      return
    }
    if (tool === 'note' || tool === 'heading' || tool === 'shape' || tool === 'pen' || tool === 'board' || tool === 'frame') {
      e.stopPropagation() // Notes, shapes and strokes work everywhere, even over a board
      return onBackground(e)
    }
    if (e.button === 1 || panning) return startPan(e)
    if (e.button !== 0) return
    e.stopPropagation()
    host.current?.focus()
    const key = keyOf(kind, id)
    if (viewOnly) {
      pick(kind, id, false)
      return startPan(e, () => kind === 'board' && onOpen(id))
    }
    if (e.shiftKey) return pick(kind, id, true)
    // Already selected: the whole selection moves along; otherwise only the part (with its group)
    const keys = selSet.has(key) ? [...selSet] : withCluster(key)
    if (!selSet.has(key)) pick(kind, id, false)
    if (readOnly) return
    const isConnector = (k: string) => k[0] === 'n' && notes.find((n) => n.id === k.slice(2))?.kind === 'connector'
    // Connectors are attached to their elements: clicking selects them, they cannot be dragged
    if (isConnector(key)) return
    const locked = (k: string) => k[0] === 'b' && !!boards.find((b) => b.id === k.slice(2))?.locked
    if (locked(key)) return
    const moving = new Set(keys.filter((k) => !locked(k) && !isConnector(k)))
    // Areas take along whatever lies fully inside them when the drag starts
    for (const k of [...moving]) {
      const f = k[0] === 'n' ? notes.find((n) => n.id === k.slice(2)) : undefined
      if (f?.kind === 'frame') for (const inner of insideFrame(f, notes)) moving.add(keyOf('note', inner))
    }
    // Guides: edges and centers of the other parts; the selection snaps to them with its bounding box
    const own = [...moving].map(boxOf).filter((b): b is Box => !!b)
    const hull = own.length
      ? { x: Math.min(...own.map((b) => b.x)), y: Math.min(...own.map((b) => b.y)), r: Math.max(...own.map((b) => b.x + b.w)), b: Math.max(...own.map((b) => b.y + b.h)) }
      : null
    const others = [...boards.map((b) => keyOf('board', b.id)), ...notes.map((n) => keyOf('note', n.id))].filter((k) => !moving.has(k)).map(boxOf).filter((b): b is Box => !!b)
    const xs = others.flatMap((b) => [b.x, b.x + b.w / 2, b.x + b.w])
    const ys = others.flatMap((b) => [b.y, b.y + b.h / 2, b.y + b.h])
    const snap = (raw: number, lines: number[], cands: number[]) => {
      let best: { d: number; at: number } | null = null
      for (const l of lines) for (const c of cands) {
        const d = c - (l + raw)
        if (Math.abs(d) <= 6 / cam.z && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: c }
      }
      return best ? { v: raw + best.d, at: best.at } : { v: raw, at: undefined }
    }
    const sx = e.clientX
    const sy = e.clientY
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    let moved = false
    let last = { dx: 0, dy: 0 }
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return
      moved = true
      let dx = (ev.clientX - sx) / cam.z
      let dy = (ev.clientY - sy) / cam.z
      let gx: number | undefined
      let gy: number | undefined
      if (hull && !ev.altKey) {
        const a = snap(dx, [hull.x, (hull.x + hull.r) / 2, hull.r], xs)
        const b = snap(dy, [hull.y, (hull.y + hull.b) / 2, hull.b], ys)
        dx = a.v
        dy = b.v
        gx = a.at
        gy = b.at
      }
      last = { dx: Math.round(dx), dy: Math.round(dy) }
      setDrag({ keys: moving, dx, dy, gx, gy })
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      setDrag(null)
      // Click without dragging on a part of the multi-selection: only this one (with its group) stays selected
      if (!moved) return selSet.size > 1 && applySel(withCluster(key), key)
      if (!last.dx && !last.dy) return
      const { dx, dy } = last
      const movedNotes = [...moving].some((k) => k[0] === 'n') ? notes.map((n) => (moving.has(keyOf('note', n.id)) ? { ...n, x: n.x + dx, y: n.y + dy } : n)) : null
      const ms = boards
        .filter((b) => moving.has(keyOf('board', b.id)))
        .flatMap((b) => {
          const p = positions.get(b.id)
          return p ? [{ id: b.id, x: p.x + dx, y: p.y + dy }] : []
        })
      if (movedNotes && ms.length && onArrange) onArrange(ms, movedNotes)
      else {
        if (movedNotes) onNotes(movedNotes)
        if (ms.length) onMove(ms)
      }
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  /** Drag the area larger or smaller at the bottom right corner */
  const startResize = (e: React.PointerEvent, n: DesignNote) => {
    e.stopPropagation()
    e.preventDefault()
    const r = noteRect(n)
    if (!r || readOnly) return
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const sx = e.clientX
    const sy = e.clientY
    let cur = { w: r.w, h: r.h }
    const move = (ev: PointerEvent) => {
      cur = {
        w: Math.max(160, Math.min(MAX_SIZE, Math.round(r.w + (ev.clientX - sx) / cam.z))),
        h: Math.max(120, Math.min(MAX_SIZE, Math.round(r.h + (ev.clientY - sy) / cam.z)))
      }
      setResize({ id: n.id, ...cur })
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
      setResize(null)
      if (cur.w !== r.w || cur.h !== r.h) onNotes(notes.map((x) => (x.id === n.id ? { ...x, width: cur.w, height: cur.h } : x)))
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }

  /** Arrow keys: to the next board in reading order (rows from top to bottom, within them from left to right). */
  const stepBoard = (d: 1 | -1) => {
    const order = [...boards].filter((b) => positions.has(b.id)).sort((a, b) => {
      const pa = positions.get(a.id)!
      const pb = positions.get(b.id)!
      return Math.abs(pa.y - pb.y) > 40 ? pa.y - pb.y : pa.x - pb.x
    })
    const at = selected?.kind === 'board' ? order.findIndex((b) => b.id === selected.id) : -1
    const next = order[at < 0 ? (d > 0 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, at + d))]
    const p = next && positions.get(next.id)
    if (next && p) {
      onSelect({ kind: 'board', id: next.id })
      fitTo([{ x: p.x, y: p.y, w: next.width, h: next.height }])
    }
  }
  // Even without a click into the area: if focus is nowhere, the arrow keys belong to the canvas
  useEffect(() => {
    const onWin = (e: KeyboardEvent) => {
      if (document.activeElement && document.activeElement !== document.body) return
      if (editing || keyBelongsElsewhere(e) || !boards.length) return
      const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
      if (!d) return
      e.preventDefault()
      stepBoard(d)
    }
    window.addEventListener('keydown', onWin)
    return () => window.removeEventListener('keydown', onWin)
  })

  useZoomKeys(host, (k) => zoomAt(k === 'in' ? 1.25 : k === 'out' ? 0.8 : 1 / cam.z), !editBoard && !editing)

  const onKey = (e: React.KeyboardEvent) => {
    if (editBoard) {
      if (e.key === 'Escape') {
        e.preventDefault() // don't also close the artifact page
        onStopEdit?.()
      }
      return
    }
    if (editing || (e.target as HTMLElement).tagName === 'TEXTAREA') return
    const k = e.key.toLowerCase()
    if ((e.metaKey || e.ctrlKey) && k === 'g') {
      e.preventDefault()
      return groupSelection(e.shiftKey ? null : `g${Date.now().toString(36)}`)
    }
    if ((e.metaKey || e.ctrlKey) && k === 'a') {
      e.preventDefault()
      return applySel([...boards.map((b) => keyOf('board', b.id)), ...notes.map((n) => keyOf('note', n.id))])
    }
    if (e.key === ' ') {
      e.preventDefault()
      setSpace(true)
    } else if (e.shiftKey && (e.key === '!' || e.code === 'Digit1')) fitAll()
    else if (e.metaKey || e.ctrlKey) return // ⌘+ ⌘− ⌘0: useZoomKeys
    else if (k === 'v') setTool('select')
    else if (k === 'h') setTool('hand')
    else if (k === 'n' && !readOnly) setTool('note')
    else if (k === 't' && !readOnly) setTool('heading')
    else if (k === 'c' && canComment) setTool('comment')
    else if (k === 'f' && !readOnly && whiteboard) setTool('frame')
    else if (k === 'x' && !readOnly && whiteboard) setTool('connect')
    else if (k === 'p' && !readOnly) setTool('pen')
    else if ((k === 'r' || k === 'o' || k === 'l') && !readOnly) {
      setShape(k === 'r' ? 'rect' : k === 'o' ? 'ellipse' : 'arrow')
      setTool('shape')
    } else if (k === 'a' && onAddBoard && !readOnly) setTool('board')
    else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key) && boards.length) {
      e.preventDefault()
      stepBoard(e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'Enter' && selected?.kind === 'board') onOpen(selected.id)
    else if (e.key === 'Enter' && selected?.kind === 'note' && !readOnly && canEdit(notes.find((n) => n.id === selected.id))) setEditing(selected.id)
    else if ((e.key === 'Delete' || e.key === 'Backspace') && [...selSet].some((x) => x[0] === 'n') && !readOnly) {
      // Delete canvas elements (with connectors attached to them); boards only via their menu (with confirmation)
      onNotes(removeNotes(new Set([...selSet].filter((x) => x[0] === 'n').map((x) => x.slice(2)))))
      applySel([])
    } else if (e.key === 'Escape' && (selected || tool !== 'select')) {
      e.preventDefault() // otherwise the page closes
      setTool('select')
      applySel([])
    }
  }

  // Only load boards in the visible viewport (generous margin), the rest is an empty area
  const view = { x: -cam.x / cam.z, y: -cam.y / cam.z, w: size.w / cam.z, h: size.h / cam.z }
  const visible = (x: number, y: number, w: number, h: number) =>
    x + w > view.x - view.w / 2 && x < view.x + view.w * 1.5 && y + h > view.y - view.h / 2 && y < view.y + view.h * 1.5

  const toolBtn = (id: Tool, label: string, icon: ReactNode, key: string) => (
    <button
      key={id}
      type="button"
      aria-label={label ?? t('Edit note')}
      aria-pressed={tool === id}
      data-tip={`${label} (${key})`}
      disabled={(readOnly && id !== 'select' && id !== 'hand' && !(id === 'comment' && canComment)) || (id === 'board' && !onAddBoard)}
      onClick={() => setTool(id)}
      className={`flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40 ${tool === id ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'}`}
    >
      {icon}
    </button>
  )
  const zoomBtn = 'flex h-7 flex-none items-center gap-1 rounded-md px-2 text-[12.5px] whitespace-nowrap text-muted tabular-nums hover:bg-hover hover:text-ink'
  const cursor = panning || viewOnly ? 'cursor-grab active:cursor-grabbing' : tool !== 'select' ? 'cursor-crosshair' : 'cursor-default'
  const nextNumber = numbers.size + 1

  // Only draw what lies in the viewport (plus margin) – keeps large whiteboards smooth. Selected, dragged
  // and edited elements always, so dragging and editing don't break off when they move out of view.
  const keep = new Set<string>()
  for (const k of selSet) if (k[0] === 'n') keep.add(k.slice(2))
  if (drag) for (const k of drag.keys) if (k[0] === 'n') keep.add(k.slice(2))
  if (editing) keep.add(editing)
  if (connectFrom) keep.add(connectFrom)
  if (resize) keep.add(resize.id)
  // Before the first measurement (size 0) draw only the bare minimum – otherwise all elements land in the DOM once on open
  const drawn = size.w ? cullNotes(notes, view, { keep, rectOf: liveRect }) : keep
  const isDrawn = (n: DesignNote) => drawn.has(n.id)
  // Elements by layer: areas at the bottom, then boards, connectors, other elements
  const frames = notes.filter((n) => n.kind === 'frame' && isDrawn(n))
  const rest = notes.filter((n) => n.kind !== 'frame' && n.kind !== 'connector' && isDrawn(n))
  const byId = new Map(notes.map((n) => [n.id, n]))
  const lines = notes.flatMap((n) => {
    if (n.kind !== 'connector' || !n.from || !n.to || n.from === n.to || !isDrawn(n)) return []
    const a = byId.get(n.from)
    const b = byId.get(n.to)
    const ra = a && liveRect(a)
    const rb = b && liveRect(b)
    return ra && rb ? [{ n, l: connectorLine(ra, rb) }] : []
  })
  // Color bar of the single selected note (below it – above it would cover the area heading) or above the area (whiteboard only)
  const single = selSet.size === 1 && selected?.kind === 'note' ? byId.get(selected.id) : undefined
  const colorTarget = whiteboard && !readOnly && !drag && !resize && single && (single.kind === 'note' || single.kind === 'frame') && editing !== single.id ? single : undefined
  const colorBarAt = (() => {
    const r = colorTarget && liveRect(colorTarget)
    if (!r) return null
    const above = cam.y + r.y * cam.z - 44
    const below = cam.y + (r.y + r.h) * cam.z + 8
    return { left: Math.max(8, cam.x + r.x * cam.z), top: colorTarget.kind === 'note' || above < 8 ? below : above }
  })()

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-2">
        {leading}
        {!viewOnly && <div className="mx-1 h-4 w-px bg-line-soft" />}
        {editBoard && <div ref={toolbarSlot} className="flex min-w-0 items-center" />}
        <div className={editBoard || viewOnly ? 'hidden' : 'contents'}>
        {toolBtn('select', t('Select'), <MousePointer2 size={14} />, 'V')}
        {toolBtn('hand', t('Pan'), <Hand size={14} />, 'H')}
        <div className="mx-1 h-4 w-px bg-line-soft" />
        {toolBtn('heading', t('Text'), <Heading size={14} />, 'T')}
        {!whiteboard && toolBtn('board', t('Artboard'), <Frame size={14} />, 'A')}
        {toolBtn('note', t('Note'), <StickyNote size={14} />, 'N')}
        {whiteboard && toolBtn('frame', t('Section'), <SquareDashed size={14} />, 'F')}
        {whiteboard && toolBtn('connect', t('Connect'), <Spline size={14} />, 'X')}
        {toolBtn('pen', t('Pen'), <Pencil size={14} />, 'P')}
        <MenuButton
          label={t('Shapes')}
          placement="bottom-start"
          width={190}
          className={`flex h-7 items-center gap-0.5 rounded-md px-1.5 ${readOnly ? 'pointer-events-none opacity-40' : ''} ${tool === 'shape' ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'}`}
          items={(['rect', 'ellipse', 'arrow'] as const).map((k) => ({
            id: k,
            label: t(SHAPE_LABEL[k]),
            icon: SHAPE_ICON[k],
            shortcut: k === 'rect' ? 'R' : k === 'ellipse' ? 'O' : 'L',
            checked: tool === 'shape' && shape === k,
            onSelect: () => {
              setShape(k)
              setTool('shape')
              requestAnimationFrame(() => host.current?.focus())
            }
          }))}
        >
          {SHAPE_ICON[shape]} <ChevronDown size={11} />
        </MenuButton>
        <div className="mx-1 h-4 w-px bg-line-soft" />
        {toolBtn('comment', t('Comment', undefined, 'noun'), <MessageSquarePlus size={14} />, 'C')}
        </div>
        <span className="ml-auto" />
        {!viewOnly && <MenuButton
          label={t('Zoom')}
          placement="bottom-end"
          width={200}
          className={zoomBtn}
          items={[
            { id: 'fit', label: t('Zoom to fit all'), shortcut: '⇧1', onSelect: fitAll },
            ...(selected?.kind === 'board'
              ? [{ id: 'sel', label: t('Zoom to selection'), onSelect: () => {
                  const b = boards.find((x) => x.id === selected.id)
                  const p = b && positions.get(b.id)
                  if (b && p) fitTo([{ x: p.x, y: p.y, w: b.width, h: b.height }])
                } }]
              : []),
            { kind: 'separator' },
            { id: 'in', label: t('Zoom in'), shortcut: '⌘+', onSelect: () => zoomAt(1.25) },
            { id: 'out', label: t('Zoom out'), shortcut: '⌘−', onSelect: () => zoomAt(0.8) },
            { id: '50', label: '50 %', onSelect: () => zoomAt(0.5 / cam.z) },
            { id: '100', label: '100 %', shortcut: '⌘0', onSelect: () => zoomAt(1 / cam.z) }
          ]}
        >
          {Math.round(cam.z * 100)} % <ChevronDown size={12} />
        </MenuButton>}
        {trailing}
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Beside the canvas, not in it: otherwise a press on the buttons would pan */}
      {viewOnly && <ZoomBar z={cam.z} fit={false} onIn={() => zoomAt(1.25)} onOut={() => zoomAt(0.8)} onReset={() => zoomAt(1 / cam.z)} onFit={fitAll} />}
      <div
        ref={host}
        tabIndex={0}
        role="application"
        aria-label={t('Canvas')}
        className={`relative min-h-0 flex-1 overflow-hidden bg-raised outline-none ${cursor}`}
        style={{ backgroundImage: 'radial-gradient(var(--c-line) 1px, transparent 1px)', backgroundSize: `${Math.max(8, 24 * cam.z)}px ${Math.max(8, 24 * cam.z)}px`, backgroundPosition: `${cam.x}px ${cam.y}px` }}
        onPointerDown={onBackground}
        onPointerDownCapture={(e) => {
          // Click next to the edited board ends editing (as in Claude)
          if (editBoard && !(e.target as Element).closest('[data-edit-stage]')) onStopEdit?.()
        }}
        onKeyDown={onKey}
        onKeyUp={(e) => e.key === ' ' && setSpace(false)}
        onBlur={() => setSpace(false)}
      >
        <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})` }}>
          {/* Areas lie beneath everything else */}
          {frames.map((n) => {
            const r = liveRect(n)!
            const key = keyOf('note', n.id)
            const sel = selSet.has(key)
            const only = sel && selSet.size === 1 && !readOnly
            return (
              <div
                key={n.id}
                data-note={n.id}
                className={`absolute rounded-2xl border-solid ${n.color ? FRAME_COLORED : 'border-line bg-[color-mix(in_srgb,var(--c-line)_30%,var(--c-bg))]'} ${sel || connectFrom === n.id ? 'outline-2 outline-info' : 'hover:outline-1 hover:outline-info/60'}`}
                style={{ ...paletteVars(n.color), left: r.x, top: r.y, width: r.w, height: r.h, borderWidth: 1.5 / cam.z, outlineWidth: sel || connectFrom === n.id ? 2 / cam.z : 1 / cam.z }}
                onPointerDown={(e) => editing !== n.id && startDrag(e, 'note', n.id)}
                onDoubleClick={() => !readOnly && setEditing(n.id)}
                onContextMenu={(e) => noteContext(e, n)}
              >
                <div className="absolute top-0 left-0 px-6 pt-4 text-[24px] leading-tight font-semibold text-ink" style={{ width: editing === n.id ? Math.max(240, r.w) : r.w }}>
                  {editing === n.id ? (
                    <NoteEditor
                      value={n.text}
                      singleLine
                      label={t('Rename section')}
                      onDone={(text) => {
                        setEditing(null)
                        if (text !== n.text) onNotes(notes.map((x) => (x.id === n.id ? { ...x, text } : x)))
                        host.current?.focus()
                      }}
                    />
                  ) : (
                    <div className="truncate">{n.text || <span className="text-faint">{t('Section')}</span>}</div>
                  )}
                </div>
                {only && (
                  <div
                    data-tip={t('Resize')}
                    className="absolute rounded-sm border-solid border-info bg-surface cursor-nwse-resize"
                    style={{ right: -6 / cam.z, bottom: -6 / cam.z, width: 12 / cam.z, height: 12 / cam.z, borderWidth: 1.5 / cam.z }}
                    onPointerDown={(e) => startResize(e, n)}
                  />
                )}
              </div>
            )
          })}
          {boards.map((b) => {
            const p = positions.get(b.id) ?? { x: 0, y: 0 }
            const d = drag?.keys.has(keyOf('board', b.id)) ? drag : null
            const x = p.x + (d?.dx ?? 0)
            const y = p.y + (d?.dy ?? 0)
            const sel = selSet.has(keyOf('board', b.id))
            const src = `leitstand-artifact://${artifactId}/${current ? '' : `@v${version}/`}boards/${b.id}.html?v=${version}`
            return (
              <div key={b.id} className="absolute" style={{ left: x, top: y, width: b.width, height: b.height }} data-board={b.id}>
                {/* Title in fixed screen size above the board */}
                <div
                  className="group/title absolute bottom-full left-0 flex origin-bottom-left items-center gap-1.5 pb-1.5 whitespace-nowrap"
                  style={{ transform: `scale(${1 / cam.z})`, maxWidth: b.width * cam.z > 80 ? undefined : 160 }}
                  onPointerDown={(e) => startDrag(e, 'board', b.id)}
                  onDoubleClick={() => onOpen(b.id)}
                  onContextMenu={(e) => boardContext(e, b)}
                >
                  <span className={`truncate text-[12px] font-medium ${sel ? 'text-info' : 'text-muted'}`} style={{ maxWidth: Math.max(60, b.width * cam.z - 40) }}>
                    {b.name}
                  </span>
                  {b.locked && <Lock size={11} className="flex-none text-faint" aria-label={t('Locked')} />}
                  <button
                    type="button"
                    aria-label={t('Open {title}', { title: b.name })}
                    data-tip={t('Open (Enter)')}
                    className="flex h-5 w-5 items-center justify-center rounded text-muted opacity-0 group-hover/title:opacity-100 hover:bg-hover hover:text-ink"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => onOpen(b.id)}
                  >
                    <Maximize2 size={11} />
                  </button>
                </div>
                <div
                  className={`h-full w-full overflow-hidden bg-white shadow-[0_1px_4px_rgba(0,0,0,0.12)] ${sel ? 'outline-2 outline-info' : 'hover:outline-1 hover:outline-info/60'}`}
                  style={{ outlineWidth: sel ? 2 / cam.z : 1 / cam.z }}
                  onPointerDown={(e) => startDrag(e, 'board', b.id)}
                  onDoubleClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    onOpen(b.id, { x: Math.round((e.clientX - r.left) / cam.z), y: Math.round((e.clientY - r.top) / cam.z) })
                  }}
                  onContextMenu={(e) => boardContext(e, b)}
                >
                  {editBoard === b.id ? (
                    <div
                      ref={stageSlot}
                      data-edit-stage=""
                      className="h-full w-full"
                      style={{ outline: `${2 / cam.z}px solid var(--c-info)` }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onContextMenu={(e) => e.stopPropagation()}
                    />
                  ) : visible(x, y, b.width, b.height) && (
                    <iframe key={src} title={b.name} src={src} sandbox="allow-scripts" tabIndex={-1} loading="lazy" className="pointer-events-none h-full w-full border-0 bg-white" />
                  )}
                </div>
                {/* Comment pins in fixed screen size, tip on the spot */}
                {comments.map((c) =>
                  c.pin?.board === b.id && editBoard !== b.id && (showResolved || !c.resolvedAt) ? (
                    <div key={c.id} className="absolute" style={{ left: Math.min(c.pin.x, b.width), top: Math.min(c.pin.y, b.height), transform: `scale(${1 / cam.z})`, transformOrigin: '0 0' }}>
                      <PinDot
                        n={numbers.get(c.id) ?? 0}
                        resolved={!!c.resolvedAt}
                        draft={c.draft}
                        active={card?.id === c.id}
                        label={t('Comment {n}: {text}', { n: numbers.get(c.id) ?? '', text: c.body.slice(0, 60) })}
                        onClick={(e) => {
                          setComposer(null)
                          setCard(card?.id === c.id ? null : { id: c.id, sx: e.clientX, sy: e.clientY })
                        }}
                      />
                    </div>
                  ) : null
                )}
                {composer?.board === b.id && (
                  <div className="pointer-events-none absolute" style={{ left: composer.x, top: composer.y, transform: `scale(${1 / cam.z})`, transformOrigin: '0 0' }}>
                    <PinDot n={nextNumber} resolved={false} active label={t('New comment')} onClick={() => undefined} />
                  </div>
                )}
              </div>
            )
          })}
          {/* Connectors: line from edge to edge, stroke width independent of zoom; wide invisible hit area */}
          {lines.length > 0 && (
            <svg
              className="pointer-events-none absolute text-muted"
              overflow="visible"
              style={{ left: view.x - view.w, top: view.y - view.h, width: view.w * 3, height: view.h * 3 }}
              viewBox={`${view.x - view.w} ${view.y - view.h} ${view.w * 3} ${view.h * 3}`}
            >
              <defs>
                <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0,0 L10,5 L0,10 z" fill="currentColor" />
                </marker>
                <marker id={`${markerId}s`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0,0 L10,5 L0,10 z" fill="var(--c-info)" />
                </marker>
              </defs>
              {lines.map(({ n, l }) => {
                const sel = selSet.has(keyOf('note', n.id))
                return (
                  <g key={n.id}>
                    <line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={sel ? 'var(--c-info)' : 'currentColor'} strokeWidth={(sel ? 2.5 : 1.75) / cam.z} strokeLinecap="round" markerEnd={`url(#${markerId}${sel ? 's' : ''})`} />
                    <line
                      x1={l.x1}
                      y1={l.y1}
                      x2={l.x2}
                      y2={l.y2}
                      stroke="transparent"
                      strokeWidth={14 / cam.z}
                      style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
                      data-note={n.id}
                      onPointerDown={(e) => startDrag(e, 'note', n.id)}
                      onDoubleClick={() => !readOnly && setEditing(n.id)}
                      onContextMenu={(e) => noteContext(e, n)}
                    />
                  </g>
                )
              })}
            </svg>
          )}
          {rest.map((n) => {
            const d = drag?.keys.has(keyOf('note', n.id)) ? drag : null
            const sel = selSet.has(keyOf('note', n.id)) || connectFrom === n.id
            if (!isTextNote(n))
              return (
                <div
                  key={n.id}
                  data-note={n.id}
                  className={`absolute ${sel ? 'outline-2 outline-info' : 'hover:outline-1 hover:outline-info/60'}`}
                  style={{ left: n.x + (d?.dx ?? 0), top: n.y + (d?.dy ?? 0), width: n.width, height: n.height ?? n.width, outlineWidth: sel ? 2 / cam.z : 1 / cam.z, outlineOffset: 4 / cam.z }}
                  onPointerDown={(e) => startDrag(e, 'note', n.id)}
                  onContextMenu={(e) => noteContext(e, n)}
                >
                  <FreeShape n={n} z={cam.z} />
                </div>
              )
            // Sticky note: color from the palette; without a color yellow on the whiteboard, otherwise as before
            const color = n.kind === 'note' ? (n.color ?? (whiteboard ? 'yellow' : undefined)) : undefined
            return (
              <div
                key={n.id}
                data-note={n.id}
                className={`absolute ${n.kind === 'note' ? `min-h-[120px] rounded-md p-4 text-[18px] leading-snug shadow-[0_1px_3px_rgba(0,0,0,0.12)] ${color ? NOTE_COLORED : 'bg-[color-mix(in_srgb,var(--c-warn)_28%,var(--c-bg))]'}` : 'text-[40px] leading-tight font-semibold'} text-ink ${sel ? 'outline-2 outline-info' : ''}`}
                style={{ ...paletteVars(color), left: n.x + (d?.dx ?? 0), top: n.y + (d?.dy ?? 0), width: n.width, outlineWidth: sel ? 2 / cam.z : undefined, borderWidth: color ? 1 / cam.z : undefined }}
                onPointerDown={(e) => editing !== n.id && startDrag(e, 'note', n.id)}
                onDoubleClick={() => !readOnly && setEditing(n.id)}
                onContextMenu={(e) => noteContext(e, n)}
              >
                {editing === n.id ? (
                  <NoteEditor
                    value={n.text}
                    onDone={(text) => {
                      setEditing(null)
                      if (!text.trim()) onNotes(removeNotes(new Set([n.id])))
                      else if (text !== n.text) onNotes(notes.map((x) => (x.id === n.id ? { ...x, text } : x)))
                      host.current?.focus()
                    }}
                  />
                ) : (
                  <div className="whitespace-pre-wrap">{n.text || <span className="text-faint">{t('Note')}</span>}</div>
                )}
              </div>
            )
          })}
          {/* Connector labels above the elements */}
          {lines.map(({ n, l }) =>
            editing === n.id || n.text ? (
              <div
                key={`label:${n.id}`}
                className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-md border-solid bg-surface px-2 py-0.5 text-[15px] leading-snug text-ink ${selSet.has(keyOf('note', n.id)) ? 'border-info' : 'border-line'} ${editing === n.id ? 'min-w-[180px]' : 'whitespace-nowrap'}`}
                style={{ left: l.mx, top: l.my, borderWidth: 1 / cam.z }}
                onPointerDown={(e) => editing !== n.id && startDrag(e, 'note', n.id)}
                onDoubleClick={() => !readOnly && setEditing(n.id)}
                onContextMenu={(e) => noteContext(e, n)}
              >
                {editing === n.id ? (
                  <NoteEditor
                    value={n.text}
                    singleLine
                    label={t('Label connector')}
                    onDone={(text) => {
                      setEditing(null)
                      const label = text.trim()
                      if (label !== n.text) onNotes(notes.map((x) => (x.id === n.id ? { ...x, text: label } : x)))
                      host.current?.focus()
                    }}
                  />
                ) : (
                  n.text
                )}
              </div>
            ) : null
          )}
          {/* Whiteboard: comment pins on the canvas, in fixed screen size */}
          {/* Pins on an element move along (position + offset, also while dragging and resizing); if the element is missing, the
              pin stands dimmed at the position last seen here, otherwise at the one where it was placed */}
          {whiteboard &&
            comments.map((c) => {
              if (c.pin?.board !== WHITEBOARD_PIN_BOARD || c.parentId || (!showResolved && c.resolvedAt)) return null
              const p = whiteboardPinPosition(c.pin, (id) => {
                const n = byId.get(id)
                return n ? liveRect(n) : undefined
              })
              const seen = pinSeen.current.get(c.id)
              if (p.state === 'attached') pinSeen.current.set(c.id, { x: p.x, y: p.y })
              const at = p.state === 'detached' && seen ? seen : p
              return (
                <div key={c.id} className="absolute z-10" data-pin-id={c.id} style={{ left: at.x, top: at.y, transform: `scale(${1 / cam.z})`, transformOrigin: '0 0' }}>
                  <PinDot
                    n={numbers.get(c.id) ?? 0}
                    resolved={!!c.resolvedAt}
                    draft={c.draft}
                    dimmed={p.state === 'detached'}
                    active={card?.id === c.id}
                    label={p.state === 'detached' ? t('Comment {n}: {text} (element removed)', { n: numbers.get(c.id) ?? '', text: c.body.slice(0, 60) }) : t('Comment {n}: {text}', { n: numbers.get(c.id) ?? '', text: c.body.slice(0, 60) })}
                    onClick={(e) => {
                      setComposer(null)
                      setCard(card?.id === c.id ? null : { id: c.id, sx: e.clientX, sy: e.clientY })
                    }}
                  />
                </div>
              )
            })}
          {whiteboard && composer?.board === WHITEBOARD_PIN_BOARD && (
            <div className="pointer-events-none absolute z-10" style={{ left: composer.x, top: composer.y, transform: `scale(${1 / cam.z})`, transformOrigin: '0 0' }}>
              <PinDot n={nextNumber} resolved={false} active label={t('New comment')} onClick={() => undefined} />
            </div>
          )}
          {sketch && <SketchPreview s={sketch} z={cam.z} />}
          {/* Guides while dragging, across the visible viewport */}
          {drag?.gx !== undefined && <div className="pointer-events-none absolute bg-danger" style={{ left: drag.gx, top: view.y - view.h, width: 1 / cam.z, height: view.h * 3 }} />}
          {drag?.gy !== undefined && <div className="pointer-events-none absolute bg-danger" style={{ top: drag.gy, left: view.x - view.w, height: 1 / cam.z, width: view.w * 3 }} />}
          {marquee && (
            <div
              className="pointer-events-none absolute border-info bg-info/10"
              style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0), borderWidth: 1 / cam.z, borderStyle: 'solid' }}
            />
          )}
        </div>
        {whiteboard
          ? !notes.length && (
              <div className="pointer-events-none absolute inset-0 m-auto flex items-center justify-center text-[13px] text-muted">
                {readOnly ? t('Empty whiteboard') : t('Empty whiteboard: note with N, section with F, text with T, connect with X')}
              </div>
            )
          : !boards.length && <div className="absolute inset-0 m-auto flex items-center justify-center text-[13px] text-muted">{t('This canvas is empty.')}</div>}
        {tool === 'connect' && (
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-md border border-line-soft bg-surface px-2.5 py-1 text-[12.5px] text-muted shadow-[0_2px_10px_rgba(0,0,0,0.12)]">
            {connectFrom ? t('Click the target · Esc cancels') : t('Connect: click the start · Esc cancels')}
          </div>
        )}
        {colorTarget && colorBarAt && (
          <div
            className="absolute flex items-center gap-1 rounded-lg border border-line-soft bg-surface px-2 py-1.5 shadow-[0_2px_10px_rgba(0,0,0,0.12)]"
            style={colorBarAt}
            onPointerDown={(e) => e.stopPropagation()}
            role="toolbar"
            aria-label={t('Color')}
          >
            {colorTarget.kind === 'frame' && (
              <button type="button" aria-label={t('Neutral')} data-tip={t('Neutral')} aria-pressed={!colorTarget.color} className={`rounded-full ${!colorTarget.color ? 'ring-2 ring-info ring-offset-1 ring-offset-surface' : ''}`} onClick={() => setColor(null)}>
                <ColorDot color={null} size={16} />
              </button>
            )}
            {NOTE_COLORS.map((c) => {
              const on = (colorTarget.color ?? (colorTarget.kind === 'note' ? 'yellow' : null)) === c
              return (
                <button key={c} type="button" aria-label={t(NOTE_PALETTE[c].label)} data-tip={t(NOTE_PALETTE[c].label)} aria-pressed={on} className={`rounded-full ${on ? 'ring-2 ring-info ring-offset-1 ring-offset-surface' : ''}`} onClick={() => setColor(c)}>
                  <ColorDot color={c} size={16} />
                </button>
              )
            })}
          </div>
        )}
        {find && (
          <div
            className="absolute top-3 right-3 flex h-8 items-center gap-1 rounded-lg border border-line-soft bg-surface pr-1 pl-2 text-[12.5px] shadow-[0_2px_10px_rgba(0,0,0,0.12)]"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Search size={13} className="flex-none text-muted" />
            <input
              ref={findInput}
              autoFocus
              value={find.q}
              placeholder={t('Search')}
              aria-label={t('Search whiteboard')}
              className="h-6 w-44 min-w-0 bg-transparent text-ink outline-none placeholder:text-faint"
              onChange={(e) => setFind({ q: e.target.value, at: -1 })}
              onKeyDown={(e) => {
                e.stopPropagation() // Letters are text here, not tools
                if (e.key === 'Enter') {
                  e.preventDefault()
                  stepFind(e.shiftKey ? -1 : 1)
                } else if (e.key === 'Escape') {
                  e.preventDefault() // otherwise the page closes
                  closeFind()
                }
              }}
            />
            <span className="min-w-[44px] px-1 text-right text-muted tabular-nums">{find.q.trim() ? (hits.length ? `${Math.min(find.at + 1, hits.length)} / ${hits.length}` : t('None')) : ''}</span>
            <button type="button" aria-label={t('Close search')} data-tip="Esc" className="flex h-6 w-6 items-center justify-center rounded text-muted hover:bg-hover hover:text-ink" onClick={closeFind}>
              <X size={13} />
            </button>
          </div>
        )}
        {noteCtx.element}
        {/* Multi-selection or group: group and ungroup also without the keyboard */}
        {onCluster && !readOnly && !drag && (selSet.size > 1 || (primaryKey && clusterOf(primaryKey))) && (
          <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-line-soft bg-surface px-2 py-1 text-[12.5px] shadow-[0_2px_10px_rgba(0,0,0,0.12)]" onPointerDown={(e) => e.stopPropagation()}>
            <span className="px-1 text-muted tabular-nums">{t('{count} selected', { count: selSet.size })}</span>
            {selSet.size > 1 && !([...selSet].every((k) => clusterOf(k) && clusterOf(k) === clusterOf(primaryKey!))) && (
              <button type="button" data-tip="⌘G" className="flex h-7 items-center gap-1 rounded-md px-2 text-ink hover:bg-hover" onClick={() => groupSelection(`g${Date.now().toString(36)}`)}>
                <Group size={13} /> {t('Group', undefined, 'verb')}
              </button>
            )}
            {[...selSet].some((k) => clusterOf(k)) && (
              <button type="button" data-tip="⇧⌘G" className="flex h-7 items-center gap-1 rounded-md px-2 text-ink hover:bg-hover" onClick={() => groupSelection(null)}>
                <Ungroup size={13} /> {t('Ungroup')}
              </button>
            )}
          </div>
        )}
        {ctx.element}
        {composer && (
          <CommentComposer
            x={composer.sx}
            y={composer.sy}
            target={composer.board === WHITEBOARD_PIN_BOARD ? (composer.target ? t('“{host}”', { host: composer.target }) : t('Whiteboard')) : (boards.find((b) => b.id === composer.board)?.name ?? null)}
            sendTo={sendTo}
            onSend={(text, draft) => onComment(composer.board, composer.x, composer.y, text, draft, composer.anchor ?? null, composer.target ?? null)}
            onClose={() => {
              setComposer(null)
              host.current?.focus()
            }}
          />
        )}
        {card && comments.find((c) => c.id === card.id) && (
          <CommentCard x={card.sx} y={card.sy} n={numbers.get(card.id) ?? 0} comment={comments.find((c) => c.id === card.id)!}
            thread={comments.filter((c) => c.parentId === card.id)}
            boardName={whiteboard ? t('Whiteboard') : boards.find((b) => b.id === comments.find((c) => c.id === card.id)?.pin?.board)?.name}
            readOnly={!canComment}
            onChanged={onCommentsChanged}
            onClose={() => { setCard(null); host.current?.focus() }}
          />
        )}
      </div>
      </div>
    </div>
  )
}

export const isTextNote = (n: DesignNote | undefined) => !!n && (n.kind === 'note' || n.kind === 'heading')

/** Palette colors as CSS variables; the classes below mix them with the background in dark mode */
const paletteVars = (c: NoteColor | undefined): CSSProperties =>
  c ? ({ '--note-bg': NOTE_PALETTE[c].bg, '--note-border': NOTE_PALETTE[c].border } as CSSProperties) : {}
const NOTE_COLORED =
  'border-solid border-[var(--note-border)] bg-[var(--note-bg)] dark:border-[color-mix(in_srgb,var(--note-border)_55%,var(--c-bg))] dark:bg-[color-mix(in_srgb,var(--note-bg)_40%,var(--c-bg))]'
const FRAME_COLORED =
  'border-[var(--note-border)] bg-[color-mix(in_srgb,var(--note-bg)_55%,transparent)] dark:border-[color-mix(in_srgb,var(--note-border)_50%,var(--c-bg))] dark:bg-[color-mix(in_srgb,var(--note-bg)_16%,var(--c-bg))]'

/** Color dot for menu and color bar; null = neutral (area without color) */
function ColorDot({ color, size = 12 }: { color: NoteColor | null; size?: number }) {
  return (
    <span
      aria-hidden
      className={`block flex-none rounded-full border border-solid ${color ? NOTE_COLORED : 'border-line bg-[color-mix(in_srgb,var(--c-line)_30%,var(--c-bg))]'}`}
      style={{ ...paletteVars(color ?? undefined), width: size, height: size }}
    />
  )
}

/** Stroke width in screen pixels, independent of zoom */
const STROKE = 2
const MAX_SIZE = 8000

/** Drawn shape or pen line as an element: frame = bounding rectangle, points relative to it */
function sketchToNote(s: Sketch, id: string, group: string | null): DesignNote | null {
  const xs = s.pts.filter((_, i) => i % 2 === 0)
  const ys = s.pts.filter((_, i) => i % 2 === 1)
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  const w = Math.max(...xs) - x
  const h = Math.max(...ys) - y
  if (Math.hypot(w, h) < 6) return null // only clicked
  // At most 8000 × 8000 as when saving; when zoomed out very far the rest is cut off
  const rel = s.pts.map((v, i) => Math.min(MAX_SIZE, Math.round(v - (i % 2 ? y : x))))
  const base = { id, group, text: '', x: Math.round(x), y: Math.round(y), width: Math.min(MAX_SIZE, Math.max(1, Math.round(w))), height: Math.min(MAX_SIZE, Math.max(1, Math.round(h))) }
  if (s.kind === 'pen') return { ...base, kind: 'drawing', points: thin(rel) }
  return s.shape === 'arrow' ? { ...base, kind: 'shape', shape: 'arrow', points: rel.slice(0, 4) } : { ...base, kind: 'shape', shape: s.shape }
}

/** Thin out a pen line: points closer than 2 px to their predecessor are dropped, at most 2000 */
function thin(pts: number[]): number[] {
  const out = [pts[0], pts[1]]
  for (let i = 2; i < pts.length; i += 2) if (Math.hypot(pts[i] - out[out.length - 2], pts[i + 1] - out[out.length - 1]) >= 2) out.push(pts[i], pts[i + 1])
  if (out.length < 4) out.push(pts[pts.length - 2], pts[pts.length - 1])
  return out.length > 4000 ? out.filter((_, i) => Math.floor(i / 2) % Math.ceil(out.length / 4000) === 0) : out
}

const pathOf = (pts: number[]) => pts.reduce((d, v, i) => d + (i % 2 ? `,${v}` : `${i ? ' L' : 'M'}${v}`), '')

function Arrow({ pts, z }: { pts: number[]; z: number }) {
  const [x0, y0, x1, y1] = pts
  const a = Math.atan2(y1 - y0, x1 - x0)
  const len = Math.min(Math.hypot(x1 - x0, y1 - y0) * 0.4, 12 / z)
  const head = [a - 0.45, a + 0.45].map((t) => `${x1 - len * Math.cos(t)},${y1 - len * Math.sin(t)}`)
  return (
    <>
      <line x1={x0} y1={y0} x2={x1} y2={y1} />
      <polyline points={`${head[0]} ${x1},${y1} ${head[1]}`} />
    </>
  )
}

function FreeShape({ n, z }: { n: DesignNote; z: number }) {
  const w = n.width
  const h = n.height ?? n.width
  const svg = (
    <svg width={w} height={h} overflow="visible" className="block text-ink" fill="none" stroke={n.stroke ?? 'currentColor'} strokeWidth={STROKE / z} strokeLinecap="round" strokeLinejoin="round" aria-label={n.kind === 'drawing' ? t('Drawing') : t(SHAPE_LABEL[n.shape ?? 'rect'])}>
      {n.kind === 'drawing' && n.points && <path d={pathOf(n.points)} />}
      {n.shape === 'rect' && <rect x={0} y={0} width={w} height={h} rx={6} fill={n.fill ?? 'none'} />}
      {n.shape === 'ellipse' && <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} fill={n.fill ?? 'none'} />}
      {n.shape === 'arrow' && n.points && <Arrow pts={n.points} z={z} />}
    </svg>
  )
  // Text in rectangle/ellipse (from whiteboard_create) centered on top
  if (!n.text || n.kind !== 'shape' || n.shape === 'arrow') return svg
  return (
    <div className="relative" style={{ width: w, height: h }}>
      {svg}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden px-3 text-center text-[16px] leading-snug whitespace-pre-wrap text-ink">{n.text}</div>
    </div>
  )
}

function SketchPreview({ s, z }: { s: Sketch; z: number }) {
  if (s.kind === 'board') {
    const [x0, y0, x1, y1] = s.pts
    const w = Math.round(Math.abs(x1 - x0))
    const h = Math.round(Math.abs(y1 - y0))
    return (
      <div className="pointer-events-none absolute border-info bg-white/70" style={{ left: Math.min(x0, x1), top: Math.min(y0, y1), width: w, height: h, borderWidth: 1 / z, borderStyle: 'solid' }}>
        <span className="absolute top-full left-1/2 mt-1 rounded bg-info px-1.5 text-[11px] whitespace-nowrap text-white tabular-nums" style={{ transform: `translateX(-50%) scale(${1 / z})`, transformOrigin: 'top center' }}>
          {w} × {h}
        </span>
      </div>
    )
  }
  const n = sketchToNote(s, 'preview', null)
  if (!n) return null
  return (
    <div className="pointer-events-none absolute opacity-70" style={{ left: n.x, top: n.y, width: n.width, height: n.height }}>
      <FreeShape n={n} z={z} />
    </div>
  )
}

/** Text of an element in place; singleLine (heading of an area, label): Enter applies. */
function NoteEditor({ value, onDone, singleLine = false, label }: { value: string; onDone: (v: string) => void; singleLine?: boolean; label?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const finish = (v: string) => {
    if (done.current) return
    done.current = true
    onDone(v)
  }
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const f = requestAnimationFrame(() => {
      el.focus()
      el.select()
    })
    // If the field disappears without blur (canvas switched), apply anyway
    return () => {
      cancelAnimationFrame(f)
      finish(el.value)
    }
  }, [])
  const grow = () => {
    const el = ref.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = `${el.scrollHeight}px`
    }
  }
  useLayoutEffect(grow, [])
  return (
    <textarea
      ref={ref}
      aria-label={label ?? t('Edit note')}
      defaultValue={value}
      rows={1}
      onInput={grow}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' || (e.key === 'Enter' && (singleLine || e.metaKey || e.ctrlKey))) {
          e.preventDefault()
          finish(e.currentTarget.value)
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
      className="block w-full resize-none overflow-hidden bg-transparent outline-none"
      style={{ font: 'inherit', lineHeight: 'inherit' }}
    />
  )
}
