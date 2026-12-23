// Designs in the link view, shown like in the app (src/renderer/src/components/hub/DesignViewer.tsx): canvas with all
// boards side by side plus notes, slides, whiteboard, playing in full screen – view only. Layout and geometry come from
// the app's own shared code (src/shared), so that link and app cannot drift apart.
// Foreign content: board HTML only goes into the frames from makeFrame (board-frame.js), everything else (names, notes)
// is inserted via textContent; elements of the canvas are checked by cleanNotes before they are drawn.
import { designGroups, designLayout, designOpensAsPage } from '../../src/shared/api/hub.ts'
import { NOTE_PALETTE, connectorLine, noteRect } from '../../src/shared/whiteboard.ts'
import { t } from './i18n.js'

const SVG = 'http://www.w3.org/2000/svg'
const MIN_Z = 0.04
const MAX_Z = 3
const clampZ = (z) => Math.min(MAX_Z, Math.max(MIN_Z, z))

function el(tag, className, text) {
  const e = document.createElement(tag)
  if (className) e.className = className
  if (text !== undefined) e.textContent = text
  return e
}

function svg(tag, attrs = {}) {
  const e = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v))
  return e
}

const ICONS = {
  play: 'M7 4.5v15l12-7.5z',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  restart: 'M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5',
  close: 'M6 6l12 12M18 6L6 18',
  minus: 'M6 12h12',
  plus: 'M6 12h12M12 6v12',
  expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
}

export function iconButton(icon, label, onClick, text) {
  const b = el('button', 'tool')
  b.type = 'button'
  b.setAttribute('aria-label', label)
  b.title = label
  const s = svg('svg', { viewBox: '0 0 24 24', width: 16, height: 16, fill: icon === 'play' ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })
  s.append(svg('path', { d: ICONS[icon] }))
  b.append(s)
  if (text) b.append(el('span', '', text))
  b.addEventListener('click', onClick)
  return b
}

const num = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1_000_000
const color = (v) => (typeof v === 'string' && /^#[0-9a-f]{3,8}$/i.test(v) ? v : undefined)

/** Elements of the canvas from the link (foreign): keep only well-formed ones, only known fields */
export function cleanNotes(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const n of raw.slice(0, 5000)) {
    if (!n || typeof n !== 'object' || typeof n.id !== 'string' || typeof n.text !== 'string') continue
    if (!['note', 'heading', 'shape', 'drawing', 'frame', 'connector'].includes(n.kind)) continue
    if (!num(n.x) || !num(n.y) || !num(n.width) || n.width < 0) continue
    if (n.height !== undefined && (!num(n.height) || n.height < 0)) continue
    const points = Array.isArray(n.points) && n.points.length <= 20_000 && n.points.every(num) ? n.points : undefined
    out.push({
      id: n.id, kind: n.kind, text: n.text, x: n.x, y: n.y, width: n.width,
      group: typeof n.group === 'string' ? n.group : null,
      ...(n.height !== undefined ? { height: n.height } : {}),
      ...(['rect', 'ellipse', 'arrow'].includes(n.shape) ? { shape: n.shape } : {}),
      ...(points ? { points } : {}),
      ...(color(n.fill) ? { fill: n.fill } : {}),
      ...(color(n.stroke) ? { stroke: n.stroke } : {}),
      ...(typeof n.color === 'string' && Object.hasOwn(NOTE_PALETTE, n.color) ? { color: n.color } : {}),
      ...(typeof n.from === 'string' ? { from: n.from } : {}),
      ...(typeof n.to === 'string' ? { to: n.to } : {}),
    })
  }
  return out
}

/** Same rule as in the app (src/main/hub/design.ts hasScripts): when playing, clicks go to the page */
const needsClicks = (html) => /<script\b|<[a-z][^>]*\son[a-z]+\s*=|<(button|input|select|textarea|details|form)\b/i.test(html)

const size = (v) => Math.min(20_000, Math.max(1, v))

/**
 * View of a design. makeFrame(board, play) builds the isolated frame of a board. Returns { element, tools, kind }: tools
 * belong into the bar above the view. embedded: inside a longer page (whole project) – there scrolling belongs to the page.
 */
