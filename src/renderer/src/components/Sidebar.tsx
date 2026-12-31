// Sidebar after claude.ai: wordmark, hide (with toolbar), navigation (scrolls with the list), "Pinned" (projects and artifacts),
// "Chats" (without a project) and "Recents" (projects and recently opened artifacts mixed, collapsible), account row with account menu.
// Docs and scheduled tasks are no longer here: both are part of the library.
import { LeafIcon } from './runa/parts'
import { RunaBadge } from './runa/RunaFigure'
import type { FigureLeaf } from './runa/figure'
import { mandateState, useRuna } from './runa/runaState'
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
  MonitorOff,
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
import { INBOX_PROJECT_ID, type PeerDevice, type Project, type Thread } from '@shared/types'
import { act, invoke, useApi } from '../lib/api'
import { activityOf, useProjectActivity } from '../lib/activity'
import { chatDot, isNewSince, isWorking, projectDot, type DotKind, type ProjectActivity } from '../lib/statusDots'
import { agoShort, cx, initials } from '../lib/format'
import { PREF, SIDEBAR_WIDTH, setPref, usePref } from '../lib/prefs'
import { ResizeHandle } from './ResizeHandle'
import { keysOf, pinnable, pinnedKey, pinnedOrder } from '../lib/shortcuts'
import { isLooseChat, useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { useOnline } from '../lib/online'
import { InterruptedNotice } from './InterruptedNotice'
import { Menu, MenuButton, useContextMenu, withClose, type MenuEntry } from './Menu'
import { peerProjectMenuItems, projectMenuItems } from './projectMenu'
import { confirmDeleteThread } from './deleteThread'
import { MoveThreadDialog } from './MoveThreadDialog'
import { ProjectIcon } from './ui'
import { HarnessLogo, harnessName } from './HarnessLogo'
import { Highlight } from './hub/LibraryCard'
import { arrangePins, togglePinned, type LibraryRef } from '../lib/library'
import { docIdOf, noteOpened, useOpened, usePins } from './library/prefs'
import { createTileEntries, TypeIcon } from './library/types'
import { useStableOrder } from '../lib/stableOrder'
import { useDragSort } from '../lib/dragSort'
import { PRODUCT_NAME } from '@shared/brand'
import { CHAT_ROWS, mixRecents, newestFirst, RECENT_ROWS } from '@shared/sidebar-order'
import { onShareEvent, useSyncReady } from './share/shareApi'
import { ShareMark, useShareBadges } from './share/ShareMark'
import type { ShareBadge } from '@shared/api/share'
import type { PeerProject } from '@shared/api/peers'
import { ProjectSyncProgress } from './sync/SyncProgress'

const row = 'group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-[6px] text-left side-[14px] text-ink transition-colors hover:bg-hover'
const pageRow = 'group relative flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-[14.5px] text-ink transition-colors hover:bg-hover'
const rowActive = 'bg-active hover:bg-active'

function NavItem({ icon, label, active, onClick, kbd, extra, strong }: { icon: ReactNode; label: string; active?: boolean; onClick: () => void; kbd?: string; extra?: ReactNode; strong?: boolean }) {
  return (
    <div className={cx(row, active && rowActive)}>
      <button className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none" onClick={onClick}>
        <span className="flex w-4 flex-none justify-center text-text2">{icon}</span>
        <span className={cx('truncate', strong && 'font-semibold')}>{label}</span>
      </button>
      {kbd && !extra && <span className="ml-auto side-[11px] text-faint opacity-0 transition-opacity group-hover:opacity-100">{kbd}</span>}
      {extra}
    </div>
  )
}

/** Number next to "Shared with me": shared projects plus organizations still waiting for the key */
/** Projects in which Runa waits for the user. */
function RunaWaiting() {
  const n = useRuna().data?.mandates.filter((m) => m.status === 'waiting').length ?? 0
  if (!n) return null
  return (
    <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-warn-bg2 px-1.5 text-[11px] font-semibold text-warn" aria-label={tn(n, 'One project needs you.', '{count} projects need you.')}>
      {n}
    </span>
  )
}

function SharedCount() {
  const sync = useSyncReady()
  const list = useApi('share.withMe', sync.ready ? [] : null, onShareEvent)
  const waiting = useApi('share.waiting', sync.ready ? [] : null, onShareEvent)
  const n = sync.ready ? (list.data?.length ?? 0) + (waiting.data?.length ?? 0) : 0
  if (!n) return null
  return (
    <span className="ml-auto side-[12px] text-muted tabular-nums" aria-label={t('{count} shared with you', { count: n })}>
      {n > 99 ? '99+' : n}
    </span>
  )
}

/** Status dot of a row (meaning and order: lib/statusDots.ts). */
function StatusDot({ kind, title, count }: { kind: DotKind; title?: string; count?: number }) {
  if (!kind) return null
  if (kind === 'needs_you' && count)
    return (
      <span title={title} className="flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full bg-wait px-1 text-[11px] leading-none font-semibold text-wait-fg tabular-nums">
        {count > 99 ? '99+' : count}
      </span>
    )
  const color = { needs_you: 'bg-wait', running: 'bg-faint animate-pulse motion-reduce:animate-none', elsewhere: 'bg-faint', unread: 'bg-info' }[kind]
  return <span title={title} role="img" aria-label={title} data-testid="status-dot" data-kind={kind} className={cx('h-2 w-2 flex-none rounded-full', color)} />
}

function projectDotTitle(kind: DotKind, p: Project, a: ProjectActivity): string | undefined {
  if (kind === 'needs_you') return tn(a.needsYou, '{count} thread needs you', '{count} threads need you')
  if (kind === 'running') return a.running ? tn(a.running, 'Running · {count} thread', 'Running · {count} threads') : t('Coordinator is working')
  if (kind === 'elsewhere') return t('Running on {device}', { device: p.lockedByDevice ?? '' })
  return kind ? t('Unread') : undefined
}

function chatDotTitle(kind: DotKind, th: Thread): string | undefined {
  if (kind === 'needs_you') return t('waiting for you')
  if (kind === 'running') return t('running')
  if (kind === 'elsewhere') return t('Running on {device}', { device: th.lockedByDevice ?? '' })
  return kind ? t('Unread') : undefined
}

/** Small screen next to the name: runs on another computer; crossed out with "Offline" while that one can't be reached */
function DeviceMark({ device }: { device: PeerDevice }) {
  const label = device.offline ? t('{device} isn’t reachable right now', { device: device.name }) : t('Running on {device}', { device: device.name })
  return (
    <span title={label} role="img" aria-label={label} className="flex flex-none items-center gap-1 text-faint">
      {device.offline ? <MonitorOff size={13} /> : <Monitor size={13} />}
      {device.offline && <span className="side-[11px]">{t('Offline')}</span>}
    </span>
  )
}

/** marked: name the other computer in the row; not needed below its own heading */
function ProjectRow({ p, a, hotkey, share, marked = true, leaf }: { p: Project; a: ProjectActivity; hotkey?: string; share?: ShareBadge; marked?: boolean; leaf?: { label: string; leaf: FigureLeaf } }) {
  const s = useStore()
  const [unreadPrefs] = usePref<Record<string, boolean>>(PREF.projectUnread, {})
  const [seen] = usePref<Record<string, string>>(PREF.projectSeen, {})
  const fresh = isNewSince(a.unreadAt, seen[p.id])
  const unread = !!unreadPrefs[p.id] || fresh
  const dot = projectDot(p, a, unread)
  const active = s.view === 'project' && s.projectId === p.id
  const items = () => (p.device ? peerProjectMenuItems : projectMenuItems)(p, { setDialog: s.setDialog, reloadProjects: s.reloadProjects, threadsUnread: fresh })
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
      <span className={cx('flex flex-none', p.device?.offline && 'opacity-50')}>
        <ProjectIcon id={p.id} name={p.name} color={p.color} size={18} />
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className={cx('min-w-0 truncate', p.device?.offline && 'text-muted', a.needsYou > 0 && 'font-semibold')}>{p.name}</span>
        <ShareMark badge={share} />
        {p.device && marked && <DeviceMark device={p.device} />}
      </span>
      {/* Sync progress stays put on hover (its tooltip names the numbers) */}
      <ProjectSyncProgress projectId={p.id} />
      <span className={cx('flex items-center', menuOpen || ctx.open ? 'hidden' : 'group-hover:hidden')}>
        <StatusDot kind={dot} title={projectDotTitle(dot, p, a)} count={a.needsYou} />
        {leaf && (
          <span title={`Runa: ${leaf.label}`} className="ml-1.5 flex" data-testid="runa-leaf">
            <LeafIcon leaf={leaf.leaf} size={15} />
          </span>
        )}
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

/** Pinned or recently opened artifact/doc: type icon on the left, small artifact icon on the right, menu on hover. */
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
        className="group flex items-center gap-1 rounded-md px-2 py-1 text-left side-[12px] leading-[1.35] text-muted hover:text-ink"
        onClick={() => setGroups({ ...groups, [id]: !collapsed })}
      >
        {label}
        <span className="opacity-0 transition-opacity group-hover:opacity-100">{collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</span>
      </button>
      {!collapsed && children}
    </div>
  )
}

type LooseChat = Thread & { device?: PeerDevice }

/** Chat without a project: click opens, "···" on hover (and right-click) with move and delete like claude.ai.
 * page: row on the Chats page (views/ChatsView.tsx) – text size of the page, time of the last activity, search hits marked. */
export function ChatRow({ t: thread, active, rowRef, page }: { t: LooseChat; active?: boolean; rowRef: (el: HTMLElement | null) => void; page?: { q: string } }) {
  const s = useStore()
  const [menuOpen, setMenuOpen] = useState(false)
  const [moving, setMoving] = useState(false)
  // Individually shared chats live in their own wrapper (thread.projectId) but appear here
  const open = () => s.openThread(thread.projectId, thread.id, thread.title)
  const items = (): MenuEntry[] => thread.device ? [{ label: t('Open'), icon: <Monitor size={15} />, description: t('Running on {device}', { device: thread.device.name }), onSelect: open }] : [
    { label: t('Move to a project'), icon: <FolderInput size={15} />, onSelect: () => setMoving(true) },
    { kind: 'separator' },
    { label: t('Delete'), icon: <Trash2 size={15} />, danger: true, onSelect: () => void confirmDeleteThread(thread, s) }
  ]
  const ctx = useContextMenu(items, 240)
  const dot = chatDot(thread)
  return (
    <div
      ref={rowRef}
      className={cx(page ? pageRow : row, active && rowActive, (menuOpen || ctx.open) && !active && 'bg-hover')}
      role="button"
      tabIndex={0}
      aria-label={t('Chat {title}', { title: thread.title })}
      aria-description={harnessName(thread.harness)}
      title={thread.title}
      onClick={open}
      onKeyDown={(e) => e.key === 'Enter' && open()}
      onContextMenu={ctx.onContextMenu}
    >
      <HarnessLogo harness={thread.harness} size={18} />
      <span className={cx('min-w-0 flex-1 truncate', thread.status === 'needs_you' && 'font-semibold')}>{page ? <Highlight text={thread.title} q={page.q} /> : thread.title}</span>
      {thread.device && <DeviceMark device={thread.device} />}
      <span className={cx('flex items-center gap-1.5', menuOpen || ctx.open ? 'hidden' : 'group-hover:hidden')}>
        <StatusDot kind={dot} title={chatDotTitle(dot, thread)} />
        {page && <span className="text-[12.5px] text-muted">{agoShort(thread.updatedAt)}</span>}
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

/** All chats without a project (built-in project "Ohne Projekt"), newest first – for the sidebar and the Chats page. */
export function useLooseChats(): { chats: LooseChat[]; loading: boolean; error: string | null } {
  const s = useStore()
  const threads = useApi(
    'threads.list',
    [INBOX_PROJECT_ID],
    (e) => (e.type === 'thread.updated' || e.type === 'message.created' || e.type === 'project.updated' || e.type === 'projects.changed') && (!('projectId' in e) || isLooseChat(s, e.projectId))
  )
  // Order = last real activity (message, run); opening doesn't re-sort, nothing is re-sorted under the mouse
  // Those of the other computers too; a chat handed off from here comes from there instead of as a locked copy
  const there = useApi('peers.chats', [], (e) => e.type === 'peers.updated' || e.type === 'projects.changed').data ?? []
  const own = (threads.data ?? []).filter((th) => !there.some((x) => x.id === th.id))
  const chats = [...own, ...there].sort(newestFirst)
  return { chats, loading: !threads.data && threads.loading, error: threads.data ? null : threads.error }
}

/** The latest chats without a project; the rest is behind "Show all" on the Chats page. */
function ChatsGroup() {
  const s = useStore()
  const { chats } = useLooseChats()
  const { ordered, listProps, itemRef } = useStableOrder(chats.slice(0, CHAT_ROWS), (th) => th.id, (th) => chatDot(th) === 'running')
  return (
    <Group id="chats" label={t('Chats')} count={chats.length}>
      <div className="flex flex-col gap-px" {...listProps}>
      {ordered.map((th) => {
        const active = s.view === 'project' && s.projectId === th.projectId && s.threadId === th.id
        return <ChatRow key={th.id} t={th} active={active} rowRef={itemRef(th.id)} />
      })}
      </div>
      {chats.length > CHAT_ROWS && (
        <button aria-label={t('Show all chats')} className={cx(row, 'text-muted', s.view === 'chats' && rowActive)} onClick={() => s.go('chats')}>
          <span className="w-[18px]" />
          {t('Show all')}
        </button>
      )}
    </Group>
  )
}

/** Menu on the plus next to "Your library": the kinds from "Create something new" – a click puts the pill into the input field of the
 * home page (with the current project preselected), like the tile in the library. Doc templates: under the "Documents" pill. */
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
  // Nothing logged in: hint instead of "0 subscriptions", click leads to Settings → Harnesses (there "Connect")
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
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-text2 side-[12px] font-semibold text-surface">{initials(name).slice(0, 1)}</span>
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="truncate side-[14px] font-medium">{name}</span>
          <span className={cx('truncate side-[12px] leading-[1.35]', none ? 'text-[#B45309]' : 'text-muted')}>{harness.data ? plan : '…'}</span>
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

/** Hint when offline: harnesses can't reach their providers; library, docs and local projects keep working. */
function OfflineNotice() {
  if (useOnline()) return null
  return (
    <div className="flex-none px-3 pt-2" role="status" data-testid="offline-notice">
      <div className="flex items-start gap-2 rounded-[10px] border border-line bg-surface px-2.5 py-2 side-[12px] leading-snug text-muted">
        <WifiOff size={14} className="mt-[1px] flex-none text-ink" />
        <span>
          <b className="font-medium text-ink">{t('Offline')}</b> {t('– Chats with harnesses need a network. Library, docs and files keep working.')}
        </span>
      </div>
    </div>
  )
}

/** The other computers' projects, newest first; computers by name */
function groupByDevice(list: PeerProject[]): { device: PeerDevice; projects: PeerProject[] }[] {
  const m = new Map<string, { device: PeerDevice; projects: PeerProject[] }>()
  for (const p of [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const g = m.get(p.device.id) ?? { device: p.device, projects: [] }
    g.projects.push(p)
    m.set(p.device.id, g)
  }
  return [...m.values()].sort((a, b) => a.device.name.localeCompare(b.device.name))
}
const PEER_ROWS = 8

type Leaves = Record<string, { label: string; leaf: FigureLeaf }>

/** Project rows by last activity; those working at the same time keep their order (lib/stableOrder.ts) */
function ActiveRows({ projects, activity, shares, leaves, marked }: { projects: Project[]; activity: Record<string, ProjectActivity>; shares?: Record<string, ShareBadge>; leaves?: Leaves; marked?: boolean }) {
  const { ordered, listProps, itemRef } = useStableOrder(projects, (p) => p.id, (p) => isWorking(activityOf(activity, p.id)))
  return (
    <div className="flex flex-col gap-px" {...listProps}>
      {ordered.map((p) => (
        <div key={p.id} ref={itemRef(p.id)}>
          <ProjectRow p={p} a={activityOf(activity, p.id)} share={shares?.[p.id]} leaf={leaves?.[p.id]} marked={marked} />
        </div>
      ))}
    </div>
  )
}

/** Rows in an order of their own that can be changed by dragging (lib/dragSort.ts) */
function SortableRows<T>({ items, keyOf, row, onSort }: { items: T[]; keyOf: (item: T) => string; row: (item: T, i: number) => ReactNode; onSort: (keys: string[]) => void }) {
  const { listProps, itemRef } = useDragSort(items.map(keyOf), onSort)
  if (!items.length) return null
  return (
    <div className="flex flex-col gap-px" {...listProps}>
      {items.map((item, i) => (
        <div key={keyOf(item)} ref={itemRef(keyOf(item))} className="drag-row">
          {row(item, i)}
        </div>
      ))}
    </div>
  )
}

/** overlay: collapsed sidebar that slides in over the content (TitleBar/usePeek). */
export function Sidebar({ overlay, shown }: { overlay?: boolean; shown?: boolean } = {}) {
  const s = useStore()
  // Redraw when the order of the pinned projects changes
  const [, setProjectOrder] = usePref<string[]>(PREF.projectOrder, [])
  usePref<Record<string, boolean>>(PREF.projectUnread, {})
  // Handed off from here and reachable: the row stays in its place and shows the project as it runs over there
  // Those of the other computers pinned here stand under "Pinned" instead of in the group of their computer
  const live = pinnable(s.projects, s.peerProjects)
  const listed = new Set(live.map((p) => p.id))
  const peerGroups = groupByDevice(s.peerProjects.filter((p) => !listed.has(p.id)))
  const activity = useProjectActivity([...live, ...peerGroups.flatMap((g) => g.projects)])
  const [width, setWidth] = usePref<number>(PREF.sidebarWidth, SIDEBAR_WIDTH.default)
  const [artPins, setArtPins] = usePins()
  const [artOpened] = useOpened()
  const shares = useShareBadges()

  // Same order as ⌘1–⌘9 (lib/shortcuts)
  const pinnedIds = pinnedOrder(live)
  const pinned = pinnedIds.map((id) => live.find((p) => p.id === id)!).filter(Boolean)
  // Projects Runa looks after have their own group with her leaf; pinned ones stay where they are
  const runa = useRuna().data
  const leaves = Object.fromEntries((runa?.mandates ?? []).map((m) => [m.projectId, mandateState(m, !!runa?.busy.includes(m.projectId))]))
  const tasked = live.filter((p) => !p.pinned && leaves[p.id])
  const recent = live.filter((p) => !p.pinned && !leaves[p.id]).sort(newestFirst)
  // Artifacts only from projects that still exist (incl. "Ohne Projekt", which is never in projects); pinned items don't additionally appear under "Recents"
  const liveIds = new Set([...live.map((p) => p.id), INBOX_PROJECT_ID, ...s.pieces.map((x) => x.projectId)])
  const pinnedArts = artPins.filter((r) => liveIds.has(r.projectId))
  const pinnedArtKeys = new Set(pinnedArts.map((r) => r.key))
  const recentMixed = mixRecents(
    recent.map((p) => ({ id: p.id, at: p.updatedAt, p })),
    // opening again doesn't push an artifact back to the top
    artOpened.filter((r) => liveIds.has(r.projectId) && !pinnedArtKeys.has(r.key)).map((r) => ({ ...r, at: r.firstAt ?? r.at })),
    RECENT_ROWS
  )
  const libItems = () => createItems(s)
  const recentStable = useStableOrder(recentMixed, (m) => (m.kind === 'project' ? 'p:' + m.item.id : 'a:' + m.item.key), (m) => m.kind === 'project' && isWorking(activityOf(activity, m.item.id)))
  // Collapsed: gone entirely (the title bar keeps the toggle); as an overlay only on request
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
      {/* At the top are the traffic lights and title bar (toggle, back/forward) – only a drag area here */}
      <div className="drag h-12 flex-none" />
      {/* Navigation, hint and groups share one scroll area: the navigation scrolls along, only the drag area at the top
          and the account row at the bottom stay fixed */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        <div className="flex flex-col gap-px px-2 py-1">
          <NavItem icon={<Plus size={16} strokeWidth={1.8} />} label={t('New')} active={s.view === 'home'} onClick={() => s.go('home')} kbd={keysOf('new')} />
          <NavItem icon={<Search size={16} strokeWidth={1.8} />} label={t('Search')} onClick={() => s.setDialog({ kind: 'search' })} kbd={keysOf('search')} />
          <NavItem icon={<RunaBadge size={26} className="-my-1 bg-runa2" />} label="Runa" strong active={s.view === 'runa'} onClick={() => s.go('runa')} extra={<RunaWaiting />} />
          <NavItem icon={<SquareStack size={16} strokeWidth={1.8} />} label={t('Projects')} active={s.view === 'projects'} onClick={() => s.go('projects')} />
          {/* always there: "Import from link" works without an account too; the list itself only with a storage location and key */}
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
        <Group id="runa" label={t('Projects with a task')} count={tasked.length}>
          <ActiveRows projects={tasked} activity={activity} shares={shares} leaves={leaves} />
        </Group>
        <Group id="pinned" label={t('Pinned')} count={pinned.length + pinnedArts.length}>
          <SortableRows
            items={pinned}
            keyOf={(p) => p.id}
            onSort={setProjectOrder}
            row={(p, i) => <ProjectRow p={p} a={activityOf(activity, p.id)} hotkey={pinnedKey(i)} share={shares[p.id]} leaf={leaves[p.id]} />}
          />
          <SortableRows items={pinnedArts} keyOf={(r) => r.key} onSort={(keys) => setArtPins(arrangePins(artPins, keys))} row={(r) => <ArtifactRow r={r} pinned />} />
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
          {recent.length > RECENT_ROWS && (
            <button className={cx(row, 'text-muted')} onClick={() => s.go('projects')}>
              <span className="w-[18px]" />
              {t('All projects')}
            </button>
          )}
        </Group>
        {peerGroups.map((g) => (
          <Group key={g.device.id} id={`device:${g.device.id}`} label={t('On {device}', { device: g.device.name })} count={g.projects.length}>
            <ActiveRows projects={g.projects.slice(0, PEER_ROWS)} activity={activity} marked={false} />
            {g.projects.length > PEER_ROWS && (
              <button className={cx(row, 'text-muted')} onClick={() => s.go('projects')}>
                <span className="w-[18px]" />
                {t('All projects')}
              </button>
            )}
          </Group>
        ))}
        {s.projects.length === 0 && (
          <div className="px-4 pt-4 side-[13px] leading-normal text-muted">
            {t('No projects yet.')}{' '}
            <button className="text-ink underline decoration-line3 underline-offset-2 hover:decoration-ink" onClick={() => s.setDialog({ kind: 'newProject' })}>
              {t('Create first project')}
            </button>
          </div>
        )}
      </div>
      <OfflineNotice />
      <UpdateNotice />
      <AccountRow />
    </nav>
  )
}

