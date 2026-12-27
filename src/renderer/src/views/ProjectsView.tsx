// Projects page modeled on claude.ai: serif title, search, sort, "New project" with arrow menu
// (recently used repositories, start from repository), two-column card grid with pin.
import { useMemo, useRef, useState } from 'react'
import { ArrowUpDown, ChevronDown, FolderGit2, FolderOpen, MoreHorizontal, Pin, Plus, Search } from 'lucide-react'
import type { Project } from '@shared/types'
import { Menu, MenuButton, useContextMenu, withClose, type MenuEntry } from '../components/Menu'
import { peerProjectMenuItems, projectMenuItems } from '../components/projectMenu'
import { Empty, ProjectIcon } from '../components/ui'
import { act, invoke } from '../lib/api'
import { activityOf, useProjectActivity } from '../lib/activity'
import { cx } from '../lib/format'
import { useStableOrder } from '../lib/stableOrder'
import { isWorking } from '../lib/statusDots'
import { PREF, usePref, type ProjectSort } from '../lib/prefs'
import { useStore } from '../lib/store'
import type { RecentRepo } from '@shared/api/ui'
import type { ShareBadge } from '@shared/api/share'
import { ShareMark, useShareBadges } from '../components/share/ShareMark'
import { localeTag, t, tn } from '@shared/i18n'

/** Relative time ("3 days ago"); bare = without "ago" ("3 days"), for compact hints. */
function ago(iso: string, bare = false): string {
  const ctx = bare ? 'bare' : undefined
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return t('just now')
  const m = Math.floor(s / 60)
  if (m < 60) return tn(m, '{count} minute ago', '{count} minutes ago', undefined, ctx)
  const h = Math.floor(m / 60)
  if (h < 24) return tn(h, '{count} hour ago', '{count} hours ago', undefined, ctx)
  const d = Math.floor(h / 24)
  if (d < 30) return tn(d, '{count} day ago', '{count} days ago', undefined, ctx)
  return new Date(iso).toLocaleDateString(localeTag(), { day: 'numeric', month: 'long', year: 'numeric' })
}

/** Rough project kind for "Group by type": Git repo, Docker/SSH or folder. */
function typeOf(p: Project): string {
  if (p.device) return t('On {device}', { device: p.device.name })
  if (p.location.startsWith('ssh:')) return t('On a server (SSH)')
  if (p.location.startsWith('docker:')) return t('In Docker')
  return t('On this Mac')
}

function ProjectCard({ p, share }: { p: Project; share?: ShareBadge }) {
  const s = useStore()
  const items = () => (p.device ? peerProjectMenuItems(p, { setDialog: s.setDialog }) : projectMenuItems(p, { setDialog: s.setDialog, reloadProjects: s.reloadProjects }))
  const ctx = useContextMenu(items, 250)
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={t('Project {name}', { name: p.name })}
      onClick={() => s.openProject(p.id)}
      onKeyDown={(e) => e.key === 'Enter' && s.openProject(p.id)}
      onContextMenu={ctx.onContextMenu}
      className="group relative flex min-h-[112px] flex-col gap-2 rounded-2xl border border-line bg-surface p-4 text-left transition-[border,box-shadow] hover:border-line3 hover:shadow-[0_4px_14px_rgba(0,0,0,0.05)]"
    >
      <span className="flex items-start gap-3">
        <ProjectIcon id={p.id} name={p.name} color={p.color} size={32} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[15px] font-medium">{p.name}</span>
            <ShareMark badge={share} size={14} />
          </span>
          <span className="truncate text-[13px] text-muted">{p.device || p.lockedByDevice ? t('Running on {device}', { device: p.device?.name ?? p.lockedByDevice }) : t('Updated {time}', { time: ago(p.updatedAt) })}</span>
        </span>
        <span className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
          <span className="hidden group-hover:flex">
            <MenuButton label={t('More options')} items={items} width={250} className="flex h-7 w-7 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-ink">
              <MoreHorizontal size={15} />
            </MenuButton>
          </span>
          {!p.device && (
            <button
              aria-label={p.pinned ? t('Unpin') : t('Pin')}
              title={p.pinned ? t('Unpin') : t('Pin')}
              onClick={() => void act('projects.update', p.id, { pinned: !p.pinned }).then((r) => r && s.reloadProjects())}
              className={cx('h-7 w-7 items-center justify-center rounded-lg hover:bg-hover hover:text-ink', p.pinned ? 'flex text-ink' : 'hidden text-muted group-hover:flex')}
            >
              <Pin size={14} className={p.pinned ? 'fill-current' : undefined} />
            </button>
          )}
        </span>
      </span>
      {p.instructions.trim() && <span className="line-clamp-2 text-[13px] leading-normal text-text2">{p.instructions.trim()}</span>}
      <span className="mt-auto truncate font-mono text-[11.5px] text-faint">{p.path.replace(/^\/Users\/[^/]+/, '~')}</span>
      {ctx.element}
    </div>
  )
}

