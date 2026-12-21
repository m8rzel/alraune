// Seitenleiste nach claude.ai: Wortmarke, Ausblenden (mit Symbolleiste), Navigation (scrollt mit der Liste), „Angepinnt“ (Projekte und Artefakte),
// „Chats“ (ohne Projekt) und „Letzte Elemente“ (Projekte und zuletzt geöffnete Artefakte gemischt, einklappbar), Kontozeile mit Kontomenü.
// Docs und geplante Aufgaben stehen nicht mehr hier: beide sind Teil der Bibliothek.
import { useRef, useState, type ReactNode } from 'react'
import { t, tn } from '@shared/i18n'
import {
  Download,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  FolderInput,
  FolderOpen,
  Gauge,
  Info,
  Keyboard,
  Library,
  Monitor,
  MoreHorizontal,
  Pin,
  PinOff,
  Plug,
  Plus,
  Search,
  Settings,
  Shapes,
  Trash2,
  SquareStack,
  Users,
  WifiOff
} from 'lucide-react'
import { toastUpdateResult, UpdateNotice, useUpdateState } from './UpdateNotice'
import { INBOX_PROJECT_ID, type Project, type Thread } from '@shared/types'
import { act, invoke, useApi } from '../lib/api'
import { activityOf, useProjectActivity, type ProjectActivity } from '../lib/activity'
import { cx, initials } from '../lib/format'
import { PREF, SIDEBAR_WIDTH, setPref, usePref } from '../lib/prefs'
import { ResizeHandle } from './ResizeHandle'
import { keysOf, pinnedKey, pinnedOrder } from '../lib/shortcuts'
import { isLooseChat, useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { useOnline } from '../lib/online'
import { InterruptedNotice } from './InterruptedNotice'
import { Menu, MenuButton, useContextMenu, withClose, type MenuEntry } from './Menu'
import { projectMenuItems } from './projectMenu'
import { confirmDeleteThread } from './deleteThread'
import { MoveThreadDialog } from './MoveThreadDialog'
import { quotaColor, quotaPercent } from './composer/UsageRing'
import { ProjectIcon } from './ui'
import { HarnessLogo } from './HarnessLogo'
import { mixRecents, togglePinned, type LibraryRef } from '../lib/library'
import { docIdOf, noteOpened, useOpened, usePins } from './library/prefs'
import { createTileEntries, TypeIcon } from './library/types'
import { useStableOrder } from '../lib/stableOrder'
import { PRODUCT_NAME } from '@shared/brand'
import { onShareEvent, useSyncReady } from './share/shareApi'
import { ShareMark, useShareBadges } from './share/ShareMark'
import type { ShareBadge } from '@shared/api/share'
import { ProjectSyncProgress } from './sync/SyncProgress'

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

/** Zahl neben „Mit mir geteilt“: geteilte Projekte plus Organisationen, die noch auf den Schlüssel warten */
function SharedCount() {
  const sync = useSyncReady()
  const list = useApi('share.withMe', sync.ready ? [] : null, onShareEvent)
  const waiting = useApi('share.waiting', sync.ready ? [] : null, onShareEvent)
  const n = sync.ready ? (list.data?.length ?? 0) + (waiting.data?.length ?? 0) : 0
  if (!n) return null
  return (
    <span className="ml-auto text-[12px] text-muted tabular-nums" aria-label={t('{count} shared with you', { count: n })}>
      {n > 99 ? '99+' : n}
    </span>
  )
}

/** Statuspunkt einer Projektzeile: braucht dich > läuft > anderes Gerät. */
function StatusDot({ p, a }: { p: Project; a: ProjectActivity }) {
  if (a.needsYou)
    return (
      <span title={tn(a.needsYou, '{count} thread needs you', '{count} threads need you')} className="flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full bg-wait px-1 text-[11px] leading-none font-semibold text-wait-fg tabular-nums">
        {a.needsYou > 99 ? '99+' : a.needsYou}
      </span>
    )
  if (a.running || a.coordinatorBusy)
    return (
      <span title={a.running ? tn(a.running, 'Running · {count} thread', 'Running · {count} threads') : t('Coordinator is working')} className="relative flex h-[7px] w-[7px] flex-none">
        <span className="absolute inset-0 animate-ping rounded-full bg-[#2F6FEB] opacity-40" />
        <span className="relative h-[7px] w-[7px] rounded-full bg-[#2F6FEB]" />
      </span>
    )
  if (p.lockedByDevice) return <span title={t('Running on {device}', { device: p.lockedByDevice })} className="h-[7px] w-[7px] flex-none rounded-full bg-[#2F6FEB]" />
  return null
}

function ProjectRow({ p, a, hotkey, share }: { p: Project; a: ProjectActivity; hotkey?: string; share?: ShareBadge }) {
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
      aria-label={t('Project {name}', { name: p.name })}
      title={hotkey ? `${p.name} (${hotkey})` : undefined}
      onClick={() => s.openProject(p.id)}
      onKeyDown={(e) => e.key === 'Enter' && s.openProject(p.id)}
      onContextMenu={ctx.onContextMenu}
    >
      <ProjectIcon id={p.id} name={p.name} color={p.color} size={18} />
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className={cx('min-w-0 truncate', unread && 'font-semibold')}>{p.name}</span>
        <ShareMark badge={share} />
      </span>
      {/* Abgleich-Fortschritt bleibt beim Überfahren stehen (sein Tooltip nennt die Zahlen) */}
      <ProjectSyncProgress projectId={p.id} />
      <span className={cx('flex items-center', menuOpen || ctx.open ? 'hidden' : 'group-hover:hidden')}>
        {unread && !a.needsYou && !a.running ? <span title={t('Unread')} className="h-2 w-2 rounded-full bg-info" /> : <StatusDot p={p} a={a} />}
      </span>
      <span className={cx(menuOpen ? 'flex' : 'hidden group-hover:flex')} onClick={(e) => e.stopPropagation()}>
        <MenuButton
          label={t('More options')}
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
    { label: t('Open'), icon: <Shapes size={15} />, onSelect: open },
    {
      label: pinned ? t('Unpin from sidebar') : t('Pin to sidebar'),
      icon: pinned ? <PinOff size={15} /> : <Pin size={15} />,
      onSelect: () => setPins(togglePinned(pins, { key: r.key, title: r.title, projectId: r.projectId, type: r.type }, new Date().toISOString()))
    },
    { label: t('Show in library'), icon: <Library size={15} />, onSelect: () => s.go('library') }
  ]
  const ctx = useContextMenu(items, 240)
  return (
    <div
      className={cx(row, (menuOpen || ctx.open) && 'bg-hover')}
      role="button"
      tabIndex={0}
      aria-label={t('Artifact {title}', { title: r.title })}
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
        <MenuButton label={t('More options')} items={items} width={240} onOpenChange={setMenuOpen} className="flex h-5 w-6 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink">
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

/** Chat ohne Projekt: Klick öffnet, „···“ bei Hover (und Rechtsklick) mit Verschieben und Löschen wie bei claude.ai. */
function ChatRow({ t: thread, active, rowRef }: { t: Thread; active: boolean; rowRef: (el: HTMLElement | null) => void }) {
  const s = useStore()
  const [menuOpen, setMenuOpen] = useState(false)
  const [moving, setMoving] = useState(false)
  // Einzeln geteilte Chats liegen in ihrer eigenen Hülle (thread.projectId), erscheinen aber hier
  const open = () => s.openThread(thread.projectId, thread.id, thread.title)
  const items = (): MenuEntry[] => [
    { label: t('Move to a project'), icon: <FolderInput size={15} />, onSelect: () => setMoving(true) },
    { kind: 'separator' },
    { label: t('Delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => void confirmDeleteThread(thread, s) }
  ]
  const ctx = useContextMenu(items, 240)
  return (
    <div
      ref={rowRef}
      className={cx(row, active && rowActive, (menuOpen || ctx.open) && !active && 'bg-hover')}
      role="button"
      tabIndex={0}
      aria-label={t('Chat {title}', { title: thread.title })}
      title={thread.title}
      onClick={open}
      onKeyDown={(e) => e.key === 'Enter' && open()}
      onContextMenu={ctx.onContextMenu}
    >
      <HarnessLogo harness={thread.harness} size={18} />
      <span className="min-w-0 flex-1 truncate">{thread.title}</span>
      <span className={cx('flex items-center gap-1.5', menuOpen || ctx.open ? 'hidden' : 'group-hover:hidden')}>
        {thread.status === 'running' && <span className="h-1.5 w-1.5 flex-none animate-pulse rounded-full bg-accent" aria-label={t('running')} />}
        {thread.status === 'needs_you' && <span className="h-1.5 w-1.5 flex-none rounded-full bg-[#D97706]" aria-label={t('waiting for you')} />}
        {thread.lockedByDevice && <span title={t('Running on {device}', { device: thread.lockedByDevice })} className="h-[7px] w-[7px] flex-none rounded-full bg-[#2F6FEB]" />}
      </span>
      <span className={cx(menuOpen ? 'flex' : 'hidden group-hover:flex')} onClick={(e) => e.stopPropagation()}>
        <MenuButton label={t('More options')} items={items} width={240} onOpenChange={setMenuOpen} className="flex h-5 w-6 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink">
          <MoreHorizontal size={15} />
        </MenuButton>
      </span>
      {ctx.element}
      {moving && (
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
          <MoveThreadDialog thread={thread} onClose={() => setMoving(false)} />
        </span>
      )}
    </div>
  )
}

/** Chats ohne Projekt (eingebautes Projekt „Ohne Projekt“): die letzten zehn, neueste zuerst. */
function ChatsGroup() {
  const s = useStore()
  const threads = useApi(
    'threads.list',
    [INBOX_PROJECT_ID],
    (e) => (e.type === 'thread.updated' || e.type === 'message.created' || e.type === 'project.updated' || e.type === 'projects.changed') && (!('projectId' in e) || isLooseChat(s, e.projectId))
  )
  // Reihenfolge = letzte echte Aktivität (Nachricht, Lauf); Öffnen sortiert nicht um, unter der Maus wird nicht umsortiert
  const list = [...(threads.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 10)
  const { ordered, listProps, itemRef } = useStableOrder(list, (th) => th.id)
  return (
    <Group id="chats" label={t('Chats')} count={threads.data?.length ?? 0}>
      <div className="flex flex-col gap-px" {...listProps}>
      {ordered.map((th) => {
        const active = s.view === 'project' && s.projectId === th.projectId && s.threadId === th.id
        return <ChatRow key={th.id} t={th} active={active} rowRef={itemRef(th.id)} />
      })}
      </div>
    </Group>
  )
}

/** Menü am Plus neben „Deine Bibliothek“: die Arten aus „Etwas Neues erstellen“ – Klick setzt die Pille ins Eingabefeld der
 * Startseite (mit dem aktuellen Projekt vorgewählt), wie die Kachel in der Bibliothek. Doc-Vorlagen: unter der Pille „Dokumente“. */
function createItems(s: ReturnType<typeof useStore>): MenuEntry[] {
  return createTileEntries((tile) => {
    setPref(PREF.homeDraftTag, tile.id)
    s.go('home')
  })
}

function AccountRow() {
  const s = useStore()
  const account = useApi('ui.account', [])
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const connected = (harness.data ?? []).filter((h) => h.status === 'connected')
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const name = account.data?.fullName ?? account.data?.userName ?? s.info?.deviceName ?? t('You')
  // Nichts angemeldet: Hinweis statt „0 Abos“, Klick führt zu Einstellungen → Harnesses (dort „Verbinden“)
  const none = !!harness.data && connected.length === 0
  const plan = none ? t('No subscription connected – connect') : connected.length === 1 ? (connected[0].plan ?? connected[0].label) : t('{count} subscriptions', { count: connected.length })
  const update = useUpdateState()
  const items: MenuEntry[] = [
    { kind: 'label', label: account.data ? `${name} · ${s.info?.deviceName ?? ''}` : name },
    ...(none ? [{ label: t('Connect subscriptions'), description: t('Sign in to Claude, Codex, Gemini …'), icon: <Plug size={15} />, onSelect: () => s.openSettings('harness') } as MenuEntry] : []),
    { label: t('Settings'), icon: <Settings size={15} />, shortcut: keysOf('settings'), onSelect: () => s.openSettings('general') },
    { label: t('Usage'), description: t('Subscriptions and usage levels'), icon: <Gauge size={15} />, onSelect: () => s.openSettings('usage') },
    update?.status === 'ready'
      ? { label: t('Restart for {version}', { version: update.version }), description: t('Update is downloaded'), icon: <Download size={15} />, onSelect: () => void act('update.install') }
      : {
          label: t('Check for updates'),
          description: update ? t('Version {version}', { version: update.current }) : undefined,
          icon: <Download size={15} />,
          onSelect: () => {
            s.openSettings('general')
            toast.info(t('Checking for updates …'))
            void act('update.check').then((r) => r && toastUpdateResult(r))
          }
        },
    {
      label: t('Help'),
      icon: <CircleHelp size={15} />,
      submenu: [
        { label: t('Keyboard shortcuts'), icon: <Keyboard size={15} />, shortcut: keysOf('help'), onSelect: () => s.setDialog({ kind: 'shortcuts' }) },
        {
          label: t('Data folder in Finder'),
          icon: <FolderOpen size={15} />,
          onSelect: () => s.info && void invoke('ui.openFolder', s.info.dataDir).then((ok) => !ok && toast.error(t('Data folder not found')))
        },
        { label: t('About {product}', { product: PRODUCT_NAME }), icon: <Info size={15} />, onSelect: () => s.setDialog({ kind: 'about' }) }
      ]
    },
    { kind: 'separator' },
    { label: t('Devices'), icon: <Monitor size={15} />, onSelect: () => s.openSettings('devices') }
  ]
  const close = () => setOpen(false)
  return (
    <div className="flex flex-none items-center gap-1 border-t border-line px-2 py-2">
      <button
        ref={btn}
        aria-label={t('Account menu')}
        aria-haspopup="menu"
        aria-expanded={open}
        className={cx('flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-hover', open && 'bg-hover')}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-text2 text-[12px] font-semibold text-surface">{initials(name).slice(0, 1)}</span>
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate text-[14px] font-medium">{name}</span>
          <span className={cx('truncate text-xs', none ? 'text-[#B45309]' : 'text-muted')}>{harness.data ? plan : '…'}</span>
        </span>
        <ChevronDown size={14} className="flex-none text-muted" />
      </button>
      <button aria-label={t('Devices')} title={t('Devices')} className="flex h-8 w-8 flex-none items-center justify-center rounded-lg text-text2 hover:bg-hover hover:text-ink" onClick={() => s.openSettings('devices')}>
        <Monitor size={16} strokeWidth={1.8} />
      </button>
      {open && btn.current && <Menu items={withClose(items, close)} anchor={{ rect: btn.current.getBoundingClientRect() }} onClose={close} placement="top-start" width={260} label={t('Account menu')} />}
    </div>
  )
}

/** Hinweis ohne Netz: Harnesses erreichen ihre Anbieter nicht; Bibliothek, Docs und lokale Projekte gehen weiter. */
function OfflineNotice() {
  if (useOnline()) return null
  return (
    <div className="flex-none px-3 pt-2" role="status" data-testid="offline-notice">
      <div className="flex items-start gap-2 rounded-[10px] border border-line bg-surface px-2.5 py-2 text-xs leading-snug text-muted">
        <WifiOff size={14} className="mt-[1px] flex-none text-ink" />
        <span>
          <b className="font-medium text-ink">{t('Offline')}</b> {t('– Chats with harnesses need a network. Library, docs and files keep working.')}
        </span>
      </div>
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
        onClick={() => s.openSettings('usage')}
        aria-label={t('Subscriptions today – open usage')}
        data-testid="subscriptions-today"
        className="flex w-full flex-col gap-1.5 rounded-[10px] border border-line bg-surface px-2.5 py-2 text-left hover:bg-hover"
      >
        <span className="flex text-xs font-semibold text-ink">
          {t('Subscriptions today')}<span className="ml-auto font-normal text-muted">{t('{count} active', { count: connected.length })}</span>
        </span>
        {connected.slice(0, 4).map((h) => {
          const q = quotas.data?.find((x) => x.harness === h.id)
          const pct = quotaPercent(q)
          const color = quotaColor(pct, 'var(--c-line3)')
          return (
            <span key={h.id} className="flex items-center gap-1.5 text-xs text-text2" title={pct === null ? t('Usage level unknown') : t('{percent} % used', { percent: Math.round(pct) })}>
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

/** overlay: eingeklappte Seitenleiste, die über dem Inhalt aufgleitet (TitleBar/usePeek). */
export function Sidebar({ overlay, shown }: { overlay?: boolean; shown?: boolean } = {}) {
  const s = useStore()
  // Neu zeichnen, wenn die Reihenfolge der angepinnten Projekte geändert wird
  usePref<string[]>(PREF.projectOrder, [])
  usePref<Record<string, boolean>>(PREF.projectUnread, {})
  const live = s.projects.filter((p) => !p.archived)
  const activity = useProjectActivity(live)
  const [width, setWidth] = usePref<number>(PREF.sidebarWidth, SIDEBAR_WIDTH.default)
  const [artPins] = usePins()
  const [artOpened] = useOpened()
  const shares = useShareBadges()

  // Gleiche Reihenfolge wie ⌘1–⌘9 (lib/shortcuts)
  const pinnedIds = pinnedOrder(live)
  const pinned = pinnedIds.map((id) => live.find((p) => p.id === id)!).filter(Boolean)
  const recent = live.filter((p) => !p.pinned).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  // Artefakte nur aus noch vorhandenen Projekten (inkl. „Ohne Projekt“, das nie in projects steht); Angepinntes erscheint nicht zusätzlich unter „Letzte Elemente“
  const liveIds = new Set([...live.map((p) => p.id), INBOX_PROJECT_ID, ...s.pieces.map((x) => x.projectId)])
  const pinnedArts = artPins.filter((r) => liveIds.has(r.projectId))
  const pinnedArtKeys = new Set(pinnedArts.map((r) => r.key))
  const recentMixed = mixRecents(
    recent.map((p) => ({ id: p.id, at: p.updatedAt, p })),
    // erneutes Öffnen schiebt ein Artefakt nicht wieder nach oben
    artOpened.filter((r) => liveIds.has(r.projectId) && !pinnedArtKeys.has(r.key)).map((r) => ({ ...r, at: r.firstAt ?? r.at })),
    12
  )
  const libItems = () => createItems(s)
  const recentStable = useStableOrder(recentMixed, (m) => (m.kind === 'project' ? 'p:' + m.item.id : 'a:' + m.item.key))
  // Eingeklappt: ganz weg (die Titelleiste behält den Umschalter); als Überlagerung nur auf Wunsch
  if (s.sidebarCollapsed && !overlay) return null

  return (
    <nav
      aria-label={t('Navigation')}
      data-sidebar-peek={overlay || undefined}
      className={cx(
        'flex h-full flex-none flex-col border-r border-line bg-sidebar',
        overlay
          ? 'fixed top-0 bottom-0 left-0 z-30 shadow-[4px_0_24px_rgba(0,0,0,0.14)] transition-transform duration-[180ms] ease-out motion-reduce:transition-none'
          : 'relative',
        overlay && !shown && '-translate-x-full'
      )}
      style={{ width }}
    >
      {!overlay && <ResizeHandle
        panel="left"
        label={t('Sidebar width')}
        width={width}
        min={SIDEBAR_WIDTH.min}
        max={SIDEBAR_WIDTH.max}
        defaultWidth={SIDEBAR_WIDTH.default}
        collapseBelow={SIDEBAR_WIDTH.collapseBelow}
        onCollapse={s.toggleSidebar}
        onWidth={setWidth}
      />}
      {/* Oben liegen Ampel und Titelleiste (Umschalter, Zurück/Vor) – hier nur Ziehfläche */}
      <div className="drag h-12 flex-none" />
      {/* Navigation, Hinweis und Gruppen teilen sich einen Scrollbereich: die Navigation scrollt mit, fix bleiben nur
          Ziehfläche oben und Kontozeile unten */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        <div className="flex flex-col gap-px px-2 py-1">
          <NavItem icon={<Plus size={16} strokeWidth={1.8} />} label={t('New')} active={s.view === 'home'} onClick={() => s.go('home')} kbd={keysOf('new')} />
          <NavItem icon={<Search size={16} strokeWidth={1.8} />} label={t('Search')} onClick={() => s.setDialog({ kind: 'search' })} kbd={keysOf('search')} />
          <NavItem icon={<SquareStack size={16} strokeWidth={1.8} />} label={t('Projects')} active={s.view === 'projects'} onClick={() => s.go('projects')} />
          {/* immer da: „Aus Link übernehmen“ geht auch ohne Konto; die Liste selbst erst mit Speicherort und Schlüssel */}
          <NavItem icon={<Users size={16} strokeWidth={1.8} />} label={t('Shared with me')} active={s.view === 'shared'} onClick={() => s.go('shared')} extra={<SharedCount />} />
          <NavItem
            icon={<Library size={16} strokeWidth={1.8} />}
            label={t('Your library')}
            active={s.view === 'library'}
            onClick={() => s.go('library')}
            extra={
              <span className="-my-1 ml-auto hidden group-hover:flex" onClick={(e) => e.stopPropagation()}>
                <MenuButton label={t('Create something new')} items={libItems} width={240} className="flex h-6 w-6 items-center justify-center rounded-md text-muted hover:bg-active hover:text-ink">
                  <Plus size={14} />
                </MenuButton>
              </span>
            }
          />
        </div>

        <InterruptedNotice />
        <Group id="pinned" label={t('Pinned')} count={pinned.length + pinnedArts.length}>
          {pinned.map((p, i) => (
            <ProjectRow key={p.id} p={p} a={activityOf(activity, p.id)} hotkey={pinnedKey(i)} share={shares[p.id]} />
          ))}
          {pinnedArts.map((r) => (
            <ArtifactRow key={'a:' + r.key} r={r} pinned />
          ))}
        </Group>
        <ChatsGroup />
        <Group id="recent" label={t('Recent items')} count={recentMixed.length}>
          <div className="flex flex-col gap-px" {...recentStable.listProps}>
            {recentStable.ordered.map((m) =>
              m.kind === 'project' ? (
                <div key={m.item.id} ref={recentStable.itemRef('p:' + m.item.id)}>
                  <ProjectRow p={m.item.p} a={activityOf(activity, m.item.id)} share={shares[m.item.id]} />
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
              {t('All projects')}
            </button>
          )}
        </Group>
        {s.projects.length === 0 && (
          <div className="px-4 pt-4 text-[13px] leading-normal text-muted">
            {t('No projects yet.')}{' '}
            <button className="text-ink underline decoration-line3 underline-offset-2 hover:decoration-ink" onClick={() => s.setDialog({ kind: 'newProject' })}>
              {t('Create first project')}
            </button>
          </div>
        )}
      </div>
      <OfflineNotice />
      <UpdateNotice />
      <SubscriptionsToday />
      <AccountRow />
    </nav>
  )
}

