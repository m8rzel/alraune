// Lists by "last activity": an entry only moves up when something really happens there – and never while
// the mouse is making a selection over the list. As long as the pointer is in the list and has moved within the last half
// second, the displayed order stays put; after that the entries move up with a smooth animation (FLIP).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const REST_MS = 500
const MOVE_MS = 180

export function useStableOrder<T>(
  items: T[],
  keyOf: (item: T) => string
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

  const wanted = items.map(keyOf)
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
  const tops = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    for (const [k, el] of els.current) {
      // relative to the list so that scrolling doesn't count as movement
      const top = el.getBoundingClientRect().top - (list.current?.getBoundingClientRect().top ?? 0)
      const before = tops.current.get(k)
      if (!reduce && before !== undefined && Math.abs(before - top) > 1) {
        el.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'translateY(0)' }], { duration: MOVE_MS, easing: 'cubic-bezier(.2,.7,.2,1)' })
      }
      tops.current.set(k, top)
    }
  })

  const byKey = new Map(items.map((i) => [keyOf(i), i]))
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const itemRef = (key: string) => {
    let fn = refs.current.get(key)
    if (!fn) {
      fn = (el) => {
        if (el) els.current.set(key, el)
        else (els.current.delete(key), tops.current.delete(key), refs.current.delete(key))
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
