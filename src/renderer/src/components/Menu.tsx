// Popover und Menüs im Stil von claude.ai: abgerundet, feiner Rand, Schatten, Kürzel rechts,
// Untermenüs, ausgegraute Punkte mit Hinweis, Tastatur (Pfeile, Enter, Esc, Kürzel-Buchstabe).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight } from 'lucide-react'
import { cx } from '../lib/format'
import { keyLabel } from '../lib/shortcuts'

export type Placement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start' | 'left-start'

export interface MenuAction {
  kind?: 'item'
  /** Stabiler Schlüssel; sonst das Label. */
  id?: string
  label: string
  icon?: ReactNode
  /** Kürzel rechts, z. B. „P“ oder „⌘,“. Ein einzelner Buchstabe löst den Punkt bei offenem Menü aus. */
  shortcut?: string
  /** Text rechts statt Kürzel, z. B. „vor 3 Std.“. */
  hint?: ReactNode
  /** Untertitel unter dem Label. */
  description?: ReactNode
  onSelect?: () => void
  /** true oder Hinweistext: ausgegraut, Hinweis erscheint als Tooltip und rechts als Info. */
  disabled?: boolean | string
  danger?: boolean
  checked?: boolean
  submenu?: MenuEntry[]
  /** Menü nach Auswahl offen lassen (z. B. Umschalter). */
  keepOpen?: boolean
}
export type MenuEntry = MenuAction | { kind: 'separator' } | { kind: 'label'; label: string; /** bleibt beim Scrollen oben stehen */ sticky?: boolean } | { kind: 'custom'; id: string; render: (close: () => void) => ReactNode }

type Anchor = { rect: DOMRect } | { point: { x: number; y: number } }

function anchorRect(a: Anchor): DOMRect {
  if ('rect' in a) return a.rect
  return new DOMRect(a.point.x, a.point.y, 0, 0)
}

/** Berechnet eine Position im Fenster, klappt um, wenn unten/rechts kein Platz ist. */
function position(a: DOMRect, w: number, h: number, placement: Placement, gap = 6): { left: number; top: number } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  let left = a.left
  let top = a.bottom + gap
  if (placement === 'bottom-end') left = a.right - w
  if (placement === 'top-start' || placement === 'top-end') {
    top = a.top - h - gap
    if (placement === 'top-end') left = a.right - w
  }
  if (placement === 'right-start') {
    left = a.right + 2
    top = a.top - 5
  }
  if (placement === 'left-start') {
    left = a.left - w - 2
    top = a.top - 5
  }
  // vertikal umklappen
  if (top + h > vh - 8) {
    if (placement.startsWith('bottom')) top = Math.max(8, a.top - h - gap)
    else top = Math.max(8, vh - h - 8)
  }
  if (top < 8) top = placement.startsWith('top') ? Math.min(vh - h - 8, a.bottom + gap) : 8
  // horizontal einpassen bzw. Untermenü auf die andere Seite
  if (left + w > vw - 8) left = placement === 'right-start' ? Math.max(8, a.left - w - 2) : Math.max(8, vw - w - 8)
  if (left < 8) left = 8
  return { left, top }
}

/** Schwebende Fläche, an einem Element oder Mauspunkt verankert. Schließt bei Klick daneben und Esc. */
export function Popover({
  anchor,
  onClose,
  placement = 'bottom-start',
  children,
  className,
  style,
  ignoreRefs,
  role = 'dialog',
  label
}: {
  anchor: Anchor
  onClose: () => void
  placement?: Placement
  children: ReactNode
  className?: string
  style?: CSSProperties
  /** Klicks auf diese Elemente schließen nicht (z. B. der Auslöser selbst). */
  ignoreRefs?: RefObject<HTMLElement | null>[]
  role?: string
  label?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const place = () => setPos(position(anchorRect(anchor), el.offsetWidth, el.offsetHeight, placement))
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    window.addEventListener('resize', place)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', place)
    }
    // Anker bewusst nur beim Öffnen auswerten
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placement])

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (ref.current?.contains(t)) return
      if ((t as HTMLElement).closest?.('[data-popover-layer]')) return
      if (ignoreRefs?.some((r) => r.current?.contains(t))) return
      closeRef.current()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        closeRef.current()
      }
    }
    const t = setTimeout(() => window.addEventListener('mousedown', onDown, true), 0)
    window.addEventListener('keydown', onKey, true)
    return () => {
      clearTimeout(t)
      window.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [ignoreRefs])

  return createPortal(
    <div
      ref={ref}
      data-popover-layer
      // React lässt Ereignisse aus Portalen durch den Komponentenbaum nach oben laufen. Ohne diesen Stopp löst ein
      // Klick im Menü auch den Klick der Zeile aus, in der das Menü hängt (z. B. „Projekt öffnen“).
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      role={role}
      aria-label={label}
      className={cx('menu-pop fixed z-[80] animate-pop-in text-ink', className)}
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, ...style }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body
  )
}