function NewProjectSplit() {
  const s = useStore()
  const arrow = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [repos, setRepos] = useState<RecentRepo[] | null>(null)
  const openMenu = () => {
    setOpen(true)
    setRepos(null)
    invoke('ui.recentRepos')
      .then(setRepos)
      .catch(() => setRepos([]))
  }
  const fromRepo = async () => {
    const path = await act('projects.pickFolder')
    if (path) s.setDialog({ kind: 'newProject', path })
  }
  const items: MenuEntry[] = [
    {
      label: t('Start with a recently used repository'),
      icon: <FolderGit2 size={15} />,
      submenu:
        repos === null
          ? [{ label: t('Searching repositories …'), disabled: true }]
          : repos.length === 0
            ? [{ label: t('No more repositories found'), disabled: t('Searched in ~/Projekte, ~/Developer, ~/code and others') }]
            : repos.map<MenuEntry>((r) => ({
                id: r.path,
                label: r.name,
                description: r.path.replace(/^\/Users\/[^/]+/, '~'),
                hint: ago(r.updatedAt, true),
                onSelect: () => s.setDialog({ kind: 'newProject', path: r.path })
              }))
    },
    { label: t('Start from repository'), description: t('Choose folder'), icon: <FolderOpen size={15} />, onSelect: () => void fromRepo() }
  ]
  const close = () => setOpen(false)
  return (
    <span className="flex items-stretch overflow-hidden rounded-[10px] bg-ink text-surface">
      <button className="flex h-9 items-center gap-1.5 pr-3 pl-3.5 text-[14px] font-medium hover:opacity-90" onClick={() => s.setDialog({ kind: 'newProject' })}>
        <Plus size={15} /> {t('New project')}
      </button>
      <span className="w-px bg-[color-mix(in_srgb,var(--c-bg)_25%,transparent)]" />
      <button ref={arrow} aria-label={t('More ways to create a project')} aria-haspopup="menu" aria-expanded={open} className="flex h-9 w-8 items-center justify-center hover:opacity-90" onClick={() => (open ? close() : openMenu())}>
        <ChevronDown size={15} />
      </button>
      {open && arrow.current && <Menu items={withClose(items, close)} anchor={{ rect: arrow.current.getBoundingClientRect() }} onClose={close} placement="bottom-end" width={360} label={t('New project')} />}
    </span>
  )
}

