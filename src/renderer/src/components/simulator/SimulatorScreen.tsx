// The device itself: frame, live picture and direct operation with mouse, wheel and keyboard.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { simPlatform, type SimElementInfo, type SimInput, type SimSession } from '@shared/api/simulator'
import { t } from '@shared/i18n'
import { Spinner } from '../ui'
import { invoke, onSimFrame } from '../../lib/api'
import { cx } from '../../lib/format'
import { IS_MAC } from '../../lib/platform'
import { ScreenDecoder } from './decoder'
import { ANGLE, edgeAt, isLandscape, toDeviceDelta, toDevicePoint, type Edge } from './geometry'

/** ⌘ shortcuts (Windows, Linux: Ctrl) that go to the device; all others stay with the app (⌘W, ⌘, …) */
const DEVICE_COMMANDS = new Set(['KeyA', 'KeyC', 'KeyX', 'KeyZ'])
const DEVICE_KEYS = /^(Key[A-Z]|Digit\d|Enter|Escape|Backspace|Tab|Space|Arrow(Up|Down|Left|Right)|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|Delete|Home|End|PageUp|PageDown)$/
const WHEEL_END_MS = 140

const BUTTON_LABELS: Record<string, string> = { power: 'Side button', 'volume-up': 'Volume up', 'volume-down': 'Volume down', action: 'Action button', home: 'Home' }