function isAction(e: MenuEntry): e is MenuAction {
  return e.kind === undefined || e.kind === 'item'
}

/** Menüliste in einem Popover. */
export function Menu({
  items,
  anchor,
  onClose,
  placement = 'bottom-start',
  width = 240,
  label,
  isSub,
  iconColumn
}: {
  items: MenuEntry[]
  anchor: Anchor
  onClose: () => void
  placement?: Placement
  width?: number
  label?: string
  isSub?: boolean
  /** Feste Breite der Symbolspalte (z. B. für Miniaturen): alle Zeilen auf einer Linie, auch ohne Symbol */
  iconColumn?: number
}) {
  const actions = items.filter(isAction)
  const [active, setActive] = useState<number>(-1)
  const [sub, setSub] = useState<{ index: number; rect: DOMRect } | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const pick = useCallback(
    (a: MenuAction, el?: HTMLElement | null) => {
      if (a.disabled) return
      if (a.submenu) {
        const rect = el?.getBoundingClientRect()
        if (rect) setSub({ index: actions.indexOf(a), rect })
        return
      }
      if (!a.keepOpen) onClose()
      a.onSelect?.()
    },
    [actions, onClose]
  )

  useEffect(() => {
    if (sub) return
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        e.stopPropagation()
        const dir = e.key === 'ArrowDown' ? 1 : -1
        let i = active
        for (let n = 0; n < actions.length; n++) {
          i = (i + dir + actions.length) % actions.length
          if (!actions[i].disabled) break
        }
        setActive(i)
      } else if (e.key === 'Enter' || (e.key === 'ArrowRight' && actions[active]?.submenu)) {
        const a = actions[active]
        if (!a) return
        e.preventDefault()
        e.stopPropagation()
        pick(a, listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`))
      } else if (e.key === 'ArrowLeft' && isSub) {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1) {
        const k = e.key.toUpperCase()
        const a = actions.find((x) => x.shortcut?.toUpperCase() === k && !x.disabled)
        if (a) {
          e.preventDefault()
          e.stopPropagation()
          pick(a, listRef.current?.querySelector<HTMLElement>(`[data-idx="${actions.indexOf(a)}"]`))
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [actions, active, pick, sub, isSub, onClose])

  let idx = -1
  return (
    <Popover anchor={anchor} onClose={onClose} placement={placement} role="menu" label={label} className="p-1.5" style={{ minWidth: width, width: 'max-content', maxWidth: Math.max(340, width) }}>
      <div ref={listRef} className="flex max-h-[min(70vh,520px)] flex-col overflow-y-auto">
        {items.map((e, i) => {
          if (e.kind === 'separator') return <div key={'sep' + i} role="separator" className="mx-1.5 my-1 h-px bg-line" />
          if (e.kind === 'label')
            return (
              <div key={'lbl' + i} className={cx('px-2.5 pt-1.5 pb-1 text-xs text-muted', e.sticky && 'sticky top-0 z-[1] bg-pop')}>
                {e.label}
              </div>
            )
          if (e.kind === 'custom') return <div key={e.id}>{e.render(onClose)}</div>
          idx++
          const my = idx
          const reason = typeof e.disabled === 'string' ? e.disabled : undefined
          return (
            <button
              key={e.id ?? e.label}
              data-idx={my}
              role={e.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
              aria-checked={e.checked}
              aria-disabled={!!e.disabled || undefined}
              aria-haspopup={e.submenu ? 'menu' : undefined}
              title={reason}
              onMouseEnter={(ev) => {
                setActive(my)
                if (e.submenu && !e.disabled) setSub({ index: my, rect: ev.currentTarget.getBoundingClientRect() })
                else if (sub) setSub(null)
              }}
              onClick={(ev) => pick(e, ev.currentTarget)}
              className={cx(
                'flex w-full items-center rounded-lg px-2.5 text-left text-[14px] outline-none',
                iconColumn ? 'gap-3 py-1.5' : 'gap-2.5 py-[7px]',
                e.disabled ? 'cursor-not-allowed text-faint' : e.danger ? 'text-danger' : 'text-ink',
                active === my && !e.disabled && (e.danger ? 'bg-danger-bg' : 'bg-hover')
              )}
            >
              {(e.icon !== undefined || iconColumn) && (
                <span className={cx('flex flex-none items-center justify-center', !iconColumn && 'w-4', e.disabled ? 'text-faint' : e.danger ? 'text-danger' : 'text-text2')} style={iconColumn ? { width: iconColumn } : undefined}>
                  {e.icon}
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{e.label}</span>
                {e.description && <span className="truncate text-xs text-muted">{e.description}</span>}
                {reason && <span className="truncate text-[11.5px] text-faint">{reason}</span>}
              </span>
              {e.hint !== undefined && <span className="flex-none pl-1 text-xs text-muted">{e.hint}</span>}
              {e.checked && <Check size={15} className="flex-none text-ink" />}
              {e.shortcut && <span className="flex-none pl-2 text-xs text-faint">{keyLabel(e.shortcut)}</span>}
              {e.submenu && <ChevronRight size={14} className="flex-none text-muted" />}
            </button>
          )
        })}
      </div>
      {sub && actions[sub.index]?.submenu && (
        <Menu
          items={withClose(actions[sub.index].submenu!, onClose)}
          anchor={{ rect: sub.rect }}
          placement="right-start"
          width={width}
          iconColumn={iconColumn}
          isSub
          onClose={() => {
            setSub(null)
          }}
        />
      )}
    </Popover>
  )
}

/** Wrapper für Untermenüs: schließt beim Auswählen auch das Elternmenü. */
export function withClose(items: MenuEntry[], close: () => void): MenuEntry[] {
  return items.map((e) =>
    e.kind === 'custom'
      ? { ...e, render: (c: () => void) => e.render(() => (c(), close())) }
      : isAction(e)
      ? {
          ...e,
          onSelect: e.onSelect
            ? () => {
                if (!e.keepOpen) close()
                e.onSelect?.()
              }
            : undefined,
          submenu: e.submenu ? withClose(e.submenu, close) : undefined
        }
      : e
  )
}

/** Zustand für ein Menü an einem Knopf oder einem Mauspunkt (Rechtsklick). */
export function useMenuState() {
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  return {
    anchor,
    open: !!anchor,
    openAt: (el: HTMLElement) => setAnchor({ rect: el.getBoundingClientRect() }),
    openAtPoint: (x: number, y: number) => setAnchor({ point: { x, y } }),
    toggleAt: (el: HTMLElement) => setAnchor((a) => (a ? null : { rect: el.getBoundingClientRect() })),
    close: () => setAnchor(null)
  }
}

/** Knopf, der ein Menü öffnet. */
export function MenuButton({
  items,
  children,
  label,
  className,
  placement = 'bottom-start',
  width,
  title,
  onOpenChange,
  iconColumn
}: {
  items: MenuEntry[] | (() => MenuEntry[])
  children: ReactNode
  label: string
  className?: string
  placement?: Placement
  width?: number
  title?: string
  onOpenChange?: (open: boolean) => void
  iconColumn?: number
}) {
  const m = useMenuState()
  const btn = useRef<HTMLButtonElement>(null)
  const close = () => {
    m.close()
    onOpenChange?.(false)
  }
  const list = typeof items === 'function' ? (m.open ? items() : []) : items
  return (
    <>
      <button
        ref={btn}
        aria-label={label}
        title={title ?? label}
        aria-haspopup="menu"
        aria-expanded={m.open}
        className={className}
        onClick={(e) => {
          e.stopPropagation()
          if (m.open) close()
          else {
            m.openAt(e.currentTarget)
            onOpenChange?.(true)
          }
        }}
      >
        {children}
      </button>
      {m.anchor && <Menu items={withClose(list, close)} anchor={m.anchor} onClose={close} placement={placement} width={width} label={label} iconColumn={iconColumn} />}
    </>
  )
}

/** Rechtsklick-Menü: liefert Handler und Element. */
export function useContextMenu(items: () => MenuEntry[], width?: number) {
  const m = useMenuState()
  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    m.openAtPoint(e.clientX, e.clientY)
  }
  const element = m.anchor ? <Menu items={withClose(items(), m.close)} anchor={m.anchor} onClose={m.close} width={width} /> : null
  return { onContextMenu, element, openAt: m.openAt, open: m.open, close: m.close }
}
