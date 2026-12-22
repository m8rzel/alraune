// Virtualized message list (thread history, project chat): only visible entries (+ overscan) are in the DOM.
// Heights are variable (code blocks, cards) and are measured via ResizeObserver (@tanstack/react-virtual).
// - Stick to the bottom: if the user is at the bottom (stickRef), the list stays at the bottom on new entries and re-measuring.
// - Keep position: if the height of an entry above the viewport changes, the virtualizer compensates scrollTop;
//   if entries are added at the top (loading older ones), it shifts by their height so the view stays put.
// - Jump: scrollToKey(key) via the handle ref (for future search/references).
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

export interface VirtualListHandle {
  scrollToKey(key: string, align?: 'start' | 'center' | 'end'): boolean
  scrollToEnd(): void
}

interface Props<T> {
  items: T[]
  itemKey: (item: T, index: number) => string
  render: (item: T, index: number) => ReactNode
  /** Scroll container (overflow-y-auto) the list sits in. */
  scrollRef: RefObject<HTMLDivElement | null>
  /** true = stick to the bottom (maintained by the caller via onScroll). */
  stickRef: RefObject<boolean>
  /** Estimated height of an entry in px. */
  estimate?: number
  /** Gap below each entry in px (replaces flex gap). */
  gap?: number
  overscan?: number
}

function VirtualListInner<T>({ items, itemKey, render, scrollRef, stickRef, estimate = 120, gap = 16, overscan = 6 }: Props<T>, ref: React.Ref<VirtualListHandle>) {
  const keys = items.map(itemKey)
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimate + gap,
    getItemKey: (i) => keys[i],
    overscan
  })
  // Also compensate when scrolling up (the library's default: don't), if an entry above the viewport
  // grows later, e.g. because its image only loads after mounting. Otherwise the history jumps by its height.
  const measured = useRef(new Set<string>())
  v.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, inst) => {
    const key = String(item.key)
    const first = !measured.current.has(key)
    measured.current.add(key)
    const top = inst.scrollOffset ?? 0
    return first ? item.start < top : item.end <= top
  }
  const innerRef = useRef<HTMLDivElement>(null)

  const toEnd = () => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }

  useImperativeHandle(ref, () => ({
    scrollToKey(key, align = 'center') {
      const i = keys.indexOf(key)
      if (i < 0) return false
      stickRef.current = false
      v.scrollToIndex(i, { align })
      return true
    },
    scrollToEnd() {
      stickRef.current = true
      toEnd()
    }
  }))

  // Entries added at the top (older history loaded): shift by their height, the view stays put
  const prevFirst = useRef<string | null>(null)
  useLayoutEffect(() => {
    const first = keys[0] ?? null
    const before = prevFirst.current
    prevFirst.current = first
    if (!before || before === first || stickRef.current) return
    const k = keys.indexOf(before)
    const el = scrollRef.current
    if (k > 0 && el) el.scrollTop += v.getOffsetForIndex(k, 'start')?.[0] ?? k * (estimate + gap)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys[0]])

  // Stick to the bottom: on new entries and while heights are being re-measured
  useLayoutEffect(() => {
    if (stickRef.current) toEnd()
  })
  useEffect(() => {
    const inner = innerRef.current
    if (!inner) return
    const ro = new ResizeObserver(() => {
      if (stickRef.current) toEnd()
    })
    ro.observe(inner)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const virtual = v.getVirtualItems()
  return (
    <div ref={innerRef} style={{ height: v.getTotalSize(), position: 'relative', width: '100%' }} data-testid="virtual-list" data-count={items.length}>
      <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${virtual[0]?.start ?? 0}px)` }}>
        {virtual.map((vi) => (
          <div key={vi.key} data-index={vi.index} data-key={vi.key} ref={v.measureElement} style={{ paddingBottom: gap }}>
            {render(items[vi.index], vi.index)}
          </div>
        ))}
      </div>
    </div>
  )
}

export const VirtualList = forwardRef(VirtualListInner) as <T>(p: Props<T> & { ref?: React.Ref<VirtualListHandle> }) => ReturnType<typeof VirtualListInner>