export function designView(d, makeFrame, { embedded = false } = {}) {
  const boards = d.boards.map((b) => ({ ...b, width: size(b.width), height: size(b.height) }))
  const notes = cleanNotes(d.notes)
  const whiteboard = d.mode === 'whiteboard'
  if (!boards.length && !whiteboard) return { element: el('p', 'status', t('This design contains no boards.')), tools: [], kind: 'empty' }
  const flat = designGroups(boards).flatMap((g) => g.boards)
  const play = (b) => openPlayer(flat, Math.max(0, flat.indexOf(b)), makeFrame, !!d.scripts)
  if (designOpensAsPage({ manifest: { mode: d.mode, boards, notes } })) {
    const frame = makeFrame(boards[0], false)
    frame.className = 'page-frame'
    return { element: frame, tools: [], kind: 'page' }
  }
  if (d.mode === 'slides') return slidesView(flat, makeFrame, play, embedded)
  return canvasView({ boards, notes, whiteboard, makeFrame, play, embedded })
}

// ---------- Canvas ----------

function noteElement(n, whiteboard) {
  const r = noteRect(n)
  const box = el('div', `cv-el cv-${n.kind}`)
  const col = n.color ?? (n.kind === 'note' && whiteboard ? 'yellow' : undefined)
  if (col && (n.kind === 'note' || n.kind === 'frame')) {
    box.classList.add('colored')
    box.style.setProperty('--note-bg', NOTE_PALETTE[col].bg)
    box.style.setProperty('--note-border', NOTE_PALETTE[col].border)
  }
  box.style.left = `${r.x}px`
  box.style.top = `${r.y}px`
  box.style.width = `${r.w}px`
  if (n.kind === 'note' || n.kind === 'heading') {
    box.textContent = n.text
    return box
  }
  box.style.height = `${r.h}px`
  if (n.kind === 'frame') {
    box.append(el('div', 'cv-frame-title', n.text || t('Section')))
    return box
  }
  const s = svg('svg', { width: r.w, height: r.h, overflow: 'visible', fill: 'none', stroke: n.stroke ?? 'currentColor', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
  const p = n.points ?? []
  if (n.kind === 'drawing') {
    const pairs = []
    for (let i = 0; i + 1 < p.length; i += 2) pairs.push(`${p[i]},${p[i + 1]}`)
    s.append(svg('polyline', { points: pairs.join(' ') }))
  } else if (n.shape === 'ellipse') s.append(svg('ellipse', { cx: r.w / 2, cy: r.h / 2, rx: r.w / 2, ry: r.h / 2, fill: n.fill ?? 'none' }))
  else if (n.shape === 'arrow') {
    if (p.length >= 4) {
      const [x0, y0, x1, y1] = p
      const a = Math.atan2(y1 - y0, x1 - x0)
      s.append(svg('line', { x1: x0, y1: y0, x2: x1, y2: y1 }))
      const head = svg('polyline')
      // Size of the tip is fixed on screen: recalculated on every zoom
      head.arrowAt = (z) => {
        const len = Math.min(Math.hypot(x1 - x0, y1 - y0) * 0.4, 12 / z)
        const [q, w] = [a - 0.45, a + 0.45].map((g) => `${x1 - len * Math.cos(g)},${y1 - len * Math.sin(g)}`)
        head.setAttribute('points', `${q} ${x1},${y1} ${w}`)
      }
      head.classList.add('cv-arrowhead')
      s.append(head)
    }
  } else s.append(svg('rect', { x: 0, y: 0, width: r.w, height: r.h, rx: 6, fill: n.fill ?? 'none' }))
  box.append(s)
  if (n.kind === 'shape' && n.text && n.shape !== 'arrow') box.append(el('div', 'cv-shape-text', n.text))
  return box
}

let markers = 0

/** Lines between elements, with their labels */
function connectors(notes) {
  const rects = new Map(notes.map((n) => [n.id, noteRect(n)]))
  const lines = svg('svg', { class: 'cv-lines', width: 1, height: 1, overflow: 'visible' })
  const id = `cv-arrow-${++markers}`
  const marker = svg('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto' })
  marker.append(svg('path', { d: 'M0,0 L10,5 L0,10 z', fill: 'currentColor' }))
  const defs = svg('defs')
  defs.append(marker)
  lines.append(defs)
  const labels = []
  for (const n of notes) {
    if (n.kind !== 'connector' || n.from === n.to) continue
    const a = rects.get(n.from)
    const b = rects.get(n.to)
    if (!a || !b) continue
    const l = connectorLine(a, b)
    lines.append(svg('line', { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, 'marker-end': `url(#${id})` }))
    if (!n.text) continue
    const label = el('div', 'cv-label', n.text)
    label.style.left = `${l.mx}px`
    label.style.top = `${l.my}px`
    labels.push(label)
  }
  return { lines, labels }
}

function canvasView({ boards, notes, whiteboard, makeFrame, play, embedded }) {
  const positions = designLayout(boards)
  const groups = designGroups(boards)
  if (!groups.length) groups.push({ group: null, boards: [] })
  const host = el('div', 'canvas')
  host.tabIndex = 0
  host.setAttribute('role', 'application')
  host.setAttribute('aria-label', t('Canvas'))
  const world = el('div', 'cv-world')
  host.append(world)
  let cam = { x: 0, y: 0, z: 0.25 }
  let shown = []
  let page = groups[0]
  let pageNotes = []
  let selected = null
  /** Until someone moves the canvas, it follows the window size */
  let touched = false

  const percent = el('button', 'tool cv-percent')
  percent.type = 'button'
  percent.title = t('Zoom to fit all')

  const apply = () => {
    world.style.transform = `translate(${cam.x}px, ${cam.y}px) scale(${cam.z})`
    world.style.setProperty('--z', String(cam.z))
    const dots = Math.max(8, 24 * cam.z)
    host.style.backgroundSize = `${dots}px ${dots}px`
    host.style.backgroundPosition = `${cam.x}px ${cam.y}px`
    percent.textContent = `${Math.round(cam.z * 100)} %`
    for (const h of world.querySelectorAll('.cv-arrowhead')) h.arrowAt(cam.z)
    mount()
  }

  // Boards load as soon as they come near the visible area and leave when far away (memory, WebGL contexts)
  const mount = () => {
    const w = host.clientWidth
    const h = host.clientHeight
    if (!w || !h) return
    const near = (s, m) => {
      const x = cam.x + s.at.x * cam.z
      const y = cam.y + s.at.y * cam.z
      return x < w * (1 + m) && x + s.board.width * cam.z > -w * m && y < h * (1 + m) && y + s.board.height * cam.z > -h * m
    }
    for (const s of shown) {
      if (!s.frame && near(s, 0.3)) {
        s.frame = makeFrame(s.board, false)
        s.stage.append(s.frame)
      } else if (s.frame && !near(s, 2)) {
        s.frame.remove()
        s.frame = null
      }
    }
  }

  const fit = () => {
    const boxes = [
      ...shown.map((s) => ({ x: s.at.x, y: s.at.y, w: s.board.width, h: s.board.height })),
      ...pageNotes.map(noteRect).filter(Boolean),
    ]
    const w = host.clientWidth
    const h = host.clientHeight
    if (!w || !h) return
    if (!boxes.length) cam = { x: 80, y: 80, z: 1 }
    else {
      const pad = Math.min(96, w * 0.08)
      const x0 = Math.min(...boxes.map((b) => b.x))
      const y0 = Math.min(...boxes.map((b) => b.y)) - 40
      const x1 = Math.max(...boxes.map((b) => b.x + b.w))
      const y1 = Math.max(...boxes.map((b) => b.y + b.h))
      const z = clampZ(Math.min(1, (w - pad) / (x1 - x0), (h - pad) / (y1 - y0)))
      cam = { z, x: (w - (x1 - x0) * z) / 2 - x0 * z, y: (h - (y1 - y0) * z) / 2 - y0 * z }
    }
    apply()
  }
  const refit = () => {
    touched = false
    fit()
  }
  const zoomAt = (factor, sx = host.clientWidth / 2, sy = host.clientHeight / 2) => {
    touched = true
    const z = clampZ(cam.z * factor)
    const k = z / cam.z
    cam = { z, x: sx - (sx - cam.x) * k, y: sy - (sy - cam.y) * k }
    apply()
  }
  const pan = (dx, dy) => {
    touched = true
    cam = { ...cam, x: cam.x + dx, y: cam.y + dy }
    apply()
  }

  const select = (s) => {
    selected?.box.classList.remove('selected')
    selected = s
    s?.box.classList.add('selected')
  }

  const showGroup = (g) => {
    page = g
    pageNotes = notes.filter((n) => (n.group ?? '') === (g.group ?? ''))
    select(null)
    const { lines, labels } = connectors(pageNotes)
    shown = g.boards.map((board) => {
      const at = positions.get(board.id) ?? { x: 0, y: 0 }
      const box = el('div', 'cv-board')
      box.style.left = `${at.x}px`
      box.style.top = `${at.y}px`
      box.style.width = `${board.width}px`
      box.style.height = `${board.height}px`
      const title = el('div', 'cv-title')
      title.style.setProperty('--w', String(board.width))
      const start = iconButton('play', t('Play {name}', { name: board.name || board.id }), () => play(board))
      start.addEventListener('pointerdown', (e) => e.stopPropagation())
      title.append(el('span', '', board.name || board.id), start)
      const stage = el('div', 'board-stage')
      box.append(title, stage)
      const s = { board, at, box, stage, frame: null }
      box.boardOf = s
      return s
    })
    const of = (k) => pageNotes.filter(k).map((n) => noteElement(n, whiteboard))
    world.replaceChildren(
      ...of((n) => n.kind === 'frame'),
      ...shown.map((s) => s.box),
      lines,
      ...of((n) => n.kind !== 'frame' && n.kind !== 'connector'),
      ...labels,
    )
    refit()
  }

  // ---------- Moving: drag, scroll, pinch, keys ----------
  const large = () => !embedded || host.closest('.large') !== null
  host.addEventListener(
    'wheel',
    (e) => {
      const zoom = e.ctrlKey || e.metaKey
      if (!zoom && !large()) return
      e.preventDefault()
      const r = host.getBoundingClientRect()
      const unit = e.deltaMode === 1 ? 16 : 1
      if (zoom) zoomAt(Math.exp(-e.deltaY * unit * 0.01), e.clientX - r.left, e.clientY - r.top)
      else if (e.shiftKey && !e.deltaX) pan(-e.deltaY * unit, 0)
      else pan(-e.deltaX * unit, -e.deltaY * unit)
    },
    { passive: false },
  )
  const pointers = new Map()
  let press = null
  let lastTap = { board: null, at: 0 }
  host.addEventListener('pointerdown', (e) => {
    if (e.button > 1 || (e.pointerType === 'touch' && !large())) return
    if (e.button === 1) e.preventDefault()
    host.setPointerCapture(e.pointerId)
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const box = e.target instanceof Element ? e.target.closest('.cv-board') : null
    press = pointers.size === 1 ? { x: e.clientX, y: e.clientY, board: box?.boardOf ?? null, moved: false } : null
  })
  host.addEventListener('pointermove', (e) => {
    const from = pointers.get(e.pointerId)
    if (!from) return
    const to = { x: e.clientX, y: e.clientY }
    if (pointers.size === 1) {
      if (press && !press.moved && Math.hypot(to.x - press.x, to.y - press.y) < 4) return
      if (press) press.moved = true
      host.classList.add('panning')
      pan(to.x - from.x, to.y - from.y)
    } else if (pointers.size === 2) {
      const other = [...pointers].find(([id]) => id !== e.pointerId)[1]
      const r = host.getBoundingClientRect()
      const before = Math.hypot(from.x - other.x, from.y - other.y)
      const after = Math.hypot(to.x - other.x, to.y - other.y)
      pan((to.x - from.x) / 2, (to.y - from.y) / 2)
      if (before > 0 && after > 0) zoomAt(after / before, (to.x + other.x) / 2 - r.left, (to.y + other.y) / 2 - r.top)
    }
    pointers.set(e.pointerId, to)
  })
  const release = (e) => {
    if (!pointers.delete(e.pointerId)) return
    if (!pointers.size) host.classList.remove('panning')
    const p = press
    press = null
    if (!p || p.moved || e.type !== 'pointerup') return
    // Double click (also on touch) plays the board
    if (p.board && lastTap.board === p.board && e.timeStamp - lastTap.at < 400) {
      lastTap = { board: null, at: 0 }
      return play(p.board.board)
    }
    lastTap = { board: p.board, at: e.timeStamp }
    select(p.board)
  }
  host.addEventListener('pointerup', release)
  host.addEventListener('pointercancel', release)
  host.addEventListener('keydown', (e) => {
    if (e.target !== host || e.ctrlKey || e.metaKey || e.altKey) return
    const step = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key]
    if (step) pan(...step)
    else if (e.key === '+' || e.key === '=') zoomAt(1.25)
    else if (e.key === '-') zoomAt(0.8)
    else if (e.key === '0') zoomAt(1 / cam.z)
    else if (e.key === '1') refit()
    else if (e.key === 'Enter' && selected) play(selected.board)
    else return
    e.preventDefault()
  })
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => (touched ? mount() : fit())).observe(host)

  percent.addEventListener('click', refit)
  const tools = []
  if (groups.length > 1) {
    const pick = el('select', 'cv-pick')
    pick.setAttribute('aria-label', t('Choose canvas'))
    groups.forEach((g, i) => {
      const o = el('option', '', g.group ?? t('General'))
      o.value = String(i)
      pick.append(o)
    })
    pick.addEventListener('change', () => showGroup(groups[Number(pick.value)]))
    tools.push(pick)
  }
  const zoom = el('div', 'cv-zoom')
  zoom.append(iconButton('minus', t('Zoom out'), () => zoomAt(0.8)), percent, iconButton('plus', t('Zoom in'), () => zoomAt(1.25)))
  tools.push(zoom)
  if (boards.length) tools.push(iconButton('play', t('Play'), () => play(selected?.board ?? page.boards[0]), t('Play')))
  if (whiteboard && !notes.length) host.append(el('p', 'cv-empty', t('Empty whiteboard')))
  showGroup(page)
  return { element: host, tools, kind: 'canvas' }
}

