// Seitenleiste nach claude.ai: Wortmarke, Ausblenden (mit Symbolleiste), Navigation, „Angepinnt“ (Projekte und Artefakte)
// und „Letzte Elemente“ (Projekte und zuletzt geöffnete Artefakte gemischt, einklappbar), Kontozeile mit Kontomenü.
// Docs und geplante Aufgaben stehen nicht mehr hier: beide sind Teil der Bibliothek.
import { useRef, useState, type ReactNode } from 'react'
import {
  ChevronDown,
  ChevronRight,
  CircleHelp,
  FilePlus2,
  FolderOpen,
  Gauge,
  Info,
  Keyboard,
  Library,
  Monitor,
  MoreHorizontal,
  PanelLeft,
  Pin,
  PinOff,
  Plug,
  Plus,
  Search,
  Server,
  Settings,
  Shapes,
  SquareStack,
  BookOpen,
  Puzzle
} from 'lucide-react'
import { INBOX_PROJECT_ID, type Project } from '@shared/types'
import { act, invoke, useApi } from '../lib/api'
import { activityOf, useProjectActivity, type ProjectActivity } from '../lib/activity'
import { cx, initials } from '../lib/format'
import { PREF, SIDEBAR_WIDTH, usePref } from '../lib/prefs'
import { ResizeHandle } from './ResizeHandle'
import { keysOf, pinnedKey, pinnedOrder, withKeys } from '../lib/shortcuts'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { DOC_TEMPLATES } from './docTemplates'
import { InterruptedNotice } from './InterruptedNotice'
import { Menu, MenuButton, useContextMenu, withClose, type MenuEntry } from './Menu'
import { projectMenuItems } from './projectMenu'
import { quotaColor, quotaPercent } from './composer/UsageRing'
import { ProjectIcon } from './ui'
import { HarnessLogo } from './HarnessLogo'
import { mixRecents, togglePinned, type LibraryRef } from '../lib/library'
import { docIdOf, noteOpened, useOpened, usePins } from './library/prefs'
import { TypeIcon } from './library/types'
import { BrandLockup } from './BrandMark'
import { useStableOrder } from '../lib/stableOrder'
import { PRODUCT_NAME } from '@shared/brand'

const row = 'group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-[6px] text-left text-[14px] text-ink transition-colors hover:bg-hover'
const rowActive = 'bg-active hover:bg-active'

function NavItem({ icon, label, active, onClick, kbd, extra }: { icon: ReactNode; label: string; active?: boolean; onClick: () => void; kbd?: string; extra?: ReactNode }) {
  return (
    <div className={cx(row, active && rowActive)}>
      <button className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none" onClick={onClick}>
        <span className="flex w-4 flex-none justify-center text-text2">{icon}</span>
        <span className="truncate">{label}</span>
      </button>
      {kbd && !extra && <span className="ml-auto text-[11px] text-faint opacity-0 transition-opacity group-hover:opacity-100">{kbd}</span>}
      {extra}
    </div>
  )
}

/** Statuspunkt einer Projektzeile: braucht dich > läuft > anderes Gerät. */
function StatusDot({ p, a }: { p: Project; a: ProjectActivity }) {
  if (a.needsYou)
    return (
      <span title={`${a.needsYou} Thread(s) brauchen dich`} className="flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full bg-wait px-1 text-[11px] leading-none font-semibold text-wait-fg tabular-nums">
        {a.needsYou > 99 ? '99+' : a.needsYou}
      </span>
    )
  if (a.running || a.coordinatorBusy)
    return (
      <span title={a.running ? `Läuft · ${a.running} Thread(s)` : 'Koordinator arbeitet'} className="relative flex h-[7px] w-[7px] flex-none">
        <span className="absolute inset-0 animate-ping rounded-full bg-[#2F6FEB] opacity-40" />
        <span className="relative h-[7px] w-[7px] rounded-full bg-[#2F6FEB]" />
      </span>
    )
  if (p.lockedByDevice) return <span title={`Läuft auf ${p.lockedByDevice}`} className="h-[7px] w-[7px] flex-none rounded-full bg-[#2F6FEB]" />
  return null
}