export function SimulatorScreen({ session, scale, showFrame, picking, highlight, onPick }: { session: SimSession; scale: number; showFrame: boolean; picking: boolean; highlight: SimElementInfo['frame'] | null; onPick: (p: { x: number; y: number }) => void }) {
  const { threadId, screen, orientation, frame, openedAt } = session
  const android = simPlatform(session.device.udid) === 'android'
  const canvas = useRef<HTMLCanvasElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)

  // Live picture, only while this window is visible
  useEffect(() => {
    const el = canvas.current
    if (!el) return
    setReady(false)
    let dec: ScreenDecoder | null = null
    const start = () => {
      if (dec) return
      dec = new ScreenDecoder(el, () => void invoke('sim.keyframe', threadId).catch(() => undefined), () => setReady(true))
      void invoke('sim.watch', threadId).catch(() => undefined)
    }
    const stop = () => {
      if (!dec) return
      dec.close()
      dec = null
      void invoke('sim.unwatch', threadId).catch(() => undefined)
    }
    const off = onSimFrame((e) => e.threadId === threadId && dec?.push(e.tag, e.data))
    const onVisible = () => (document.hidden ? stop() : start())
    onVisible()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      off()
      stop()
    }
  }, [threadId, openedAt])

  // Moves are bundled to one per picture; order with down/up is kept
  const queue = useRef<SimInput[]>([])
  const raf = useRef(0)
  const flush = () => {
    raf.current = 0
    for (const i of queue.current.splice(0)) void invoke('sim.input', threadId, i).catch(() => undefined)
  }
  const send = (i: SimInput) => {
    const last = queue.current[queue.current.length - 1]
    if (last && last.type === i.type && (i.type === 'move' || i.type === 'move2')) queue.current[queue.current.length - 1] = i
    else queue.current.push(i)
    if (i.type !== 'move' && i.type !== 'move2') {
      if (raf.current) cancelAnimationFrame(raf.current)
      flush()
    } else if (!raf.current) raf.current = requestAnimationFrame(flush)
  }
  const pointOf = (e: { clientX: number; clientY: number }) => toDevicePoint({ x: e.clientX, y: e.clientY }, surface.current!.getBoundingClientRect(), screen, orientation)

  const touch = useRef<{ edge?: Edge; two: boolean; x: number; y: number } | null>(null)
  /** Second finger of a pinch (⌥): mirrored at the centre of the screen */
  const mirrored = (p: { x: number; y: number }) => ({ x1: p.x, y1: p.y, x2: screen.width - p.x, y2: screen.height - p.y })
  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    surface.current?.focus()
    const p = pointOf(e)
    if (picking) return onPick(p)
    endWheel()
    e.currentTarget.setPointerCapture(e.pointerId)
    touch.current = { two: e.altKey, edge: e.altKey ? undefined : edgeAt(p, screen), ...p }
    send(e.altKey ? { type: 'down2', ...mirrored(p) } : { type: 'down', ...p, edge: touch.current.edge })
  }
  const onMove = (e: ReactPointerEvent) => {
    const c = touch.current
    if (!c) return
    const p = pointOf(e)
    Object.assign(c, p)
    send(c.two ? { type: 'move2', ...mirrored(p) } : { type: 'move', ...p, edge: c.edge })
  }
  const onUp = () => {
    const c = touch.current
    if (!c) return
    touch.current = null
    send(c.two ? { type: 'up2', ...mirrored(c) } : { type: 'up', x: c.x, y: c.y, edge: c.edge })
  }

  // Wheel and trackpad: a finger that follows the movement; at the edge it is lifted and set down again
  const wheel = useRef<{ x: number; y: number; home: { x: number; y: number }; timer: ReturnType<typeof setTimeout> } | null>(null)
  const endWheel = () => {
    const w = wheel.current
    if (!w) return
    wheel.current = null
    clearTimeout(w.timer)
    send({ type: 'up', x: w.x, y: w.y })
  }
  const live = useRef({ scale, orientation, picking, pointOf, send, endWheel })
  live.current = { scale, orientation, picking, pointOf, send, endWheel }
  useEffect(() => {
    const el = surface.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const l = live.current
      if (touch.current || l.picking || e.ctrlKey) return
      const d = toDeviceDelta({ x: -e.deltaX, y: -e.deltaY }, l.scale, l.orientation)
      const inside = (p: { x: number; y: number }) => p.x > 12 && p.y > 24 && p.x < screen.width - 12 && p.y < screen.height - 24
      let w = wheel.current
      if (w && !inside({ x: w.x + d.x, y: w.y + d.y })) {
        l.endWheel()
        w = null
      }
      if (!w) {
        const p = l.pointOf(e)
        const home = { x: Math.min(screen.width - 40, Math.max(40, p.x)), y: Math.min(screen.height - 80, Math.max(80, p.y)) }
        w = wheel.current = { ...home, home, timer: setTimeout(() => undefined, 0) }
        l.send({ type: 'down', ...home })
      }
      w.x = Math.min(screen.width - 4, Math.max(4, w.x + d.x))
      w.y = Math.min(screen.height - 12, Math.max(12, w.y + d.y))
      l.send({ type: 'move', x: w.x, y: w.y })
      clearTimeout(w.timer)
      w.timer = setTimeout(() => live.current.endWheel(), WHEEL_END_MS)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      live.current.endWheel()
    }
  }, [screen.width, screen.height])

  const onKey = (e: ReactKeyboardEvent) => {
    if (picking) return
    const command = IS_MAC ? e.metaKey : e.ctrlKey && !e.altKey
    if (command && e.code === 'KeyV') {
      e.preventDefault()
      return void invoke('sim.paste', threadId, null).catch(() => undefined)
    }
    // Android gets the character that was typed; e.key is a single one then (AltGr included), otherwise the name of the key
    const typed = android && !command && e.key.length === 1 && (IS_MAC ? !e.ctrlKey : !e.ctrlKey || e.altKey) ? e.key : undefined
    if (command ? !DEVICE_COMMANDS.has(e.code) : !typed && !DEVICE_KEYS.test(e.code)) return
    e.preventDefault()
    e.stopPropagation()
    const modifiers = [e.shiftKey && 'shift', e.ctrlKey && !(command && !IS_MAC) && 'control', e.altKey && 'option', command && 'command'].filter(Boolean) as ('shift' | 'control' | 'option' | 'command')[]
    send({ type: 'key', code: e.code, modifiers, ...(typed ? { text: typed } : {}) })
  }

  const labelOf = (name: string) => (android && name === 'power' ? t('Power button') : t(BUTTON_LABELS[name] ?? name))
  const f = showFrame && frame ? frame : null
  const box = f ?? { width: screen.width, height: screen.height, screen: { x: 0, y: 0, width: screen.width, height: screen.height }, cornerRadius: frame?.cornerRadius ?? 24 }
  const land = isLandscape(orientation)
  const w = box.width * scale
  const h = box.height * scale
  return (
    <div className="relative flex-none" style={{ width: land ? h : w, height: land ? w : h }}>
      <div className="absolute top-1/2 left-1/2 transition-transform duration-300 motion-reduce:transition-none" style={{ width: w, height: h, transform: `translate(-50%, -50%) rotate(${ANGLE[orientation]}deg)` }}>
        {f?.image ? <img src={f.image} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full select-none" /> : f && <div className="absolute inset-0 bg-black" style={{ borderRadius: (box.cornerRadius + 14) * scale }} />}
        {f?.buttons.map((b) => (
          <button
            key={b.name}
            type="button"
            aria-label={labelOf(b.name)}
            title={labelOf(b.name)}
            onClick={() => send({ type: 'button', name: b.name })}
            className="absolute rounded-sm hover:bg-accent/40"
            style={{ [b.side]: 0, width: Math.max(8, 13 * scale), top: b.y * scale, height: (b.length ?? (b.name === 'action' ? 34 : b.name === 'power' ? 100 : 63)) * scale }}
          />
        ))}
        <div
          ref={surface}
          data-testid="simulator-screen"
          role="application"
          aria-label={t('Screen of {device}', { device: session.device.name })}
          tabIndex={0}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onKeyDown={onKey}
          onContextMenu={(e) => e.preventDefault()}
          className={cx('absolute touch-none overflow-hidden bg-black outline-none', picking ? 'cursor-crosshair' : 'cursor-default')}
          style={{ left: box.screen.x * scale, top: box.screen.y * scale, width: box.screen.width * scale, height: box.screen.height * scale, borderRadius: box.cornerRadius * scale }}
        >
          <canvas ref={canvas} className="pointer-events-none block h-full w-full" />
          {!ready && (
            <span className="absolute inset-0 flex items-center justify-center text-white">
              <Spinner />
            </span>
          )}
          {highlight && (
            <span
              className="pointer-events-none absolute rounded-[4px] border-2 border-accent bg-accent/20"
              style={{ left: `${(highlight.x / screen.width) * 100}%`, top: `${(highlight.y / screen.height) * 100}%`, width: `${(highlight.width / screen.width) * 100}%`, height: `${(highlight.height / screen.height) * 100}%` }}
            />
          )}
        </div>
      </div>
    </div>
  )
}
