// Lists by "last activity": an entry only moves up when something really happens there – and never while
// the mouse is making a selection over the list. As long as the pointer is in the list and has moved within the last half
// second, the displayed order stays put; after that the entries move up with a smooth animation (FLIP).
// Entries that are working at the same time don't overtake each other with every message: they keep their order among themselves.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { keepHeldOrder } from '@shared/sidebar-order'

const REST_MS = 500
const MOVE_MS = 180
/** Only after this time does a working entry count as "keeps its place": the message that started the run may still move it to the top. */
const SETTLE_MS = 3000

/** Position within the list without running animations (getBoundingClientRect would include them). */
function layoutPos(el: HTMLElement, list: HTMLElement | null): { x: number; y: number } {
  const sum = (from: HTMLElement | null) => {
    let x = 0
    let y = 0
    for (let e = from; e; e = e.offsetParent as HTMLElement | null) {
      x += e.offsetLeft
      y += e.offsetTop
    }
    return { x, y }
  }
  const a = sum(el)
  const b = sum(list)
  return { x: a.x - b.x, y: a.y - b.y }
}

export function useStableOrder<T>(
  items: T[],
  keyOf: (item: T) => string,
  isRunning?: (item: T) => boolean,
  /** Chosen sorting: when it changes, the new order applies immediately and completely */
  sorting = ''
): {
  ordered: T[]
  listProps: { ref: (el: HTMLElement | null) => void; onPointerEnter: () => void; onPointerMove: () => void; onPointerLeave: () => void }
  itemRef: (key: string) => (el: HTMLElement | null) => void
} {
  const list = useRef<HTMLElement | null>(null)
  const listRef = useCallback((el: HTMLElement | null) => void (list.current = el), [])
  const inside = useRef(false)
  const lastMove = useRef(0)
  const shown = useRef<string[] | null>(null)
  const [, setTick] = useState(0)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const lastSorting = useRef(sorting)
  if (lastSorting.current !== sorting) {
    lastSorting.current = sorting
    shown.current = null
  }
  const runningSince = useRef(new Map<string, number>())
  const now = Date.now()
  const running = new Set(isRunning ? items.filter(isRunning).map(keyOf) : [])
  for (const k of runningSince.current.keys()) if (!running.has(k)) runningSince.current.delete(k)
  for (const k of running) if (!runningSince.current.has(k)) runningSince.current.set(k, now)
  const held = new Set([...running].filter((k) => now - runningSince.current.get(k)! >= SETTLE_MS))
  const wanted = keepHeldOrder(items.map(keyOf), shown.current ?? [], held)
  const busy = () => inside.current && Date.now() - lastMove.current < REST_MS
  let keys: string[]
  if (shown.current && busy()) {
    // frozen: known entries in their place, vanished ones out; new ones only appear once the mouse rests
    // (otherwise everything below would slide away under the pointer)
    const present = new Set(wanted)
    keys = shown.current.filter((k) => present.has(k))
  } else keys = wanted
  const differs = keys.join('\n') !== wanted.join('\n')
  shown.current = keys

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setTick((n) => n + 1), REST_MS + 20)
  }, [])
  useEffect(() => {
    if (differs) schedule()
  })
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), [])

  // FLIP: remember the old position, after re-sorting glide over from the old place
  const els = useRef(new Map<string, HTMLElement>())
  const spots = useRef(new Map<string, { x: number; y: number }>())
  const moves = useRef(new Map<string, Animation>())
  useLayoutEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    for (const [k, el] of els.current) {
      // relative to the list so that scrolling doesn't count as movement
      const pos = layoutPos(el, list.current)
      const before = spots.current.get(k)
      spots.current.set(k, pos)
      if (reduce || !before || (Math.abs(before.x - pos.x) <= 1 && Math.abs(before.y - pos.y) <= 1)) continue
      // Still gliding: continue from where the row is visible right now instead of jumping
      const old = moves.current.get(k)
      const shift = old?.playState === 'running' ? new DOMMatrix(getComputedStyle(el).transform) : null
      const from = { x: before.x + (shift?.m41 ?? 0) - pos.x, y: before.y + (shift?.m42 ?? 0) - pos.y }
      old?.cancel()
      moves.current.set(k, el.animate([{ transform: `translate(${from.x}px, ${from.y}px)` }, { transform: 'translate(0, 0)' }], { duration: MOVE_MS, easing: 'cubic-bezier(.2,.7,.2,1)' }))
    }
  })

  const byKey = new Map(items.map((i) => [keyOf(i), i]))
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const itemRef = (key: string) => {
    let fn = refs.current.get(key)
    if (!fn) {
      fn = (el) => {
        if (el) els.current.set(key, el)
        else (els.current.delete(key), spots.current.delete(key), moves.current.delete(key), refs.current.delete(key))
      }
      refs.current.set(key, fn)
    }
    return fn
  }
  return {
    ordered: keys.map((k) => byKey.get(k)!).filter(Boolean),
    listProps: {
      ref: listRef,
      onPointerEnter: () => {
        inside.current = true
        lastMove.current = Date.now()
      },
      onPointerMove: () => {
        lastMove.current = Date.now()
        if (differs) schedule()
      },
      onPointerLeave: () => {
        inside.current = false
        if (differs) setTick((n) => n + 1)
      }
    },
    itemRef
  }
}
