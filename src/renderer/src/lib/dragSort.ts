// Sort a vertical list by dragging its rows: the row follows the pointer, the others make room, the order is saved on release.
// A press without movement stays a click; Escape puts the row back. While dragging only styles on the rows change –
// React renders the new order once at the end, so updates in between (status dots, titles) don't disturb it.
import { useCallback, useEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { dropIndex, moveEntry, type RowBox } from './dragOrder'

/** From this distance on a press is a drag. */
const START_PX = 5
const MOVE_MS = 160
/** Near the edge of the scroll area the list scrolls along. */
const EDGE_PX = 32
const EDGE_STEP = 8

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let e = el.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e
  return null
}

export function useDragSort(keys: string[], onSort: (keys: string[]) => void) {
  const els = useRef(new Map<string, HTMLElement>())
  const latest = useRef({ keys, onSort })
  latest.current = { keys, onSort }
  /** Ends a running drag without saving */
  const abort = useRef<(() => void) | null>(null)
  const swallowClick = useRef(false)

  // The list changed under the drag (unpinned elsewhere, project gone) or was collapsed: put everything back
  const signature = keys.join('\n')
  useEffect(() => () => abort.current?.(), [signature])

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    swallowClick.current = false
    const target = e.target as HTMLElement
    // Ctrl-click is the context menu on the Mac; menus are portals whose events also arrive here
    if (e.button !== 0 || e.ctrlKey || abort.current || !e.currentTarget.contains(target) || target.closest('button')) return
    const list = e.currentTarget
    const order = latest.current.keys
    const from = order.findIndex((k) => els.current.get(k)?.contains(target))
    if (from < 0 || order.length < 2) return
    const rows = order.map((k) => els.current.get(k)!)
    if (rows.some((el) => !el)) return
    const row = rows[from]
    const { pointerId, clientY: startY } = e
    const area = scrollParent(list)
    const startScroll = area?.scrollTop ?? 0
    let boxes: RowBox[] | null = null
    let to = from
    let y = startY
    let frame = 0

    const place = () => {
      if (!boxes) return
      const last = boxes[boxes.length - 1]
      const raw = y - startY + (area?.scrollTop ?? 0) - startScroll
      const dy = Math.min(last.top + last.height - boxes[from].top - boxes[from].height, Math.max(boxes[0].top - boxes[from].top, raw))
      to = dropIndex(boxes, from, dy)
      row.style.transform = `translateY(${dy}px)`
      const step = boxes[from].height + (boxes.length > 1 ? boxes[1].top - boxes[0].top - boxes[0].height : 0)
      rows.forEach((el, i) => {
        if (i === from) return
        const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0
        el.style.transform = shift ? `translateY(${shift}px)` : ''
      })
    }
    const scroll = () => {
      frame = requestAnimationFrame(scroll)
      if (!area) return
      const r = area.getBoundingClientRect()
      const by = y < r.top + EDGE_PX ? -EDGE_STEP : y > r.bottom - EDGE_PX ? EDGE_STEP : 0
      // Only as far as the list itself reaches
      const l = list.getBoundingClientRect()
      if (!by || (by < 0 ? l.top >= r.top : l.bottom <= r.bottom)) return
      area.scrollTop += by
      place()
    }
    const begin = () => {
      const top = list.getBoundingClientRect().top
      boxes = rows.map((el) => {
        const r = el.getBoundingClientRect()
        return { top: r.top - top, height: r.height }
      })
      try {
        list.setPointerCapture(pointerId)
      } catch {
        /* pointer already gone: the end follows right away */
      }
      document.body.classList.add('row-dragging')
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      rows.forEach((el, i) => i !== from && !reduce && (el.style.transition = `transform ${MOVE_MS}ms cubic-bezier(.2,.7,.2,1)`))
      row.dataset.dragging = ''
      frame = requestAnimationFrame(scroll)
    }
    const finish = (save: boolean) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      window.removeEventListener('keydown', onKey, true)
      abort.current = null
      if (!boxes) return
      cancelAnimationFrame(frame)
      swallowClick.current = true
      const seen = row.getBoundingClientRect().top
      for (const el of rows) {
        el.style.transition = ''
        el.style.transform = ''
      }
      if (save && to !== from) flushSync(() => latest.current.onSort(moveEntry(order, from, to)))
      // Glide from where the row was let go into its place
      const off = seen - row.getBoundingClientRect().top
      const done = () => delete row.dataset.dragging
      if (row.isConnected && Math.abs(off) > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const a = row.animate([{ transform: `translateY(${off}px)` }, { transform: 'none' }], { duration: MOVE_MS, easing: 'cubic-bezier(.2,.7,.2,1)' })
        a.onfinish = a.oncancel = done
      } else done()
      document.body.classList.remove('row-dragging')
      if (list.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId)
    }
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      y = ev.clientY
      if (!boxes) {
        if (Math.abs(y - startY) < START_PX) return
        begin()
      }
      place()
    }
    const onUp = (ev: PointerEvent) => ev.pointerId === pointerId && finish(true)
    const onCancel = () => finish(false)
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !boxes) return
      ev.preventDefault()
      ev.stopPropagation()
      finish(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
    window.addEventListener('keydown', onKey, true)
    abort.current = onCancel
  }

  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const itemRef = useCallback((key: string) => {
    let fn = refs.current.get(key)
    if (!fn) {
      fn = (el) => void (el ? els.current.set(key, el) : (els.current.delete(key), refs.current.delete(key)))
      refs.current.set(key, fn)
    }
    return fn
  }, [])

  return {
    listProps: {
      onPointerDown,
      // The browser's own dragging of images and links would end the pointer events
      onDragStart: (e: React.DragEvent) => e.preventDefault(),
      // Releasing after a drag is not a click on the project
      onClickCapture: (e: React.MouseEvent) => {
        if (!swallowClick.current) return
        swallowClick.current = false
        e.stopPropagation()
        e.preventDefault()
      }
    },
    itemRef
  }
}