export function ProjectsView() {
  const s = useStore()
  const shares = useShareBadges()
  const [q, setQ] = useState('')
  const [sort, setSort] = usePref<ProjectSort>(PREF.projectSort, 'updated')
  const [byType, setByType] = usePref<boolean>(PREF.projectGroupByType, false)

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase()
    // Those on the other computers too; one handed off from here only once, as it runs over there
    const there = new Set(s.peerProjects.map((p) => p.id))
    const l: Project[] = [...s.projects.filter((p) => !there.has(p.id)), ...s.peerProjects].filter((p) => !p.archived && (!needle || p.name.toLowerCase().includes(needle) || p.path.toLowerCase().includes(needle) || p.instructions.toLowerCase().includes(needle)))
    l.sort((a, b) => (sort === 'alpha' ? a.name.localeCompare(b.name, localeTag()) : sort === 'created' ? b.createdAt.localeCompare(a.createdAt) : b.updatedAt.localeCompare(a.updatedAt)))
    return l
  }, [s.projects, s.peerProjects, q, sort])

  // Cards of projects working at the same time don't swap places with every message
  const activity = useProjectActivity(list)
  const stable = useStableOrder(list, (p) => p.id, (p) => sort === 'updated' && isWorking(activityOf(activity, p.id)), sort)
  const groups = useMemo(() => {
    if (!byType) return [{ key: '', items: stable.ordered }]
    const m = new Map<string, Project[]>()
    for (const p of stable.ordered) m.set(typeOf(p), [...(m.get(typeOf(p)) ?? []), p])
    return [...m.entries()].map(([key, items]) => ({ key, items }))
  }, [stable.ordered, byType])

  const sortItems: MenuEntry[] = [
    { label: t('Last updated'), checked: sort === 'updated', onSelect: () => setSort('updated') },
    { label: t('Date created'), checked: sort === 'created', onSelect: () => setSort('created') },
    { label: t('Alphabetical'), checked: sort === 'alpha', onSelect: () => setSort('alpha') },
    { kind: 'separator' },
    { label: t('Group by type'), checked: byType, onSelect: () => setByType(!byType) }
  ]
  const sortLabel = sort === 'alpha' ? t('Alphabetical') : sort === 'created' ? t('Date created') : t('Last updated')

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-8 pt-2 pb-12">
          <div className="flex items-center gap-3">
            <h1 className="title-28">{t('Projects')}</h1>
            <span className="ml-auto">
              <NewProjectSplit />
            </span>
          </div>
          <div className="flex items-center gap-2">
            <label className="flex h-10 flex-1 items-center gap-2 rounded-xl border border-line2 bg-surface px-3 focus-within:border-line3 focus-within:shadow-ring">
              <Search size={16} className="text-faint" />
              <input aria-label={t('Search projects')} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search projects …')} className="flex-1 border-0 bg-transparent text-[14px] outline-none placeholder:text-faint" />
            </label>
            <MenuButton label={t('Sort')} title={t('Sort: {label}', { label: sortLabel })} items={sortItems} placement="bottom-end" width={230} className="flex h-10 items-center gap-1.5 rounded-xl px-3 text-[13px] text-text2 hover:bg-hover hover:text-ink">
              <ArrowUpDown size={14} /> {sortLabel}
            </MenuButton>
          </div>
          {s.projectsMissing && <Empty title={t('Projects are not available yet')} />}
          {!s.projectsMissing && !s.peerProjects.length && s.projects.filter((p) => !p.archived).length === 0 && (
            <Empty title={t('No projects yet')}>{t('A project is a goal or repo with its own chat, memory, target picture and threads.')}</Empty>
          )}
          {list.length === 0 && q && <div className="py-6 text-center text-[14px] text-muted">{t('No projects match “{q}”.', { q })}</div>}
          <div className="flex flex-col gap-5" {...stable.listProps}>
          {groups.map((g) => (
            <div key={g.key || 'all'} className="flex flex-col gap-2.5">
              {g.key && <span className="text-[13px] font-medium text-muted">{g.key}</span>}
              <div className="grid grid-cols-2 gap-3">
                {g.items.map((p) => (
                  <div key={p.id} ref={stable.itemRef(p.id)} className="grid grid-cols-1">
                    <ProjectCard p={p} share={shares[p.id]} />
                  </div>
                ))}
              </div>
            </div>
          ))}
          </div>
        </div>
      </div>
    </main>
  )
}

