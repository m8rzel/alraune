// Command palette (⌘K) like claude.ai: actions, projects, threads, docs, artifacts across all projects,
// keyboard navigation (↑↓, Enter, Esc, Home/End) and highlighted matches.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { localeTag, t } from '@shared/i18n'
import {
  CalendarClock, Sprout,
  CornerDownLeft,
  FileText,
  House,
  Keyboard,
  Laptop,
  Library,
  MessageSquare,
  Moon,
  Monitor,
  PanelLeft,
  PanelRight,
  Plug,
  Plus,
  Rocket,
  Search,
  Signpost,
  Server,
  Settings,
  Shapes,
  SquareStack,
  Sun,
  SunMoon,
  BookOpen,
  Puzzle
} from 'lucide-react'
import type { SearchHit } from '@shared/api/search'
import { invoke } from '../lib/api'
import { agoShort, cx } from '../lib/format'
import { PREF, setPref } from '../lib/prefs'
import { keyLabel, keysOf, pinnable, pinnedKey, pinnedOrder, type ShortcutId } from '../lib/shortcuts'
import { useStore } from '../lib/store'
import { setTheme, useIsDark } from '../lib/theme'
import { ProjectIcon } from './ui'

type Group = 'Actions' | 'Recent' | 'Projects' | 'Threads' | 'Docs' | 'Artifacts'
const GROUP_ORDER: Group[] = ['Recent', 'Projects', 'Threads', 'Docs', 'Artifacts', 'Actions']

interface Item {
  key: string
  group: Group
  title: string
  sub?: string
  snippet?: string | null
  icon: ReactNode
  keys?: string
  run: () => void
}

/** Text with highlighted search terms. */
export function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length || !text) return <>{text}</>
  const lower = text.toLocaleLowerCase(localeTag())
  const marks: [number, number][] = []
  for (const t of terms) {
    let i = lower.indexOf(t)
    while (t && i !== -1) {
      marks.push([i, i + t.length])
      i = lower.indexOf(t, i + t.length)
    }
  }
  if (!marks.length) return <>{text}</>
  marks.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const m of marks) {
    const last = merged[merged.length - 1]
    if (last && m[0] <= last[1]) last[1] = Math.max(last[1], m[1])
    else merged.push([...m])
  }
  const out: ReactNode[] = []
  let pos = 0
  merged.forEach(([a, b], i) => {
    if (a > pos) out.push(<Fragment key={'t' + i}>{text.slice(pos, a)}</Fragment>)
    out.push(
      <mark key={'m' + i} className="rounded-[3px] bg-accent-soft px-px text-inherit">
        {text.slice(a, b)}
      </mark>
    )
    pos = b
  })
  if (pos < text.length) out.push(<Fragment key="end">{text.slice(pos)}</Fragment>)
  return <>{out}</>
}

function useSearch(query: string): { hits: SearchHit[]; failed: boolean } {
  const [hits, setHits] = useState<SearchHit[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    const timer = setTimeout(
      () => {
        invoke('search.query', query, { limit: 40 })
          .then((r) => {
            if (!alive) return
            setHits(r)
            setFailed(false)
          })
          .catch(() => alive && setFailed(true))
      },
      query ? 90 : 0
    )
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [query])
  return { hits, failed }
}

