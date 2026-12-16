import { CalendarClock, FileText, Library, MessageSquare, PanelLeft, Pin, PinOff, Plug, Plus, Search, Server, SquareStack, Monitor } from 'lucide-react'
import type { ReactNode } from 'react'
import { useStore } from '../lib/store'
import { act, useApi } from '../lib/api'
import { cx, harnessStyle, initials } from '../lib/format'
import { ProjectIcon } from './ui'

const row = 'flex w-full items-center gap-2.5 rounded-lg px-2 py-[7px] text-left text-[14px] text-ink transition-colors hover:bg-[#EFEDE8]'
const rowActive = 'bg-[#ECEAE5] font-medium hover:bg-[#ECEAE5]'

function NavItem({ icon, label, active, onClick, kbd }: { icon: ReactNode; label: string; active?: boolean; onClick: () => void; kbd?: string }) {
  return (
    <button className={cx(row, 'group', active && rowActive)} onClick={onClick}>
      <span className="flex w-4 justify-center text-[#4A4945]">{icon}</span>
      {label}
      {kbd && <span className="ml-auto text-[11px] text-faint opacity-0 transition-opacity group-hover:opacity-100">{kbd}</span>}
    </button>
  )
}

export function Sidebar() {
  const s = useStore()
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const connected = (harness.data ?? []).filter((h) => h.status === 'connected')
  const quota = useApi('quota.list', [], (e) => e.type === 'harness.updated')
  /** Höchster echter Füllstand je Harness; null = unbekannt (dann kein Balken, nichts geschätzt). */
  const usedPercent = (id: string): number | null => {
    const q = quota.data?.find((x) => x.harness === id)
    if (q?.status === 'limited') return 100
    const w = (q?.windows ?? []).map((x) => x.usedPercent).filter((x): x is number => typeof x === 'number')
    return w.length ? Math.max(...w) : null
  }
  const pinned = s.projects.filter((p) => p.pinned && !p.archived)
  const others = s.projects.filter((p) => !p.pinned && !p.archived)
  const recents = s.recents.filter((r) => r.type === 'thread' || !pinned.some((p) => p.id === r.id)).slice(0, 6)
  const device = s.info?.deviceName ?? 'Dieses Gerät'

  const projectRow = (p: (typeof s.projects)[number]) => {
    const active = s.view === 'project' && s.projectId === p.id
    return (
      <div key={p.id} className={cx(row, 'group relative py-[6px]', active && rowActive)} role="button" tabIndex={0} onClick={() => s.openProject(p.id)} onKeyDown={(e) => e.key === 'Enter' && s.openProject(p.id)}>
        <ProjectIcon name={p.name} color={p.color} size={18} />
        <span className="min-w-0 flex-1 truncate">{p.name}</span>
        {p.lockedByDevice && <span title={`Läuft auf ${p.lockedByDevice}`} className="h-[7px] w-[7px] rounded-full bg-[#2F6FEB] group-hover:hidden" />}
        <button
          aria-label={p.pinned ? 'Lösen' : 'Anpinnen'}
          title={p.pinned ? 'Lösen' : 'Anpinnen'}
          className="hidden h-5 w-5 items-center justify-center rounded text-faint hover:bg-[#E3E1DB] hover:text-ink group-hover:flex"
          onClick={(e) => {
            e.stopPropagation()
            void act('projects.update', p.id, { pinned: !p.pinned }).then(() => s.reloadProjects())
          }}
        >
          {p.pinned ? <PinOff size={12} /> : <Pin size={12} />}
        </button>
      </div>
    )
  }

  return (
    <nav aria-label="Navigation" className="flex h-full w-[260px] flex-none flex-col border-r border-line bg-sidebar">
      <div className="drag flex h-[48px] flex-none items-center gap-2 pr-2.5 pl-[84px]">
        <span className="font-serif text-[21px] font-medium tracking-[-0.01em]">Leitstand</span>
        <button aria-label="Seitenleiste einklappen" title="Seitenleiste einklappen" className="ml-auto flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-[#ECEAE5] hover:text-ink" onClick={s.toggleSidebar}>
          <PanelLeft size={16} strokeWidth={1.8} />
        </button>
      </div>
      <div className="flex flex-col gap-px px-2 py-1">
        <NavItem icon={<Plus size={16} strokeWidth={1.8} />} label="Neu" active={s.view === 'home'} onClick={() => s.go('home')} kbd="⌘N" />
        <NavItem icon={<Search size={16} strokeWidth={1.8} />} label="Suchen" onClick={() => s.setDialog({ kind: 'search' })} kbd="⌘K" />
        <NavItem icon={<SquareStack size={16} strokeWidth={1.8} />} label="Projekte" active={s.view === 'projects'} onClick={() => s.go('projects')} />
        <NavItem icon={<Library size={16} strokeWidth={1.8} />} label="Deine Bibliothek" active={s.view === 'library'} onClick={() => s.go('library')} />
        <NavItem icon={<FileText size={16} strokeWidth={1.8} />} label="Docs" active={s.view === 'docs'} onClick={() => s.go('docs')} />
        <NavItem icon={<CalendarClock size={16} strokeWidth={1.8} />} label="Geplante Aufgaben" active={s.view === 'schedule'} onClick={() => s.go('schedule')} />
        <NavItem icon={<Server size={16} strokeWidth={1.8} />} label="Harnesses & Abos" active={s.view === 'harness'} onClick={() => s.go('harness')} />
        <NavItem icon={<Plug size={16} strokeWidth={1.8} />} label="Connectors" active={s.view === 'connectors'} onClick={() => s.go('connectors')} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {pinned.length > 0 && (
          <div className="flex flex-col gap-px px-2 pt-3.5 pb-1">
            <div className="px-2 py-1 text-xs text-muted">Angepinnt</div>
            {pinned.map(projectRow)}
          </div>
        )}
        {others.length > 0 && (
          <div className="flex flex-col gap-px px-2 pt-3.5 pb-1">
            <div className="px-2 py-1 text-xs text-muted">{pinned.length ? 'Weitere Projekte' : 'Projekte'}</div>
            {others.slice(0, 8).map(projectRow)}
          </div>
        )}
        {s.projects.length === 0 && (
          <div className="px-4 pt-4 text-[13px] leading-normal text-muted">
            Noch keine Projekte.{' '}
            <button className="text-ink underline decoration-[#C9C7C1] underline-offset-2 hover:decoration-ink" onClick={() => s.setDialog({ kind: 'newProject' })}>
              Erstes Projekt anlegen
            </button>
          </div>
        )}
        {recents.length > 0 && (
          <div className="flex flex-col gap-px px-2 pt-3.5 pb-2">
            <div className="px-2 py-1 text-xs text-muted">Letzte Elemente</div>
            {recents.map((r) => (
              <button
                key={r.type + r.id}
                className={cx(row, 'py-1.5 text-[#33322F]')}
                onClick={() => (r.type === 'thread' ? s.openThread(r.projectId, r.id, r.title) : s.openProject(r.id))}
              >
                {r.type === 'thread' && <MessageSquare size={13} className="flex-none text-faint" />}
                <span className="min-w-0 flex-1 truncate">{r.title}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-none flex-col gap-2 border-t border-line px-3 pt-2.5 pb-3">
        <button className="flex flex-col gap-1.5 rounded-[10px] border border-line bg-white p-2.5 text-left transition-colors hover:border-[#DEDBD4]" onClick={() => s.go('harness')}>
          <span className="flex text-xs font-semibold">
            Abos heute
            <span className="ml-auto font-normal text-muted">{harness.data ? `${connected.length} aktiv` : harness.missing ? 'noch nicht verfügbar' : '…'}</span>
          </span>
          {connected.slice(0, 3).map((h) => (
            <span key={h.id} className="flex items-center gap-1.5 text-xs text-[#4A4945]">
              <span className="w-[96px] truncate" title={h.label}>{h.plan ?? h.label}</span>
              {usedPercent(h.id) === null ? (
                <span className="flex-1 text-right text-[11px] text-faint">unbekannt</span>
              ) : (
                <span className="h-1 flex-1 rounded-sm bg-line" title={`${Math.round(usedPercent(h.id)!)} % genutzt`}>
                  <span className="block h-1 rounded-sm" style={{ width: `${Math.max(2, usedPercent(h.id)!)}%`, background: harnessStyle(h.id).bar }} />
                </span>
              )}
            </span>
          ))}
          {harness.data && connected.length === 0 && <span className="text-xs text-muted">Noch keine Harness verbunden</span>}
        </button>
        <div className="flex items-center gap-2 text-[14px]">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#3A7D5C] text-[11px] font-semibold text-white">{initials(device).slice(0, 1)}</span>
          <span className="min-w-0 truncate">{device}</span>
          <span className="text-xs whitespace-nowrap text-muted">· {connected.length} {connected.length === 1 ? 'Abo' : 'Abos'}</span>
          <span className="ml-auto text-[#4A4945]" title="Dieses Gerät">
            <Monitor size={15} strokeWidth={1.8} />
          </span>
        </div>
      </div>
    </nav>
  )
}
