// Title bar like in the Claude app: right next to the traffic lights, always in the same place, the sidebar toggle,
// back and forward, then the project (icon, name, ···). When collapsed the sidebar is gone entirely; the mouse on the toggle
// or at the left window edge lets it slide in as an overlay (SidebarPeek).
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { ArrowLeft, ArrowRight, Laptop, MoreHorizontal, PanelLeft, Plus } from 'lucide-react'
import { isInbox, type PeerProject } from '@shared/api/peers'
import { SymbolColorPicker } from './appDialogs'
import { MenuButton, Popover, type MenuEntry } from './Menu'
import { peerProjectMenuItems, projectMenuItems } from './projectMenu'
import { ProjectIcon } from './ui'
import { useApi, onUiEvent } from '../lib/api'
import { cx } from '../lib/format'
import { keysOf, withKeys } from '../lib/shortcuts'
import { pieceOf, useStore } from '../lib/store'
import { peekBusy } from '../lib/sidebarState'
import { PLACE_LEFT } from './HeaderLead'
import { IS_MAC } from '../lib/platform'

/** Distance of the bar from the left window edge: right next to the traffic lights, further left in full screen and on Windows/Linux (system window frame, no traffic lights). */
export const TITLEBAR_LEFT = { traffic: IS_MAC ? 84 : 12, fullscreen: 12 } as const
/** Delay when the collapsed sidebar slides in or away. */
export const PEEK_DELAY = { open: 150, close: 300 } as const

// Listen for full screen from load on (the main process reports it on did-finish-load and on every change), so that a
// TitleBar mounted later (error boundary, rebuild) knows the state
let fullscreenNow = false
const fullscreenListeners = new Set<(on: boolean) => void>()
onUiEvent((e) => {
  if (e.type !== 'window.fullscreen') return
  fullscreenNow = e.on
  fullscreenListeners.forEach((f) => f(e.on))
})

function useFullscreen(): boolean {
  const [on, setOn] = useState(fullscreenNow)
  useEffect(() => {
    setOn(fullscreenNow)
    fullscreenListeners.add(setOn)
    return () => void fullscreenListeners.delete(setOn)
  }, [])
  return on
}

const btn = 'no-drag flex h-7 w-7 flex-none items-center justify-center rounded-md text-text2 outline-none transition-colors hover:bg-hover hover:text-ink focus-visible:shadow-[0_0_0_2px_var(--c-accent)] disabled:pointer-events-none disabled:text-faint'

export function TitleBar({ onPeek }: { onPeek: (open: boolean, immediate?: boolean) => void }) {
  const s = useStore()
  const fullscreen = useFullscreen()
  const ref = useRef<HTMLDivElement>(null)

  // Right edge of the toggle and arrows: the place title aligns to it (PlaceBar), the headers keep space free (HeaderLead)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const set = () => document.documentElement.style.setProperty('--tb-nav-end', `${Math.ceil(el.getBoundingClientRect().right)}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [fullscreen])

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={t('Title bar')}
      className="drag fixed top-0 z-[35] flex h-12 items-center gap-0.5"
      style={{ left: fullscreen ? TITLEBAR_LEFT.fullscreen : TITLEBAR_LEFT.traffic }}
    >
      <button
        type="button"
        aria-label={withKeys(s.sidebarCollapsed ? t('Show sidebar') : t('Hide sidebar'), 'toggleSidebar')}
        title={withKeys(s.sidebarCollapsed ? t('Show sidebar') : t('Hide sidebar'), 'toggleSidebar')}
        aria-expanded={!s.sidebarCollapsed}
        className={btn}
        onClick={() => {
          onPeek(false, true)
          s.toggleSidebar()
        }}
        onMouseEnter={() => s.sidebarCollapsed && onPeek(true)}
        onMouseLeave={() => s.sidebarCollapsed && onPeek(false)}
        // Keyboard: focus on the toggle shows the collapsed sidebar, Tab leads into it
        onFocus={(e) => s.sidebarCollapsed && e.currentTarget.matches(':focus-visible') && onPeek(true, true)}
        onBlur={(e) => s.sidebarCollapsed && !(e.relatedTarget as Element | null)?.closest?.('[data-sidebar-peek]') && onPeek(false)}
        onKeyDown={(e) => {
          // Tab from the toggle leads into the slid-in sidebar (it comes before it in the DOM)
          if (e.key !== 'Tab' || e.shiftKey || !s.sidebarCollapsed) return
          const first = document.querySelector<HTMLElement>('[data-sidebar-peek] a[href], [data-sidebar-peek] button:not([disabled])')
          if (!first) return
          e.preventDefault()
          first.focus()
        }}
      >
        <PanelLeft size={17} strokeWidth={1.8} />
      </button>
      <button type="button" aria-label={withKeys(t('Back'), 'navBack')} title={withKeys(t('Back'), 'navBack')} className={btn} disabled={!s.canGoBack} onClick={s.goBack}>
        <ArrowLeft size={17} strokeWidth={1.8} />
      </button>
      <button type="button" aria-label={withKeys(t('Forward'), 'navForward')} title={withKeys(t('Forward'), 'navForward')} className={btn} disabled={!s.canGoForward} onClick={s.goForward}>
        <ArrowRight size={17} strokeWidth={1.8} />
      </button>
    </div>
  )
}