function ProjectRow({ p, a, hotkey }: { p: Project; a: ProjectActivity; hotkey?: string }) {
  const s = useStore()
  const [unreadPrefs] = usePref<Record<string, boolean>>(PREF.projectUnread, {})
  const unread = !!unreadPrefs[p.id] || a.unread
  const active = s.view === 'project' && s.projectId === p.id
  const items = () => projectMenuItems(p, { setDialog: s.setDialog, reloadProjects: s.reloadProjects, threadsUnread: a.unread })
  const ctx = useContextMenu(items, 250)
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <div
      className={cx(row, active && rowActive, (menuOpen || ctx.open) && 'bg-hover')}
      role="button"
      tabIndex={0}
      aria-label={`Projekt ${p.name}`}
      title={hotkey ? `${p.name} (${hotkey})` : undefined}
      onClick={() => s.openProject(p.id)}
      onKeyDown={(e) => e.key === 'Enter' && s.openProject(p.id)}
      onContextMenu={ctx.onContextMenu}
    >
      <ProjectIcon id={p.id} name={p.name} color={p.color} size={18} />
      <span className={cx('min-w-0 flex-1 truncate', unread && 'font-semibold')}>{p.name}</span>
      <span className={cx('flex items-center', menuOpen || ctx.open ? 'hidden' : 'group-hover:hidden')}>
        {unread && !a.needsYou && !a.running ? <span title="Ungelesen" className="h-2 w-2 rounded-full bg-info" /> : <StatusDot p={p} a={a} />}
      </span>
      <span className={cx(menuOpen ? 'flex' : 'hidden group-hover:flex')} onClick={(e) => e.stopPropagation()}>
        <MenuButton
          label="Weitere Optionen"
          items={items}
          width={250}
          onOpenChange={setMenuOpen}
          className="flex h-5 w-6 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink"
        >
          <MoreHorizontal size={15} />
        </MenuButton>
      </span>
      {ctx.element}
    </div>
  )
}

/** Angepinntes bzw. zuletzt geöffnetes Artefakt/Doc: Typ-Symbol links, kleines Artefakt-Symbol rechts, Menü bei Hover. */
function ArtifactRow({ r, pinned }: { r: LibraryRef; pinned: boolean }) {
  const s = useStore()
  const [pins, setPins] = usePins()
  const [menuOpen, setMenuOpen] = useState(false)
  const open = () => {
    noteOpened({ key: r.key, title: r.title, projectId: r.projectId, type: r.type })
    const docId = docIdOf(r.key)
    if (docId) s.openDoc(r.projectId, docId)
    else s.openArtifact(r.key)
  }
  const items = (): MenuEntry[] => [
    { label: 'Öffnen', icon: <Shapes size={15} />, onSelect: open },
    {
      label: pinned ? 'Von der Seitenleiste lösen' : 'An die Seitenleiste anpinnen',
      icon: pinned ? <PinOff size={15} /> : <Pin size={15} />,
      onSelect: () => setPins(togglePinned(pins, { key: r.key, title: r.title, projectId: r.projectId, type: r.type }, new Date().toISOString()))
    },
    { label: 'In der Bibliothek zeigen', icon: <Library size={15} />, onSelect: () => s.go('library') }
  ]
  const ctx = useContextMenu(items, 240)
  return (
    <div
      className={cx(row, (menuOpen || ctx.open) && 'bg-hover')}
      role="button"
      tabIndex={0}
      aria-label={`Artefakt ${r.title}`}
      title={r.title}
      onClick={open}
      onKeyDown={(e) => e.key === 'Enter' && open()}
      onContextMenu={ctx.onContextMenu}
    >
      <span className="flex w-[18px] flex-none justify-center">
        <TypeIcon type={r.type} size={15} />
      </span>
      <span className="min-w-0 flex-1 truncate">{r.title}</span>
      <span className={cx('flex items-center text-faint', menuOpen || ctx.open ? 'hidden' : 'group-hover:hidden')} aria-hidden>
        <Shapes size={13} />
      </span>
      <span className={cx(menuOpen ? 'flex' : 'hidden group-hover:flex')} onClick={(e) => e.stopPropagation()}>
        <MenuButton label="Weitere Optionen" items={items} width={240} onOpenChange={setMenuOpen} className="flex h-5 w-6 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink">
          <MoreHorizontal size={15} />
        </MenuButton>
      </span>
      {ctx.element}
    </div>
  )
}

