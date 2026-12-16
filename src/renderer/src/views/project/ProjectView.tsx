import { useEffect, useRef, useState } from 'react'
import { Archive, Laptop, MoreHorizontal, PanelRight, Pin, PinOff, Plus } from 'lucide-react'
import { ErrorBoundary } from '../../components/ErrorBoundary'
import { HeaderLead } from '../../components/HeaderLead'
import { Button, IconButton, ProjectIcon } from '../../components/ui'
import { act, run } from '../../lib/api'
import { useCurrentProject, useStore } from '../../lib/store'
import { cx } from '../../lib/format'
import { toast } from '../../lib/toast'
import { ChatPane } from './ChatPane'
import { ContextTab } from './ContextTab'
import { ProjectDataProvider, useProjectData } from './ProjectData'
import { ThreadsTab } from './ThreadsTab'
import { ThreadView } from './ThreadView'

function ProjectMenu({ onClose }: { onClose: () => void }) {
  const s = useStore()
  const { project } = useProjectData()
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose()
    setTimeout(() => window.addEventListener('mousedown', h), 0)
    return () => window.removeEventListener('mousedown', h)
  }, [onClose])
  const item = 'flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-[#F3F1EC]'
  return (
    <div ref={ref} className="absolute top-9 left-0 z-30 flex w-[220px] flex-col rounded-xl border border-line bg-white p-1 shadow-[0_6px_18px_rgba(0,0,0,0.08)] animate-pop-in">
      <button
        className={item}
        onClick={async () => {
          onClose()
          if (await act('projects.update', project.id, { pinned: !project.pinned })) s.reloadProjects()
        }}
      >
        {project.pinned ? <PinOff size={14} /> : <Pin size={14} />} {project.pinned ? 'Lösen' : 'Anpinnen'}
      </button>
      <button className={item} onClick={() => (onClose(), s.setDialog({ kind: 'newThread', projectId: project.id }))}>
        <Plus size={14} /> Neuer Thread
      </button>
      <button
        className={item}
        onClick={async () => {
          onClose()
          if (await act('projects.update', project.id, { archived: !project.archived })) {
            s.reloadProjects()
            toast.info(project.archived ? 'Projekt wiederhergestellt' : 'Projekt archiviert')
          }
        }}
      >
        <Archive size={14} /> {project.archived ? 'Wiederherstellen' : 'Archivieren'}
      </button>
    </div>
  )
}

function Header() {
  const s = useStore()
  const { project } = useProjectData()
  const [menu, setMenu] = useState(false)
  return (
    <header className="drag flex h-12 flex-none items-center gap-2.5 border-b border-[#F0EEEA] px-4">
      <HeaderLead />
      <ProjectIcon name={project.name} color={project.color} />
      <h1 className="m-0 truncate text-[14px] font-medium">{project.name}</h1>
      <span className="relative">
        <IconButton label="Projekt-Menü" className="h-7 w-7 text-muted" onClick={() => setMenu((v) => !v)}>
          <MoreHorizontal size={16} />
        </IconButton>
        {menu && <ProjectMenu onClose={() => setMenu(false)} />}
      </span>
      <span className="ml-auto flex items-center gap-1.5">
        <button
          className="no-drag flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-[#4A4945] transition-colors hover:bg-[#F0EEEA] disabled:opacity-50"
          disabled={!!project.lockedByDevice}
          onClick={() => s.setDialog({ kind: 'handoff', projectId: project.id })}
        >
          <Laptop size={15} strokeWidth={1.8} /> Auf anderem Gerät weitermachen
        </button>
        <IconButton label={s.rightOpen ? 'Panel ausblenden' : 'Panel einblenden'} onClick={() => s.setRightOpen(!s.rightOpen)}>
          <PanelRight size={16} strokeWidth={1.8} />
        </IconButton>
      </span>
    </header>
  )
}

function LockedBanner() {
  const { project } = useProjectData()
  if (!project.lockedByDevice) return null
  return (
    <div className="flex items-center gap-3 border-b border-[#E6D3A8] bg-[#FFFBF0] px-4 py-2.5 text-[13px]">
      <span className="h-[7px] w-[7px] rounded-full bg-[#2F6FEB]" />
      <span className="flex-1">
        <b className="font-medium">Läuft jetzt auf {project.lockedByDevice}.</b> <span className="text-muted">Hier ist das Projekt gesperrt, damit nie zwei Geräte am selben Stand arbeiten.</span>
      </span>
      <Button size="sm" onClick={() => void run('handoff.reclaim', project.id).then((ok) => ok && toast.info('Projekt wird zurückgeholt …'))}>
        Zurückholen
      </Button>
    </div>
  )
}

function RightPanel() {
  const s = useStore()
  const { project } = useProjectData()
  const width = s.threadId ? 560 : s.rightTab === 'context' ? 500 : 420
  const tab = (k: 'threads' | 'context', label: string) => (
    <button
      onClick={() => {
        s.setRightTab(k)
        if (k === 'threads') s.closeThread()
      }}
      className={cx('rounded-lg px-2.5 py-1.5 text-[13px] transition-colors', s.rightTab === k ? 'bg-[#F3F1EC] font-medium text-ink' : 'text-muted hover:bg-[#F7F6F3] hover:text-ink')}
    >
      {label}
    </button>
  )
  return (
    <aside aria-label="Threads und Kontext" className="flex min-w-0 flex-none flex-col border-l border-line bg-white transition-[width] duration-200" style={{ width }}>
      <div className="drag flex h-12 flex-none items-center gap-1 border-b border-[#F0EEEA] px-2.5">
        {tab('threads', 'Threads')}
        {tab('context', 'Kontext')}
        <IconButton label="Neuer Thread (⌘N)" className="h-7 w-7 text-muted" onClick={() => s.setDialog({ kind: 'newThread', projectId: project.id })}>
          <Plus size={16} />
        </IconButton>
      </div>
      <ErrorBoundary label="Das Panel">
        {s.rightTab === 'context' ? <ContextTab /> : s.threadId ? <ThreadView key={s.threadId} threadId={s.threadId} /> : <ThreadsTab />}
      </ErrorBoundary>
    </aside>
  )
}

export function ProjectView() {
  const project = useCurrentProject()
  const s = useStore()
  if (!project)
    return (
      <main className="flex flex-1 flex-col">
        <div className="drag h-12" />
        <div className="m-auto flex flex-col items-center gap-3 text-center">
          <span className="font-serif text-2xl">Projekt nicht gefunden</span>
          <Button onClick={() => s.go('home')}>Zur Startseite</Button>
        </div>
      </main>
    )
  return (
    <ProjectDataProvider project={project}>
      <div className="flex min-w-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <Header />
          <LockedBanner />
          <ErrorBoundary label="Der Projekt-Chat">
            <ChatPane key={project.id} />
          </ErrorBoundary>
        </main>
        {s.rightOpen && <RightPanel />}
      </div>
    </ProjectDataProvider>
  )
}