export function CommandPalette({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const dark = useIsDark()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const query = q.trim()
  const terms = useMemo(() => query.toLocaleLowerCase(localeTag()).split(/\s+/).filter(Boolean), [query])
  const { hits, failed } = useSearch(query)
  const current = s.projects.find((p) => p.id === s.projectId) ?? s.peerProjects.find((p) => p.id === s.projectId)

  const actions = useMemo<Item[]>(() => {
    const a = (key: string, title: string, icon: ReactNode, run: () => void, shortcut?: ShortcutId, sub?: string): Item => ({
      key: 'a:' + key,
      group: 'Actions',
      title,
      sub,
      icon,
      keys: shortcut ? keysOf(shortcut) : undefined,
      run
    })
    const list: Item[] = [a('newProject', t('New project'), <Plus size={15} />, () => s.setDialog({ kind: 'newProject' }), 'newProject')]
    if (current && s.view === 'project') list.push(a('newThread', t('New thread'), <Plus size={15} />, () => s.setDialog({ kind: 'newThread', projectId: current.id }), 'new', t('in {project}', { project: current.name })))
    list.push(
      a('settings', t('Settings'), <Settings size={15} />, () => s.openSettings('general'), 'settings'),
      a('theme', dark ? t('Switch to light') : t('Switch to dark'), <SunMoon size={15} />, () => setTheme(dark ? 'light' : 'dark'), undefined, t('Toggle appearance')),
      a('themeLight', t('Appearance: light'), <Sun size={15} />, () => setTheme('light')),
      a('themeDark', t('Appearance: dark'), <Moon size={15} />, () => setTheme('dark')),
      a('themeSystem', t('Appearance: match system'), <Monitor size={15} />, () => setTheme('system')),
      a('sidebar', t('Show/hide sidebar'), <PanelLeft size={15} />, s.toggleSidebar, 'toggleSidebar'),
      a('shortcuts', t('Keyboard shortcuts'), <Keyboard size={15} />, () => s.setDialog({ kind: 'shortcuts' }), 'help'),
      a('home', t('Home'), <House size={15} />, () => s.go('home')),
      a('projects', t('All projects'), <SquareStack size={15} />, () => s.go('projects')),
      a('library', t('Your library'), <Library size={15} />, () => s.go('library')),
      a('docs', 'Docs', <FileText size={15} />, () => s.go('docs')),
      a('harness', 'Harnesses', <Server size={15} />, () => s.openSettings('harness')),
      a('routing', 'Routing', <Signpost size={15} />, () => s.openSettings('routing')),
      a('connectors', 'Connectors', <Plug size={15} />, () => s.openSettings('connectors')),
      a('skills', 'Skills', <BookOpen size={15} />, () => s.openSettings('skills')),
      a('plugins', 'Plugins', <Puzzle size={15} />, () => s.openSettings('plugins')),
      a('devices', t('Devices'), <Laptop size={15} />, () => s.openSettings('devices')),
      a('runa', 'Runa', <Sprout size={15} />, () => s.go('runa')),
      a('schedule', t('Scheduled tasks'), <CalendarClock size={15} />, () => s.go('schedule')),
      a('onboarding', t('Show setup again'), <Rocket size={15} />, () => setPref(PREF.onboardingDone, false))
    )
    if (s.view === 'project') list.splice(5, 0, a('right', t('Show/hide right panel'), <PanelRight size={15} />, () => s.setRightOpen(!s.rightOpen), 'toggleRight'))
    return list
  }, [s, current, dark])

  const items = useMemo<Item[]>(() => {
    const out: Item[] = []
    const pins = pinnable(s.projects, s.peerProjects)
    const all = [...s.projects, ...s.peerProjects.filter((p) => !s.projects.some((x) => x.id === p.id))]
    const projectName = (id: string) => all.find((p) => p.id === id)?.name ?? ''
    if (!query) {
      for (const r of s.recents.slice(0, 5)) {
        if (!all.some((p) => p.id === r.projectId)) continue
        out.push({
          key: 'r:' + r.type + r.id,
          group: 'Recent',
          title: r.title,
          sub: r.type === 'project' ? t('Project') : t('Thread · {project}', { project: projectName(r.projectId) }),
          icon: r.type === 'project' ? <ProjectIcon id={r.id} name={r.title} size={18} color={all.find((p) => p.id === r.id)?.color} /> : <MessageSquare size={15} />,
          run: () => (r.type === 'project' ? s.openProject(r.id) : s.openThread(r.projectId, r.id, r.title))
        })
      }
    }
    const source: SearchHit[] = failed
      ? s.projects
          .filter((p) => !query || p.name.toLocaleLowerCase(localeTag()).includes(query.toLocaleLowerCase(localeTag())))
          .map((p) => ({ kind: 'project', id: p.id, projectId: p.id, projectName: p.name, title: p.name, snippet: null, updatedAt: p.updatedAt }))
      : hits
    const seen = new Set(s.recents.slice(0, 5).filter((r) => r.type === 'project').map((r) => r.id))
    for (const h of source) {
      if (!query && h.kind !== 'project') continue
      if (!query && seen.has(h.id)) continue
      const p = s.projects.find((x) => x.id === h.projectId)
      if (h.kind === 'project')
        out.push({
          key: 'p:' + h.id,
          group: 'Projects',
          title: h.title,
          sub: p?.path,
          icon: <ProjectIcon id={h.id} name={h.title} color={p?.color} size={18} />,
          keys: pinnedKeys(pins, h.id),
          run: () => s.openProject(h.id)
        })
      else if (h.kind === 'thread')
        out.push({ key: 't:' + h.id, group: 'Threads', title: h.title, sub: `${h.projectName} · ${agoShort(h.updatedAt)}`, icon: <MessageSquare size={15} />, run: () => s.openThread(h.projectId, h.id, h.title) })
      else if (h.kind === 'doc')
        out.push({ key: 'd:' + h.id, group: 'Docs', title: h.title, sub: h.projectName, snippet: h.snippet, icon: <FileText size={15} />, run: () => s.openDoc(h.projectId, h.id) })
      else out.push({ key: 'f:' + h.id, group: 'Artifacts', title: h.title, sub: h.projectName, icon: <Shapes size={15} />, run: () => s.openArtifact(h.id) })
    }
    // The search only knows this computer; projects of the others at least by name
    for (const p of s.peerProjects) {
      if (out.some((i) => i.key === 'p:' + p.id || i.key === 'r:project' + p.id)) continue
      if (!terms.every((term) => p.name.toLocaleLowerCase(localeTag()).includes(term))) continue
      out.push({ key: 'p:' + p.id, group: 'Projects', title: p.name, sub: t('On {device}', { device: p.device.name }), icon: <ProjectIcon id={p.id} name={p.name} color={p.color} size={18} />, keys: pinnedKeys(pins, p.id), run: () => s.openProject(p.id) })
    }
    const acts = query ? actions.filter((a) => terms.every((term) => (a.title + ' ' + (a.sub ?? '')).toLocaleLowerCase(localeTag()).includes(term))) : actions
    out.push(...acts)
    return GROUP_ORDER.flatMap((g) => out.filter((i) => i.group === g))
  }, [query, terms, hits, failed, actions, s])

  useEffect(() => setSel(0), [query])
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${sel}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [sel])
  useEffect(() => inputRef.current?.focus(), [])

  const run = (i: number) => {
    const it = items[i]
    if (!it) return
    onClose()
    it.run()
  }

  const onKey = (e: React.KeyboardEvent) => {
    const last = items.length - 1
    if (e.key === 'ArrowDown' || (e.key === 'n' && e.ctrlKey)) {
      e.preventDefault()
      setSel((v) => (v >= last ? 0 : v + 1))
    } else if (e.key === 'ArrowUp' || (e.key === 'p' && e.ctrlKey)) {
      e.preventDefault()
      setSel((v) => (v <= 0 ? last : v - 1))
    } else if (e.key === 'Home' && !q) {
      e.preventDefault()
      setSel(0)
    } else if (e.key === 'End' && !q) {
      e.preventDefault()
      setSel(last)
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      run(sel)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
  }

  let prevGroup: Group | null = null
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-[rgba(20,19,18,0.36)] pt-[12vh] animate-fade-in" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('Search and commands')}
        data-testid="command-palette"
        className="flex max-h-[70vh] w-[620px] flex-col overflow-hidden rounded-2xl border border-line2 bg-pop shadow-[0_24px_60px_rgba(0,0,0,0.22)] animate-pop-in"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <label className="flex h-[52px] flex-none items-center gap-2.5 border-b border-line px-4">
          <Search size={16} className="flex-none text-faint" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={items[sel] ? 'palette-' + sel : undefined}
            className="min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-faint"
            placeholder={t('Search projects, threads, docs, artifacts or commands')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <kbd className="flex-none rounded-md border border-line2 bg-raised px-1.5 py-0.5 font-sans text-[11px] text-muted">esc</kbd>
        </label>
        <div ref={listRef} id="palette-list" role="listbox" aria-label={t('Results')} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {items.length === 0 && <div className="py-10 text-center text-[13px] text-muted">{t('Nothing found for “{query}”.', { query })}</div>}
          {items.map((it, i) => {
            const head = it.group !== prevGroup ? it.group : null
            prevGroup = it.group
            return (
              <Fragment key={it.key}>
                {head && <div className="px-2.5 pt-2.5 pb-1 text-[11px] font-medium tracking-[0.04em] text-faint uppercase">{t(head, undefined, 'palette')}</div>}
                <div
                  id={'palette-' + i}
                  role="option"
                  aria-selected={i === sel}
                  data-index={i}
                  onMouseMove={() => i !== sel && setSel(i)}
                  onClick={() => run(i)}
                  className={cx('flex cursor-default items-center gap-3 rounded-lg px-2.5 py-[7px]', i === sel && 'bg-hover')}
                >
                  <span className="flex w-[18px] flex-none justify-center text-muted">{it.icon}</span>
                  <span className="flex min-w-0 flex-1 flex-col leading-snug">
                    <span className="truncate text-[14px] text-ink">
                      <Highlight text={it.title} terms={terms} />
                    </span>
                    {it.snippet ? (
                      <span className="truncate text-xs text-muted">
                        {it.sub} · <Highlight text={it.snippet} terms={terms} />
                      </span>
                    ) : (
                      it.sub && <span className="truncate text-xs text-muted">{it.sub}</span>
                    )}
                  </span>
                  {it.keys && <kbd className="flex-none rounded-md border border-line2 bg-raised px-1.5 py-0.5 font-sans text-[11px] text-muted">{keyLabel(it.keys)}</kbd>}
                  {i === sel && <CornerDownLeft size={13} className="flex-none text-faint" />}
                </div>
              </Fragment>
            )
          })}
        </div>
        <div className="flex flex-none items-center gap-4 border-t border-line bg-raised px-4 py-2 text-[11px] text-muted">
          <span>{t('↑↓ select')}</span>
          <span>{t('↵ open')}</span>
          <span>{t('esc close')}</span>
          {failed && <span className="ml-auto">{t('Search in threads and docs unavailable')}</span>}
        </div>
      </div>
    </div>
  )
}

/** ⌘1–⌘9 for pinned projects in sidebar order. */
function pinnedKeys(projects: { id: string; pinned: boolean; archived: boolean }[], id: string): string | undefined {
  const i = pinnedOrder(projects).indexOf(id)
  return pinnedKey(i)
}