/**
 * Place (project icon, name, ···) in the title row: starts at the left edge of the content, with a collapsed
 * sidebar right next to the arrows. Lies UNDER the sliding-in sidebar (z-25 < z-30), toggle and arrows
 * above it (TitleBar, z-35). Before the overlay in the DOM: so its drag region wins where it covers the title.
 */
export function PlaceBar() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const root = document.documentElement.style
    const set = () => root.setProperty('--tb-place-w', `${el.childElementCount ? Math.ceil(el.getBoundingClientRect().width) : 0}px`)
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    const mo = new MutationObserver(set)
    mo.observe(el, { childList: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
      root.setProperty('--tb-place-w', '0px')
    }
  }, [])
  return (
    <div ref={ref} className="drag fixed top-0 z-[25] flex h-12 items-center" style={{ left: PLACE_LEFT }}>
      <PlaceTitle />
    </div>
  )
}

/** Project (icon, name, ···) or title of the place; empty where the view carries a title itself. */
function PlaceTitle() {
  const s = useStore()
  const pid = s.view === 'project' || s.view === 'docs' ? s.projectId : null
  // Chat without a project: no place title – the chat shows its title in its own header (one calm line like in Claude)
  if (isInbox(pid) || pieceOf(s, pid)) return null
  const there = s.peerProjects.find((p) => p.id === pid)
  if (there) return <PeerProjectTitle key={there.id} project={there} />
  const project = pid ? s.projects.find((p) => p.id === pid) : undefined
  if (!project) return null
  return <ProjectTitle key={project.id} projectId={project.id} />
}

/** Project on another computer: name and where it runs */
function PeerProjectTitle({ project }: { project: PeerProject }) {
  const s = useStore()
  return (
    <span className="flex min-w-0 items-center gap-1.5 pl-1.5">
      <ProjectIcon id={project.id} name={project.name} color={project.color} size={20} />
      <span className="max-w-[260px] min-w-0 truncate px-1 text-[13.5px] font-medium text-ink">{project.name}</span>
      <MenuButton label={t('Project options')} items={() => peerProjectMenuItems(project, { setDialog: s.setDialog, reloadProjects: s.reloadProjects })} width={260} className={btn}>
        <MoreHorizontal size={16} />
      </MenuButton>
    </span>
  )
}