function Group({ id, label, children, count }: { id: string; label: string; children: ReactNode; count: number }) {
  const [groups, setGroups] = usePref<Record<string, boolean>>(PREF.sidebarGroups, {})
  const collapsed = !!groups[id]
  if (count === 0) return null
  return (
    <div className="flex flex-col gap-px px-2 pt-3 pb-1">
      <button
        aria-expanded={!collapsed}
        className="group flex items-center gap-1 rounded-md px-2 py-1 text-left text-xs text-muted hover:text-ink"
        onClick={() => setGroups({ ...groups, [id]: !collapsed })}
      >
        {label}
        <span className="opacity-0 transition-opacity group-hover:opacity-100">{collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</span>
      </button>
      {!collapsed && children}
    </div>
  )
}

/** Chats ohne Projekt (eingebautes Projekt „Ohne Projekt“): die letzten zehn, neueste zuerst. */
function ChatsGroup() {
  const s = useStore()
  const threads = useApi('threads.list', [INBOX_PROJECT_ID], (e) => (e.type === 'thread.updated' || e.type === 'message.created' || e.type === 'project.updated' || e.type === 'projects.changed') && (!('projectId' in e) || e.projectId === INBOX_PROJECT_ID))
  // Reihenfolge = letzte echte Aktivität (Nachricht, Lauf); Öffnen sortiert nicht um, unter der Maus wird nicht umsortiert
  const list = [...(threads.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 10)
  const { ordered, listProps, itemRef } = useStableOrder(list, (t) => t.id)
  return (
    <Group id="chats" label="Chats" count={threads.data?.length ?? 0}>
      <div className="flex flex-col gap-px" {...listProps}>
      {ordered.map((t) => {
        const active = s.view === 'project' && s.projectId === INBOX_PROJECT_ID && s.threadId === t.id
        return (
          <button key={t.id} ref={itemRef(t.id)} className={cx(row, active && rowActive)} onClick={() => s.openThread(INBOX_PROJECT_ID, t.id, t.title)} title={t.title}>
            <HarnessLogo harness={t.harness} size={18} />
            <span className="min-w-0 flex-1 truncate">{t.title}</span>
            {t.status === 'running' && <span className="h-1.5 w-1.5 flex-none animate-pulse rounded-full bg-accent" aria-label="läuft" />}
            {t.status === 'needs_you' && <span className="h-1.5 w-1.5 flex-none rounded-full bg-[#D97706]" aria-label="wartet auf dich" />}
            {t.lockedByDevice && <span title={`Läuft auf ${t.lockedByDevice}`} className="h-[7px] w-[7px] flex-none rounded-full bg-[#2F6FEB]" />}
          </button>
        )
      })}
      </div>
    </Group>
  )
}

/** Menü „Neu aus einer Vorlage“ an „Deine Bibliothek“: legt ein Doc im aktuellen bzw. zuletzt genutzten Projekt an. */
function templateItems(s: ReturnType<typeof useStore>): MenuEntry[] {
  const target = s.projects.find((p) => p.id === s.projectId) ?? s.projects.find((p) => !p.archived)
  if (!target) return [{ label: 'Erst ein Projekt anlegen', disabled: 'Vorlagen landen als Doc in einem Projekt', icon: <FilePlus2 size={15} /> }]
  return [
    { kind: 'label', label: `Neues Doc in „${target.name}“` },
    ...DOC_TEMPLATES.map<MenuEntry>((t) => ({
      label: t.title,
      description: t.description,
      icon: <FilePlus2 size={15} />,
      onSelect: async () => {
        const doc = await act('hub.docs.create', target.id, t.title)
        if (!doc) return
        await act('hub.docs.save', doc.id, { content: t.content(target.name) })
        s.openProject(target.id)
        s.go('docs')
        toast.success(`Doc „${t.title}“ angelegt`)
      }
    }))
  ]
}

function AccountRow({ collapsed }: { collapsed?: boolean }) {
  const s = useStore()
  const account = useApi('ui.account', [])
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const connected = (harness.data ?? []).filter((h) => h.status === 'connected')
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const name = account.data?.fullName ?? account.data?.userName ?? s.info?.deviceName ?? 'Du'
  // Nichts angemeldet: Hinweis statt „0 Abos“, Klick führt zu Harnesses & Abos (dort „Verbinden“)
  const none = !!harness.data && connected.length === 0
  const plan = none ? 'Kein Abo verbunden – verbinden' : connected.length === 1 ? (connected[0].plan ?? connected[0].label) : `${connected.length} Abos`
  const items: MenuEntry[] = [
    { kind: 'label', label: account.data ? `${name} · ${s.info?.deviceName ?? ''}` : name },
    ...(none ? [{ label: 'Abos verbinden', description: 'Claude, Codex, Gemini … anmelden', icon: <Plug size={15} />, onSelect: () => s.go('harness') } as MenuEntry] : []),
    { label: 'Einstellungen', icon: <Settings size={15} />, shortcut: keysOf('settings'), onSelect: () => s.openSettings('general') },
    { label: 'Nutzung', description: 'Abos und Füllstände', icon: <Gauge size={15} />, onSelect: () => s.openSettings('usage') },
    {
      label: 'Hilfe',
      icon: <CircleHelp size={15} />,
      submenu: [
        { label: 'Tastaturkürzel', icon: <Keyboard size={15} />, shortcut: keysOf('help'), onSelect: () => s.setDialog({ kind: 'shortcuts' }) },
        {
          label: 'Datenordner im Finder',
          icon: <FolderOpen size={15} />,
          onSelect: () => s.info && void invoke('ui.openFolder', s.info.dataDir).then((ok) => !ok && toast.error('Datenordner nicht gefunden'))
        },
        { label: `Über ${PRODUCT_NAME}`, icon: <Info size={15} />, onSelect: () => s.setDialog({ kind: 'about' }) }
      ]
    },
    { kind: 'separator' },
    { label: 'Geräte', icon: <Monitor size={15} />, onSelect: () => s.setDialog({ kind: 'devices' }) }
  ]
  const close = () => setOpen(false)
  return (
    <div className={cx('flex flex-none items-center gap-1 border-t border-line px-2 py-2', collapsed && 'flex-col border-t-0')}>
      <button
        ref={btn}
        aria-label="Kontomenü"
        aria-haspopup="menu"
        aria-expanded={open}
        className={cx('flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-hover', open && 'bg-hover', collapsed && 'flex-none justify-center px-1')}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-text2 text-[12px] font-semibold text-surface">{initials(name).slice(0, 1)}</span>
        {!collapsed && (
          <>
            <span className="flex min-w-0 flex-1 flex-col leading-tight">
              <span className="truncate text-[14px] font-medium">{name}</span>
              <span className={cx('truncate text-xs', none ? 'text-[#B45309]' : 'text-muted')}>{harness.data ? plan : '…'}</span>
            </span>
            <ChevronDown size={14} className="flex-none text-muted" />
          </>
        )}
      </button>
      {!collapsed && (
        <button aria-label="Geräte" title="Geräte" className="flex h-8 w-8 flex-none items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink" onClick={() => s.setDialog({ kind: 'devices' })}>
          <Monitor size={16} strokeWidth={1.8} />
        </button>
      )}
      {open && btn.current && <Menu items={withClose(items, close)} anchor={{ rect: btn.current.getBoundingClientRect() }} onClose={close} placement="top-start" width={260} label="Kontomenü" />}
    </div>
  )
}

/** Karte „Abos heute“ wie im Entwurf: angemeldete Abos mit echtem Füllstand (nur was die CLI meldet). */
function SubscriptionsToday() {
  const s = useStore()
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const quotas = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  const connected = (harness.data ?? []).filter((h) => h.status === 'connected')
  if (!connected.length) return null
  return (
    <div className="flex-none px-3 pt-2 pb-1">
      <button
        onClick={() => s.go('harness')}
        aria-label="Abos heute – Harnesses & Abos öffnen"
        data-testid="subscriptions-today"
        className="flex w-full flex-col gap-1.5 rounded-[10px] border border-line bg-surface px-2.5 py-2 text-left hover:bg-hover"
      >
        <span className="flex text-xs font-semibold text-ink">
          Abos heute<span className="ml-auto font-normal text-muted">{connected.length} aktiv</span>
        </span>
        {connected.slice(0, 4).map((h) => {
          const q = quotas.data?.find((x) => x.harness === h.id)
          const pct = quotaPercent(q)
          const color = quotaColor(pct, 'var(--c-line3)')
          return (
            <span key={h.id} className="flex items-center gap-1.5 text-xs text-text2" title={pct === null ? 'Füllstand unbekannt' : `${Math.round(pct)} % genutzt`}>
              <span className="w-[86px] truncate">{h.plan ?? h.label}</span>
              <span className="h-1 flex-1 overflow-hidden rounded-sm bg-line">
                <span className="block h-full rounded-sm" style={{ width: pct === null ? '0%' : `${Math.max(3, Math.round(pct))}%`, background: color }} />
              </span>
            </span>
          )
        })}
      </button>
    </div>
  )
}

/** Eingeklappte Seitenleiste: schmale Symbolleiste. */
function Rail() {
  const s = useStore()
  const item = (label: string, icon: ReactNode, onClick: () => void, active?: boolean) => (
    <button aria-label={label} title={label} onClick={onClick} className={cx('flex h-9 w-9 items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink', active && 'bg-active text-ink')}>
      {icon}
    </button>
  )
  return (
    <nav aria-label="Navigation" className="flex h-full w-[64px] flex-none flex-col items-center border-r border-line bg-sidebar">
      <div className="drag h-[44px] w-full flex-none" />
      <div className="flex flex-col items-center gap-1">
        {item(withKeys('Seitenleiste einblenden', 'toggleSidebar'), <PanelLeft size={17} strokeWidth={1.8} />, s.toggleSidebar)}
        {item(withKeys('Neu', 'new'), <Plus size={17} strokeWidth={1.8} />, () => s.go('home'), s.view === 'home')}
        {item(withKeys('Suchen', 'search'), <Search size={17} strokeWidth={1.8} />, () => s.setDialog({ kind: 'search' }))}
        {item('Projekte', <SquareStack size={17} strokeWidth={1.8} />, () => s.go('projects'), s.view === 'projects')}
        {item('Deine Bibliothek', <Library size={17} strokeWidth={1.8} />, () => s.go('library'), s.view === 'library')}
        {item('Harnesses & Abos', <Server size={17} strokeWidth={1.8} />, () => s.go('harness'), s.view === 'harness')}
        {item('Connectors', <Plug size={17} strokeWidth={1.8} />, () => s.go('connectors'), s.view === 'connectors')}
        {item('Skills', <BookOpen size={17} strokeWidth={1.8} />, () => s.go('skills'), s.view === 'skills')}
        {item('Plugins', <Puzzle size={17} strokeWidth={1.8} />, () => s.go('plugins'), s.view === 'plugins')}
      </div>
      <div className="mt-auto pb-1">
        <AccountRow collapsed />
      </div>
    </nav>
  )
}

export function Sidebar() {
  const s = useStore()
  // Neu zeichnen, wenn die Reihenfolge der angepinnten Projekte geändert wird
  usePref<string[]>(PREF.projectOrder, [])
  usePref<Record<string, boolean>>(PREF.projectUnread, {})
  const live = s.projects.filter((p) => !p.archived)
  const activity = useProjectActivity(live)
  const [width, setWidth] = usePref<number>(PREF.sidebarWidth, SIDEBAR_WIDTH.default)
  const [artPins] = usePins()
  const [artOpened] = useOpened()

  // Gleiche Reihenfolge wie ⌘1–⌘9 (lib/shortcuts)
  const pinnedIds = pinnedOrder(live)
  const pinned = pinnedIds.map((id) => live.find((p) => p.id === id)!).filter(Boolean)
  const recent = live.filter((p) => !p.pinned).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  // Artefakte nur aus noch vorhandenen Projekten; Angepinntes erscheint nicht zusätzlich unter „Letzte Elemente“
  const liveIds = new Set(live.map((p) => p.id))
  const pinnedArts = artPins.filter((r) => liveIds.has(r.projectId))
  const pinnedArtKeys = new Set(pinnedArts.map((r) => r.key))
  const recentMixed = mixRecents(
    recent.map((p) => ({ id: p.id, at: p.updatedAt, p })),
    // erneutes Öffnen schiebt ein Artefakt nicht wieder nach oben
    artOpened.filter((r) => liveIds.has(r.projectId) && !pinnedArtKeys.has(r.key)).map((r) => ({ ...r, at: r.firstAt ?? r.at })),
    12
  )
  const libItems = () => templateItems(s)
  const recentStable = useStableOrder(recentMixed, (m) => (m.kind === 'project' ? 'p:' + m.item.id : 'a:' + m.item.key))
  if (s.sidebarCollapsed) return <Rail />

  return (
    <nav aria-label="Navigation" className="relative flex h-full flex-none flex-col border-r border-line bg-sidebar" style={{ width }}>
      <ResizeHandle
        panel="left"
        label="Breite der Seitenleiste"
        width={width}
        min={SIDEBAR_WIDTH.min}
        max={SIDEBAR_WIDTH.max}
        defaultWidth={SIDEBAR_WIDTH.default}
        collapseBelow={SIDEBAR_WIDTH.collapseBelow}
        onCollapse={s.toggleSidebar}
        onWidth={setWidth}
      />
      <div className="drag flex h-[48px] flex-none items-center gap-2 pr-2 pl-[84px]">
        <BrandLockup size={19} />
        <button aria-label="Seitenleiste ausblenden" title={withKeys('Seitenleiste ausblenden', 'toggleSidebar')} className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-ink" onClick={s.toggleSidebar}>
          <PanelLeft size={16} strokeWidth={1.8} />
        </button>
      </div>
      <div className="flex flex-col gap-px px-2 py-1">
        <NavItem icon={<Plus size={16} strokeWidth={1.8} />} label="Neu" active={s.view === 'home'} onClick={() => s.go('home')} kbd={keysOf('new')} />
        <NavItem icon={<Search size={16} strokeWidth={1.8} />} label="Suchen" onClick={() => s.setDialog({ kind: 'search' })} kbd={keysOf('search')} />
        <NavItem icon={<SquareStack size={16} strokeWidth={1.8} />} label="Projekte" active={s.view === 'projects'} onClick={() => s.go('projects')} />
        <NavItem
          icon={<Library size={16} strokeWidth={1.8} />}
          label="Deine Bibliothek"
          active={s.view === 'library'}
          onClick={() => s.go('library')}
          extra={
            <span className="-my-1 ml-auto hidden group-hover:flex" onClick={(e) => e.stopPropagation()}>
              <MenuButton label="Neu aus einer Vorlage" items={libItems} width={280} className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink">
                <FilePlus2 size={14} />
              </MenuButton>
            </span>
          }
        />
        <NavItem icon={<Server size={16} strokeWidth={1.8} />} label="Harnesses & Abos" active={s.view === 'harness'} onClick={() => s.go('harness')} />
        <NavItem icon={<Plug size={16} strokeWidth={1.8} />} label="Connectors" active={s.view === 'connectors'} onClick={() => s.go('connectors')} />
        <NavItem icon={<BookOpen size={16} strokeWidth={1.8} />} label="Skills" active={s.view === 'skills'} onClick={() => s.go('skills')} />
        <NavItem icon={<Puzzle size={16} strokeWidth={1.8} />} label="Plugins" active={s.view === 'plugins'} onClick={() => s.go('plugins')} />
      </div>

      <InterruptedNotice />
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        <ChatsGroup />
        <Group id="pinned" label="Angepinnt" count={pinned.length + pinnedArts.length}>
          {pinned.map((p, i) => (
            <ProjectRow key={p.id} p={p} a={activityOf(activity, p.id)} hotkey={pinnedKey(i)} />
          ))}
          {pinnedArts.map((r) => (
            <ArtifactRow key={'a:' + r.key} r={r} pinned />
          ))}
        </Group>
        <Group id="recent" label="Letzte Elemente" count={recentMixed.length}>
          <div className="flex flex-col gap-px" {...recentStable.listProps}>
            {recentStable.ordered.map((m) =>
              m.kind === 'project' ? (
                <div key={m.item.id} ref={recentStable.itemRef('p:' + m.item.id)}>
                  <ProjectRow p={m.item.p} a={activityOf(activity, m.item.id)} />
                </div>
              ) : (
                <div key={'a:' + m.item.key} ref={recentStable.itemRef('a:' + m.item.key)}>
                  <ArtifactRow r={m.item} pinned={false} />
                </div>
              )
            )}
          </div>
          {recent.length > 12 && (
            <button className={cx(row, 'text-muted')} onClick={() => s.go('projects')}>
              <span className="w-[18px]" />
              Alle Projekte
            </button>
          )}
        </Group>
        {s.projects.length === 0 && (
          <div className="px-4 pt-4 text-[13px] leading-normal text-muted">
            Noch keine Projekte.{' '}
            <button className="text-ink underline decoration-line3 underline-offset-2 hover:decoration-ink" onClick={() => s.setDialog({ kind: 'newProject' })}>
              Erstes Projekt anlegen
            </button>
          </div>
        )}
      </div>
      <SubscriptionsToday />
      <AccountRow />
    </nav>
  )
}

