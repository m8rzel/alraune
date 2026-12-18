import { keyBelongsElsewhere } from '../../lib/keys'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Hand, Heading, Maximize2, MessageSquarePlus, MousePointer2, StickyNote, ChevronDown } from 'lucide-react'
import type { ArtifactComment, DesignBoard, DesignNote } from '@shared/api/hub'
import { CommentCard, CommentComposer, PinDot } from './DesignComments'
import { MenuButton, useContextMenu, type MenuEntry } from '../Menu'

export type CanvasSel = { kind: 'board' | 'note'; id: string } | null
type Cam = { x: number; y: number; z: number }
type Tool = 'select' | 'hand' | 'note' | 'heading' | 'comment'
type Box = { x: number; y: number; w: number; h: number }

const MIN_Z = 0.04
const MAX_Z = 3
const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z))

/**
 * Leinwand einer Gruppe: alle Boards nebeneinander, dazu Notizzettel und Überschriften – wie eine Seite in Claude Design.
 * Verschieben mit Hand, Leertaste oder Scrollen, Zoom mit Cmd/Strg + Scrollen; Boards und Notizen per Ziehen anordnen.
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
  boardMenu,
  onMove,
  onNotes,
  comments,
  numbers,
  showResolved,
  sendTo,
  onComment,
  onCommentsChanged
}: {
  artifactId: string
  version: number
  current: boolean
  boards: DesignBoard[]
  positions: Map<string, { x: number; y: number }>
  notes: DesignNote[]
  selected: CanvasSel
  /** Board, auf das die Ansicht springen soll (wechselt mit jedem Klick in der Liste) */
  focus: { id: string; n: number } | null
  leading: ReactNode
  trailing: ReactNode
  onSelect: (s: CanvasSel) => void
  onOpen: (boardId: string) => void
  /** Rechtsklick auf ein Board; „Kommentieren“ ergänzt die Leinwand selbst */
  boardMenu: (b: DesignBoard) => MenuEntry[]
  onMove: (moves: { id: string; x: number; y: number }[]) => void
  onNotes: (next: DesignNote[]) => void
  /** Kommentare des Designs (mit Pin werden sie auf ihrem Board gezeigt) */
  comments: ArtifactComment[]
  numbers: Map<string, number>
  showResolved: boolean
  /** „an den Thread …“ / „in den Projekt-Chat“ */
  sendTo: string
  onComment: (board: string, x: number, y: number, text: string, draft: boolean) => Promise<boolean>
  onCommentsChanged: () => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [cam, setCam] = useState<Cam>({ x: 40, y: 60, z: 0.25 })
  const [tool, setTool] = useState<Tool>('select')
  const [space, setSpace] = useState(false)
  const [drag, setDrag] = useState<{ kind: 'board' | 'note'; id: string; dx: number; dy: number } | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [composer, setComposer] = useState<{ board: string; x: number; y: number; sx: number; sy: number } | null>(null)
  const [card, setCard] = useState<{ id: string; sx: number; sy: number } | null>(null)
  const readOnly = !current
  // Rechtsklick auf ein Board: Menü des Viewers plus „Kommentieren“
  const menuFor = useRef<DesignBoard | null>(null)
  const ctx = useContextMenu(() => {
    const b = menuFor.current
    if (!b) return []
    const comment: MenuEntry = {
      id: 'comment',
      label: 'Kommentieren',
      icon: <MessageSquarePlus size={14} />,
      disabled: readOnly,
      onSelect: () => {
        setTool('comment')
        requestAnimationFrame(() => host.current?.focus()) // Esc soll das Werkzeug beenden, nicht die Seite
      }
    }
    const items = boardMenu(b)
    const at = items.findIndex((e) => 'id' in e && e.id === 'chat')
    return at < 0 ? [...items, { kind: 'separator' }, comment] : [...items.slice(0, at + 1), comment, ...items.slice(at + 1)]
  }, 220)
  const boardContext = (e: React.MouseEvent, b: DesignBoard) => {
    menuFor.current = b
    onSelect({ kind: 'board', id: b.id })
    ctx.onContextMenu(e)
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
    for (const n of notes) out.push({ x: n.x, y: n.y, w: n.width, h: n.kind === 'heading' ? 60 : 140 })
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

  // Beim ersten Anzeigen und beim Wechsel der Leinwand alles einpassen
  const key = boards.map((b) => b.id).join(',')
  useEffect(() => {
    fitted.current = false
  }, [key.split(',')[0]])
  useEffect(() => {
    if (fitted.current || !size.w) return
    fitted.current = true
    fitAll()
  }, [size.w, fitAll])
  useEffect(() => {
    if (!focus) return
    const b = boards.find((x) => x.id === focus.id)
    const p = b && positions.get(b.id)
    if (b && p) return fitTo([{ x: p.x, y: p.y, w: b.width, h: b.height }])
    // Notiz bzw. Überschrift aus den Ebenen: mit etwas Umgebung hinzoomen (fitTo geht nie über 100 %)
    const n = notes.find((x) => x.id === focus.id)
    if (n) fitTo([{ x: n.x - 160, y: n.y - 120, w: n.width + 320, h: 360 }])
  }, [focus?.n])

  const zoomAt = (factor: number, sx = size.w / 2, sy = size.h / 2) =>
    setCam((c) => {
      const z = clampZ(c.z * factor)
      const k = z / c.z
      return { z, x: sx - (sx - c.x) * k, y: sy - (sy - c.y) * k }
    })

  // Scrollen verschiebt, Cmd/Strg + Scrollen (und Zwei-Finger-Zoom) zoomt um den Zeiger
  useEffect(() => {
    const el = host.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect()
        zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top)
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
  const startPan = (e: React.PointerEvent) => {
    const start = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y }
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => setCam((c) => ({ ...c, x: start.cx + ev.clientX - start.x, y: start.cy + ev.clientY - start.y }))
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  const onBackground = (e: React.PointerEvent) => {
    host.current?.focus()
    if (e.button === 1 || panning) return startPan(e)
    if (e.button !== 0) return
    if ((tool === 'note' || tool === 'heading') && !readOnly) {
      e.preventDefault() // kein mousedown hinterher, das den Fokus vom neuen Textfeld zurück auf die Leinwand holt
      const p = toWorld(e.clientX, e.clientY)
      const id = `n${Date.now().toString(36)}`
      const n: DesignNote = { id, group: boards[0]?.group ?? null, kind: tool, text: tool === 'heading' ? 'Überschrift' : '', x: Math.round(p.x), y: Math.round(p.y), width: tool === 'heading' ? 600 : 240 }
      onNotes([...notes, n])
      onSelect({ kind: 'note', id })
      setEditing(id)
      setTool('select')
      return
    }
    onSelect(null)
  }

  /** Ziehen eines Boards oder einer Notiz; ohne Bewegung ist es ein Klick (Auswahl). */
  const startDrag = (e: React.PointerEvent, kind: 'board' | 'note', id: string) => {
    if (tool === 'comment' && e.button === 0 && !space) {
      e.stopPropagation()
      e.preventDefault()
      const b = kind === 'board' ? boards.find((x) => x.id === id) : null
      const p = b && positions.get(b.id)
      if (!b || !p || readOnly) return
      const w = toWorld(e.clientX, e.clientY)
      setCard(null)
      setComposer({ board: b.id, x: Math.round(Math.min(b.width, Math.max(0, w.x - p.x))), y: Math.round(Math.max(0, w.y - p.y)), sx: e.clientX, sy: e.clientY })
      return
    }
    if (tool === 'note' || tool === 'heading') {
      e.stopPropagation() // Notizen lassen sich überall ablegen, auch über einem Board
      return onBackground(e)
    }
    if (e.button === 1 || panning) return startPan(e)
    if (e.button !== 0) return
    e.stopPropagation()
    host.current?.focus()
    onSelect({ kind, id })
    if (readOnly) return
    const sx = e.clientX
    const sy = e.clientY
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    let moved = false
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - sx) / cam.z
      const dy = (ev.clientY - sy) / cam.z
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 3) return
      moved = true
      setDrag({ kind, id, dx, dy })
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      setDrag(null)
      if (!moved) return
      const dx = Math.round((ev.clientX - sx) / cam.z)
      const dy = Math.round((ev.clientY - sy) / cam.z)
      if (kind === 'note') return onNotes(notes.map((n) => (n.id === id ? { ...n, x: n.x + dx, y: n.y + dy } : n)))
      const p = positions.get(id)
      if (p) onMove([{ id, x: p.x + dx, y: p.y + dy }])
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  /** Pfeiltasten: in Lesereihenfolge (Zeilen von oben nach unten, darin von links nach rechts) zum nächsten Board. */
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
  // Auch ohne Klick in die Fläche: liegt der Fokus nirgends, gehören die Pfeiltasten der Leinwand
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

  const onKey = (e: React.KeyboardEvent) => {
    if (editing || (e.target as HTMLElement).tagName === 'TEXTAREA') return
    const k = e.key.toLowerCase()
    if (e.key === ' ') {
      e.preventDefault()
      setSpace(true)
    } else if (e.shiftKey && (e.key === '!' || e.code === 'Digit1')) fitAll()
    else if (e.metaKey || e.ctrlKey) {
      if (k === '=' || k === '+') {
        e.preventDefault()
        zoomAt(1.25)
      } else if (k === '-') {
        e.preventDefault()
        zoomAt(0.8)
      } else if (k === '0') {
        e.preventDefault()
        zoomAt(1 / cam.z)
      }
    } else if (k === 'v') setTool('select')
    else if (k === 'h') setTool('hand')
    else if (k === 'n' && !readOnly) setTool('note')
    else if (k === 't' && !readOnly) setTool('heading')
    else if (k === 'c' && !readOnly) setTool('comment')
    else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key) && boards.length) {
      e.preventDefault()
      stepBoard(e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'Enter' && selected?.kind === 'board') onOpen(selected.id)
    else if (e.key === 'Enter' && selected?.kind === 'note' && !readOnly) setEditing(selected.id)
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected?.kind === 'note' && !readOnly) {
      onNotes(notes.filter((n) => n.id !== selected.id))
      onSelect(null)
    } else if (e.key === 'Escape' && (selected || tool !== 'select')) {
      e.preventDefault() // sonst schließt die Seite
      setTool('select')
      onSelect(null)
    }
  }

  // Nur Boards im sichtbaren Ausschnitt laden (großzügiger Rand), der Rest ist eine leere Fläche
  const view = { x: -cam.x / cam.z, y: -cam.y / cam.z, w: size.w / cam.z, h: size.h / cam.z }
  const visible = (x: number, y: number, w: number, h: number) =>
    x + w > view.x - view.w / 2 && x < view.x + view.w * 1.5 && y + h > view.y - view.h / 2 && y < view.y + view.h * 1.5

  const toolBtn = (t: Tool, label: string, icon: ReactNode, key: string) => (
    <button
      key={t}
      type="button"
      aria-label={label}
      aria-pressed={tool === t}
      data-tip={`${label} (${key})`}
      disabled={readOnly && (t === 'note' || t === 'heading' || t === 'comment')}
      onClick={() => setTool(t)}
      className={`flex h-7 w-7 items-center justify-center rounded-md disabled:opacity-40 ${tool === t ? 'bg-hover text-ink' : 'text-muted hover:bg-hover hover:text-ink'}`}
    >
      {icon}
    </button>
  )
  const zoomBtn = 'flex h-7 items-center gap-1 rounded-md px-2 text-[12.5px] text-muted tabular-nums hover:bg-hover hover:text-ink'
  const cursor = panning ? 'cursor-grab active:cursor-grabbing' : tool === 'note' || tool === 'heading' || tool === 'comment' ? 'cursor-crosshair' : 'cursor-default'
  const nextNumber = numbers.size + 1

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-9 flex-none items-center gap-1 border-b border-line-soft px-2">
        {leading}
        <div className="mx-1 h-4 w-px bg-line-soft" />
        {toolBtn('select', 'Auswählen', <MousePointer2 size={14} />, 'V')}
        {toolBtn('hand', 'Verschieben', <Hand size={14} />, 'H')}
        {toolBtn('note', 'Notiz', <StickyNote size={14} />, 'N')}
        {toolBtn('heading', 'Überschrift', <Heading size={14} />, 'T')}
        {toolBtn('comment', 'Kommentar', <MessageSquarePlus size={14} />, 'C')}
        <span className="ml-auto" />
        <MenuButton
          label="Zoom"
          placement="bottom-end"
          width={200}
          className={zoomBtn}
          items={[
            { id: 'fit', label: 'Alles einpassen', shortcut: '⇧1', onSelect: fitAll },
            ...(selected?.kind === 'board'
              ? [{ id: 'sel', label: 'Auswahl einpassen', onSelect: () => {
                  const b = boards.find((x) => x.id === selected.id)
                  const p = b && positions.get(b.id)
                  if (b && p) fitTo([{ x: p.x, y: p.y, w: b.width, h: b.height }])
                } }]
              : []),
            { kind: 'separator' },
            { id: 'in', label: 'Vergrößern', shortcut: '⌘+', onSelect: () => zoomAt(1.25) },
            { id: 'out', label: 'Verkleinern', shortcut: '⌘−', onSelect: () => zoomAt(0.8) },
            { id: '50', label: '50 %', onSelect: () => zoomAt(0.5 / cam.z) },
            { id: '100', label: '100 %', shortcut: '⌘0', onSelect: () => zoomAt(1 / cam.z) }
          ]}
        >
          {Math.round(cam.z * 100)} % <ChevronDown size={12} />
        </MenuButton>
        {trailing}
      </div>
      <div
        ref={host}
        tabIndex={0}
        role="application"
        aria-label="Leinwand"
        className={`relative min-h-0 flex-1 overflow-hidden bg-raised outline-none ${cursor}`}
        style={{ backgroundImage: 'radial-gradient(var(--c-line) 1px, transparent 1px)', backgroundSize: `${Math.max(8, 24 * cam.z)}px ${Math.max(8, 24 * cam.z)}px`, backgroundPosition: `${cam.x}px ${cam.y}px` }}
        onPointerDown={onBackground}
        onKeyDown={onKey}
        onKeyUp={(e) => e.key === ' ' && setSpace(false)}
        onBlur={() => setSpace(false)}
      >
        <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})` }}>
          {boards.map((b) => {
            const p = positions.get(b.id) ?? { x: 0, y: 0 }
            const d = drag?.kind === 'board' && drag.id === b.id ? drag : null
            const x = p.x + (d?.dx ?? 0)
            const y = p.y + (d?.dy ?? 0)
            const sel = selected?.kind === 'board' && selected.id === b.id
            const src = `leitstand-artifact://${artifactId}/${current ? '' : `@v${version}/`}boards/${b.id}.html?v=${version}`
            return (
              <div key={b.id} className="absolute" style={{ left: x, top: y, width: b.width, height: b.height }} data-board={b.id}>
                {/* Titel in fester Bildschirmgröße über dem Board */}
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
                  <button
                    type="button"
                    aria-label={`${b.name} öffnen`}
                    data-tip="Öffnen (Enter)"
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
                  onDoubleClick={() => onOpen(b.id)}
                  onContextMenu={(e) => boardContext(e, b)}
                >
                  {visible(x, y, b.width, b.height) && (
                    <iframe key={src} title={b.name} src={src} sandbox="allow-scripts" tabIndex={-1} loading="lazy" className="pointer-events-none h-full w-full border-0 bg-white" />
                  )}
                </div>
                {/* Kommentar-Pins in fester Bildschirmgröße, Spitze auf der Stelle */}
                {comments.map((c) =>
                  c.pin?.board === b.id && (showResolved || !c.resolvedAt) ? (
                    <div key={c.id} className="absolute" style={{ left: Math.min(c.pin.x, b.width), top: Math.min(c.pin.y, b.height), transform: `scale(${1 / cam.z})`, transformOrigin: '0 0' }}>
                      <PinDot
                        n={numbers.get(c.id) ?? 0}
                        resolved={!!c.resolvedAt}
                        draft={c.draft}
                        active={card?.id === c.id}
                        label={`Kommentar ${numbers.get(c.id) ?? ''}: ${c.body.slice(0, 60)}`}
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
                    <PinDot n={nextNumber} resolved={false} active label="Neuer Kommentar" onClick={() => undefined} />
                  </div>
                )}
              </div>
            )
          })}
          {notes.map((n) => {
            const d = drag?.kind === 'note' && drag.id === n.id ? drag : null
            const sel = selected?.kind === 'note' && selected.id === n.id
            return (
              <div
                key={n.id}
                data-note={n.id}
                className={`absolute ${n.kind === 'note' ? 'min-h-[120px] rounded-md bg-[color-mix(in_srgb,var(--c-warn)_28%,var(--c-bg))] p-4 text-[18px] leading-snug shadow-[0_1px_3px_rgba(0,0,0,0.12)]' : 'text-[40px] leading-tight font-semibold'} text-ink ${sel ? 'outline-2 outline-info' : ''}`}
                style={{ left: n.x + (d?.dx ?? 0), top: n.y + (d?.dy ?? 0), width: n.width, outlineWidth: sel ? 2 / cam.z : undefined }}
                onPointerDown={(e) => editing !== n.id && startDrag(e, 'note', n.id)}
                onDoubleClick={() => !readOnly && setEditing(n.id)}
              >
                {editing === n.id ? (
                  <NoteEditor
                    value={n.text}
                    onDone={(text) => {
                      setEditing(null)
                      if (!text.trim()) onNotes(notes.filter((x) => x.id !== n.id))
                      else if (text !== n.text) onNotes(notes.map((x) => (x.id === n.id ? { ...x, text } : x)))
                      host.current?.focus()
                    }}
                  />
                ) : (
                  <div className="whitespace-pre-wrap">{n.text || <span className="text-faint">Notiz</span>}</div>
                )}
              </div>
            )
          })}
        </div>
        {!boards.length && <div className="absolute inset-0 m-auto flex items-center justify-center text-[13px] text-muted">Diese Leinwand ist leer.</div>}
        {ctx.element}
        {composer && (
          <CommentComposer
            x={composer.sx}
            y={composer.sy}
            target={boards.find((b) => b.id === composer.board)?.name ?? null}
            sendTo={sendTo}
            onSend={(text, draft) => onComment(composer.board, composer.x, composer.y, text, draft)}
            onClose={() => {
              setComposer(null)
              host.current?.focus()
            }}
          />
        )}
        {card && comments.find((c) => c.id === card.id) && (
          <CommentCard x={card.sx} y={card.sy} n={numbers.get(card.id) ?? 0} comment={comments.find((c) => c.id === card.id)!}
            thread={comments.filter((c) => c.parentId === card.id)}
            boardName={boards.find((b) => b.id === comments.find((c) => c.id === card.id)?.pin?.board)?.name}
            onChanged={onCommentsChanged}
            onClose={() => { setCard(null); host.current?.focus() }}
          />
        )}
      </div>
    </div>
  )
}

function NoteEditor({ value, onDone }: { value: string; onDone: (v: string) => void }) {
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
    // Verschwindet das Feld ohne Blur (Leinwand gewechselt), trotzdem übernehmen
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
      aria-label="Notiz bearbeiten"
      defaultValue={value}
      onInput={grow}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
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
