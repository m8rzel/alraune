// Virtualisierte Nachrichtenliste (Thread-Verlauf, Projekt-Chat): nur sichtbare Einträge (+ Überhang) liegen im DOM.
// Höhen sind variabel (Code-Blöcke, Karten) und werden per ResizeObserver gemessen (@tanstack/react-virtual).
// - Am Ende kleben: Ist der Nutzer unten (stickRef), bleibt die Liste bei neuen Einträgen und beim Nachmessen unten.
// - Position halten: Ändert sich die Höhe eines Eintrags über dem Sichtbereich, gleicht der Virtualisierer scrollTop aus;
//   kommen Einträge oben dazu (Nachladen älterer), wird um deren Höhe verschoben, damit der Blick stehen bleibt.
// - Sprung: scrollToKey(key) über die Handle-Ref (für künftige Suche/Verweise).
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
  /** Scroll-Container (overflow-y-auto), in dem die Liste steht. */
  scrollRef: RefObject<HTMLDivElement | null>
  /** true = unten kleben (vom Aufrufer per onScroll gepflegt). */
  stickRef: RefObject<boolean>
  /** Geschätzte Höhe eines Eintrags in px. */
  estimate?: number
  /** Abstand unter jedem Eintrag in px (ersetzt flex gap). */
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
  // Auch beim Hochscrollen ausgleichen (Vorgabe der Bibliothek: dann nicht), wenn ein Eintrag über dem Sichtbereich
  // nachträglich wächst, z. B. weil sein Bild erst nach dem Einhängen lädt. Sonst springt der Verlauf um dessen Höhe.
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

  // Einträge oben dazugekommen (älterer Verlauf nachgeladen): um deren Höhe verschieben, Blick bleibt stehen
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

  // Unten kleben: bei neuen Einträgen und solange Höhen nachgemessen werden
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