function ProjectTitle({ projectId }: { projectId: string }) {
  const s = useStore()
  const project = s.projects.find((p) => p.id === projectId)!
  const threads = useApi('threads.list', [projectId], (e) => e.type === 'thread.updated' && e.projectId === projectId)
  const iconBtn = useRef<HTMLButtonElement>(null)
  const [iconOpen, setIconOpen] = useState(false)
  const items = (): MenuEntry[] => [
    { label: t('New thread'), icon: <Plus size={15} />, shortcut: keysOf('new'), onSelect: () => s.setDialog({ kind: 'newThread', projectId: project.id }) },
    {
      label: t('Continue on another device'),
      icon: <Laptop size={15} />,
      disabled: project.lockedByDevice ? t('Currently running on {device}', { device: project.lockedByDevice }) : false,
      onSelect: () => s.setDialog({ kind: 'handoff', projectId: project.id })
    },
    { kind: 'separator' },
    ...projectMenuItems(project, { setDialog: s.setDialog, reloadProjects: s.reloadProjects, threadsUnread: (threads.data ?? []).some((th) => th.unread) })
  ]
  return (
    <span className="flex min-w-0 items-center gap-0.5">
      <button ref={iconBtn} type="button" aria-label={t('Customize project icon and color')} title={t('Customize project icon and color')} className={cx(btn, 'h-8 w-8')} onClick={() => setIconOpen((v) => !v)}>
        <ProjectIcon id={project.id} name={project.name} color={project.color} size={20} />
      </button>
      {iconOpen && iconBtn.current && (
        <Popover anchor={{ rect: iconBtn.current.getBoundingClientRect() }} onClose={() => setIconOpen(false)} ignoreRefs={[iconBtn]} label={t('Project icon and color')} className="w-[300px] p-3">
          <SymbolColorPicker project={project} />
        </Popover>
      )}
      <button
        type="button"
        title={t('Rename')}
        onClick={() => s.setDialog({ kind: 'renameProject', projectId: project.id })}
        className="no-drag max-w-[260px] min-w-0 truncate rounded-md px-1.5 py-1 text-[13.5px] font-medium text-ink outline-none hover:bg-hover focus-visible:shadow-[0_0_0_2px_var(--c-accent)]"
      >
        {project.name}
      </button>
      <MenuButton label={t('Project options')} items={items} width={260} className={btn}>
        <MoreHorizontal size={16} />
      </MenuButton>
    </span>
  )
}

/**
 * Collapsed sidebar as an overlay: slides in while the mouse or focus is in it or on the toggle; stays
 * while a menu from it is open. The content underneath doesn't shift.
 */
export function usePeek() {
  const [open, setOpen] = useState(false)
  const timer = useRef<number | null>(null)
  // Mouse button pressed in the overlay (dragging the scrollbar, selecting text): don't slide away
  const held = useRef(false)
  useEffect(() => {
    const down = (e: PointerEvent) => (held.current = !!(e.target as Element | null)?.closest?.('[data-sidebar-peek]'))
    // Released outside: slide away now (a new mouseleave won't come anymore)
    const up = (e: PointerEvent) => {
      const was = held.current
      held.current = false
      if (was && !document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-sidebar-peek]')) requestRef.current(false)
    }
    const reset = () => (held.current = false)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('blur', reset)
    }
  }, [])
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  const request = (want: boolean, immediate = false) => {
    clear()
    if (immediate) return setOpen(want)
    const tryClose = () => {
      // Open menu or focus in the overlay: don't slide away yet, check again shortly
      const busy = peekBusy({
        // open menu or dialog (search, new project …) from the sidebar
        popoverOpen: !!document.querySelector(`[data-popover-layer], [role="dialog"]:not([aria-label="${t('Play')}"])`),
        // only keyboard focus keeps it (a mouse click also focuses the entry)
        focusInside: !!document.querySelector('[data-sidebar-peek]')?.contains(document.activeElement) && !!document.activeElement?.matches(':focus-visible'),
        pointerHeld: held.current
      })
      if (busy) timer.current = window.setTimeout(tryClose, PEEK_DELAY.close)
      else setOpen(false)
    }
    timer.current = window.setTimeout(want ? () => setOpen(true) : tryClose, want ? PEEK_DELAY.open : PEEK_DELAY.close)
  }
  const requestRef = useRef(request)
  requestRef.current = request
  useEffect(() => clear, [])
  return { open, request }
}

/** Narrow zone at the left window edge (collapsed): the mouse there lets the sidebar slide in. */
export function PeekEdge({ onPeek }: { onPeek: (open: boolean) => void }) {
  return <div aria-hidden className="fixed top-12 bottom-0 left-0 z-[29] w-[6px]" onMouseEnter={() => onPeek(true)} onMouseLeave={() => onPeek(false)} />
}