// ---------- Slides ----------

/** Board scaled into a box of w × h */
function scaled(board, frame, w, h) {
  const scale = Math.max(0.02, Math.min(w / board.width, h / board.height))
  const stage = el('div', 'board-stage')
  stage.style.width = `${board.width * scale}px`
  stage.style.height = `${board.height * scale}px`
  frame.style.width = `${board.width}px`
  frame.style.height = `${board.height}px`
  frame.style.transform = `scale(${scale})`
  stage.append(frame)
  return stage
}

function slidesView(boards, makeFrame, play, embedded) {
  const root = el('div', 'slides')
  root.tabIndex = 0
  const main = el('div', 'slide-main')
  const strip = el('div', 'slide-strip')
  strip.setAttribute('role', 'listbox')
  strip.setAttribute('aria-label', t('Slides'))
  root.append(main, strip)
  let at = 0
  let frame = null
  const counter = el('span', 'counter')
  const layout = () => {
    if (!main.clientWidth || !frame) return
    const pad = main.clientWidth < 600 ? 12 : 28
    const w = main.clientWidth - pad * 2
    const h = main.clientHeight - pad * 2
    const b = boards[at]
    const scale = Math.max(0.02, Math.min(w / b.width, h / b.height))
    const stage = frame.parentElement
    stage.style.width = `${b.width * scale}px`
    stage.style.height = `${b.height * scale}px`
    frame.style.transform = `scale(${scale})`
  }
  const show = (i) => {
    at = Math.min(boards.length - 1, Math.max(0, i))
    frame = makeFrame(boards[at], false)
    main.replaceChildren(scaled(boards[at], frame, 100, 100))
    layout()
    counter.textContent = `${at + 1} / ${boards.length}`
    prev.disabled = at === 0
    next.disabled = at === boards.length - 1
    ;[...strip.children].forEach((x, k) => x.setAttribute('aria-selected', String(k === at)))
    const cur = strip.children[at]
    if (cur) strip.scrollLeft = Math.max(0, cur.offsetLeft - strip.clientWidth / 2 + cur.offsetWidth / 2)
  }
  const prev = iconButton('prev', t('Previous slide'), () => show(at - 1))
  const next = iconButton('next', t('Next slide'), () => show(at + 1))
  // Thumbnails load only once they come into view
  const io = typeof IntersectionObserver === 'function' ? new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && e.target.load()), { root: strip, rootMargin: '200px' }) : null
  boards.forEach((b, i) => {
    const thumb = el('button', 'slide-thumb')
    thumb.type = 'button'
    thumb.setAttribute('role', 'option')
    thumb.setAttribute('aria-label', t('Slide {n}: {name}', { n: i + 1, name: b.name || b.id }))
    const pic = el('span', 'slide-pic')
    const scale = Math.min(128 / b.width, 64 / b.height)
    pic.style.width = `${b.width * scale}px`
    pic.style.height = `${b.height * scale}px`
    thumb.append(pic, el('span', 'slide-name', `${i + 1}. ${b.name || b.id}`))
    thumb.load = () => {
      io?.unobserve(thumb)
      if (!pic.firstChild) pic.append(scaled(b, makeFrame(b, false), 128, 64))
    }
    thumb.addEventListener('click', () => show(i))
    strip.append(thumb)
    if (io) io.observe(thumb)
    else thumb.load()
  })
  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.player') || (embedded && !root.contains(e.target))) return
    const d = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1, Home: -boards.length, End: boards.length }[e.key]
    if (!d) return
    e.preventDefault()
    show(at + d)
  }
  ;(embedded ? root : document).addEventListener('keydown', onKey)
  main.addEventListener('dblclick', () => play(boards[at]))
  if (typeof ResizeObserver === 'function') new ResizeObserver(layout).observe(main)
  show(0)
  return { element: root, tools: [prev, counter, next, iconButton('play', t('Present'), () => play(boards[at]), t('Present'))], kind: 'slides' }
}

// ---------- Playing (like DesignPlayer.tsx) ----------

function openPlayer(boards, start, makeFrame, scripts) {
  document.querySelector('.player')?.remove()
  const before = document.activeElement
  const root = el('div', 'player')
  root.tabIndex = -1
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', t('Play'))
  const stage = el('div', 'player-stage')
  const label = el('span', 'player-label')
  let i = start
  let frame = null
  let interactive = false

  const layout = () => {
    const b = boards[i]
    if (!frame || b.fill) return
    const scale = Math.max(0.02, Math.min(root.clientWidth / b.width, root.clientHeight / b.height))
    frame.parentElement.style.width = `${b.width * scale}px`
    frame.parentElement.style.height = `${b.height * scale}px`
    frame.style.transform = `scale(${scale})`
  }
  const show = (n) => {
    i = Math.min(boards.length - 1, Math.max(0, n))
    const b = boards[i]
    interactive = scripts && (!!b.interactive || needsClicks(b.html))
    frame = makeFrame(b, interactive)
    frame.classList.toggle('live', interactive)
    if (b.fill) {
      frame.classList.add('fill')
      stage.replaceChildren(frame)
    } else stage.replaceChildren(scaled(b, frame, 100, 100))
    layout()
    label.textContent = `${i + 1} / ${boards.length} · ${b.name || b.id}`
    prev.disabled = i === 0
    next.disabled = i === boards.length - 1
    root.focus()
  }
  const go = (d) => {
    const n = Math.min(boards.length - 1, Math.max(0, i + d))
    if (n !== i) show(n)
  }
  const close = () => {
    window.removeEventListener('message', onMessage)
    document.removeEventListener('fullscreenchange', onFullscreen)
    window.removeEventListener('resize', layout)
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    root.remove()
    if (before instanceof HTMLElement) before.focus({ preventScroll: true })
  }
  const onFullscreen = () => !document.fullscreenElement && close()
  // Only from the player's own frame: link to another board, keys from the page
  const onMessage = (e) => {
    if (!frame || e.source !== frame.contentWindow || e.data?.__ls !== 1) return
    if (e.data.type === 'play-go' && typeof e.data.board === 'string') {
      const n = boards.findIndex((b) => b.id === e.data.board)
      if (n >= 0) show(n)
    } else if (e.data.type === 'play-key') key(e.data.key)
  }
  const key = (k) => {
    if (k === 'Escape') close()
    else if (['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter'].includes(k)) go(1)
    else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(k)) go(-1)
    else if (k === 'Home') show(0)
    else if (k === 'End') show(boards.length - 1)
    else return false
    return true
  }
  const prev = iconButton('prev', t('Back'), () => go(-1))
  const next = iconButton('next', t('Next'), () => go(1))
  const bar = el('div', 'player-bar')
  const pill = el('div', 'player-pill')
  pill.append(prev, label, next, iconButton('restart', t('Restart'), () => show(start)), iconButton('close', t('Stop playing'), close))
  pill.addEventListener('click', (e) => e.stopPropagation())
  bar.append(pill)
  root.append(stage, bar)
  root.addEventListener('click', () => !interactive && go(1))
  root.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.ctrlKey || e.metaKey || e.altKey) return
    // Buttons of the bar keep Enter and space for themselves
    if (e.target !== root && (e.key === 'Enter' || e.key === ' ')) return
    if (key(e.key)) e.preventDefault()
  })
  window.addEventListener('message', onMessage)
  window.addEventListener('resize', layout)
  document.addEventListener('fullscreenchange', onFullscreen)
  document.body.append(root)
  show(start)
  root.requestFullscreen?.().then(layout, () => {})
}
